// Compare the packed graph operations to scalar Q8 dot products, including
// unaligned input bytes, silent rows, a partial tile and uneven worker counts.
#include "cohere_vnni.h"
#include <cmath>
#include <cstdio>
#include <vector>

#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
static void check(int m, int n, int blocks) {
    constexpr int workers = 3;
    const int k = blocks * 32;
    std::vector<float> act(m * k), out(m * n, NAN);
    std::vector<unsigned char> weights(1 + blocks * n * lgr::BLOCK_BYTES);
    std::vector<lgr::Activations> packed(((m + lgr::R - 1) / lgr::R) * blocks);
    for (int i = k; i < m * k; ++i) {
        const float scale = (i / 32 % 2 == 0) ? 1.f : (i / 32 % 17 + 1) / 163.f;
        act[i] = float((i * 13 + 19) % 255 - 127) * scale;
    }
    for (int i = 0; i < blocks * n; ++i) {
        auto* b = weights.data() + 1 + i * lgr::BLOCK_BYTES;
        ggml_fp16_t d = ggml_fp32_to_fp16(float(1 + i % 4) / 32);
        std::memcpy(b, &d, 2);
        for (int j = 0; j < 32; ++j) b[j + 2] = (i * 73 + j * 31) % 256;
    }

    ggml_tensor a{}, w{}, q{}, dst{};
    a.ne[0] = w.ne[0] = k;
    a.ne[1] = dst.ne[1] = m;
    w.ne[1] = n;
    a.data = act.data();
    w.data = weights.data() + 1;
    q.src[0] = &a;
    q.data = packed.data();
    dst.src[0] = &w;
    dst.src[1] = &q;
    dst.data = out.data();
    for (int i = 0; i < workers; ++i) lgr::pack_input(&q, i, workers, nullptr);
    for (int i = 0; i < workers; ++i) lgr::kernel(&dst, i, workers, nullptr);

    for (int r = 0; r < m; ++r) {
        for (int c = 0; c < n; ++c) {
            double expected = 0;
            for (int b = 0; b < blocks; ++b) {
                const float* x = act.data() + r * k + b * 32;
                const int idx = c * blocks + b;
                float peak = 0;
                for (int j = 0; j < 32; ++j) peak = std::max(peak, std::abs(x[j]));
                const float d = peak / 127.f;
                const float inv = peak > 0 ? 1.f / d : 0;
                int dot = 0;
                for (int j = 0; j < 32; ++j) {
                    const auto v = int8_t(weights[1 + idx * lgr::BLOCK_BYTES + 2 + j]);
                    dot += int(std::nearbyint(x[j] * inv)) * v;
                }
                expected += ggml_fp16_to_fp32(ggml_fp32_to_fp16(d)) * dot * (1 + idx % 4) / 32.;
            }
            const float actual = out[r * n + c];
            if (!std::isfinite(actual) || std::abs(expected - actual) > .2 + std::abs(expected) * 2e-6) {
                std::fprintf(stderr, "Q8 mismatch at (%d,%d), expected %.6g, got %.6g\n", r, c, expected, actual);
                std::exit(1);
            }
        }
    }
}
#endif

int main() {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
    if (lgr::use_vnni()) {
        check(8, 16, 1);
        check(9, 64, 40);
        check(27, 128, 128);
        std::puts("Cohere VNNI kernel matches scalar Q8");
        return 0;
    }
#endif
    std::puts("Cohere CPU backend uses standard GGML on this host");
}
