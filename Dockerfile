# syntax=docker/dockerfile:1.7
FROM node:24-bookworm-slim AS web-build
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
COPY shared/ /build/shared/
COPY assets/ /build/assets/
RUN npm run build

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg chromium ca-certificates fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
# NUC9 (Linux amd64). Verify the standalone CPU build before installing.
ADD --checksum=sha256:70775e251eee44c0f2451a1e833326cf8bcbbe304d3e7cd12851e6fce72ef7da https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-unknown-linux-musl /usr/local/bin/deep-filter
RUN chmod 755 /usr/local/bin/deep-filter && deep-filter --help >/dev/null
ENV DEEPFILTER_BIN=/usr/local/bin/deep-filter AUDIO_DENOISE_ENGINE=deepfilter DEEPFILTER_CHUNKS=1
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY app/ ./app/
COPY config/*.js ./config/
COPY shared/ ./shared/
COPY script/ ./script/
COPY utils/ ./utils/
COPY agent/ ./agent/
COPY assets/ ./assets/
COPY --from=web-build /build/web/dist/ ./web/dist/
RUN mkdir -p /var/lib/liveflow && chown node:node /var/lib/liveflow
USER node
RUN mkdir -p /tmp/df-check/out && \
    ffmpeg -v error -f lavfi -i sine=frequency=440:sample_rate=48000:duration=1 /tmp/df-check/test.wav && \
    deep-filter -o /tmp/df-check/out -D /tmp/df-check/test.wav && \
    test -s /tmp/df-check/out/*.wav && rm -r /tmp/df-check
ENV LIVEFLOW_EDITION=cloud LIVEFLOW_HOME=/var/lib/liveflow LIVEFLOW_HOST=0.0.0.0 LIVEFLOW_PORT=3000 FFMPEG_PATH=/usr/bin/ffmpeg CHROME_PATH=/usr/bin/chromium
EXPOSE 3000
VOLUME /var/lib/liveflow
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "app/cloud-server.js"]
