#pragma once
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <vector>
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
#include <immintrin.h>
#endif

// The CPU CTC projection only feeds the forced Viterbi alignment. Every
// candidate path takes one score per frame and visits only labels in the
// decoded text and the blank. Removing the other classes shifts every path
// by the same frame-wise log-normalizer. Debug dumps still require the
// original scores and must keep the full projection.
namespace lgr {
static inline bool compact_ctc_enabled() {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
    static const bool enabled = std::getenv("LGR_ASR_DISABLE_CTC") == nullptr &&
                                std::getenv("LGR_ASR_DISABLE_VNNI") == nullptr &&
                                __builtin_cpu_supports("avx512f") && __builtin_cpu_supports("fma");
    return enabled;
#else
    return false;
#endif
}

#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
__attribute__((target("avx512f,fma")))
#endif
static inline void ctc_rows(const float *features, int frames, int d, const float *w, const float *bias,
                            const std::vector<int> &rows, float *scores) {
    for (int t = 0; t < frames; ++t) {
        const float *x = features + static_cast<std::size_t>(t) * d;
        for (std::size_t i = 0; i < rows.size(); ++i) {
            const int c = rows[i];
            const float *row = w + static_cast<std::size_t>(c) * d;
            int k = 0;
            float v = 0;
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
            __m512 s0 = _mm512_setzero_ps(), s1 = s0, s2 = s0, s3 = s0;
            for (; k + 64 <= d; k += 64) {
                s0 = _mm512_fmadd_ps(_mm512_loadu_ps(x + k), _mm512_loadu_ps(row + k), s0);
                s1 = _mm512_fmadd_ps(_mm512_loadu_ps(x + k + 16), _mm512_loadu_ps(row + k + 16), s1);
                s2 = _mm512_fmadd_ps(_mm512_loadu_ps(x + k + 32), _mm512_loadu_ps(row + k + 32), s2);
                s3 = _mm512_fmadd_ps(_mm512_loadu_ps(x + k + 48), _mm512_loadu_ps(row + k + 48), s3);
            }
            v = _mm512_reduce_add_ps(_mm512_add_ps(_mm512_add_ps(s0, s1), _mm512_add_ps(s2, s3)));
#endif
            for (; k < d; ++k)
                v += x[k] * row[k];
            scores[static_cast<std::size_t>(t) * rows.size() + i] = v + bias[c];
        }
    }
}

template <typename Words>
static inline bool ctc_labels(Words &words, int classes, int blank, std::vector<int> &rows) {
    if (blank < 0 || blank >= classes)
        return false;
    std::vector<int> reverse(classes, -1);
    rows.assign(1, blank);
    reverse[blank] = 0;
    for (auto &word : words) {
        for (int32_t &label : word.labels) {
            if (label < 0 || label >= classes || label == blank)
                return false;
            int &local = reverse[label];
            if (local < 0) {
                local = static_cast<int>(rows.size());
                rows.push_back(label);
            }
            label = local;
        }
    }
    return true;
}
} // namespace lgr
