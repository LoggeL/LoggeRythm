#include "cohere_mel.h"
#include <cstdio>
#include <random>
#include <limits>
#include <chrono>
#if defined(__x86_64__) && defined(__GNUC__) && !defined(__clang__)
int main() {
    if (!lgr::use_vnni())
        return 0;
    std::mt19937 rnd(71722);
    std::uniform_real_distribution<float> f(-1, 1);
    constexpr int C = 256, F = 128;
    double worst = 0;
    int count = 0;
    for (int h : {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 17, 28, 63, 64, 65, 123, 2207})
        for (int pad : {0, 1, 2}) {
            if (h > 2000 && pad)
                continue;
            int n = (h + 1) / 2, t = (n + 1) / 2;
            ggml_tensor x0{}, w0{}, b0{}, w1{}, b1{}, m0{}, m1{}, dst{};
            std::vector<float> X(h * F + 1), W0(C * 9 + 1), B0(C + 1), W1(C * 9 + 1), B1(C + 1), M0(n, 1),
                M1(t, 1), Y(t * 32 * C + 1);
            for (auto *a : {&X, &W0, &B0, &W1, &B1})
                for (auto &i : *a)
                    i = f(rnd);
            std::fill(Y.begin(), Y.end(), std::numeric_limits<float>::quiet_NaN());
            if (pad)
                M0[n - 1] = 0;
            if (pad == 2)
                M1[t - 1] = 0;
            const float *x = X.data() + 1, *w = W0.data() + 1, *v = W1.data() + 1;
            dst.src[0] = &x0;
            dst.src[1] = &w0;
            dst.src[2] = &b0;
            dst.src[3] = &w1;
            dst.src[4] = &b1;
            x0.ne[1] = h;
            x0.data = X.data() + 1;
            w0.data = W0.data() + 1;
            w1.data = W1.data() + 1;
            b0.data = B0.data() + 1;
            b1.data = B1.data() + 1;
            if (pad) {
                m0.data = M0.data();
                dst.src[5] = &m0;
            }
            if (pad == 2) {
                m1.data = M1.data();
                dst.src[6] = &m1;
            }
            dst.data = Y.data() + 1;
            int nth = 1 + rnd() % 21;
            auto t0 = std::chrono::steady_clock::now();
            for (int i = 0; i < nth; i++)
                lgr::mel::run(&dst, i, nth, nullptr);
            auto elapsed = std::chrono::steady_clock::now() - t0;
            if (h > 2000)
                std::printf("mel time %.3f ms\n", std::chrono::duration<double>(elapsed).count() * 1000);
            std::vector<double> mid(64 * n);
            for (int c = 0; c < C; c++) {
                if (h > 2000 && c % 61 != 0)
                    continue;
                for (int i = 0; i < n; i++)
                    for (int j = 0; j < 64; j++) {
                        double a = B0[1 + c];
                        for (int p = 0; p < 9; p++) {
                            int h0 = 2 * i - 1 + p / 3, f0 = 2 * j - 1 + p % 3;
                            if (h0 >= 0 && h0 < h && f0 >= 0 && f0 < F)
                                a += double(x[h0 * F + f0]) * w[c * 9 + p];
                        }
                        mid[i * 64 + j] = a * M0[i] / (1. + std::exp(-a));
                    }
                for (int i = 0; i < t; i++)
                    for (int j = 0; j < 32; j++) {
                        double a = B1[1 + c];
                        for (int p = 0; p < 9; p++) {
                            int h1 = 2 * i - 1 + p / 3, f1 = 2 * j - 1 + p % 3;
                            if (h1 >= 0 && h1 < n && f1 >= 0 && f1 < 64)
                                a += mid[h1 * 64 + f1] * v[c * 9 + p];
                        }
                        float y = Y[1 + (i * 32 + j) * C + c];
                        if (!std::isfinite(y))
                            return 2;
                        worst = std::max(worst, std::abs(a * M1[i] - double(y)));
                        count++;
                    }
            }
            if (!std::isnan(Y[0]))
                return 4;
        }
    std::printf("3x3 subsampling %d scalar values max absolute error %.9g\n", count, worst);
    if (worst > 0.000004)
        return 3;
    std::puts("Cohere fused mel subsampling matches scalar");
}
#else
int main() { return 0; }
#endif
