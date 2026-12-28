// Compare the fused 160-channel attention with the explicit formula.
// Include strided Q/K/V views, odd lengths, biased masks, fully masked rows,
// non-divisible worker counts and shorter input after scratch-buffer reuse.
#include "cohere_attention.h"
#include <cstdio>
#include <random>

#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
static void check(int T, bool use_mask, int workers, std::mt19937 &gen) {
    constexpr int H = 8, D = 160;
    const int stride = 3 * D * H + 16, ld = T + 5;
    std::uniform_real_distribution<float> random(-1.5f, 1.5f);
    std::vector<float> qkv(stride * T), mask(T * ld, NAN), out(T * H * D, NAN);
    for (auto &x : qkv)
        x = random(gen);
    for (int i = 0; i < T; i++)
        for (int j = 0; j < T; j++)
            mask[i * ld + j] = (j > i + T / 3 || i == T - 1) ? -INFINITY : random(gen) * 2;
    ggml_tensor src[4] = {}, dst = {};
    for (int i = 0; i < 3; i++) {
        auto &x = src[i];
        x.data = qkv.data() + i * H * D;
        x.ne[0] = D;
        x.ne[1] = H;
        x.ne[2] = T;
        x.ne[3] = 1;
        x.nb[0] = 4;
        x.nb[1] = D * 4;
        x.nb[2] = stride * 4;
        dst.src[i] = &x;
    }
    auto &bias = src[3];
    bias.data = mask.data();
    bias.nb[0] = 4;
    bias.nb[1] = ld * 4;
    bias.ne[0] = bias.ne[1] = T;
    bias.ne[2] = bias.ne[3] = 1;
    dst.src[3] = use_mask ? &bias : nullptr;
    dst.data = out.data();
    if (!lgr::mha::supported(src, src + 1, src + 2, dst.src[3]))
        std::abort();
    bias.ne[0]--;
    if (lgr::mha::supported(src, src + 1, src + 2, &bias))
        std::abort();
    bias.ne[0]++;
    src[2].ne[2]++;
    if (lgr::mha::supported(src, src + 1, src + 2, nullptr))
        std::abort();
    src[2].ne[2]--;
    for (int ith = 0; ith < workers; ith++)
        lgr::mha::att(&dst, ith, workers, nullptr);
    for (int h = 0; h < H; h++)
        for (int i = 0; i < T; i++) {
            std::vector<double> scores(T);
            double total = 0;
            for (int j = 0; j < T; j++) {
                const double b = use_mask ? mask[i * ld + j] : 0;
                if (b == -INFINITY)
                    continue;
                double dot = 0;
                for (int d = 0; d < D; d++)
                    dot += double(qkv[i * stride + h * D + d]) * qkv[j * stride + (H + h) * D + d];
                scores[j] = std::exp(dot / std::sqrt(double(D)) + b);
                total += scores[j];
            }
            double projected[D] = {};
            if (total > 0) {
                for (int j = 0; j < T; j++)
                    for (int d = 0; d < D; d++)
                        projected[d] += scores[j] / total * qkv[j * stride + (2 * H + h) * D + d];
            }
            for (int d = 0; d < D; d++) {
                if (!(std::abs(out[(i * H + h) * D + d] - projected[d]) < 1e-5)) {
                    std::fprintf(stderr, "Cohere attention mismatch at T=%d h=%d i=%d d=%d\n", T, h, i, d);
                    std::abort();
                }
            }
        }
}
#endif
int main() {
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
    if (lgr::use_vnni()) {
        std::mt19937 gen(33);
        check(1, false, 1, gen);
        check(9, true, 3, gen);
        check(32, false, 8, gen);
        check(281, true, 8, gen);
        check(15, true, 11, gen);
        check(137, false, 5, gen);
        std::puts("Cohere CPU attention matches scalar reference");
        return 0;
    }
#endif
    std::puts("Cohere CPU attention uses GGML on this host");
}
