#!/usr/bin/env bash
set -euo pipefail

docker_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$docker_dir/../.." && pwd)"
image="abeoncode-build:local"

if [ -n "${REBUILD_IMAGE:-}" ] || ! docker image inspect "$image" >/dev/null 2>&1; then
  docker build -t "$image" "$docker_dir"
fi

exec docker run --rm --cpus "${BUILD_CPUS:-6}" --memory "${BUILD_MEMORY:-9g}" \
  --user "$(id -u):$(id -g)" \
  -v "${CARGO_VOLUME:-abeoncode-cargo}:/cargo" \
  -v "${TARGET_VOLUME:-abeoncode-target}:/target" \
  -v "$repo_root:$repo_root" \
  -w "$repo_root/DesktopApp/src-tauri" \
  "$image" cargo "$@"
