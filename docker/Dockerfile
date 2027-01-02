# syntax=docker/dockerfile:1

# Base images are pinned by digest (multi-arch index) as well as tag, so a
# rebuild cannot pick up a different image. Bump the tag and digest together.

# Compile JS on the native builder. Vite/Rolldown SIGILL under QEMU arm64 (CI exit 132).
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build

WORKDIR /app

COPY package.json package-lock.json tsconfig.json vite.config.ts ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build

# npm picks the target's prebuilt binaries by name and nothing is compiled, so the native builder
# installs them for either architecture: under QEMU the same install takes about five times as long.
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS prod-deps

ARG TARGETARCH

WORKDIR /app

COPY package.json package-lock.json ./
RUN case "$TARGETARCH" in amd64) cpu=x64 ;; arm64) cpu=arm64 ;; *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; esac \
	&& npm ci --omit=dev --ignore-scripts --os=linux --cpu="$cpu" --libc=musl

FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS runtime

COPY --from=node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f /usr/local/bin/node /usr/local/bin/node

# BODY_SIZE_LIMIT: the largest request the app accepts is one sync round, capped at
# 17,000,000 bytes (a 16 MB envelope plus 1 MB of JSON, src/routes/api/sync/v2/delta).
# 18M is 18,874,368 bytes: just above that, so the app's own cap decides.
ENV NODE_ENV=production \
	HOST=0.0.0.0 \
	PORT=3000 \
	BODY_SIZE_LIMIT=18M

WORKDIR /app

COPY --from=build --chown=node:node /app/build ./build
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/package.json ./package.json
RUN apk add --no-cache libstdc++ libgcc \
	&& addgroup -g 1000 -S node \
	&& adduser -S -D -H -u 1000 -G node node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3000}/health/ready`).then(response => { if (!response.ok) process.exit(1); }).catch(() => process.exit(1))"]

USER node
CMD ["node", "build"]
