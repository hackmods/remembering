# Remembering: one Node process, SQLite, files on disk.
# Everything it saves lives in /data: put a volume there, or a folder that uid 1000 can write to.

FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-trixie-slim
# ffmpeg: video and voice memos. libheif-examples + the libde265 plugin: iPhone HEIC photos
# (the plugin is the HEVC decoder, which --no-install-recommends would otherwise skip).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libheif-examples libheif-plugin-libde265 ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data MALLOC_ARENA_MAX=2
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json server.js ./
COPY lib ./lib
COPY views ./views
COPY public ./public
COPY scripts ./scripts
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
# 200 unless the database is dead: low disk must not restart-loop the container.
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
