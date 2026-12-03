FROM node:26-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN npm install -g pnpm@11.25.0 \
  && pnpm install --prod --frozen-lockfile
COPY server ./server

ENV NODE_ENV=production \
    PULSEROOM_ENV=production \
    PULSEROOM_SAME_ORIGIN=1 \
    PULSEROOM_API_PORT=3000
EXPOSE 3000

CMD ["node", "server/index.mjs"]
