# PulseRoom: one container = screen + API + analysis worker.
#
#   stage "web":  builds the screen (src/ → dist/) with Vite
#   final stage:  Node API (server/) + ffmpeg/yt-dlp, serves dist/ for every non-/api path
#
# Persistence comes from environment variables (see docs/DEPLOY.md):
#   DATABASE_URL                 songs / jobs   (missing → JSON file inside the container)
#   MANUS_API_URL + MANUS_API_KEY audio files    (missing → local disk inside the container)
#
# Optional automatic stem separation (Demucs, CPU). Off by default; the image grows ~1.5 GB:
#   docker build --build-arg STEM_SEPARATION=demucs .

FROM node:26-bookworm-slim AS web
WORKDIR /app
RUN npm install -g pnpm@11.25.0
# pnpm-workspace.yaml allows esbuild's install script, which Vite needs.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY index.html tsconfig.json tsconfig.node.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN pnpm run build

FROM node:26-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g pnpm@11.25.0 \
  && pnpm install --prod --frozen-lockfile
COPY server ./server
COPY --from=web /app/dist ./dist

# Demucs in its own venv, CPU-only PyTorch (pinned: newer torchaudio drops the save backend
# Demucs uses). The model weights are fetched at build time so a job never downloads them.
ARG STEM_SEPARATION=""
ARG DEMUCS_MODEL=htdemucs
ENV TORCH_HOME=/opt/torch \
    PULSEROOM_STEM_SEPARATION=${STEM_SEPARATION} \
    PULSEROOM_DEMUCS_MODEL=${DEMUCS_MODEL} \
    PULSEROOM_DEMUCS_PYTHON=/opt/demucs/bin/python
RUN if [ "$STEM_SEPARATION" = "demucs" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends python3 python3-venv \
      && rm -rf /var/lib/apt/lists/* \
      && python3 -m venv /opt/demucs \
      && /opt/demucs/bin/pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.5.1 torchaudio==2.5.1 \
      && /opt/demucs/bin/pip install --no-cache-dir demucs==4.0.1 \
      && ffmpeg -v error -f lavfi -i anullsrc=r=44100:cl=stereo -t 2 /tmp/warmup.wav \
      && /opt/demucs/bin/python -m demucs -n "$DEMUCS_MODEL" -d cpu -o /tmp/warmup-out /tmp/warmup.wav \
      && rm -rf /tmp/warmup.wav /tmp/warmup-out; \
    fi

ENV NODE_ENV=production \
    PULSEROOM_ENV=production \
    PULSEROOM_SAME_ORIGIN=1 \
    PULSEROOM_API_PORT=3000 \
    PULSEROOM_STATIC_DIR=/app/dist
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.mjs"]
