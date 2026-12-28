#pragma once
#include "cohere_vnni.h"
#include <cmath>

namespace lgr::mha {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
#pragma GCC push_options
#pragma GCC target("avx2,f16c,fma,avx512f,avx512vl,avx512bw,avx512dq,avx512vnni")

constexpr int D = 160;
constexpr int R = 6;
// [rows,inner] times [inner,cols], laid out at arbitrary lead strides
inline void mat(float *dst, int ld, const float *a, int lda, const float *b, int ldb, int inner, int cols) {
    for (int col = 0; col < cols; col += 32) {
        __m512 s0[R] = {}, s1[R] = {};
        for (int k = 0; k < inner; k++) {
            const __m512 w0 = _mm512_loadu_ps(b + k * ldb + col),
                         w1 = _mm512_loadu_ps(b + k * ldb + col + 16);
#pragma GCC unroll 6
            for (int i = 0; i < R; i++) {
                __m512 x = _mm512_set1_ps(a[i * lda + k]);
                s0[i] = _mm512_fmadd_ps(x, w0, s0[i]);
                s1[i] = _mm512_fmadd_ps(x, w1, s1[i]);
            }
        }
        for (int i = 0; i < R; i++) {
            _mm512_storeu_ps(dst + i * ld + col, s0[i]);
            _mm512_storeu_ps(dst + i * ld + col + 16, s1[i]);
        }
    }
}
inline __m512 exp_m80(__m512 x) {
    // Protected interval [-80,0]. A sixth-order expansion of exp(r) on
    // |r|<=ln(2)/2, with power-of-two range reduction. Exact zero for masks.
    auto active = _mm512_cmp_ps_mask(x, _mm512_set1_ps(-80), _CMP_GE_OQ);
    x = _mm512_maskz_mov_ps(active, x);
    __m512 n = _mm512_roundscale_ps(_mm512_mul_ps(x, _mm512_set1_ps(1.4426950408889634f)),
                                    _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC);
    __m512 r = _mm512_fnmadd_ps(n, _mm512_set1_ps(0.6931471805599453f), x);
    __m512 p = _mm512_set1_ps(1.f / 720);
    p = _mm512_fmadd_ps(r, p, _mm512_set1_ps(1.f / 120));
    p = _mm512_fmadd_ps(r, p, _mm512_set1_ps(1.f / 24));
    p = _mm512_fmadd_ps(r, p, _mm512_set1_ps(1.f / 6));
    p = _mm512_fmadd_ps(r, p, _mm512_set1_ps(.5f));
    p = _mm512_fmadd_ps(r, p, _mm512_set1_ps(1.f));
    p = _mm512_fmadd_ps(r, p, _mm512_set1_ps(1.f));
    const __m512 pow2 = _mm512_castsi512_ps(
        _mm512_slli_epi32(_mm512_add_epi32(_mm512_cvtps_epi32(n), _mm512_set1_epi32(127)), 23));
    return _mm512_maskz_mul_ps(active, p, pow2);
}
inline void softmax(float *s, const float *bias, int T, int P) {
    const auto scale = _mm512_set1_ps(1.0f / std::sqrt(float(D)));
    __m512 mx = _mm512_set1_ps(-INFINITY);
    for (int j = 0; j < P; j += 16) {
        const unsigned n = std::min(16, std::max(0, T - j));
        const __mmask16 m = (1u << n) - 1;
        auto y = _mm512_maskz_loadu_ps(m, s + j);
        y = _mm512_mul_ps(y, scale);
        if (bias && n)
            y = _mm512_add_ps(y, _mm512_maskz_loadu_ps(m, bias + j));
        y = _mm512_mask_mov_ps(_mm512_set1_ps(-INFINITY), m, y);
        mx = _mm512_max_ps(mx, y);
        _mm512_storeu_ps(s + j, y);
    }
    const float top = _mm512_reduce_max_ps(mx);
    if (!std::isfinite(top)) {
        std::fill_n(s, P, 0.f);
        return;
    }
    __m512 total = _mm512_setzero_ps();
    for (int j = 0; j < P; j += 16) {
        const auto w = exp_m80(_mm512_sub_ps(_mm512_loadu_ps(s + j), _mm512_set1_ps(top)));
        total = _mm512_add_ps(total, w);
        _mm512_storeu_ps(s + j, w);
    }
    auto f = _mm512_set1_ps(1.f / _mm512_reduce_add_ps(total));
    for (int j = 0; j < P; j += 16)
        _mm512_storeu_ps(s + j, _mm512_mul_ps(f, _mm512_loadu_ps(s + j)));
}
// The value tensor can be a view into a concatenated QKV projection.
static const float *row(const ggml_tensor *a, int h, int i) {
    return (const float *)((const uint8_t *)a->data + h * a->nb[1] + i * a->nb[2]);
}
static void att(ggml_tensor *dst, int ith, int nth, void *) {
    auto q = dst->src[0], k = dst->src[1], v = dst->src[2], mask = dst->src[3];
    int H = q->ne[1], T = q->ne[2], P = (T + 31) / 32 * 32;
    // Each worker handles a head at a time. Reuse its transposed keys and
    // contiguous values for all six-row tiles. No T x T matrix is materialized.
    thread_local std::vector<float> work;
    work.resize((D + R) * P + D * T + R * D * 2);
    auto kt = work.data(), vv = kt + D * P, sm = vv + D * T, qq = sm + R * P, out = qq + R * D;

    // A previous request on this thread may have used a different T.
    // Zero unused tail rows and padded columns, including on buffer reuse.
    for (int j = 0; j < D; j++)
        std::fill(kt + j * P + T, kt + (j + 1) * P, 0.f);
    for (int h = ith; h < H; h += nth) {
        for (int i = 0; i < T; i++) {
            const auto pr = row(k, h, i);
            for (int j = 0; j < D; j++)
                kt[j * P + i] = pr[j];
            std::memcpy(vv + i * D, row(v, h, i), D * 4);
        }
        for (int i = 0; i < T; i += R) {
            const int M = std::min(T - i, R);
            if (M < R) {
                std::fill(qq + M * D, qq + R * D, 0.f);
            }
            for (int r = 0; r < M; r++)
                std::memcpy(qq + r * D, row(q, h, i + r), D * 4);
            mat(sm, P, qq, D, kt, P, D, P);
            for (int r = 0; r < M; r++) {
                auto s = sm + r * P;
                const auto bias =
                    mask ? (const float *)((const uint8_t *)mask->data + (i + r) * mask->nb[1]) : nullptr;
                softmax(s, bias, T, P);
            }
            if (M < R)
                std::fill(sm + M * P, sm + R * P, 0.f);
            mat(out, D, sm, P, vv, D, T, D);
            for (int r = 0; r < M; r++)
                std::memcpy((float *)dst->data + ((i + r) * H + h) * D, out + r * D, D * 4);
        }
    }
}
#pragma GCC pop_options

// Only the checked encoder shape. Other backends and shapes retain the
// pinned GGML implementation in encoder.cpp. There is no decoder change.
static bool supported(const ggml_tensor *q, const ggml_tensor *k, const ggml_tensor *v,
                      const ggml_tensor *mask) {
    if (q->ne[0] != D || q->ne[1] != 8 || q->ne[2] < 1 || q->ne[2] > 500 || q->ne[3] != 1)
        return false;
    for (auto *x : {q, k, v}) {
        if (x->type != GGML_TYPE_F32 || x->nb[0] != sizeof(float) || !ggml_are_same_shape(q, x))
            return false;
    }
    return !mask || (mask->type == GGML_TYPE_F32 && mask->nb[0] == sizeof(float) && mask->ne[0] == q->ne[2] &&
                     mask->ne[1] == q->ne[2] && ggml_is_matrix(mask));
}
#endif

static ggml_tensor *attention(ggml_context *ctx, ggml_tensor *q, ggml_tensor *k, ggml_tensor *v,
                              ggml_tensor *mask, bool gpu) {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
    static const bool enabled = use_vnni() && std::getenv("LGR_ASR_DISABLE_ATTENTION") == nullptr;
    if (!gpu && enabled && supported(q, k, v, mask)) {
        ggml_tensor *args[] = {q, k, v, mask};
        return ggml_custom_4d(ctx, GGML_TYPE_F32, q->ne[0] * q->ne[1], q->ne[2], 1, 1, args, mask ? 4 : 3,
                              att, GGML_N_TASKS_MAX, nullptr);
    }
#else
    (void)ctx;
    (void)q;
    (void)k;
    (void)v;
    (void)mask;
    (void)gpu;
#endif
    return nullptr;
}
} // namespace lgr::mha
