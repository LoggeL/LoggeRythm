// Scalar references for the Q8_0 row layout, VNNI products, rotary RMS
// normalization, attention, and the greedy decoder's tie break.
// This build-only test deliberately exercises private implementation details.

#include <cstdlib>
#include <random>

namespace transcribe::cohere_v2 {
namespace {
std::mt19937 rng{ 0x780 };

float sample() {
    return static_cast<int>(rng() % 65535 - 32767) / 8192.f;
}

void close(float x, float expected, float tol, const char * why) {
    if (!std::isfinite(x) || !std::isfinite(expected) || std::abs(x - expected) > tol) {
        std::fprintf(stderr, "%s: %.9g != %.9g\n", why, x, expected);
        std::exit(1);
    }
}

void projection(int m, int k, int n, int threads) {
    int                  blocks = k / 32;
    std::vector<uint8_t> bytes(1 + 34 * blocks * n);
    auto *               w = bytes.data() + 1;  // Include unaligned GGUF rows and all signed bytes.
    for (int p = 0; p < blocks * n; ++p) {
        uint16_t scale = _cvtss_sh((1 + p % 11) / 512.f, 0);
        std::memcpy(w + 34 * p, &scale, 2);
        for (int j = 0; j < 32; ++j) {
            w[34 * p + 2 + j] = uint8_t((p * 83 + j * 17) % 256);
        }
    }
    Matrix a;
    pack_data(a, w, k, n, threads);
    std::vector<float> x(m * k), y(m * n + 16, 0.3125f);
    for (int j = 0; j < m * k; ++j) {
        x[j] = j < 32 ? 0.f : sample();
    }
    std::vector<Row> q((m + 7) * blocks);
    for (bool residual : { false, true }) {
        std::fill(y.begin(), y.end(), .3125f);
#pragma omp parallel num_threads(threads)
        {
            dense(a, q.data(), x.data(), y.data(), m, residual);
        }
        for (int r = 0; r < m; ++r) {
            for (int c = 0; c < n; ++c) {
                float sum = 0;
                for (int p = 0; p < blocks; ++p) {
                    float         peak = 0;
                    const float * row  = x.data() + r * k + 32 * p;
                    for (int j = 0; j < 32; ++j) {
                        peak = std::max(peak, std::abs(row[j]));
                    }
                    float     d   = peak / 127.f;
                    float     inv = peak > 0 ? 1.f / d : 0.f;
                    int       dot = 0;
                    const int idx = c * blocks + p;
                    for (int j = 0; j < 32; ++j) {
                        dot += int(std::nearbyint(row[j] * inv)) * int(int8_t(w[idx * 34 + 2 + j]));
                    }
                    float scale = _cvtsh_ss(_cvtss_sh(d, 0)) * float(1 + idx % 11) / 512.f;
                    sum         = std::fma(scale, float(dot), sum);
                }
                close(y[r * n + c], sum + (residual ? .3125f : 0.f), 0, "VNNI Q8_0 projection");
            }
        }
        for (int j = m * n; j < int(y.size()); ++j) {
            close(y[j], .3125f, 0, "partial batch overwrite");
        }
    }
}

void attention(int count) {
    std::vector<float> q(Dh), k(Dh * count), v(k.size()), out(Dh), gain(Dh), norm(Dh), c(Dh / 2), s(Dh / 2);
    for (auto * data : { &q, &gain, &k, &v }) {
        std::generate(data->begin(), data->end(), sample);
    }
    double sum = std::inner_product(q.begin(), q.end(), q.begin(), 0.);
    float  inv = 1.f / std::sqrt(sum / Dh + epsilon);
    rms<Dh>(q.data(), gain.data(), norm.data());
    for (int j = 0; j < Dh; ++j) {
        close(norm[j], gain[j] * q[j] * inv, 3e-6f, "query normalization");
    }
    for (int j = 0; j < Dh / 2; ++j) {
        float angle = sample();
        c[j]        = std::cos(angle);
        s[j]        = std::sin(angle);
    }
    rotate(norm.data(), c.data(), s.data());
    for (int j = 0; j < Dh / 2; ++j) {
        float x0 = gain[j] * q[j] * inv, x1 = gain[j + Dh / 2] * q[j + Dh / 2] * inv;
        close(norm[j], x0 * c[j] - x1 * s[j], 4e-6f, "RoPE first component");
        close(norm[j + Dh / 2], x1 * c[j] + x0 * s[j], 4e-6f, "RoPE second component");
    }
    attend(norm.data(), k.data(), v.data(), count, out.data());
    std::vector<double> p(count);
    for (int i = 0; i < count; ++i) {
        p[i] = std::exp(std::inner_product(norm.begin(), norm.end(), k.begin() + i * Dh, 0.) / std::sqrt(double(Dh)));
    }
    const double denom = std::accumulate(p.begin(), p.end(), 0.);
    for (int j = 0; j < Dh; ++j) {
        double y = 0;
        for (int i = 0; i < count; ++i) {
            y += p[i] * v[i * Dh + j];
        }
        close(out[j], float(y / denom), 1.2e-5f, "KV attention");
    }
}

void checks() {
    for (int threads : { 1, 3, 8 }) {
        for (int m : { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16, 19, 71, 72, 353 }) {
            projection(m, m == 353 ? 64 : (m % 3 == 0 ? 3072 : 1024), 48, threads);
        }
    }
    for (int n : { 1, 2, 17, 257, 448, 512 }) {
        attention(n);
    }
    std::vector<float> v(V, -1.f);
    check(argmax(v.data()) == 0, "First word on tie");
    v[V - 1] = 1.f;
    check(argmax(v.data()) == V - 1, "Last vocabulary item");
    v[V / 3] = 1.f;
    check(argmax(v.data()) == V / 3, "Stable word selection");
    for (float x : { NAN, INFINITY, -INFINITY }) {
        v[8] = x;
        check(argmax(v.data()) < 0, "Non-finite logit was accepted");
    }
    std::puts("Zen greedy decoder scalar checks passed");
}
}  // namespace
}  // namespace transcribe::cohere_v2

int main() {
    transcribe::cohere_v2::checks();
}
