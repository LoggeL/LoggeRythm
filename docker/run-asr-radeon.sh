#!/bin/sh
# Start one private local worker. The default container user is not root.
set -eu

image=${1:?pass the locally verified worker image}
socket_dir=${2:?pass the absolute path to the prepared .asr-radeon directory}
render=${3:-/dev/dri/renderD128}

case "$socket_dir" in
    /*/.asr-radeon) ;;
    *) echo "Expected an absolute path ending in /.asr-radeon" >&2; exit 1 ;;
esac
case "$render" in
    /dev/dri/renderD[0-9]*) ;;
    *) echo "Expected a DRM render node" >&2; exit 1 ;;
esac
if [ ! -d "$socket_dir" ] || [ -L "$socket_dir" ] || [ ! -c "$render" ]; then
    echo "Missing private socket directory or GPU render node" >&2
    exit 1
fi

exec docker run -d --name loggerythm-asr-radeon --pull never \
    --restart unless-stopped --network none --read-only --user 65532:65532 \
    --cap-drop ALL --security-opt no-new-privileges --pids-limit 128 \
    --memory 12g --memory-swap 12g --cpu-shares 75 --cpuset-cpus 0-7 \
    --device "$render:/dev/dri/renderD128:rw" \
    --log-driver local --log-opt max-size=5m --log-opt max-file=3 \
    --health-cmd 'test -S /run/asr/worker.sock' --health-interval 30s \
    --health-start-period 5s --health-timeout 4s --health-retries 2 \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777 \
    --tmpfs /data:rw,noexec,nosuid,nodev,size=1m \
    --mount "type=bind,src=$socket_dir,dst=/run/asr" "$image"
