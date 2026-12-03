# PINNOW embedded 3DStreet editor: a static build served by nginx.
#
#   docker build -f pinnow/Dockerfile \
#     --build-arg PINNOW_PARENT_ORIGINS=https://www.pinnow.online \
#     --build-arg PINNOW_ENGINE_REF=$(git rev-parse --short HEAD) -t pinnow-street .
#
# The Firebase values below are inert placeholders: the embed build never signs in
# and never talks to Firebase. pinnow/build.mjs refuses the upstream project ids.
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
ARG PINNOW_PARENT_ORIGINS
ARG PINNOW_ENGINE_REF=unknown
RUN test -n "$PINNOW_PARENT_ORIGINS" \
 && printf '%s\n' \
    'FIREBASE_API_KEY=pinnow-embed-unused' \
    'FIREBASE_AUTH_DOMAIN=pinnow-embed-unused.invalid' \
    'FIREBASE_PROJECT_ID=pinnow-embed-unused' \
    'FIREBASE_STORAGE_BUCKET=pinnow-embed-unused.invalid' \
    'FIREBASE_MESSAGING_SENDER_ID=0' \
    'FIREBASE_APP_ID=pinnow-embed-unused' \
    'PINNOW_EMBED=true' > config/.env.pinnow \
 && PINNOW_PARENT_ORIGINS="$PINNOW_PARENT_ORIGINS" PINNOW_ENGINE_REF="$PINNOW_ENGINE_REF" node pinnow/build.mjs

FROM nginx:1.27-alpine
# Space-separated origins for frame-ancestors (same list as the build argument).
ENV PORT=8080 FRAME_ANCESTORS=""
RUN rm -f /etc/nginx/conf.d/default.conf
COPY pinnow/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /src/pinnow-dist /usr/share/nginx/html
# AGPL-3.0 section 13: the corresponding source is offered at the fork URL below.
RUN echo "Source: https://github.com/cryptomancer1257/3dstreet/tree/feature/pinnow-integration" > /usr/share/nginx/html/SOURCE.txt
