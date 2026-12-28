#include "cohere_ctc.h"
#include <cstdio>
#include <cmath>
#include <random>
struct Word {
    std::vector<int32_t> labels;
};
int main() {
    using Words = std::vector<Word>;
    std::vector<int> rows;
    Words words = {{{3, 4, 3}}, {}, {{27, 4, 0, 9}}};
    if (!lgr::ctc_labels(words, 32, 31, rows) || rows != std::vector<int>({31, 3, 4, 27, 0, 9}) ||
        words[0].labels != std::vector<int>({1, 2, 1}) || words[2].labels != std::vector<int>({3, 2, 4, 5}))
        return 1;
    for (int bad : {-1, 31, 32, 99}) {
        Words wrong = {{{bad}}};
        std::vector<int> result;
        if (lgr::ctc_labels(wrong, 32, 31, result))
            return 2;
    }
    if (!lgr::compact_ctc_enabled()) {
        std::puts("CTC remapping validated. Compact projection disabled on build host.");
        return 0;
    }
    double worst = 0;
    std::mt19937 gen(7413);
    std::uniform_real_distribution<float> distribution(-0.2f, 0.2f);
    const int frames = 41;
    for (int d : {1, 63, 64, 127, 1280, 1301}) {
        std::vector<float> x(frames * d + 1), w(32 * d + 1), b(32), scores(frames * rows.size());
        for (auto *a : {&x, &w, &b})
            for (float &v : *a)
                v = distribution(gen);
        lgr::ctc_rows(x.data() + 1, frames, d, w.data() + 1, b.data(), rows, scores.data());
        for (int t = 0; t < frames; t++)
            for (std::size_t j = 0; j < rows.size(); ++j) {
                double ref = b[rows[j]];
                for (int k = 0; k < d; ++k)
                    ref += double(x[1 + t * d + k]) * w[1 + rows[j] * d + k];
                float actual = scores[t * rows.size() + j];
                if (!std::isfinite(actual))
                    return 3;
                worst = std::max(worst, std::abs(ref - double(actual)));
            }
    }
    std::printf("Cohere CTC maximum absolute error %.9g\n", worst);
    if (worst > 0.00001)
        return 4;
    std::puts("Cohere CTC matches scalar projection");
}
