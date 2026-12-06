#!/usr/bin/env bash
set -euo pipefail

# Run website-capture inside a disposable Playwright container with no host mounts
# except the output directory you provide. Builds the project on the host first.

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUTPUT_DIR="${1:-}"
shift || true

if [[ -z "$OUTPUT_DIR" ]]; then
  echo "Usage: $0 <output-dir> [website-capture args...]" >&2
  echo "Example: $0 /tmp/capture-out https://example.test/ --inventory-only" >&2
  exit 1
fi

mkdir -p "$OUTPUT_DIR"

docker run --rm \
  --init \
  --ipc=host \
  --cap-drop=ALL \
  --security-opt no-new-privileges \
  --network=bridge \
  -e WEBSITE_CAPTURE_ISOLATED=1 \
  -v "$OUTPUT_DIR:/capture-output:rw" \
  -v "$ROOT:/work:ro" \
  -w /work \
  mcr.microsoft.com/playwright:v1.49.1-jammy \
  bash -lc "npm ci && npm run build && node dist/cli.js \"\$@\" -o /capture-output" -- "$@"