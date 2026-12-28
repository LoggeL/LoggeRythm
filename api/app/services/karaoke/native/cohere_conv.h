#pragma once
#include "cohere_attention.h"
namespace lgr::dw {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
#pragma GCC push_options
#pragma GCC target("avx2,f16c,fma,avx512f,avx512vl,avx512bw,avx512dq,avx512vnni")

// Fused encoder: split gates, sigmoid, optional boundary mask, depthwise
// time convolution, bias, batch normalization and SiLU in one GGML node.
// Negative exponents only: exp(-abs(x)) is bounded even on clipping.
inline __m512 sigmoid(__m512 x) {
    auto u = _mm512_set1_ps(1.f);
    auto e = mha::exp_m80(_mm512_sub_ps(_mm512_setzero_ps(), _mm512_abs_ps(x)));
    auto pos = _mm512_cmp_ps_mask(x, _mm512_setzero_ps(), _CMP_GE_OQ);
    return _mm512_div_ps(_mm512_mask_mov_ps(e, pos, u), _mm512_add_ps(u, e));
}

template <int W = 160> static void run(ggml_tensor *dst, int ith, int nth, void *) {
    constexpr int D = 1280, K = 9;
    static_assert(D % W == 0 && W % 16 == 0);
    const int T = dst->ne[1];
    const float *x = (const float *)dst->src[0]->data;
    const float *k = (const float *)dst->src[1]->data;
    const float *b = (const float *)dst->src[2]->data;
    const float *a = (const float *)dst->src[3]->data;
    const float *z = (const float *)dst->src[4]->data;
    const float *mask = dst->src[5] ? (const float *)dst->src[5]->data : nullptr;
    float *out = (float *)dst->data;
    // Keep a nine-frame ring and only one worker's filter bank in L1.
    const __m512i lanes = _mm512_setr_epi32(0, 9, 18, 27, 36, 45, 54, 63, 72, 81, 90, 99, 108, 117, 126, 135);
    alignas(64) float bank[K][W], ring[K][W];
    for (int j = ith * W; j < D; j += nth * W) {
        for (int p = 0; p < K; p++) {
            for (int r = 0; r < W; r += 16)
                _mm512_store_ps(bank[p] + r, _mm512_i32gather_ps(lanes, k + (j + r) * K + p, 4));
        }
        for (int t = -K / 2; t < T + K / 2; t++) {
            const int slot = (t + K / 2) % K;
            if (t < 0 || t >= T) {
                std::fill_n(ring[slot], W, 0.f);
            } else {
                const auto scale = _mm512_set1_ps(mask ? mask[t] : 1.f);
                const auto *row = x + t * D * 2 + j;
                for (int r = 0; r < W; r += 16) {
                    const auto v = _mm512_loadu_ps(row + r);
                    const auto gate = sigmoid(_mm512_loadu_ps(row + D + r));
                    _mm512_store_ps(ring[slot] + r, _mm512_mul_ps(_mm512_mul_ps(v, gate), scale));
                }
            }
            if (t < K / 2)
                continue;
            const float *rows[K];
            for (int p = 0; p < K; p++)
                rows[p] = ring[(slot + 1 + p) % K];
            for (int r = 0; r < W; r += 16) {
                auto accum = _mm512_setzero_ps();
#pragma GCC unroll 9
                for (int p = 0; p < K; p++)
                    accum = _mm512_fmadd_ps(_mm512_load_ps(bank[p] + r), _mm512_load_ps(rows[p] + r), accum);
                auto y = _mm512_add_ps(accum, _mm512_loadu_ps(b + j + r));
                y = _mm512_add_ps(_mm512_mul_ps(y, _mm512_loadu_ps(a + j + r)), _mm512_loadu_ps(z + j + r));
                _mm512_storeu_ps(out + (t - K / 2) * D + j + r, _mm512_mul_ps(y, sigmoid(y)));
            }
        }
    }
}
#pragma GCC pop_options

static bool ok(ggml_tensor *v, int n) {
    return v && v->type == GGML_TYPE_F32 && ggml_is_contiguous(v) && ggml_nelements(v) == n;
}
#endif
static ggml_tensor *convolution(ggml_context *ctx, ggml_tensor *x, ggml_tensor *w, ggml_tensor *b,
                                ggml_tensor *a, ggml_tensor *z, ggml_tensor *mask, bool gpu) {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
    static const bool enabled = use_vnni() && std::getenv("LGR_ASR_DISABLE_CONV") == nullptr;
    const int T = x->ne[1], D = 1280;
    if (!gpu && enabled && T > 0 && T <= 8192 && x->ne[0] == D * 2 && ok(x, T * D * 2) && ok(w, 9 * D) &&
        w->ne[0] == 9 && ok(b, D) && ok(a, D) && ok(z, D) && (!mask || ok(mask, T))) {
        ggml_tensor *args[] = {x, w, b, a, z, mask};
        return ggml_custom_4d(ctx, GGML_TYPE_F32, D, T, 1, 1, args, mask ? 6 : 5, run<160>, GGML_N_TASKS_MAX,
                              nullptr);
    }
#else
    (void)ctx;
    (void)x;
    (void)w;
    (void)b;
    (void)a;
    (void)z;
    (void)mask;
    (void)gpu;
#endif
    return nullptr;
}
} // namespace lgr::dw
