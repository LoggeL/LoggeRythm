#include "cohere_conv.h"
#include <cstdio>
#include <random>
#include <chrono>
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
int main() {
    if (!lgr::use_vnni())
        return 0;
    std::mt19937 rnd(717);
    std::uniform_real_distribution<float> f(-1, 1);
    constexpr int D = 1280, K = 9;
    double worst = 0;
    for (int t : {1, 2, 4, 8, 9, 10, 57, 295, 312})
        for (bool masked : {false, true}) {
            ggml_tensor x{}, w{}, bias{}, alpha{}, beta{}, mask{}, dst{};
            std::vector<float> X(t * 2 * D + 1), Y(t * D + 1), W(K * D + 1), B(D + 1), A(D + 1), M(t + 1, 1),
                Z(D + 1);
            for (auto *a : {&X, &W, &A, &Z, &B})
                for (auto &i : *a)
                    i = f(rnd);
            for (auto &i : X)
                i *= 2;
            for (int i = 1; i <= t; i += 5)
                M[i] = 0;
            X[1 + D] = 200;
            X[2 + D] = -200;
            x.data = X.data() + 1;
            w.data = W.data() + 1;
            bias.data = B.data() + 1;
            alpha.data = A.data() + 1;
            beta.data = Z.data() + 1;
            mask.data = M.data() + 1;
            dst.data = Y.data() + 1;
            dst.src[0] = &x;
            dst.src[1] = &w;
            dst.src[2] = &bias;
            dst.src[3] = &alpha;
            dst.src[4] = &beta;
            dst.src[5] = masked ? &mask : nullptr;
            dst.ne[1] = t;
            dst.ne[0] = D;
            std::vector<float> ref(t * D);
            for (int j = 0; j < D; j++)
                for (int i = 0; i < t; i++) {
                    double acc = 0;
                    for (int p = 0; p < 9; p++) {
                        int k = i + p - 4;
                        if (k < 0 || k >= t || (masked && M[k + 1] == 0))
                            continue;
                        double va = X[1 + k * 2 * D + j], vb = X[1 + k * 2 * D + D + j];
                        acc += va / (1 + std::exp(-vb)) * W[1 + j * K + p];
                    }
                    double bn = (acc + B[1 + j]) * A[1 + j] + Z[1 + j];
                    ref[i * D + j] = float(bn / (1 + std::exp(-bn)));
                }
            for (auto proc : {lgr::dw::run<160>, lgr::dw::run<80>, lgr::dw::run<320>}) {
                int nth = 1 + int(rnd() % 13);
                std::fill(Y.begin(), Y.end(), NAN);
                for (int ith = 0; ith < nth; ith++)
                    proc(&dst, ith, nth, nullptr);
                for (int i = 0; i < t * D; i++) {
                    if (!std::isfinite(Y[i + 1]))
                        return 2;
                    worst = std::max(worst, std::abs((double)Y[i + 1] - ref[i]));
                }
                if (t == 295 && !masked) {
                    auto t0 = std::chrono::steady_clock::now();
                    for (int h = 0; h < 23; h++)
                        proc(&dst, 0, 1, nullptr);
                    auto dt = std::chrono::steady_clock::now() - t0;
                    std::printf("conv %d %.3f us\n",
                                proc == lgr::dw::run<160>  ? 160
                                : proc == lgr::dw::run<80> ? 80
                                                           : 320,
                                std::chrono::duration<double>(dt).count() * 1e6 / 23);
                }
            }
        }
    std::printf("GLU + depthwise 9 + BN + SiLU max absolute error %.9g\n", worst);
    if (worst > 0.000004)
        return 3;
    std::puts("Cohere fused convolution matches scalar");
}
#else
int main() { return 0; }
#endif
