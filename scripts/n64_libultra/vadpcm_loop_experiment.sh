#!/usr/bin/env bash

# Runs the vadpcm_enc loop experiment inside the matthewcpp/framework64_n64_libultra container.
# Run this on the host (it requires docker):
#   ./scripts/n64_libultra/vadpcm_loop_experiment.sh
# The encoded files and report.json are written to build_n64_libultra/loop_experiment for inspection.

set -euo pipefail

IMAGE="${IMAGE:-matthewcpp/framework64_n64_libultra}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUTPUT_DIR="$REPO_ROOT/build_n64_libultra/loop_experiment"

rm -rf "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR"

docker run --rm --platform linux/amd64 \
    -v "$REPO_ROOT/pipeline:/opt/framework64/pipeline:ro" \
    -v "$REPO_ROOT/scripts/n64_libultra:/opt/framework64/scripts:ro" \
    -v "$OUTPUT_DIR:/experiment_output" \
    "$IMAGE" \
    node /opt/framework64/scripts/vadpcm_loop_experiment.js /opt/framework64/pipeline /experiment_output
