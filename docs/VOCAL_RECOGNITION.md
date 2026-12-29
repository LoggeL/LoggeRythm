# Local vocal recognition

Lyrics and karaoke use the same local, word-timed recognizer. An ordinary
provider lookup still returns the provider text. With a matching timed
reference, karaoke can use MMS forced alignment directly. For recognition
the worker reads an existing vocal stem, if available. A lyrics request
without a stem isolates vocals in memory and skips pitch analysis, export
and karaoke asset creation. Full karaoke still builds its playback stems.

Audio stays on the server for recognition. Matching lyrics by metadata,
materializing missing audio and translating text are separate operations
that can use the network. Groq credentials are optional for translation
and prompt mixes. The lyrics worker does not need them.

## Existing lyrics and job status

Opening a cached, machine-generated Groq version requests a local upgrade.
There is no startup scan. The response includes the old lines until a valid
replacement commits. Previously aligned reference lyrics keep their source.
A provider's text remains primary and the independent transcript stays
separately selectable. Its stored column still has the legacy name
`whisper_lines_json`.

Web and mobile request `Prefer: respond-async` on `GET /api/lyrics`. The
existing `variant=default`, `ai` and `words` responses may carry one extra
`transcription` object.

| State | Other fields | Client behavior |
| --- | --- | --- |
| `queued` | `position`, starting at 1 | Show any saved lines and poll |
| `processing` | `stage` is `preparing`, `separating` or `transcribing` | Keep the current lyrics visible |
| `failed` | `message` | Stop polling and offer an explicit retry |
| Object absent | | Use the completed response |

Set `X-Lyrics-Action: poll` on progress requests and `X-Lyrics-Action: retry`
on explicit retry. A cold response can have `lines: null` while queued.
Older clients can still wait for a cold result. Do not persist a pending
response as an offline transcript.

If the worker finishes without recognizing any words, both old and new
clients receive a retryable `failed` status over HTTP 200. Existing lyrics
remain visible. On a cold miss the response has `lines: null`. A lack of
recognized words never establishes that a track is instrumental. No empty
transcript is saved. The five-minute cooldown also covers repeated requests
from older clients. An explicit retry starts a new attempt immediately.
Worker crashes and malformed results remain errors.

During `separating`, `stage_percent` is the rounded fraction of completed
audio chunks, from 0 to 100. It applies to separation alone. Recognition
reports its stage without guessing how many seconds remain.

Each API process admits up to eight jobs, runs one worker at a time and
shares a job for the same database and track. The worker also takes the
shared compute gate. Failures are remembered for five minutes unless retried.
Detailed errors go to the server log. The queue lives in memory. An
interrupted request can be started again by opening the lyrics. No database
connection is held during inference. The write path checks the current row
again and rejects malformed timestamps and suspiciously short replacements.

## Installation and tuning

Build the root Dockerfile. The default `INSTALL_KARAOKE=1` includes the CPU
binding, a 2.35 GB GGUF and the recognition separator. The build verifies
source and weight digests, converts the separator to an OpenVINO IR, runs
a scalar comparison of the native kernel on compatible hardware and checks
the Python binding. `INSTALL_KARAOKE=0` omits these assets. A slim image can
read existing lyrics but cannot generate new local transcriptions.

| Variable | Docker default |
| --- | --- |
| `KARAOKE_ASR_MODEL` | `/opt/asr/vocals.gguf` |
| `KARAOKE_ASR_BACKEND` | `cpu`, or `vulkan` in the optional Radeon image |
| `KARAOKE_LYRICS_SEPARATOR` | `/opt/asr/inst.xml` with adjacent `inst.bin` |
| `KARAOKE_LYRICS_NCNN` | Unset in the CPU image. `/opt/asr/inst.ncnn.param` with adjacent `.bin` in the Radeon image |
| `TRANSCRIBE_LIBRARY` | `/opt/asr/lib/libtranscribe.so` |
| `PYTHONPATH` | `/opt/asr/python` |
| `KARAOKE_THREADS` | `8` |
| `KARAOKE_TIMEOUT_SEC` | `900` |

The separator uses a 44.1 kHz stereo STFT and the full trained bandwidth.
On the CPU it selects BF16 where supported and FP32 otherwise. A level gate
mixes back up to 19% of the original near active vocals. This recovers
consonants suppressed by the separator without reopening quiet gaps.
[OpenVINO CPU execution](https://docs.openvino.ai/2026/openvino-workflow/running-inference/inference-devices-and-modes/cpu-device.html)
describes supported inference precisions.

The recognizer packs active regions at 16 kHz, keeping a map to the original
clock. It cuts near low-energy frames around 24 seconds, caps windows at
28 seconds and processes up to eight together. A truncated or invalid
window of at least four seconds is split in two. A damaged half can be
split once more at the same minimum length. Valid siblings and intentional
repetitions stay intact. A run of 32 identical consecutive tokens triggers
the same check even with plausible timestamps. If both splits still
produce more than 45 alphanumeric characters per second without any word
times in a section of at least four seconds, the worker tries one final
batch of up to five equal slices. This changes where a beat falls relative
to the cut. Every slice must return valid timed words. If any repair
fails, the previous text is preserved.

Two adjacent windows can both miss part of the same sung phrase. After
decoding, the same session checks at most two internal gaps of 8 to 28
seconds in the packed audio. At least 60% of their 20 ms frames must be
above -48 dBFS and within 18 dB of the 95th percentile. A whole-gap decode
must agree with two shorter cuts on at least 55% of the longer word list,
including three distinct words and word starts within 800 ms. Sparse
results and timestamp spikes stay untouched.

If there are at least eight decoded words, each edge can add one check
of the 5 to 10 seconds next to the first or last word. It requires the
same energy threshold on at least 65% of frames. A second decode with
2.5 seconds of adjacent context must reproduce the normalized words in
order, including four distinct words over at least 1.2 seconds. At least
80% of start times must agree within 400 ms. These checks do not replace
any decoded words. No provider or older transcription supplies words.

The x86 CPU build has five independent checks against scalar code. They run
during the Docker build on compatible CPUs. The pinned GGML graph remains
available for unsupported shapes and instructions.

* The Q8 matrix product reuses 16 output channels across eight frames. It
  quantizes activations once, corrects the unsigned offset in VNNI dot
  products and accumulates scaled blocks in FP32.
* FP32 attention combines the two matrix products and the masked softmax.
  It only handles the encoder's eight heads of width 160.
* The temporal convolution combines the gate, mask, nine taps, bias,
  normalization and activation in one operation.
* The first two strided convolutions reuse three rows at a time and write
  channels in the order required by the following matrix product.
* After decoding, CTC alignment only projects the blank and the labels
  present in the decoded text. Every alignment path consumes one score
  per frame, so the omitted log-normalizer shifts all paths equally.
  Debug dumps keep the full projection. This path uses AVX-512F and FMA.
  The other four also require VNNI and the checked vector extensions.

For a service-level diagnostic, set `LGR_ASR_DISABLE_VNNI=1` before worker
startup to request the full GGML path. Individual switches are
`LGR_ASR_DISABLE_ATTENTION`, `LGR_ASR_DISABLE_CONV`,
`LGR_ASR_DISABLE_SUBSAMPLE` and `LGR_ASR_DISABLE_CTC`. Any value, including
`0`, disables that optimization. Leave the variables unset in normal use.
Different accumulation orders can change individual tokens and times.

### Private Radeon worker

On a Zen 4 and Radeon 780M host, the [private ASR worker](ASR_RADEON.md)
can handle the shared recognition stage without a render node in the web
service. It has a separate activation marker from the karaoke separator.
The app keeps its standard CPU setting. Use the benchmark's explicit
`--radeon-storage` option to measure the worker.

### Optional Radeon build

The standard image runs without GPU access. On Linux x86-64, a container
with explicit access to a Radeon render node can use the separate
[Vulkan provider](https://pypi.org/project/transcribe-cpp-native/0.6.0/).
The following smoke test needs no account, network or music.

```sh
docker build -t loggerythm:cpu .
docker build -f docker/Dockerfile.radeon -t loggerythm:radeon .
docker run --rm --network none --device /dev/dri/renderD128 \
  --entrypoint python loggerythm:radeon -c \
  'import transcribe_cpp as t; print([d.description for d in t.backends()]); assert t.backend_available("vulkan")'
```

Use the render node matching the host. For a full benchmark, add the same
device mapping to the `fast` and `lyrics` commands below and substitute the
Radeon image. This image uses the Vulkan provider from the wheel for
recognition. A missing device or unexpected backend fails the request.
Use the standard image for the CPU controls and on services where a render
node cannot be assigned.

For lyrics without a prepared stem, the Radeon build also converts the same
verified MDX model using [PNNX](https://pypi.org/project/pnnx/). The
[ncnn](https://pypi.org/project/ncnn/) Vulkan path stores tensors in FP16
with FP32 accumulation. The GPU processes two windows per group of three.
OpenVINO handles the middle one with the remaining CPU threads. Each
predictor has its own serial queue. Fixed assignment keeps device-specific
rounding repeatable even when the host load changes. With one available
thread all windows go to the GPU. Set `KARAOKE_LYRICS_NCNN=""` to test CPU
separation with Vulkan recognition. The full karaoke stem export uses its
own separator in either image.

When comparing cold and repeated requests, record whether workers share
a shader cache. A new container per recording also pays for setting up the
driver and compiling shaders that a running service can reuse. For repeated
runs with a named cache, pass `-v lgr-shaders:/tmp/cache -e XDG_CACHE_HOME=/tmp/cache`
to each Radeon test container. Use a fresh cache when changing drivers.

## Reproduce a comparison

Use an authorized local directory containing one audio file and one UTF-8
JSON file per sample, such as `01.m4a` and `01.json`. The JSON needs
`{"labels":[{"text":"independently checked words"}]}`. If a line contains
a `words` array of objects with `text`, those tokens take precedence.
Keep all cuts of the same recording in the same split and reserve complete
tracks for validation. No sample recordings, labels or model files are
stored in the repository.

```sh
docker build -t loggerythm-vocals .
for mode in stock control batched serial fast; do
  docker run --rm --network none --cpuset-cpus=0-7 \
    -v "$PWD/validation/stems:/samples:ro" --entrypoint python \
    loggerythm-vocals /app/api/scripts/benchmark_vocals.py \
    /samples --mode "$mode" --threads 8 > "$mode.json" || exit 1
done
docker run --rm --network none --cpuset-cpus=0-7 \
  -v "$PWD/validation/mixes:/samples:ro" --entrypoint python \
  loggerythm-vocals /app/api/scripts/benchmark_vocals.py \
  /samples --mode lyrics --threads 8 --suffix .flac > lyrics.json
```

Choose a CPU set that matches the host's physical cores. The `stock` mode
uses native long-form GGML with the same voice packing. Only this diagnostic
mode accepts `--score-truncated` to count partial text and mark truncations.
The other modes share the production windowing and timestamp validation.

| Mode | Encoder | Batch | Input |
| --- | --- | --- | --- |
| `control` | GGML | 1 | Stem |
| `batched` | GGML | 8 | Stem |
| `serial` | Runtime selection | 1 | Stem |
| `fast` | Runtime selection | 8 | Stem |
| `lyrics` | Runtime selection | 8 | Full mix |

On the CPU image, repeat `--disable` to isolate optimizations. For example,
`--mode fast --disable attention --disable ctc --disable conv --disable subsample`
retains just the Q8 matrix product. Compare that with `--mode batched` to
measure the matrix kernel on the same segmentation. The CLI rejects inherited
overrides so `disabled_kernels` always describes the requested exclusions.
It does not prove that the CPU supports every remaining instruction.

The report contains counts and seconds in sorted file order. It excludes
file names and transcript text. `recognition_s` includes one model/session
per recording. `prepare_s` includes decoding and, in `lyrics` mode, vocal
isolation. Real-time factor is elapsed time divided by audio duration.
Compare totals over the same files, interleave configurations, repeat runs
and report both speed and errors. The scorer uses NFKC, case folding,
apostrophe removal and Unicode word tokens. WER and CER divide total edit
distance by total reference length. CER omits spaces. Repeated words count.
Provider text may omit backing vocals or describe another arrangement.
Cached Groq text is a historical pipeline comparison, not a controlled
comparison of bare models on the same audio.

## Models and credits

* [Cohere Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0)
  uses the [Q8_0 GGUF](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf).
  The image includes the model license in `/opt/asr/MODEL-LICENSE`.
* [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp/tree/fcdf11ce393741db1bf7a84c9d3b6d74c6684866)
  and GGML provide CPU inference. The local encoder patch, build script
  and numerical checks live in `api/app/services/karaoke/native`.
  Upstream licenses ship in `/opt/asr`.
* [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui)
  developers Anjok07 and aufr33 trained UVR-MDX-NET-Inst_HQ_4. Credit
  for [MDX-Net](https://github.com/kuielab/mdx-net) goes to KUIELab
  (Woosung Choi, Minseok Kim and contributors). The pinned
  [ONNX distribution and notice](https://huggingface.co/aaatmy/uvr-mdx-net-onnx)
  are credited in `/opt/asr/UVR-NOTICE.md`. The shipped IR is derived
  from those weights with FP16 constant compression.
