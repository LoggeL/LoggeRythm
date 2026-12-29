#pragma once
#include "cohere_v2.h"

namespace transcribe::cohere_v2 {
struct Zen;

struct AudioMemory {
    const float *          features;
    int                    frames;
    std::vector<int32_t> * tokens;
    bool                   ended = false;
};

std::shared_ptr<Zen> make_zen(const CohereV2Model & model, int threads);
bool                 generate(CohereV2Session &            session,
                              const std::vector<int32_t> & prompt,
                              int                          cap,
                              std::vector<AudioMemory> &   batch);
}  // namespace transcribe::cohere_v2
