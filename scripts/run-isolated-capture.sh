#!/usr/bin/env bash
# Run live inventory inside a prebuilt image.
# The capture container is attached only to an internal Docker network, so it
# has no default route. Node reaches the site through the egress proxy on that
# network. The proxy is the only process that can route outward, and it connects
# only to public addresses on ports 80 and 443.
#
# Full browser capture is not supported on the OrbStack 29.8.2 configuration
# used for development. Docker's default seccomp profile blocks the user
# namespace Chromium's sandbox needs, and this runner will not turn the sandbox
# off. A browser capture fails closed until that sandbox can start.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUTPUT_DIR="${1:-}"
shift || true

if [[ -z "${OUTPUT_DIR}" || "$#" -lt 1 ]]; then
  echo "Usage: $0 <output-dir> <url> [website-capture options...]" >&2
  echo "Example: $0 /tmp/capture-out https://example.test/ --inventory-only" >&2
  echo "Do not pass -o/--output. The output directory is the first argument." >&2
  exit 1
fi

if [[ "$(id -u)" -eq 0 ]]; then
  echo "Refusing to run the capture container as root." >&2
  exit 1
fi

mkdir -p "$OUTPUT_DIR"
REAL_OUT="$(realpath "$OUTPUT_DIR")"
REAL_ROOT="$(realpath "$ROOT")"
REAL_HOME="$(realpath "$HOME")"
if [[ "$REAL_OUT" == "$REAL_ROOT" || "$REAL_OUT" == "$REAL_ROOT"/* ]]; then
  echo "Refusing to mount the repository as the output directory." >&2
  exit 1
fi
if [[ "$REAL_OUT" == "$REAL_HOME" ]]; then
  echo "Refusing to mount the home directory." >&2
  exit 1
fi
walk="$REAL_OUT"
while [[ "$walk" != "/" ]]; do
  if [[ -e "$walk/.git" ]]; then
    echo "Refusing to use a Git working tree as output: $walk" >&2
    exit 1
  fi
  walk="$(dirname "$walk")"
done
chmod 777 "$REAL_OUT"

IMAGE="website-capture:0.1.0"
docker build -t "$IMAGE" "$ROOT"

RUN_ID="$$"
NET_INT="wc-int-${RUN_ID}"
NET_EG="wc-eg-${RUN_ID}"
PROXY_NAME="wc-proxy-${RUN_ID}"

cleanup() {
  docker rm -f "$PROXY_NAME" >/dev/null 2>&1 || true
  docker network rm "$NET_INT" "$NET_EG" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create --internal --ipv6=false "$NET_INT" >/dev/null
docker network create --ipv6=false "$NET_EG" >/dev/null

docker run -d --name "$PROXY_NAME" \
  --init \
  --read-only \
  --cap-drop=ALL \
  --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" \
  --tmpfs /tmp:rw,nosuid,size=64m \
  --memory=512m \
  --cpus=1 \
  --pids-limit=128 \
  --network "$NET_INT" \
  "$IMAGE" \
  node /app/dist/proxy/egress-proxy.js --listen 0.0.0.0:8080 >/dev/null

docker network connect "$NET_EG" "$PROXY_NAME"

for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if docker logs "$PROXY_NAME" 2>&1 | grep -q "egress proxy listening"; then
    break
  fi
  sleep 0.25
done
docker logs "$PROXY_NAME" 2>&1 | grep -q "egress proxy listening"

PROXY_IP="$(docker inspect -f "{{(index .NetworkSettings.Networks \"${NET_INT}\").IPAddress}}" "$PROXY_NAME")"
if [[ -z "$PROXY_IP" ]]; then
  echo "Egress proxy did not receive an internal address." >&2
  exit 1
fi

docker run --rm \
  --init \
  --read-only \
  --cap-drop=ALL \
  --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" \
  --shm-size=256m \
  --tmpfs /tmp:rw,nosuid,size=256m \
  --memory=2g \
  --cpus=2 \
  --pids-limit=256 \
  --network "$NET_INT" \
  -e HOME=/tmp \
  -e TMPDIR=/tmp \
  -e XDG_CACHE_HOME=/tmp \
  -e XDG_CONFIG_HOME=/tmp \
  -v "$REAL_OUT:/output:rw" \
  "$IMAGE" \
  node /app/dist/cli.js "$@" --egress-proxy "http://${PROXY_IP}:8080" -o /output
