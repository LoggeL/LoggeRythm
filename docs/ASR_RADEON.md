# Local vocal recognition on Radeon 780M and Zen 4

This optional worker runs the existing Cohere Transcribe 2 Q8_0 model for
AI lyrics, free karaoke transcription and the initial anchors for untimed
text. Timed reference lyrics still use the local MMS aligner. The
[karaoke separator](KARAOKE_RADEON.md) has its own independent switch.
Enabling recognition leaves saved tracks, lyric versions and stems intact.

## Runtime

The app keeps the same lyric processing, VAD, quiet cuts, checks for
repeated chants, recovery of missed phrases and mapping back to song time.
One Unix socket connection carries a song in batches of at most 12 mono
16 kHz float32 windows, each up to 28 seconds. No paths, user identities,
reference text, provider configuration or track metadata go to the
recognizer. Requests use the existing cross-process compute gate. The
standard app container needs no render node.

Within the worker, the CPU computes mel features and the subsampler.
The GPU runs all 48 Conformer blocks with 16×16×16 Wave32 operations.
A single pass over the Q8_0 weights prepares half-precision tiles in
mapped memory. Matrix products accumulate in FP32. Two output slots let
the CPU prepare the next window and finish the previous boundary and
CTC heads during GPU work. An eight-thread AVX-512 VNNI decoder keeps
active utterances together and removes completed streams at each greedy
step. Decoding still uses the original token limit and word timestamps.
An exhausted window is sent back for the app's normal split and retry.

Floating point differences can change individual words and times. A
short isolated duplicate before a long gap can land on the tail of a
held syllable. The client checks up to two such windows again with the
start shifted by 100 ms in each direction. Both cuts must agree on
the surrounding words, the anchor times and the new interval. Only the
timing of an existing word can change.

The binding reports a CPU frontend. To verify the hybrid, check the
native library identifier, the real silence probe and the worker's
`LGR ASR RDNA3 encoder ready` and `LGR ASR Zen decoder ready` startup
messages. An active marker with a broken socket or unsupported library
fails the job. The app never silently retries it on the local CPU.

## Installation on the target host

Use a matching Linux x86-64 app image with karaoke installed, a Zen 4 CPU
and Mesa RADV with Wave32 and Vulkan cooperative matrix support. Build on
the target machine. The build uses its CPU instructions and runs scalar
checks. The launcher assumes physical cores 0 through 7, a 12 GiB worker
limit, the standard root app container and one accessible render node.
The server uses UID and GID 65532, no Linux capabilities, no network,
a read-only root filesystem and one private socket directory. The shader
cache lives in tmpfs. The worker never mounts the storage root.

Run these commands from the same source revision as the app. Use a
separate test storage root and worker for measurements.

```sh
set -eu
: "${APP:?running app container name or ID}"
: "${BASE:?local image tag of that app}"
: "${STORAGE:?absolute host directory backing /data/storage}"
test "$(docker inspect -f '{{.Image}}' "$APP")" = "$(docker image inspect -f '{{.Id}}' "$BASE")"
ASR_IMAGE="loggerythm-asr-radeon:$(git rev-parse --short HEAD)"
docker build --build-arg APP_IMAGE="$BASE" -f docker/Dockerfile.asr-radeon -t "$ASR_IMAGE" .
asr_config() {
    docker exec -w /app/api "$APP" python -B -m scripts.asr_radeon \
        --storage-dir /data/storage "$@"
}
asr_config prepare
sh docker/run-asr-radeon.sh "$ASR_IMAGE" "$STORAGE/.asr-radeon"
docker logs --tail 10 loggerythm-asr-radeon
```

The optional third launcher argument selects the host render node. Keep
`KARAOKE_ASR_BACKEND=cpu` or leave it unset in the app. Once the listener
is ready, verify the model and activate the worker in the same shell.

```sh
asr_config check
asr_config enable
docker inspect -f '{{.State.Health.Status}}' loggerythm-asr-radeon
```

Docker health checks socket presence. The operator checks take the compute
gate and exercise two different window lengths followed by a single
window. Only a successful probe can create `.asr-radeon.enabled` atomically.
A new, uncached recognition should log a nonzero window count in the
worker. Startup on the first request can include shader compilation.
After 90 idle seconds the child releases its weights and GPU memory.
The listener stays alive. Each batch has a 90 second timeout and an
85 second native watchdog. A cancellation can leave one batch in flight.

## Benchmark and rollback

Use the [local benchmark input format](VOCAL_RECOGNITION.md#reproduce-a-comparison)
on an isolated copy with access to authorized, already isolated vocals.
In the app container, run the CPU control and the private worker with
the same files and references. The explicit worker option checks the
activation marker, takes the compute gate and reports `radeon-zen`.
The worker takes eight threads. Only `fast` and `lyrics` support this option.

```sh
python -B -m scripts.benchmark_vocals /samples --mode fast --threads 8
python -B -m scripts.benchmark_vocals /samples --mode fast --threads 8 \
    --radeon-storage /data/storage
```

Interleave both orders and report whether each model was already loaded.
Compare error counts against the same independent labels. For `lyrics`,
report vocal extraction separately. Avoid counting repeated measurements
as additional songs.

To roll back, disable acceleration before stopping the worker. This works
with a healthy or offline listener and waits for active jobs. The next
recognition uses the standard backend. For an upgrade, keep the old
image tag, replace the stopped worker and repeat the checks before enabling.

```sh
asr_config disable
docker stop loggerythm-asr-radeon
```
