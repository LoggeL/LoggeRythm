#!/bin/bash
set -euo pipefail
out=${1:?destination}
mkdir -p "$out"
build_shader() {
    local name="$1" source="$2"
    shift 2
    glslc --target-env=vulkan1.2 --target-spv=spv1.5 -O "$@" shaders/"$source".comp -o "$out/$name.spv"
    spirv-val --target-env vulkan1.2 "$out/$name.spv"
}
for name in layout attention heads tap; do build_shader "$name" "$name"; done
for name in NORM CONV; do build_shader "$name" inputs -D"$name"; done
build_shader DOWN project -DDOWN -DM=1 -DN=4 -DGM=1 -DGN=1 -DU=1 -DT_FIRST
for name in FF QKV GLU OUT; do
    build_shader "$name" project -D"$name" -DM=2 -DN=4 -DGM=1 -DGN=2 -DU=2 -DT_FIRST
done
