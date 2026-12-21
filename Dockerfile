# Build stage
ARG BASE_IMAGE_REGISTRY=docker.io
FROM ${BASE_IMAGE_REGISTRY}/library/node:26 AS build
WORKDIR /src
COPY . ./

# Node 25 and later ship neither corepack nor yarn, so install corepack to
# provide the yarn version pinned in package.json.
RUN npm install --global corepack@0.37.0 && corepack enable
RUN yarn install --immutable

RUN yarn run web:build:prod

# Release stage
FROM ${BASE_IMAGE_REGISTRY}/library/caddy:2.10.2-alpine
ARG SOURCE_REVISION
LABEL org.opencontainers.image.source="https://github.com/KonboiOne/lichtblick" \
      org.opencontainers.image.revision="${SOURCE_REVISION}" \
      org.opencontainers.image.version="1.32.1"

RUN cp /usr/bin/caddy /usr/local/bin/caddy
WORKDIR /src
COPY --from=build /src/web/.webpack ./
COPY Caddyfile /etc/caddy/Caddyfile

EXPOSE 8080
USER 10001:10001
CMD ["/usr/local/bin/caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
