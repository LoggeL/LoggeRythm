// A workgroup normalizes a tile of 256-channel tokens once. Keep it
// in shared memory for all heads (or expansion columns) in that group.
// STRIDE is the distance between packed rows, in 16-byte vectors.
layout(local_size_x=32*WAVES) in;
layout(push_constant) uniform Params { uint T, P, temporal, layer, ws, bs; } pc;
layout(binding=0, std430) readonly buffer InputBlocks { vec4 x[]; };
layout(binding=1, std430) readonly buffer Weights { uvec4 w[]; };
layout(binding=2, std430) readonly buffer Bias { float bias[]; };

shared uvec4 xn[16*ROWS*STRIDE];

void localNorm(uint row) {
    uint wave = gl_SubgroupID, lane = gl_SubgroupInvocationID;
    EACH (uint xoff = 0; xoff < ROWS; xoff += WAVES) {
        uint off = wave + xoff;
        uint token = row + off;
        uint logical = pc.temporal != 0 ? token % pc.P * 64 + token / pc.P : token;
        uint start = logical * 64 + lane * 2;
        vec4 lo = x[start], hi = x[start+1];
        float inv = inversesqrt(max(1.e-24, subgroupAdd(dot(lo, lo) + dot(hi, hi))));
        lo *= inv;
        hi *= inv;
        uint dst = ((lane >> 1)*16 + off%16 + off/16*256)*STRIDE + (lane & 1);
        xn[dst] = uvec4(packHalf2x16(lo.xy), packHalf2x16(lo.zw),
                        packHalf2x16(hi.xy), packHalf2x16(hi.zw));
    }
    barrier();
}
