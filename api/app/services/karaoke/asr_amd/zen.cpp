// Batch-compact greedy decode for a Zen 4 host. Fold the Q8_0 row layout
// into the immutable model once, keep active streams together, and run each
// step directly, including causal self attention and cached cross attention.
#include "zen.h"
#include "encoder.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <immintrin.h>
#include <limits>
#include <memory>
#include <numeric>
#include <omp.h>
#include <stdexcept>

namespace transcribe::cohere_v2 {
namespace {
constexpr int   D = 1024, F = 3072, H = 8, Dh = 128, G = 4, L = 8, V = 16384, cap_limit = 512;
constexpr float epsilon = 2.44140625e-10f;

void check(bool ok, const char * reason) {
    if (!ok) {
        throw std::runtime_error(reason);
    }
}

struct alignas(64) Tile {
    __m512i w[8];
    __m256i scale;
    __m256i adjust;
};

static_assert(sizeof(Tile) == 576);

struct Row {
    uint32_t v[8];
    float    scale;
};

struct Matrix {
    int                     k = 0, n = 0;
    std::unique_ptr<Tile[]> data;
};

const void * read_tensor(const ggml_tensor * t, ggml_type kind, size_t count) {
    check(t && t->buffer && t->data && t->type == kind && ggml_is_contiguous(t) &&
              ggml_backend_buffer_is_host(t->buffer) && size_t(ggml_nelements(t)) == count,
          "Unexpected Cohere 2 decoder tensor");
    return t->data;
}

const float * vec(const ggml_tensor * t, size_t length) {
    return static_cast<const float *>(read_tensor(t, GGML_TYPE_F32, length));
}

void pack_data(Matrix & dst, const uint8_t * raw, int k, int n, int threads) {
    dst.k        = k;
    dst.n        = n;
    const int nb = k / 32;
    dst.data.reset(new Tile[nb * (n / 16)]);
#pragma omp parallel for num_threads(threads) schedule(static)
    for (int c = 0; c < n; c += 16) {
        for (int p = 0; p < nb; ++p) {
            Tile &               tile = dst.data[c / 16 * nb + p];
            alignas(64) uint32_t q[8][16];
            alignas(32) uint16_t scale[16];
            for (int j = 0; j < 16; ++j) {
                const auto * block = raw + ((c + j) * nb + p) * 34;
                std::memcpy(&scale[j], block, 2);
                for (int u = 0; u < 8; ++u) {
                    std::memcpy(&q[u][j], block + 2 + 4 * u, 4);
                }
            }
            tile.scale = _mm256_load_si256(reinterpret_cast<const __m256i *>(scale));
            // VPDPBUSD is unsigned by signed. Store -sum(w) in 16 bits and
            // shift by seven when restoring the signed activation origin.
            auto sum   = _mm512_setzero_si512();
            for (int u = 0; u < 8; ++u) {
                tile.w[u] = _mm512_load_si512(q[u]);
                sum       = _mm512_dpbusd_epi32(sum, _mm512_set1_epi8(1), tile.w[u]);
            }
            tile.adjust = _mm512_cvtepi32_epi16(_mm512_sub_epi32(_mm512_setzero_si512(), sum));
        }
    }
}

void pack(Matrix & dst, const ggml_tensor * src, int k, int n, int threads) {
    const auto * raw = static_cast<const uint8_t *>(read_tensor(src, GGML_TYPE_Q8_0, size_t(k) * n));
    check(src->ne[0] == k && src->ne[1] == n && k % 32 == 0 && n % 16 == 0, "Invalid Q8_0 decoder shape");
    pack_data(dst, raw, k, n, threads);
}

inline void quantize(Row & r, const float * x) {
    auto  lo     = _mm512_loadu_ps(x);
    auto  hi     = _mm512_loadu_ps(x + 16);
    float m      = _mm512_reduce_max_ps(_mm512_max_ps(_mm512_abs_ps(lo), _mm512_abs_ps(hi)));
    float s      = m / 127.f;
    float inv    = m > 0 ? 1.f / s : 0.f;
    r.scale      = _cvtsh_ss(_cvtss_sh(s, 0));
    const auto a = _mm512_cvtsepi32_epi8(_mm512_cvtps_epi32(_mm512_mul_ps(lo, _mm512_set1_ps(inv))));
    const auto b = _mm512_cvtsepi32_epi8(_mm512_cvtps_epi32(_mm512_mul_ps(hi, _mm512_set1_ps(inv))));
    auto       q = _mm256_xor_si256(_mm256_set_m128i(b, a), _mm256_set1_epi8(-128));
    _mm256_storeu_si256(reinterpret_cast<__m256i *>(r.v), q);
}

template <int R> void product(const Matrix & m, const Row * input, float * y, int rows, bool add) {
    const int nb   = m.k / 32;
    const int cols = m.n;
#pragma omp for schedule(static)
    for (int c = 0; c < cols; c += 16) {
        const auto * w = m.data.get() + c / 16 * nb;
        for (int base = 0; base < rows; base += R) {
            const Row * a      = input + base * nb;
            __m512      acc[R] = {};
            for (int k = 0; k < nb; ++k) {
                __m512i    dot[R];
                const auto adjust = _mm512_slli_epi32(_mm512_cvtepi16_epi32(w[k].adjust), 7);
                const auto d      = _mm512_cvtph_ps(w[k].scale);
#pragma GCC unroll 12
                for (int r = 0; r < R; ++r) {
                    dot[r] = adjust;
                }
#pragma GCC unroll 12
                for (int j = 0; j < 8; ++j) {
                    const auto v = w[k].w[j];
#pragma GCC unroll 12
                    for (int r = 0; r < R; ++r) {
                        dot[r] = _mm512_dpbusd_epi32(dot[r], _mm512_set1_epi32(int(a[r * nb + k].v[j])), v);
                    }
                }
#pragma GCC unroll 12
                for (int r = 0; r < R; ++r) {
                    const auto scale = _mm512_mul_ps(d, _mm512_set1_ps(a[r * nb + k].scale));
                    acc[r]           = _mm512_fmadd_ps(scale, _mm512_cvtepi32_ps(dot[r]), acc[r]);
                }
            }
            for (int r = 0; r < R && base + r < rows; ++r) {
                float * out = y + (base + r) * cols + c;
                if (add) {
                    acc[r] = _mm512_add_ps(acc[r], _mm512_loadu_ps(out));
                }
                _mm512_storeu_ps(out, acc[r]);
            }
        }
    }
}

void dense(const Matrix & m, Row * a, const float * x, float * y, int count, bool residual = false) {
    const int nb      = m.k / 32;
    // Round up the row count only in private scratch, never in the KV cache.
    const int width   = count > 12 ? 8 : count;
    const int rounded = (count + width - 1) / width * width;
#pragma omp for schedule(static)
    for (int p = 0; p < rounded * nb; ++p) {
        if (p < count * nb) {
            quantize(a[p], x + p * 32);
        } else {
            a[p] = {};
        }
    }
    switch (width) {
        case 1:
            return product<1>(m, a, y, count, residual);
        case 2:
            return product<2>(m, a, y, count, residual);
        case 3:
            return product<3>(m, a, y, count, residual);
        case 4:
            return product<4>(m, a, y, count, residual);
        case 5:
            return product<5>(m, a, y, count, residual);
        case 6:
            return product<6>(m, a, y, count, residual);
        case 7:
            return product<7>(m, a, y, count, residual);
        case 9:
            return product<9>(m, a, y, count, residual);
        case 10:
            return product<10>(m, a, y, count, residual);
        case 11:
            return product<11>(m, a, y, count, residual);
        case 12:
            return product<12>(m, a, y, count, residual);
        default:
            return product<8>(m, a, y, count, residual);
    }
}

template <int K> inline void rms(const float * x, const float * weight, float * y) {
    __m512 sum = _mm512_setzero_ps();
    for (int k = 0; k < K; k += 16) {
        auto a = _mm512_loadu_ps(x + k);
        sum    = _mm512_fmadd_ps(a, a, sum);
    }
    auto d = _mm512_set1_ps(1.f / std::sqrt(_mm512_reduce_add_ps(sum) / K + epsilon));
    for (int k = 0; k < K; k += 16) {
        auto z = _mm512_mul_ps(d, _mm512_loadu_ps(x + k));
        _mm512_storeu_ps(y + k, _mm512_mul_ps(z, _mm512_loadu_ps(weight + k)));
    }
}

void normalize(const float * x, const float * gain, float * out, int count) {
#pragma omp for schedule(static)
    for (int r = 0; r < count; ++r) {
        rms<D>(x + r * D, gain, out + r * D);
    }
}

inline void rotate(float * x, const float * c, const float * s) {
    for (int j = 0; j < Dh / 2; j += 16) {
        auto x0 = _mm512_loadu_ps(x + j), x1 = _mm512_loadu_ps(x + j + Dh / 2);
        auto cosine = _mm512_loadu_ps(c + j), sine = _mm512_loadu_ps(s + j);
        _mm512_storeu_ps(x + j, _mm512_fmsub_ps(x0, cosine, _mm512_mul_ps(x1, sine)));
        _mm512_storeu_ps(x + j + Dh / 2, _mm512_fmadd_ps(x1, cosine, _mm512_mul_ps(x0, sine)));
    }
}

struct Block {
    Matrix       qkv, self_out, cross_q, cross_k, cross_v, cross_out, gate_up, down;
    const float *norm_self, *norm_q, *norm_k, *norm_cross, *norm_cq, *norm_ck, *norm_ff;
};

struct Cache {
    std::unique_ptr<float[]> self, cross;
    int                      len = 0, cap = 0;

    void init(int t, int max_tokens) {
        len = t;
        cap = max_tokens;
        self.reset(new float[2 * L * G * cap * Dh]);
        cross.reset(new float[2 * L * H * len * Dh]);
    }

    float * address(bool audio, int layer, int h) const {
        return audio ? cross.get() + 2 * (layer * H + h) * len * Dh : self.get() + 2 * (layer * G + h) * cap * Dh;
    }
};

// One head at a time. Both K and V are sequential rows of 128 floats.
inline void attend(const float * q, const float * key, const float * val, int n, float * out) {
    alignas(64) float scores[cap_limit];
    __m512            query[8];
    for (int j = 0; j < 8; ++j) {
        query[j] = _mm512_loadu_ps(q + 16 * j);
    }
    float peak = -std::numeric_limits<float>::infinity();
    for (int i = 0; i < n; ++i) {
        __m512 a[4];
#pragma GCC unroll 4
        for (int j = 0; j < 4; ++j) {
            a[j] = _mm512_mul_ps(query[j], _mm512_loadu_ps(key + i * Dh + 16 * j));
            a[j] = _mm512_fmadd_ps(query[j + 4], _mm512_loadu_ps(key + i * Dh + 16 * (j + 4)), a[j]);
        }
        auto sum  = _mm512_add_ps(_mm512_add_ps(a[0], a[1]), _mm512_add_ps(a[2], a[3]));
        scores[i] = _mm512_reduce_add_ps(sum) * 0.08838834764831845f;
        peak      = std::max(peak, scores[i]);
    }
    float z = 0.f;
    for (int i = 0; i < n; ++i) {
        scores[i] = std::exp(scores[i] - peak);
        z += scores[i];
    }
    __m512 sum[8] = {};
    float  inv    = 1.f / z;
    for (int i = 0; i < n; ++i) {
        auto p = _mm512_set1_ps(scores[i] * inv);
#pragma GCC unroll 8
        for (int j = 0; j < 8; ++j) {
            sum[j] = _mm512_fmadd_ps(p, _mm512_loadu_ps(val + i * Dh + 16 * j), sum[j]);
        }
    }
    for (int j = 0; j < 8; ++j) {
        _mm512_storeu_ps(out + 16 * j, sum[j]);
    }
}

struct Work {
    std::unique_ptr<float[]> x, norm, heads, output, wide, logits;
    std::unique_ptr<Row[]>   row;

    explicit Work(int size, int max_frames) {
        x.reset(new float[size * D]);
        norm.reset(new float[size * D]);
        heads.reset(new float[size * 2 * D]);
        output.reset(new float[size * D]);
        wide.reset(new float[std::max(size * 2 * F, max_frames * D)]);
        logits.reset(new float[size * V]);
        row.reset(new Row[std::max((size + 7) * F, (max_frames + 7) * D) / 32]);
    }
};
}  // namespace

struct Zen {
    std::array<Block, L> blocks;
    Matrix               head;
    const float *        norm;
    const uint8_t *      embedding;
    int                  threads, eos;
    std::vector<float>   cosine, sine;
};

std::shared_ptr<Zen> make_zen(const CohereV2Model & model, int threads) {
    const auto & h = model.hparams;
    const auto & w = model.weights;
    check(h.dec_n_layers == L && h.dec_d_model == D && h.dec_n_heads == H && h.dec_n_kv_heads == G &&
              h.dec_head_dim == Dh && h.dec_d_ff == F && h.vocab_size == V && h.dec_rms_eps == epsilon &&
              w.dec_blocks.size() == L && model.plan.primary_kind == transcribe::BackendKind::Cpu && threads > 0 &&
              threads <= 8,
          "Zen decoder expects Cohere Transcribe 2 Q8_0 on up to eight physical cores");
    auto z           = std::make_shared<Zen>();
    z->eos           = h.eos_id;
    z->threads       = threads;
    const auto begin = omp_get_wtime();
    rope_tables(h.dec_rope_theta, Dh, 0, cap_limit, z->cosine, z->sine);
    for (int i = 0; i < L; ++i) {
        auto &       b = z->blocks[i];
        const auto & a = w.dec_blocks[i];
        pack(b.qkv, a.self_qkv_w, D, 2 * D, threads);
        pack(b.self_out, a.self_o_w, D, D, threads);
        pack(b.cross_q, a.cross_q_w, D, D, threads);
        pack(b.cross_k, a.cross_k_w, D, D, threads);
        pack(b.cross_v, a.cross_v_w, D, D, threads);
        pack(b.cross_out, a.cross_o_w, D, D, threads);
        pack(b.gate_up, a.ff_gu_w, D, 2 * F, threads);
        pack(b.down, a.ff_down_w, F, D, threads);
        b.norm_self  = vec(a.norm_self_w, D);
        b.norm_cross = vec(a.norm_cross_w, D);
        b.norm_ff    = vec(a.norm_ff_w, D);
        b.norm_q     = vec(a.self_q_norm, Dh);
        b.norm_k     = vec(a.self_k_norm, Dh);
        b.norm_cq    = vec(a.cross_q_norm, Dh);
        b.norm_ck    = vec(a.cross_k_norm, Dh);
    }
    pack(z->head, w.dec_embed, D, V, threads);
    z->embedding = static_cast<const uint8_t *>(read_tensor(w.dec_embed, GGML_TYPE_Q8_0, D * V));
    z->norm      = vec(w.dec_final_norm, D);
    std::fprintf(stderr, "LGR ASR Zen decoder ready, packed in %.6f s\n", omp_get_wtime() - begin);
    return z;
}

namespace {
inline void embed(const Zen & z, int token, float * dst) {
    auto * row = z.embedding + token * (D / 32) * 34;
    for (int k = 0; k < D; k += 32) {
        uint16_t scale;
        std::memcpy(&scale, row, 2);
        auto d = _mm512_set1_ps(_cvtsh_ss(scale));
        for (int p = 0; p < 32; p += 16) {
            auto q = _mm_loadu_si128(reinterpret_cast<const __m128i *>(row + 2 + p));
            _mm512_storeu_ps(dst + k + p, _mm512_mul_ps(d, _mm512_cvtepi32_ps(_mm512_cvtepi8_epi32(q))));
        }
        row += 34;
    }
}

void cross_keys(const Zen & z, Work & u, const std::vector<AudioMemory> & batch, std::vector<Cache> & cache) {
#pragma omp parallel num_threads(z.threads)
    {
        for (int b = 0; b < int(batch.size()); ++b) {
            const auto & item = batch[b];
            const int    n    = item.frames;
            for (int i = 0; i < L; ++i) {
                const auto & block = z.blocks[i];
                for (int v = 0; v <= 1; ++v) {
                    dense(v ? block.cross_v : block.cross_k, u.row.get(), item.features, u.wide.get(), n);
#pragma omp for schedule(static)
                    for (int t = 0; t < n * H; ++t) {
                        auto *        target = cache[b].address(true, i, t % H) + (v * n + t / H) * Dh;
                        const float * x      = u.wide.get() + t * Dh;
                        if (v) {
                            std::memcpy(target, x, Dh * sizeof(float));
                        } else {
                            rms<Dh>(x, block.norm_ck, target);
                        }
                    }
                }
            }
        }
    }
}

void layer(const Zen &                z,
           int                        i,
           Work &                     u,
           const std::vector<Cache> & cache,
           const std::vector<int> &   active,
           int                        n,
           int                        pos) {
    const auto & b     = z.blocks[i];
    int          count = int(active.size()) * n;
    auto * x = u.x.get(), *norm = u.norm.get(), *heads = u.heads.get(), *out = u.output.get(), *wide = u.wide.get();
    auto * a = u.row.get();
    normalize(x, b.norm_self, norm, count);
    dense(b.qkv, a, norm, heads, count);
#pragma omp for schedule(static)
    for (int j = 0; j < count * G; ++j) {
        int          row = j / G, h = j % G, t = pos + row % n;
        const auto & m   = cache[active[row / n]];
        const auto * c   = z.cosine.data() + t * Dh;
        const auto * s   = z.sine.data() + t * Dh;
        const auto * key = heads + row * 2 * D + D + h * Dh;
        auto *       dst = m.address(false, i, h) + t * Dh;
        rms<Dh>(key, b.norm_k, dst);
        rotate(dst, c, s);
        std::memcpy(dst + m.cap * Dh, key + G * Dh, Dh * sizeof(float));
    }
#pragma omp for schedule(static)
    for (int j = 0; j < count * H; ++j) {
        int          row = j / H, h = j % H, t = pos + row % n;
        const auto & m = cache[active[row / n]];
        auto *       q = heads + row * 2 * D + h * Dh;
        rms<Dh>(q, b.norm_q, q);
        rotate(q, z.cosine.data() + t * Dh, z.sine.data() + t * Dh);
        const auto * key = m.address(false, i, h / (H / G));
        attend(q, key, key + m.cap * Dh, t + 1, out + j * Dh);
    }
    dense(b.self_out, a, out, x, count, true);
    normalize(x, b.norm_cross, norm, count);
    dense(b.cross_q, a, norm, heads, count);
#pragma omp for schedule(static)
    for (int j = 0; j < count * H; ++j) {
        int          row = j / H, h = j % H;
        const auto & m = cache[active[row / n]];
        auto *       q = heads + j * Dh;
        rms<Dh>(q, b.norm_cq, q);
        const auto * key = m.address(true, i, h);
        attend(q, key, key + m.len * Dh, m.len, out + j * Dh);
    }
    dense(b.cross_out, a, out, x, count, true);
    normalize(x, b.norm_ff, norm, count);
    dense(b.gate_up, a, norm, wide, count);
    // Reuse two scratch rows per stream only after both attention stages.
#pragma omp for schedule(static)
    for (int j = 0; j < count * F; ++j) {
        const auto * p = wide + (j / F) * 2 * F + j % F;
        u.logits[j]    = p[0] / (1.f + std::exp(-p[0])) * p[F];
    }
    dense(b.down, a, u.logits.get(), x, count, true);
}
}  // namespace

// Preserve the reference tie break (first equal score). Reject a single
// non-finite logit, even if the remaining vocabulary has a valid maximum.
static int argmax(const float * row) {
    __m512    best = _mm512_set1_ps(-std::numeric_limits<float>::infinity());
    __mmask16 bad  = 0;
    for (int k = 0; k < V; k += 16) {
        auto x = _mm512_loadu_ps(row + k);
        bad |= _mm512_cmp_ps_mask(_mm512_abs_ps(x), _mm512_set1_ps(std::numeric_limits<float>::max()), _CMP_NLE_UQ);
        best = _mm512_max_ps(best, x);
    }
    if (bad) {
        return -1;
    }
    auto peak = _mm512_set1_ps(_mm512_reduce_max_ps(best));
    for (int k = 0; k < V; k += 16) {
        unsigned mask = _mm512_cmp_ps_mask(_mm512_loadu_ps(row + k), peak, _CMP_EQ_OQ);
        if (mask) {
            return k + __builtin_ctz(mask);
        }
    }
    return -1;
}

bool generate(CohereV2Session & s, const std::vector<int32_t> & prompt, int cap, std::vector<AudioMemory> & batch) {
    auto &    z    = *s.zen;
    const int size = int(batch.size()), prefix = int(prompt.size());
    check(size >= 1 && size <= 16 && cap <= cap_limit && prefix >= 1 && prefix <= 32 && prefix < cap,
          "Unsupported Cohere 2 greedy batch, prompt length or token cap");
    for (int k : prompt) {
        check(k >= 0 && k < V, "Invalid Cohere prompt token");
    }
    const auto         start = omp_get_wtime();
    std::vector<Cache> cache(size);
    int                longest = 0;
    for (int i = 0; i < size; ++i) {
        int n = batch[i].frames;
        check(n > 0 && n <= cap_limit && batch[i].features && batch[i].tokens, "Invalid frame count or decoder input");
        cache[i].init(n, cap);
        longest = std::max(longest, n);
    }
    Work u(size * prefix, longest);
    cross_keys(z, u, batch, cache);
    auto             t1  = omp_get_wtime();
    int              pos = 0, steps = 0, total = 0;
    std::vector<int> active(size), next, item(size);
    std::iota(active.begin(), active.end(), 0);
    std::vector<int> tokens(prompt.begin(), prompt.end());
    double           first = 0;
    while (!active.empty()) {
        if (s.poll_abort()) {
            return false;
        }
        int n       = pos ? 1 : prefix;
        int streams = int(active.size());
        int rows    = streams * n;
#pragma omp parallel num_threads(z.threads)
        {
#pragma omp for schedule(static)
            for (int j = 0; j < rows; ++j) {
                const int token = pos ? tokens[j] : tokens[j % n];
                embed(z, token, u.x.get() + j * D);
            }
            for (int i = 0; i < L; ++i) {
                layer(z, i, u, cache, active, n, pos);
            }
#pragma omp for schedule(static)
            for (int j = 0; j < streams; ++j) {
                const float * x = u.x.get() + ((j + 1) * n - 1) * D;
                rms<D>(x, z.norm, u.norm.get() + j * D);
            }
            dense(z.head, u.row.get(), u.norm.get(), u.logits.get(), streams);
#pragma omp for schedule(static)
            for (int j = 0; j < streams; ++j) {
                const auto * row = u.logits.get() + j * V;
                item[j]          = argmax(row);
            }
        }
        ++steps;
        total += rows;
        if (!pos) {
            first = omp_get_wtime() - t1;
        }
        pos += n;
        next.clear();
        tokens.clear();
        for (int j = 0; j < streams; ++j) {
            int b  = active[j];
            int id = item[j];
            check(id >= 0 && id < V, "Non-finite decoder logits");
            if (id == z.eos) {
                batch[b].ended = true;
                continue;
            }
            batch[b].tokens->push_back(id);
            if (pos + 1 < cap) {
                next.push_back(b);
                tokens.push_back(id);
            }
        }
        active.swap(next);
    }
    if (std::getenv("LGR_ASR_PROFILE") != nullptr) {
        std::fprintf(stderr, "ZEN %d %d %d %d cross=%.5f prefill=%.5f steps=%.5f\n", size, prefix, steps, total,
                     t1 - start, first, omp_get_wtime() - t1 - first);
    }
    return true;
}
}  // namespace transcribe::cohere_v2

#ifdef LGR_ASR_ZEN_SELFTEST
#include "zen_check.inc"
#endif
