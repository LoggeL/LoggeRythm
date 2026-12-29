# Local Radeon worker for karaoke

Full karaoke preparation can run the Instrumental Resurrection model on a
Radeon 780M. The API container keeps its existing permissions. A separate
unprivileged process receives one 44.1 kHz stereo window at a time through
a Unix socket. It has no network, media mount, account database, provider
credentials or HTTP listener. The client handles overlap, progress, track
cancellation, lyrics, pitch and AAC export. The compute gate still covers
the whole job.

Existing karaoke tracks keep their files and version. Reading a vocal stem
and [isolating vocals for lyrics only](VOCAL_RECOGNITION.md) are separate
paths. The [recognition worker](ASR_RADEON.md) has its own activation
marker. Both workers keep the API server free of GPU devices.

## Device selection

Set `KARAOKE_SEPARATION_DEVICE` on the application.

| Value | Selection |
| --- | --- |
| `auto` (default) | Use the local worker when the operator has enabled it in this storage root. Otherwise keep Apple MPS on supported Macs or the standard CPU separator. |
| `cpu` | Use the CPU, even with an active marker. |
| `mps` | Require Apple MPS. |
| `radeon` | Require the socket, including when the marker is absent. Useful for an isolated validation job. |

An invalid marker or unavailable selected device fails the job with a
diagnostic. Starting or stopping the worker alone does not change the
selection. Keep all clients of an enabled storage root on the same host
as the socket. Do not copy the activation file to other machines.

## Build and start

Use the normal Linux x86-64 Docker image built with karaoke support,
including its model cache. The GPU image uses the same checkpoint and
checks its SHA-256 during the build. The tested stack is the 780M in a
Ryzen 7 8845HS with Mesa RADV. The host needs a render node accessible to
UID 65532 and sufficient space for the model and about 1.1 GB of Vulkan
buffers. No ROCm runtime or privileged container is needed.

Run the commands from the same revision as the app on the Docker host.
Set `APP` to the running application container and `STORAGE` to the
absolute host path backing its `/data/storage` directory. Adjust the
container path for other layouts. Use an existing local app tag for
`BASE` and a new local worker tag for each build.

```sh
set -eu
: "${APP:?set the app container}" "${STORAGE:?set the host storage root}"
: "${BASE:?set the local app image tag}"
test "$(docker inspect -f '{{.Image}}' "$APP")" = "$(docker image inspect -f '{{.Id}}' "$BASE")"
GPU_IMAGE="loggerythm-karaoke-radeon:$(git rev-parse --short HEAD)"
docker build --build-arg APP_IMAGE="$BASE" -f docker/Dockerfile.karaoke-radeon -t "$GPU_IMAGE" .

radeon_config() {
    docker exec -w /app/api "$APP" python -B -m scripts.karaoke_radeon \
        --storage-dir /data/storage "$@"
}
radeon_config prepare
sh docker/run-karaoke-radeon.sh "$GPU_IMAGE" "$STORAGE/.karaoke-radeon"
docker logs --tail 10 loggerythm-karaoke-radeon
```

The launcher accepts an optional third parameter for the host render node.
It binds only the prepared private socket directory and starts a single
restartable Docker container. The launcher expects the standard root app
container and a local filesystem. Verify SELinux labels and device access
for the host. Keep the web service free of GPU devices.

## Verify and activate

Wait for the listener message. With the default `auto` setting, run the
following in the same shell.

```sh
radeon_config check
radeon_config enable
docker inspect -f '{{.State.Health.Status}}' loggerythm-karaoke-radeon
```

The health check confirms socket presence. Both operator commands also
take the shared compute lock, load the model and verify a full silent
window over the real protocol. Only a successful `enable` installs the
five-byte `.karaoke-radeon.enabled` file atomically. Check a new job's
`manifest.json` for `separation_backend=turbo-roformer-rdna3-fp16-v1`
and valid stem, lyric and pitch files. Do not use a cached job to
validate the device.

The helper exits after 90 idle seconds, releasing model and device
allocations. The socket supervisor stays running for subsequent jobs.
The client timeout is 90 seconds per window. A native stall has a shorter
watchdog. A failed runtime exits and Docker restarts the isolated worker.
A cancelled client can leave at most its current window in flight.

## Rollback and upgrade

With device selection on `auto`, removing the marker through the operator
command restores normal device selection for the next job, even when the
worker is offline. The command waits for active jobs. It does not erase
media or change the karaoke cache.

```sh
radeon_config disable
docker stop loggerythm-karaoke-radeon
```

For a worker upgrade keep the old image tag for rollback, remove only the
stopped worker container, launch the replacement, run the checks and then
enable again. With a forced device setting, change the setting before
stopping that device. Recheck after changes to the driver, checkpoint,
model library, socket protocol or storage mount.

## Calculation

The client and CPU implementation share the original hop, gain,
end-aligned 749259-sample windows and overlap of 1.5. The GPU worker
runs STFT and inverse STFT on two CPU threads. Between them it replays a
recorded Vulkan command buffer containing the band projections, all 24
alternating time and frequency transformer blocks and the final mask.

The worker checks Vulkan features and runs an identity matrix through the
device to verify the Wave32 register layout. Matrix operands in the
transformer use FP16. Accumulation, normalization, residuals, softmax
reductions, band projections and mask calculations use FP32. The attention
shader processes consecutive blocks of keys with a running maximum and
normalizer. Projection, rotation and gating share input tiles, as do
normalization, expansion and activation in the feed-forward block.
Compiled shaders are checked with `spirv-val`.

For device and compiler details see [AMD's RDNA3 matrix operations](https://gpuopen.com/learn/wmma_on_rdna3/),
[the cooperative matrix extension](https://docs.vulkan.org/glslext/latest/glslext/khr/GLSL_KHR_cooperative_matrix.html)
and [Mesa RADV](https://docs.mesa3d.org/drivers/radv.html).

## Validation on the 8845HS

The comparison used 19 complete local songs (66 min 21 s) separate from
the 15 development excerpts. The CPU baseline ran the eight-thread AVX512
BF16 backend. Both paths used the same checkpoint, stereo input, hop and
window overlap. We alternated the order in each pair and reversed the song
and device order in the second pass. Each worker ran to completion with
networking disabled. Interrupted jobs were repeated after foreground work
finished.

| Primary measurement | CPU | Cold Radeon | Warm Radeon |
| --- | ---: | ---: | ---: |
| Mean separation time | 127.59 s | 25.89 s | 24.09 s |
| Mean full worker time, local recognition | 143.78 s | 42.88 s | 42.16 s |

Separation includes model initialization and overlap-add. Full worker time
includes input decoding, local transcription, pitch tracking and both
exports. It excludes queueing, track acquisition and online lyrics lookup.
Cold means the GPU process had to load the model. The warm series kept a
single model for all 19 jobs. These are measurements of the initial GPU
change, before the two downstream adjustments below.

Both uncompressed stems were closer to a full CPU FP32 pass on all 19
songs by signal-to-error ratio. This tests numerical agreement with the
same separator. No studio stems were available. Local errors varied, and
the recognizer made 1,013 word edits against the stored texts versus 1,005
on the CPU across 7,179 reference words. Text and individual onsets can
change.

Two follow-up checks exposed issues after separation.

* For synced lyrics, the aligner uses the detected vocal restart as a
  lower bound when a new line starts just after a long pause. This keeps
  a sustained vowel in the previous line from pulling the new word early.
* The AAC encoder uses `-aac_pns 0` for both stems at the existing 192 kb/s.
  With the same uncompressed input, noise substitution reproduced isolated
  high-amplitude spikes. Disabling it improved decoded agreement with FP32
  on all 19 vocal files and 18 of 19 backing files. The remaining backing
  file lost 0.26 dB by this metric.

We then repeated both complete paths on each of the 19 songs, pairing
the old CPU with the new GPU implementation including both adjustments.
The two additional runs used the same recordings as the main experiment.
For the supplied lyrics case only the reference lookup was replaced with
local text and line starts. The aligner computed every word onset.

| One cold run per song and device | CPU | Radeon | Speedup |
| --- | ---: | ---: | ---: |
| Separation, local recognition | 127.91 s | 25.96 s | 4.93× |
| Full worker, local recognition | 144.30 s | 43.46 s | 3.32× |
| Separation, supplied lyrics | 127.28 s | 25.93 s | 4.91× |
| Full worker, supplied lyrics | 149.23 s | 49.25 s | 3.03× |

With supplied lyrics 7,091 of 7,179 onsets on the two devices fell
within 20 ms of each other. 23 differed by more than 200 ms. The largest
difference was 860 ms. Agreement between devices cannot establish which
onset is closer to the singer.

## Remaining time

The worker estimates speed from intervals after the first window. Loading
the model once used to inflate every predicted interval. For jobs with
only one or two windows, the first useful estimate comes after separation.
The budgets for recognition or alignment, pitch tracking and AAC scale
with the song duration. They are calibrated on this host. Looking up
external lyrics can add variable latency. If transcription runs past its
budget the estimate becomes unknown until it finishes. Timing estimates
only affect progress events.

Recheck these properties on each different driver, encoder or model build.
