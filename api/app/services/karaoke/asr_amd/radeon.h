#pragma once
#include "cohere_v2.h"
#include "encoder.h"

namespace transcribe::cohere_v2 {
std::shared_ptr<Radeon> make_radeon(const CohereV2Model &, const char * path, int threads);
void                    run_radeon(Radeon &, const EncoderGraph &, int slot);
void                    wait_radeon(Radeon &);
void                    read_radeon(const Radeon &, const EncoderGraph &, const std::vector<float> &, int slot);
}  // namespace transcribe::cohere_v2
