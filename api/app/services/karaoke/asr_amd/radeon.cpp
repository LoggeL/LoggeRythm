// Cohere Transcribe 2 encoder for the integrated Radeon. Only the 48
// Conformer blocks run here. The GGML session owns all other operations.
#include "radeon.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <fstream>
#include <future>
#include <immintrin.h>
#include <map>
#include <mutex>
#include <thread>
#include "device.hpp"

extern "C" __attribute__((visibility("default"))) int lgr_asr_version() {
    return 1;
}

namespace transcribe::cohere_v2 {
using loggerythm::rdna3::Device;
using loggerythm::rdna3::require;

namespace {
constexpr int    layers = 48, hidden = 1280, inner = 3840, head = 160, frames = 448;
constexpr size_t matrix_elements = (6 * inner + 7 * hidden) * hidden;

struct Layer {
    int      w, b;
    uint32_t n1, n2, n3, n4, g1, d1, g2, d2, qkv, ao, c1, c2, bg1, bd1, bg2, bd2, bq, ba, bc1, bc2, bc;
};

const void * data_host(const ggml_tensor * t, ggml_type kind, size_t count) {
    require(t && t->buffer && t->data && t->type == kind && ggml_is_contiguous(t) &&
                ggml_backend_buffer_is_host(t->buffer) && size_t(ggml_nelements(t)) == count,
            "Unexpected tensor in Cohere 2 GGUF");
    return t->data;
}

// A Q8_0 row is a sequence of scale + 32 signed bytes. Expand once to
// 16x16 half tiles. The output projection unpermutes attention even/odd lanes.
void pack_tiles(const ggml_tensor * src, uint16_t * out, int k, int n, bool reorder) {
    const auto * raw = static_cast<const uint8_t *>(data_host(src, GGML_TYPE_Q8_0, size_t(k) * n));
    require(src->ne[0] == k && src->ne[1] == n, "Mismatched projection dimensions");
    const auto order = _mm512_setr_epi32(0, 2, 4, 6, 8, 10, 12, 14, 1, 3, 5, 7, 9, 11, 13, 15);
    for (int col = 0; col < n; col += 16) {
        for (int p = 0; p < k; p += 32) {
            for (int j = 0; j < 16; ++j) {
                const auto * block = raw + ((col + j) * k + p) / 32 * 34;
                uint16_t     h;
                std::memcpy(&h, block, 2);
                const auto scale = _mm512_set1_ps(_cvtsh_ss(h));
                for (int u = 0; u < 2; ++u) {
                    const auto q = _mm_loadu_si128(reinterpret_cast<const __m128i *>(block + 2 + 16 * u));
                    auto       f = _mm512_mul_ps(_mm512_cvtepi32_ps(_mm512_cvtepi8_epi32(q)), scale);
                    if (reorder) {
                        f = _mm512_permutexvar_ps(order, f);
                    }
                    auto * dst = out + col * k + (p + 16 * u) * 16 + j * 16;
                    _mm256_storeu_si256(reinterpret_cast<__m256i *>(dst), _mm512_cvtps_ph(f, 0));
                }
            }
        }
    }
}

void fill_layer(Device & dev, Layer & a, const EncBlock & b) {
    uint32_t wi = 0, bi = 0;
    auto *   weights = static_cast<uint16_t *>(dev.mem.at(a.w).addr);
    auto *   params  = static_cast<float *>(dev.mem.at(a.b).addr);
    auto     pack    = [&](ggml_tensor * s, int k, int n, bool even = false) {
        const auto start = wi;
        wi += k * n;
        require(wi <= matrix_elements && !(start % 8), "Radeon tile overflow");
        pack_tiles(s, weights + start, k, n, even);
        return start / 8;
    };
    auto put = [&](ggml_tensor * s, int n) {
        const auto start = bi;
        bi += n;
        require(bi * sizeof(float) <= dev.mem.at(a.b).bytes, "Radeon vector overflow");
        std::memcpy(params + start, data_host(s, GGML_TYPE_F32, n), n * sizeof(float));
        return start;
    };
    a.n1 = put(b.norm_ff1_w, hidden);
    a.n2 = put(b.norm_attn_w, hidden);
    a.n3 = put(b.norm_conv_w, hidden);
    a.n4 = put(b.norm_ff2_w, hidden);
    a.g1 = pack(b.ff1_gate_w, hidden, inner);
    pack(b.ff1_up_w, hidden, inner);
    a.d1  = pack(b.ff1_down_w, inner, hidden);
    a.bg1 = put(b.ff1_gate_b, inner);
    put(b.ff1_up_b, inner);
    a.bd1 = put(b.ff1_down_b, hidden);
    a.g2  = pack(b.ff2_gate_w, hidden, inner);
    pack(b.ff2_up_w, hidden, inner);
    a.d2  = pack(b.ff2_down_w, inner, hidden);
    a.bg2 = put(b.ff2_gate_b, inner);
    put(b.ff2_up_b, inner);
    a.bd2 = put(b.ff2_down_b, hidden);
    a.qkv = pack(b.attn_q_w, hidden, hidden);
    pack(b.attn_k_w, hidden, hidden);
    pack(b.attn_v_w, hidden, hidden);
    a.ao = pack(b.attn_out_w, hidden, hidden, true);
    a.bq = put(b.attn_q_norm, head);
    put(b.attn_k_norm, head);
    a.ba              = put(b.attn_out_b, hidden);
    a.c1              = pack(b.conv_pw1_w, hidden, 2 * hidden);
    a.c2              = pack(b.conv_pw2_w, hidden, hidden);
    a.bc1             = put(b.conv_pw1_b, 2 * hidden);
    a.bc2             = put(b.conv_pw2_b, hidden);
    a.bc              = bi;
    const auto * taps = static_cast<const float *>(data_host(b.conv_dw_w, GGML_TYPE_F32, hidden * 9));
    require((bi + 9 * hidden) * sizeof(float) <= dev.mem.at(a.b).bytes, "Radeon convolution overflow");
    for (int t = 0; t < 9; ++t) {
        for (int c = 0; c < hidden; ++c) {
            params[bi++] = taps[c * 9 + t];
        }
    }
    put(b.conv_dw_b, hidden);
    put(b.conv_bn_alpha, hidden);
    put(b.conv_bn_beta, hidden);
    require(wi == matrix_elements, "Incomplete ASR encoder weights");
}

int shader(Device & d, const std::string & base, const std::string & name) {
    std::ifstream in(base + "/" + name + ".spv", std::ios::binary | std::ios::ate);
    if (!in) {
        throw std::runtime_error("Missing ASR shader " + name);
    }
    auto bytes = in.tellg();
    require(bytes > 0 && bytes <= 1024 * 1024 && bytes % 4 == 0, "Invalid shader length");
    std::vector<uint32_t> code(size_t(bytes) / 4);
    in.seekg(0);
    if (!in.read(reinterpret_cast<char *>(code.data()), bytes)) {
        throw std::runtime_error("Cannot load " + name);
    }
    return d.kernel(code.data(), size_t(bytes));
}

void check_layout(Device & d, const std::string & path) {
    auto   src = d.buffer(512, 1), weight = d.buffer(512, 1), output = d.buffer(256, 1);
    auto * status = static_cast<uint32_t *>(d.mem[output].addr);
    std::fill_n(status, 64, 0xffffffff);
    for (int i = 0; i < 256; ++i) {
        static_cast<uint16_t *>(d.mem[src].addr)[i]    = _cvtss_sh(float(i), 0);
        static_cast<uint16_t *>(d.mem[weight].addr)[i] = _cvtss_sh(float(i % 17 == 0), 0);
    }
    const int      kernel   = shader(d, path, "layout");
    const int      args[]   = { src, weight, output };
    const uint32_t push[16] = {};
    d.begin(false);
    d.dispatch(kernel, args, 3, push, 1, 1, 1);
    d.end();
    d.run(nullptr, 0);
    for (int j = 0; j < 64; ++j) {
        require(!status[j], "Radeon Wave32 lane layout mismatch");
    }
    // Fence completed. Drop the probe program before allocating larger buffers.
    d.executable = false;
}
}  // namespace

struct Radeon {
    Device                     dev{ 960 };
    std::map<std::string, int> kernels;
    std::array<Layer, layers>  blocks{};
    int                        stream, ctc[2], boundary[2], final_out[2], q, k, v, norm, ff, full, trig;
    std::vector<std::string>   ops;
    bool                       profile = false;
    std::future<void>          pending;
};

std::shared_ptr<Radeon> make_radeon(const CohereV2Model & model, const char * path, int threads) {
    auto         t0 = std::chrono::steady_clock::now();
    const auto & h  = model.hparams;
    require(model.plan.primary_kind == transcribe::BackendKind::Cpu && model.quantized_weights &&
                h.enc_n_layers == layers && h.enc_d_model == hidden && h.enc_n_heads == 8 && h.enc_head_dim == head &&
                h.enc_d_ff == inner && h.enc_mlp_bias && h.enc_ffn_scale == 0.5f && h.enc_rms_eps == 2.44140625e-10f &&
                h.enc_attn_out_bias && h.enc_conv_kernel == 9 && h.enc_conv_bias && h.ctc_layer == 8 &&
                h.wbh_layer == 24 && h.sub_factor == 8 && model.weights.blocks.size() == layers,
            "Radeon requires Cohere Transcribe 2 Q8_0 and CPU decode");
    auto   r = std::make_shared<Radeon>();
    auto & g = r->dev;
    g.init();
    check_layout(g, path);
    r->profile = std::getenv("LGR_ASR_PROFILE") != nullptr;
    for (auto name : { "NORM", "FF", "DOWN", "QKV", "heads", "attention", "OUT", "GLU", "CONV", "tap" }) {
        r->kernels[name] = shader(g, path, name);
    }
    constexpr size_t volume = frames * hidden;
    r->stream               = g.buffer(4 * volume, 0);
    for (int i = 0; i < 2; ++i) {
        r->ctc[i]       = g.buffer(4 * volume, 1);
        r->boundary[i]  = g.buffer(4 * volume, 1);
        r->final_out[i] = g.buffer(4 * volume, 1);
    }
    r->q    = g.buffer(2 * volume, 0);
    r->k    = g.buffer(2 * volume, 0);
    r->v    = g.buffer(2 * volume, 0);
    r->norm = g.buffer(2 * volume, 0);
    r->full = g.buffer(12 * volume, 0);
    r->ff   = g.buffer(6 * volume, 0);
    std::vector<float> cos_tab, sin_tab;
    rope_tables(h.enc_rope_theta, head, 0, frames, cos_tab, sin_tab);
    const auto bytes = cos_tab.size() * sizeof(float);
    require(cos_tab.size() == frames * head && cos_tab.size() == sin_tab.size(), "Invalid RoPE table");
    r->trig = g.buffer(2 * bytes, 0);
    std::memcpy(g.mem[r->trig].addr, cos_tab.data(), bytes);
    std::memcpy(static_cast<uint8_t *>(g.mem[r->trig].addr) + bytes, sin_tab.data(), bytes);
    // Each worker accesses only its own pair. The vector never grows
    // while allocations are in flight, even if a thread raises.
    int first = int(g.mem.size());
    g.mem.resize(first + 2 * layers);
    auto               t1 = std::chrono::steady_clock::now();
    std::atomic<int>   next{ 0 };
    std::mutex         mu;
    std::exception_ptr error;
    auto               work = [&]() {
        try {
            for (int i = next.fetch_add(1); i < layers; i = next.fetch_add(1)) {
                Layer & row = r->blocks[i];
                row.w       = first + 2 * i;
                row.b       = row.w + 1;
                g.allocate(g.mem[row.w], 2 * matrix_elements, 1);
                g.allocate(g.mem[row.b], 65536 * sizeof(float), 0);
                fill_layer(g, row, model.weights.blocks[i]);
            }
        } catch (...) {
            next.store(layers);
            std::lock_guard<std::mutex> guard(mu);
            error = std::current_exception();
        }
    };
    std::vector<std::thread> pool;
    try {
        for (int i = 1; i < std::min(threads, 8); ++i) {
            pool.emplace_back(work);
        }
        work();
    } catch (...) {
        for (auto & t : pool) {
            t.join();
        }
        throw;
    }
    for (auto & t : pool) {
        t.join();
    }
    if (error) {
        std::rethrow_exception(error);
    }
    auto t2 = std::chrono::steady_clock::now();
    std::fprintf(stderr, "LGR ASR RDNA3 encoder ready on %s, pipelines %.6f s, weights %.6f s\n", g.info.c_str(),
                 std::chrono::duration<double>(t1 - t0).count(), std::chrono::duration<double>(t2 - t1).count());
    return r;
}

void wait_radeon(Radeon & r) {
    if (r.pending.valid()) {
        r.pending.get();
    }
}

void run_radeon(Radeon & r, const EncoderGraph & eg, int slot) {
    wait_radeon(r);
    require(slot == 0 || slot == 1, "Invalid Radeon output slot");
    require(eg.T_full > 0 && eg.T_full <= frames && eg.T_valid > 0 && eg.T_valid <= eg.T_full,
            "Unsupported length for Radeon encoder");
    auto &     g     = r.dev;
    int        pad   = (eg.T_full + 31) & ~31;
    const auto count = sizeof(float) * eg.T_full * hidden;
    require(count == ggml_nbytes(eg.features) && ggml_is_contiguous(eg.features), "Unexpected encoder input");
    ggml_backend_tensor_get(eg.features, g.mem[r.stream].addr, 0, count);
    std::memset(static_cast<uint8_t *>(g.mem[r.stream].addr) + count, 0, sizeof(float) * pad * hidden - count);
    auto add = [&](const char * name, std::initializer_list<int> args, uint32_t ws, uint32_t bs, int nx, int ny = 1) {
        uint32_t push[16] = { uint32_t(pad), uint32_t(eg.T_valid), ws, bs };
        g.dispatch(r.kernels.at(name), args.begin(), unsigned(args.size()), push, nx, ny, 1);
        if (r.profile) {
            r.ops.emplace_back(name);
        }
    };
    r.ops.clear();
    g.begin(r.profile);
    for (int i = 0; i < layers; ++i) {
        auto & a      = r.blocks[i];
        auto   normal = [&](uint32_t b) {
            add("NORM", { r.stream, a.b, r.norm }, 0, b, pad);
        };
        auto projection = [&](const char * name, int src, int dst, uint32_t w, uint32_t b, int channels) {
            const bool down = std::strcmp(name, "DOWN") == 0;
            add(name, { src, a.w, a.b, dst }, w, b, down ? pad / 16 : pad / 32, down ? channels / 64 : channels / 128);
        };
        auto feed = [&](uint32_t n, uint32_t up, uint32_t gu, uint32_t down, uint32_t db) {
            normal(n);
            projection("FF", r.norm, r.ff, up, gu, 2 * inner);
            projection("DOWN", r.ff, r.stream, down, db, hidden);
        };
        feed(a.n1, a.g1, a.bg1, a.d1, a.bd1);
        normal(a.n2);
        projection("QKV", r.norm, r.full, a.qkv, 0, 3 * hidden);
        add("heads", { r.full, a.b, r.trig, r.q, r.k, r.v }, 0, a.bq, pad / 4, 8);
        add("attention", { r.q, r.k, r.v, r.norm }, 0, 0, pad / 32, 8);
        projection("OUT", r.norm, r.stream, a.ao, a.ba, hidden);
        normal(a.n3);
        projection("GLU", r.norm, r.full, a.c1, a.bc1, 2 * hidden);
        add("CONV", { r.full, a.b, r.norm }, 0, a.bc, pad * 320 / 128);
        projection("OUT", r.norm, r.stream, a.c2, a.bc2, hidden);
        feed(a.n4, a.g2, a.bg2, a.d2, a.bd2);
        if (i == 8 || i == 24 || i == layers - 1) {
            add("tap", { r.stream, i == 8 ? r.ctc[slot] : (i == 24 ? r.boundary[slot] : r.final_out[slot]) }, 0, 0,
                pad * 320 / 128);
        }
    }
    g.end();
    r.pending = std::async(std::launch::async, [&r, &g, pad]() {
        std::vector<double> times(r.ops.size());
        g.run(times.data(), unsigned(times.size()));
        if (r.profile) {
            std::map<std::string, double> elapsed;
            for (size_t i = 0; i < r.ops.size(); ++i) {
                elapsed[r.ops[i]] += times[i];
            }
            std::fprintf(stderr, "VULKAN %d", pad);
            for (auto & item : elapsed) {
                std::fprintf(stderr, " %s=%.5f", item.first.c_str(), 1000 * item.second);
            }
            std::fprintf(stderr, "\n");
        }
    });
}

void read_radeon(const Radeon & r, const EncoderGraph & eg, const std::vector<float> & mel, int slot) {
    require(slot == 0 || slot == 1, "Invalid Radeon read slot");
    auto set = [&](ggml_tensor * out, int src) {
        auto * data = static_cast<float *>(r.dev.mem[src].addr);
        require(ggml_nbytes(out) == sizeof(float) * eg.T_full * hidden, "Unexpected encoder output shape");
        for (int i = 0; i < eg.T_full * hidden; ++i) {
            require(std::isfinite(data[i]), "Non-finite Radeon output");
        }
        ggml_backend_tensor_set(out, data, 0, ggml_nbytes(out));
    };
    set(eg.end_in, r.final_out[slot]);
    if (eg.mel_again) {
        set(eg.ctc_in, r.ctc[slot]);
        set(eg.boundary_in, r.boundary[slot]);
        require(ggml_nbytes(eg.mel_again) == mel.size() * sizeof(float), "Unexpected mel length for word boundaries");
        ggml_backend_tensor_set(eg.mel_again, mel.data(), 0, mel.size() * sizeof(float));
    }
}
}  // namespace transcribe::cohere_v2
