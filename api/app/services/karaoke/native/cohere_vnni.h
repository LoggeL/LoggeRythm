#pragma once
#include "ggml.h"
// CPU-only encoder projections for the pinned transcribe.cpp Cohere 2 build.
// Keep all ISA-specific code inside the target region. Other CPUs and matrix
// shapes use the normal GGML operation, including the autoregressive decoder.
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
#include <algorithm>
#include <cstdlib>
#include <immintrin.h>
#include <vector>
#include <cstdint>
#include <cstring>

namespace lgr {
static bool use_vnni() {
    // The override is only for paired performance and correctness checks.
    static const bool enabled = std::getenv("LGR_ASR_DISABLE_VNNI") == nullptr &&
                                __builtin_cpu_supports("avx512f") && __builtin_cpu_supports("avx512vl") &&
                                __builtin_cpu_supports("avx512bw") && __builtin_cpu_supports("avx512dq") &&
                                __builtin_cpu_supports("avx512vnni") && __builtin_cpu_supports("avx2") &&
                                __builtin_cpu_supports("fma") && __builtin_cpu_supports("f16c");
    return enabled;
}

#pragma GCC push_options
#pragma GCC target("avx2,f16c,fma,avx512f,avx512vl,avx512bw,avx512dq,avx512vnni")

// A worker holds one tile of 16 output channels. Eight time steps reuse
// each weight vector. Each dword contains four adjacent Q8_0 elements.
constexpr int R = 8;
constexpr int C = 16;
constexpr int BLOCK_BYTES = sizeof(ggml_fp16_t) + 32;
struct alignas(64) Packed {
    __m512i v[8];
    __m512i corr;
    __m512 d;
};
struct Activations {
    uint32_t v[8][R];
    float d[R];
};

static inline void pack_a(Activations& a, const float* x, int row) {
    __m512 v0 = _mm512_loadu_ps(x);
    __m512 v1 = _mm512_loadu_ps(x + 16);
    float m = _mm512_reduce_max_ps(_mm512_max_ps(_mm512_abs_ps(v0), _mm512_abs_ps(v1)));
    float d = m / 127.f;
    float id = m > 0 ? 1.f / d : 0;
    a.d[row] = _cvtsh_ss(_cvtss_sh(d, 0));
    __m128i q0 = _mm512_cvtsepi32_epi8(_mm512_cvtps_epi32(_mm512_mul_ps(v0, _mm512_set1_ps(id))));
    __m128i q1 = _mm512_cvtsepi32_epi8(_mm512_cvtps_epi32(_mm512_mul_ps(v1, _mm512_set1_ps(id))));
    __m256i q = _mm256_xor_si256(_mm256_set_m128i(q1, q0), _mm256_set1_epi8(-128));
    uint32_t Q[8];
    _mm256_storeu_si256((__m256i*)Q, q);
    for (int i = 0; i < 8; i++)
        a.v[i][row] = Q[i];
}

static inline void pack_w(Packed& p, const uint8_t* b, int stride) {
    alignas(64) uint32_t q[8][C];
    uint16_t scale[C];
    for (int col = 0; col < C; col++) {
        const uint8_t* block = b + col * stride * BLOCK_BYTES;
        std::memcpy(&scale[col], block, sizeof(ggml_fp16_t));
        for (int i = 0; i < 8; i++)
            std::memcpy(&q[i][col], block + sizeof(ggml_fp16_t) + 4 * i, 4);
    }
    p.d = _mm512_cvtph_ps(_mm256_loadu_si256((__m256i*)scale));
    // VPDPBUSD is unsigned by signed. Subtract the offset 128 * sum(w)
    // once per block so the inner loop computes the signed dot product.
    __m512i sum = _mm512_setzero_si512();
    for (int i = 0; i < 8; i++) {
        p.v[i] = _mm512_load_si512(q[i]);
        sum = _mm512_dpbusd_epi32(sum, _mm512_set1_epi8(-128), p.v[i]);
    }
    p.corr = _mm512_sub_epi32(_mm512_setzero_si512(), sum);
}

// Accumulate each block of 32 in int32, then apply its two FP16 scales
// in float. Bound on the intermediate dot: 32 * 255 * 128 + |correction|.
static inline void tile(float* y, int stride, int m, int nb, const Packed* w, const Activations* x) {
    __m512 s[R] = {};
    for (int k = 0; k < nb; k++) {
        __m512i dot[R];
        for (int r = 0; r < R; r++)
            dot[r] = w[k].corr;
#pragma GCC unroll 8
        for (int i = 0; i < 8; i++) {
#pragma GCC unroll 8
            for (int r = 0; r < R; r++)
                dot[r] = _mm512_dpbusd_epi32(dot[r], _mm512_set1_epi32(x[k].v[i][r]), w[k].v[i]);
        }
#pragma GCC unroll 8
        for (int r = 0; r < R; r++) {
            auto d = _mm512_mul_ps(w[k].d, _mm512_set1_ps(x[k].d[r]));
            s[r] = _mm512_fmadd_ps(d, _mm512_cvtepi32_ps(dot[r]), s[r]);
        }
    }
    for (int r = 0; r < m; r++)
        _mm512_storeu_ps(y + r * stride, s[r]);
}

// A separate graph node quantizes each activation exactly once across all
// column workers. The scheduler provides the barrier and the scratch memory.
static void pack_input(ggml_tensor* dst, int ith, int nth, void*) {
    const auto* x = dst->src[0];
    const int nb = x->ne[0] / 32, m = x->ne[1];
    const int G = (m + R - 1) / R;
    auto* a = (Activations*)dst->data;
    const auto* act = (const float*)x->data;
    for (int g = ith; g < G; g += nth) {
        const int rows = std::min(R, m - g * R);
        for (int k = 0; k < nb; k++) {
            if (rows < R)
                a[g * nb + k] = {};
            for (int r = 0; r < rows; r++)
                pack_a(a[g * nb + k], act + ((g * R + r) * nb + k) * 32, r);
        }
    }
}

static void kernel(ggml_tensor* dst, int ith, int nth, void*) {
    const auto* w = dst->src[0];
    const auto* x = dst->src[1];
    const int nb = w->ne[0] / 32, n = w->ne[1], m = dst->ne[1];
    const int G = (m + R - 1) / R;
    thread_local std::vector<Packed> p;
    const auto* a = (const Activations*)x->data;
    p.resize(nb);
    const auto* b = (const uint8_t*)w->data;
    auto* y = (float*)dst->data;
    for (int j = ith * C; j < n; j += nth * C) {
        for (int k = 0; k < nb; k++)
            pack_w(p[k], b + (static_cast<std::size_t>(j) * nb + k) * BLOCK_BYTES, nb);
        for (int g = 0; g < G; g++)
            tile(y + g * R * n + j, n, std::min(R, m - g * R), nb, p.data(), &a[g * nb]);
    }
}

#pragma GCC pop_options
} // namespace lgr
#endif

namespace lgr {
static ggml_tensor* mul(ggml_context* ctx, ggml_tensor* w, ggml_tensor* x, bool gpu) {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
    if (!gpu && use_vnni() && w->type == GGML_TYPE_Q8_0 && x->type == GGML_TYPE_F32 && w->ne[1] % C == 0 &&
        w->ne[0] % 32 == 0 && w->ne[0] == x->ne[0] && w->ne[0] <= 32768 && w->ne[1] <= 65536 &&
        x->ne[1] <= 8192 && x->ne[1] >= R && ggml_is_matrix(w) && ggml_is_matrix(x) &&
        ggml_is_contiguous(w) && ggml_is_contiguous(x)) {
        const auto tiles = (x->ne[1] + R - 1) / R;
        auto* a = ggml_custom_4d(ctx, GGML_TYPE_I32, sizeof(Activations) / 4, w->ne[0] / 32, tiles, 1, &x, 1,
                                 pack_input, GGML_N_TASKS_MAX, nullptr);
        ggml_tensor* args[] = {w, a};
        return ggml_custom_4d(ctx, GGML_TYPE_F32, w->ne[1], x->ne[1], 1, 1, args, 2, kernel, GGML_N_TASKS_MAX,
                              nullptr);
    }
#else
    (void)gpu;
#endif
    return ggml_mul_mat(ctx, w, x);
}
} // namespace lgr
