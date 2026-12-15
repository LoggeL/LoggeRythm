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
COPY api/ /app/api/
COPY --from=dj-native /build/native/libstretch.so /app/api/app/services/dj/native/libstretch.so
COPY --from=web-build /app/web /app/web
COPY docker/start.sh /app/start.sh
RUN chmod +x /app/start.sh && mkdir -p /data/storage

EXPOSE 3000
VOLUME ["/data"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/app/start.sh"]
