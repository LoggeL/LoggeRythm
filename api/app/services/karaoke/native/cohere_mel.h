#pragma once
#include "cohere_conv.h"

namespace lgr::mel {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
#pragma GCC push_options
#pragma GCC target("avx2,f16c,fma,avx512f,avx512vl,avx512bw,avx512dq,avx512vnni")

// Two strided stages, each 3x3 with a one-pixel symmetric zero border.
// Compute 16 channels at once, consume those rows as soon as the depthwise
// filter has three, and write [C,F,T] ready for the next pointwise GEMM.
static void run(ggml_tensor *dst, int ith, int nth, void *) {
    constexpr int C = 256, F = 128;
    const auto src = [dst](int i) { return (const float *)dst->src[i]->data; };
    const int h = dst->src[0]->ne[1], rows = (h + 1) / 2;
    const float *x = src(0), *fw = src(1), *fb = src(2), *dw0 = src(3), *db = src(4);
    const float *mask0 = dst->src[5] ? src(5) : nullptr;
    const float *mask1 = dst->src[6] ? src(6) : nullptr;
    float *out = (float *)dst->data;
    const auto index = _mm512_setr_epi32(0, 9, 18, 27, 36, 45, 54, 63, 72, 81, 90, 99, 108, 117, 126, 135);
    alignas(64) __m512 ring[3][65];
    alignas(64) float pixels[3][129]{};
    for (int c = 16 * ith; c < C; c += nth * 16) {
        __m512 weight[9], filter[9];
        for (int p = 0; p < 9; p++) {
            weight[p] = _mm512_i32gather_ps(index, fw + c * 9 + p, 4);
            filter[p] = _mm512_i32gather_ps(index, dw0 + c * 9 + p, 4);
        }
        const auto bias = _mm512_loadu_ps(fb + c), dbias = _mm512_loadu_ps(db + c);
        for (int r = 0; r < 3; r++)
            ring[r][0] = _mm512_setzero_ps();
        for (int t = -1; t < rows + (rows & 1); t++) {
            int slot = (t + 1) % 3;
            auto *row = ring[slot];
            if (t < 0 || t >= rows || (mask0 && mask0[t] == 0.f)) {
                std::memset(row + 1, 0, 64 * sizeof(*row));
            } else {
                for (int p = 0; p < 3; p++) {
                    const int y = 2 * t - 1 + p;
                    if (y < 0 || y >= h)
                        std::memset(pixels[p] + 1, 0, F * sizeof(float));
                    else
                        std::memcpy(pixels[p] + 1, x + y * F, F * sizeof(float));
                }
                for (int f = 0; f < 64; f++) {
                    auto a = _mm512_setzero_ps();
#pragma GCC unroll 9
                    for (int p = 0; p < 9; p++)
                        a = _mm512_fmadd_ps(weight[p], _mm512_set1_ps(pixels[p / 3][2 * f + p % 3]), a);
                    a = _mm512_add_ps(a, bias);
                    row[f + 1] = _mm512_mul_ps(a, dw::sigmoid(a));
                }
            }
            if (t < 1 || !(t & 1))
                continue;
            const auto *r0 = ring[(slot + 1) % 3], *r1 = ring[(slot + 2) % 3];
            auto scale = _mm512_set1_ps(mask1 ? mask1[t / 2] : 1.f);
            for (int f = 0; f < 32; f++) {
                auto a = _mm512_setzero_ps();
#pragma GCC unroll 3
                for (int j = 0; j < 3; j++)
                    a = _mm512_fmadd_ps(filter[j], r0[2 * f + j], a);
#pragma GCC unroll 3
                for (int j = 0; j < 3; j++)
                    a = _mm512_fmadd_ps(filter[j + 3], r1[2 * f + j], a);
#pragma GCC unroll 3
                for (int j = 0; j < 3; j++)
                    a = _mm512_fmadd_ps(filter[j + 6], row[2 * f + j], a);
                _mm512_storeu_ps(out + ((t / 2) * 32 + f) * C + c,
                                 _mm512_mul_ps(_mm512_add_ps(a, dbias), scale));
            }
        }
    }
}
#pragma GCC pop_options

static bool kernel(ggml_tensor *x, int ic, int k) {
    return dw::ok(x, k * k * ic * 256) && x->ne[0] == k && x->ne[1] == k && x->ne[2] == ic && x->ne[3] == 256;
}
#endif

static ggml_tensor *subsample(ggml_context *ctx, ggml_tensor *x, ggml_tensor *w0, ggml_tensor *b0,
                              ggml_tensor *w1, ggml_tensor *b1, ggml_tensor *pw, ggml_tensor *m0,
                              ggml_tensor *m1) {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
    static const bool enabled = use_vnni() && std::getenv("LGR_ASR_DISABLE_SUBSAMPLE") == nullptr;
    const int h = x->ne[1], mid = (h + 1) / 2, t = (mid + 1) / 2;
    if (enabled && h > 0 && h <= 8192 && x->ne[0] == 128 && dw::ok(x, h * 128) && kernel(w0, 1, 3) &&
        dw::ok(b0, 256) && kernel(w1, 1, 3) && dw::ok(b1, 256) && kernel(pw, 256, 1) &&
        (!m0 || dw::ok(m0, mid)) && (!m1 || (m0 && dw::ok(m1, t)))) {
        ggml_tensor *args[] = {x, w0, b0, w1, b1, m0, m1};
        auto *im = ggml_custom_4d(ctx, GGML_TYPE_F32, 256, 32, t, 1, args, m1 ? 7 : (m0 ? 6 : 5), run,
                                  GGML_N_TASKS_MAX, nullptr);
        auto *r =
            ggml_mul_mat(ctx, ggml_reshape_2d(ctx, im, 256, 32 * t), ggml_reshape_2d(ctx, pw, 256, 256));
        return ggml_reshape_4d(ctx, r, 32, t, 256, 1);
    }
#else
    (void)ctx;
    (void)x;
    (void)w0;
    (void)b0;
    (void)w1;
    (void)b1;
    (void)pw;
    (void)m0;
    (void)m1;
#endif
    return nullptr;
}
} // namespace lgr::mel
