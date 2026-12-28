#!/bin/sh
# Build the pinned transcribe.cpp source tree in a clean staging directory.
set -eu
src=$(cd "$1" && pwd)
prefix=$2
here=$(cd "$(dirname "$0")" && pwd)
patch --batch --fuzz=0 -p1 -d "$src" < "$here/encoder.patch"
cp "$here/cohere_vnni.h" "$here/cohere_attention.h" "$here/cohere_ctc.h" "$here/cohere_conv.h" "$here/cohere_mel.h" "$src/src/arch/cohere_v2/"
mkdir -p "$prefix/lib" "$prefix/python"
cmake -S "$src" -B build -DCMAKE_BUILD_TYPE=Release \
    -DTRANSCRIBE_BUILD_SHARED=ON -DTRANSCRIBE_BUILD_TESTS=OFF \
    -DTRANSCRIBE_BUILD_EXAMPLES=OFF -DTRANSCRIBE_BUILD_TOOLS=OFF \
    -DGGML_NATIVE=OFF -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON \
    '-DCMAKE_INSTALL_RPATH=$ORIGIN' -DCMAKE_LIBRARY_OUTPUT_DIRECTORY="$prefix/lib"
cmake --build build --parallel 4 --target transcribe
cp -R "$src/bindings/python/src/transcribe_cpp" "$prefix/python/"
cp "$src/LICENSE" "$src/THIRD-PARTY-LICENSES.md" "$prefix/"
cp "$src/ggml/LICENSE" "$prefix/GGML-LICENSE"
for check in check check_attention check_ctc check_conv check_mel; do
    c++ -O3 -std=c++17 -I"$src/ggml/include" "$here/$check.cpp" \
    -L"$prefix/lib" -lggml-base -o "build/$check"
    LD_LIBRARY_PATH="$prefix/lib" "build/$check"
done
PYTHONPATH="$prefix/python" TRANSCRIBE_LIBRARY="$prefix/lib/libtranscribe.so" \
    python -B -c 'import transcribe_cpp; print("Cohere CPU bindings loaded")'
