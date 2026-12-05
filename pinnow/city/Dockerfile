# PINNOW street worker: the embed editor build plus headless Chromium behind a bounded NDJSON HTTP service.
#
#   git submodule update --init assets
#   docker build -f pinnow/city/Dockerfile -t pinnow-street-worker .
#   docker run -d --init -e STREET_WORKER_KEY -p 127.0.0.1:8080:8080 --restart unless-stopped --cpus 2 --memory 3g --pids-limit 256 --shm-size=512m pinnow-street-worker
#
# --restart unless-stopped matters: a worker that exits (uncaught exception, OOM kill) must come back by itself. --init
# reaps the Chromium processes that outlive a crashed page; without it they pile up as zombies under the Node process.
# The editor is built for the one parent origin the harness uses (a page this process serves itself on loopback);
# nothing else may frame it. Chromium software-renders (SwiftShader), so no GPU is needed.
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN test -s assets/LICENSE && test -d assets/materials && printf '%s\n' \
    'FIREBASE_API_KEY=pinnow-embed-unused' \
    'FIREBASE_AUTH_DOMAIN=pinnow-embed-unused.invalid' \
    'FIREBASE_PROJECT_ID=pinnow-embed-unused' \
    'FIREBASE_STORAGE_BUCKET=pinnow-embed-unused.invalid' \
    'FIREBASE_MESSAGING_SENDER_ID=0' \
    'FIREBASE_APP_ID=pinnow-embed-unused' \
    'PINNOW_EMBED=true' > config/.env.pinnow \
 && PINNOW_PARENT_ORIGINS=http://127.0.0.1:3399 PINNOW_ENGINE_REF=street-worker node pinnow/build.mjs

FROM mcr.microsoft.com/playwright:v1.61.1-noble@sha256:5b8f294aff9041b7191c34a4bab3ac270157a28774d4b0660e9743297b697e48
ENV NODE_ENV=production PORT=8080 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY pinnow/city/package.json pinnow/city/package-lock.json ./pinnow/city/
RUN cd pinnow/city && npm ci --omit=dev --no-audit --no-fund
COPY pinnow/city/*.mjs pinnow/city/osm-street-adapter.js ./pinnow/city/
COPY src/tested ./src/tested
COPY --from=build /src/pinnow-dist ./pinnow-dist
USER pwuser
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>{if(!r.ok)process.exit(1)},()=>process.exit(1))"]
CMD ["node", "pinnow/city/server.mjs"]
