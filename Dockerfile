# PulseRoom: one container = screen + API + analysis worker.
#
#   stage "web":  builds the screen (src/ → dist/) with Vite
#   final stage:  Node API (server/) + ffmpeg/yt-dlp, serves dist/ for every non-/api path
#
# Persistence comes from environment variables (see docs/DEPLOY.md):
#   DATABASE_URL                 songs / jobs   (missing → JSON file inside the container)
#   MANUS_API_URL + MANUS_API_KEY audio files    (missing → local disk inside the container)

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

ENV NODE_ENV=production \
    PULSEROOM_ENV=production \
    PULSEROOM_SAME_ORIGIN=1 \
    PULSEROOM_API_PORT=3000 \
    PULSEROOM_STATIC_DIR=/app/dist
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.mjs"]
