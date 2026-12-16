FROM node:24-bookworm-slim AS web-build
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
COPY shared/ /build/shared/
RUN npm run build

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg chromium ca-certificates fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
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
ENV LIVEFLOW_EDITION=cloud LIVEFLOW_HOME=/var/lib/liveflow LIVEFLOW_HOST=0.0.0.0 LIVEFLOW_PORT=3000 FFMPEG_PATH=/usr/bin/ffmpeg CHROME_PATH=/usr/bin/chromium
EXPOSE 3000
VOLUME /var/lib/liveflow
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "app/cloud-server.js"]
