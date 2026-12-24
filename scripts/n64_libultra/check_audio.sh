#!/usr/bin/env bash

# Runs the n64_libultra audio checks inside the matthewcpp/framework64_n64_libultra container.
# Run this on the host (it requires docker):
#   ./scripts/n64_libultra/check_audio.sh
# Tool outputs and logs are copied to build_n64_libultra/audio_check for inspection.

set -euo pipefail

IMAGE="${IMAGE:-matthewcpp/framework64_n64_libultra}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUTPUT_DIR="$REPO_ROOT/build_n64_libultra/audio_check"

rm -rf "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR"

echo "Image: $IMAGE ($(docker image inspect --format '{{.Id}}' "$IMAGE"))"

docker run --rm --platform linux/amd64 \
    -v "$REPO_ROOT/pipeline:/opt/framework64/pipeline" \
    -v "$REPO_ROOT/assets:/assets:ro" \
    -v "$OUTPUT_DIR:/check_output" \
    -e KEEP_OUTPUT=/check_output/tools \
    "$IMAGE" \
    bash /opt/framework64/pipeline/tests/n64_libultra/check_tools.sh
