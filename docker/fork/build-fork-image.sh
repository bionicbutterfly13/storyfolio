#!/usr/bin/env bash
# Build the overlay fork image: compile server + web locally, copy outputs onto ghcr.io/immich-app/immich-server:v3.3.5.
# Usage: docker/fork/build-fork-image.sh <tag> [feature]     e.g. docker/fork/build-fork-image.sh immich-fork:page-text page-text
# Run from the repo root. Uses local node_modules binaries only (no pnpm run/exec).
set -euo pipefail

TAG="${1:?usage: $0 <tag> [feature]}"
REPO_ROOT="$(git rev-parse --show-toplevel)"
[ "$(pwd -P)" = "$(cd "$REPO_ROOT" && pwd -P)" ] || { echo "run from repo root: $REPO_ROOT" >&2; exit 1; }

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
COMMIT="$(git rev-parse --short=9 HEAD)"
git diff --quiet HEAD || COMMIT="${COMMIT}-dirty"
FEATURE="${2:-${BRANCH##*/}}"
BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "==> sdk (packages/sdk, required by web via workspace link)"
(cd packages/sdk && ./node_modules/.bin/tsc)

echo "==> server"
(cd server && ./node_modules/.bin/nest build)

echo "==> web"
(cd web && ./node_modules/.bin/vite build)

[ -f server/dist/main.js ] || { echo "server/dist/main.js missing" >&2; exit 1; }
[ -f web/build/index.html ] || { echo "web/build/index.html missing" >&2; exit 1; }

# Small context: root .dockerignore excludes **/dist and **/build, so stage outputs in a temp dir.
CTX="$(mktemp -d "${TMPDIR:-/tmp}/immich-fork-ctx.XXXXXX")"
trap 'rm -rf "$CTX"' EXIT
cp -R server/dist "$CTX/dist"
cp -R web/build "$CTX/www"
cp docker/fork/Dockerfile "$CTX/Dockerfile"

echo "==> docker build $TAG (context $CTX)"
docker build -f "$CTX/Dockerfile" -t "$TAG" \
  --build-arg FORK_FEATURE="$FEATURE" \
  --build-arg FORK_COMMIT="$COMMIT" \
  --build-arg FORK_BRANCH="$BRANCH" \
  --build-arg BUILD_DATE="$BUILD_DATE" \
  "$CTX"

docker image inspect "$TAG" --format '{{.Id}} {{json .Config.Labels}}'
