# Dokploy single-container build: FastAPI API on localhost:8000 + Next.js web on :3000
FROM node:24-bookworm-slim AS web-deps
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci

FROM node:24-bookworm-slim AS web-build
WORKDIR /app/web
COPY --from=web-deps /app/web/node_modules ./node_modules
COPY web/ ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build
RUN npm prune --omit=dev

FROM python:3.12-slim AS dj-native
RUN apt-get update \
    && apt-get install -y --no-install-recommends g++ \
    && rm -rf /var/lib/apt/lists/*
COPY api/app/services/dj/native/ /build/native/
RUN /build/native/build.sh

# Keep the production Node binary on rebuild. The Debian npm package below
# installs its own older /usr/bin/node, separate from the web build stage.
FROM node:22.24.0-bookworm-slim AS web-runtime

# Download once, independently of API and kernel changes. No runtime network
# access is needed for recognition or model initialization.
FROM python:3.12-slim AS asr-base
ARG INSTALL_KARAOKE=1
RUN mkdir -p /opt/asr && if [ "$INSTALL_KARAOKE" = "1" ]; then \
    apt-get update && apt-get install -y --no-install-recommends curl ca-certificates; fi

FROM asr-base AS asr-model
WORKDIR /opt/asr
RUN if [ "$INSTALL_KARAOKE" = "1" ]; then \
    curl -fsSL --retry 4 -o vocals.gguf \
    https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q8_0.gguf \
    && echo '5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca  vocals.gguf' | sha256sum -c - \
    && cp /usr/share/common-licenses/Apache-2.0 MODEL-LICENSE; fi

# Recognition-only stem isolation. Converting the full-band model to an FP16
# IR avoids the CPU plugin replicating 22 shared matrices across channels.
# UVR credit and the upstream model notice ship with the weights.
FROM asr-base AS asr-separator
WORKDIR /opt/asr
ENV OPENVINO_TELEMETRY_OPTOUT=1
RUN if [ "$INSTALL_KARAOKE" = "1" ]; then \
    repo=https://huggingface.co/aaatmy/uvr-mdx-net-onnx/resolve/1d1cf7c799e578a6ba1167c6ecbb010fe4c92649 \
    && curl -fsSL --retry 4 -o /tmp/inst.onnx "$repo/UVR-MDX-NET-Inst_HQ_4.onnx" \
    && echo '3c4b5b9b05090fdf238f38ba5046813982d50e2a652e9cb3324ea79720c3c9c8  /tmp/inst.onnx' | sha256sum -c - \
    && curl -fsSL --retry 4 -o UVR-NOTICE.md "$repo/NOTICE.md" \
    && echo 'a0dd0262b11a29569a1cc4295ebd4169b229e2cc72b71b96a637985e2cd4be97  UVR-NOTICE.md' | sha256sum -c - \
    && pip install --no-cache-dir openvino==2026.5.1 numpy==2.5.5 \
    && python -c "import openvino as ov; net=ov.Core().read_model('/tmp/inst.onnx'); net.reshape([1,4,2560,256]); ov.save_model(net, 'inst.xml', compress_to_fp16=True)"; fi

FROM asr-base AS asr-native
WORKDIR /build
RUN if [ "$INSTALL_KARAOKE" = "1" ]; then \
    apt-get update && apt-get install -y --no-install-recommends cmake g++ patch make \
    && curl -fsSL --retry 4 -o source.tar.gz \
    https://codeload.github.com/handy-computer/transcribe.cpp/tar.gz/fcdf11ce393741db1bf7a84c9d3b6d74c6684866 \
    && echo '2549f11a50447b95db742844b0c1f7c9eb4a9fa9408aa23ff800e34aa7a1a8a2  source.tar.gz' | sha256sum -c - \
    && mkdir src && tar xzf source.tar.gz --strip-components=1 -C src; fi
COPY api/app/services/karaoke/native/ /build/native/
RUN if [ "$INSTALL_KARAOKE" = "1" ]; then sh native/build.sh src /opt/asr; fi

FROM python:3.12-slim AS runtime
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    APP_ENV=production \
    PORT=3000 \
    API_PORT=8000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_DIR=/data/storage \
    DATABASE_URL=sqlite:////data/spotifrei.db \
    COOKIE_SECURE=true \
    COOKIE_SAMESITE=lax \
    TORCH_HOME=/opt/torch \
    TURBO_ROFORMER_HOME=/opt/turbo-roformer

RUN apt-get update \
    && apt-get install -y --no-install-recommends nodejs npm curl ca-certificates tini ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY api/requirements.txt /app/api/requirements.txt
RUN pip install --no-cache-dir -r /app/api/requirements.txt

# DJ transitions: CPU torch + Beat This! for the analysis worker subprocess, with
# the model checkpoint (final0, MIT) fetched at build time into TORCH_HOME.
COPY api/requirements-dj.txt /app/api/requirements-dj.txt
RUN pip install --no-cache-dir -r /app/api/requirements-dj.txt \
    && python -c "from beat_this.inference import Audio2Frames; Audio2Frames(checkpoint_path='final0', device='cpu')"

# Karaoke Mode: BS-RoFormer separation & vocal-stem forced alignment.
# Baked in by default so Dokploy deploys ship Karaoke ready out of the box;
# pass --build-arg INSTALL_KARAOKE=0 for slim local builds without ML weights.
ARG INSTALL_KARAOKE=1
COPY api/requirements-karaoke.txt /app/api/requirements-karaoke.txt
RUN if [ "$INSTALL_KARAOKE" = "1" ]; then \
        set -eu; \
        apt-get update \
        && apt-get install -y --no-install-recommends git g++ \
        && rm -rf /var/lib/apt/lists/* \
        && pip install --no-cache-dir -r /app/api/requirements-karaoke.txt \
        && python -c "from turbo_roformer import Separator; s = Separator(model='resurrection', precision='bf16', backend='auto', progress=False); print('turbo-roformer:', s.backend, s.precision)" \
        && python -c "import torchaudio; torchaudio.pipelines.MMS_FA.get_model(); print('MMS_FA ready')"; \
    fi

COPY --from=web-runtime /usr/local/bin/node /usr/bin/node
ENV NODE_VERSION=22.24.0
COPY --from=asr-native /opt/asr /opt/asr
COPY --from=asr-model /opt/asr /opt/asr
COPY --from=asr-separator /opt/asr /opt/asr
ENV TRANSCRIBE_LIBRARY=/opt/asr/lib/libtranscribe.so \
    PYTHONPATH=/opt/asr/python \
    OPENVINO_TELEMETRY_OPTOUT=1 \
    KARAOKE_LYRICS_SEPARATOR=/opt/asr/inst.xml \
    KARAOKE_ASR_MODEL=/opt/asr/vocals.gguf
COPY api/ /app/api/
COPY --from=dj-native /build/native/libstretch.so /app/api/app/services/dj/native/libstretch.so
COPY --from=web-build /app/web /app/web
COPY docker/start.sh /app/start.sh
RUN chmod +x /app/start.sh && mkdir -p /data/storage

EXPOSE 3000
VOLUME ["/data"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/app/start.sh"]
