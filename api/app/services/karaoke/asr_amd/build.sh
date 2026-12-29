#!/bin/bash
# Build the pinned Cohere 2 backend on the Zen 4 / Radeon host.
set -euo pipefail

src=$(cd "${1:?transcribe.cpp source directory}" && pwd)
prefix=${2:?absolute output path}
here=$(cd "$(dirname "$0")" && pwd)
impl="$src/src/arch/cohere_v2"
for flag in avx512f avx512bw avx512dq avx512vl avx512_vnni; do
    grep -qw "$flag" /proc/cpuinfo || { echo "Missing CPU feature $flag" >&2; exit 1; }
done
patch --batch --fuzz=0 -p1 -d "$src" < "$here/../native/encoder.patch"
cp "$here"/../native/cohere_*.h "$impl/"
patch --batch --fuzz=0 -p1 -d "$src" < "$here/accelerate.patch"
cp "$here"/{zen,radeon}.{cpp,h} "$here"/../rdna3/device.hpp "$impl/"
cat >> "$src/src/CMakeLists.txt" <<'CMAKE'

find_package(OpenMP REQUIRED)
target_sources(transcribe PRIVATE arch/cohere_v2/zen.cpp arch/cohere_v2/radeon.cpp)
set_source_files_properties(arch/cohere_v2/zen.cpp PROPERTIES COMPILE_OPTIONS "-march=znver4;-fopenmp;-Wno-maybe-uninitialized;-Wno-uninitialized")
set_source_files_properties(arch/cohere_v2/radeon.cpp PROPERTIES COMPILE_OPTIONS "-march=znver4;-Wno-missing-field-initializers")
target_link_libraries(transcribe PRIVATE gomp vulkan)
CMAKE

mkdir -p "$prefix/lib" "$prefix/shaders"
cmake -G Ninja -S "$src" -B build -DCMAKE_BUILD_TYPE=Release \
    -DTRANSCRIBE_BUILD_SHARED=ON -DTRANSCRIBE_BUILD_TESTS=OFF \
    -DTRANSCRIBE_BUILD_EXAMPLES=OFF -DTRANSCRIBE_BUILD_TOOLS=OFF \
    -DGGML_NATIVE=ON -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON \
    "-DCMAKE_INSTALL_RPATH=\$ORIGIN" -DCMAKE_LIBRARY_OUTPUT_DIRECTORY="$prefix/lib"
cmake --build build --parallel 3 --target transcribe
cp "$src/LICENSE" "$src/THIRD-PARTY-LICENSES.md" "$prefix/"
cp "$src/ggml/LICENSE" "$prefix/GGML-LICENSE"

g++ -std=c++17 -O3 -march=znver4 -fopenmp -ffunction-sections -fdata-sections \
    -I"$src/include" -I"$src/src" -I"$src/ggml/include" -I"$impl" \
    -DLGR_ASR_ZEN_SELFTEST "$here/zen.cpp" -Wl,--gc-sections -o build/check_zen
build/check_zen
(cd "$here" && bash compile.sh "$prefix/shaders")
