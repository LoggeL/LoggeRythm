#!/bin/sh
set -eu
dest="${1:?pass the directory for compiled kernels}"
mkdir -p "$dest"
c++ -O3 -std=c++17 -Wall -Wextra -Werror -Wno-missing-field-initializers \
    -fPIC -shared device.cpp -o "$dest/libkaraoke.so" -lvulkan

compile() {
    name="$1"
    shift
    glslc --target-env=vulkan1.2 --target-spv=spv1.5 -O "$@" -o "$dest/$name.spv"
    spirv-val --target-env vulkan1.2 "$dest/$name.spv"
}

compile layout shaders/layout.comp
compile HEADS shaders/heads.comp
compile EXPAND shaders/expand.comp
for op in OUT DOWN; do
    compile "$op" -D"$op" shaders/linear.comp
done
for axis in TEMPORAL FREQUENCY; do
    compile "$axis" -D"$axis" shaders/attention.comp
done
for op in PROJECT HIDDEN FINISH; do
    compile "$op" -D"$op" shaders/projection.comp
done
for op in BIN_SCALE MASK_NORM GLU; do
    compile "$op" -D"$op" shaders/bands.comp
done
