# Overlay fork build on the upstream release image. Paths verified against ghcr.io/immich-app/immich-server:v3.3.5:
#   server dist -> /usr/src/app/server/dist, web build -> /build/www (there is no /usr/src/app/www).
# Build context is a temp dir with dist/ (server/dist) and www/ (web/build); see build-fork-image.sh.
FROM ghcr.io/immich-app/immich-server:v3.3.5
RUN rm -rf /usr/src/app/server/dist /build/www
COPY dist/ /usr/src/app/server/dist/
COPY www/ /build/www/
ARG FORK_FEATURE=unknown
ARG FORK_COMMIT=unknown
ARG FORK_BRANCH=unknown
ARG BUILD_DATE=unknown
LABEL local.immich.feature=${FORK_FEATURE} local.immich.commit=${FORK_COMMIT} local.immich.branch=${FORK_BRANCH} local.immich.built=${BUILD_DATE}
