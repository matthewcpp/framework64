#!/usr/bin/env bash

# Generates reference audio bank outputs using the legacy matthewcpp/framework64-audio image.
# These outputs are used to verify that the in-pipeline audio processing produces identical results.
# Run this on the host (it requires docker):
#   ./pipeline/tests/n64_libultra/generate_reference.sh       builds the example banks
#   ./pipeline/tests/n64_libultra/generate_reference.sh gm    only builds the complete General MIDI bank with ic.exe
#
# Output is written to pipeline/tests/n64_libultra/reference/<sound|music>/<bank_name>/
#   - the final .ctl / .tbl / .sbk / .json files produced by the container
#   - job/ contains the intermediate files (.aiff, .table, .aifc, type 0 .mid, .cmp, .ins, winescript.sh)
# Files larger than LARGE_FILE_BYTES and all .aiff files are moved into reference/_local (git ignored) and replaced by a .sha256 file.

set -euo pipefail

IMAGE="${IMAGE:-matthewcpp/framework64-audio}"
LARGE_FILE_BYTES=262144

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
REFERENCE_DIR="$SCRIPT_DIR/reference"
LOCAL_DIR="$REFERENCE_DIR/_local"

# kind name source_dir (relative to the repo root)
BANKS="
sound soundbank1 assets/sound_effects/bank1
sound soundbank2 assets/sound_effects/bank2
sound bomb_omb_sounds assets/examples/collision_test/bomb_omb_battlefield/sounds
music musicbank1 assets/music/bank1
music musicbank2 assets/music/bank2
music bomb_omb_music assets/examples/collision_test/bomb_omb_battlefield/music
"

sha256_of() {
    shasum -a 256 "$1" | cut -d ' ' -f 1
}

# Checks that every file passed exists, the legacy container does not always report failures
require_files() {
    for file in "$@"; do
        if [ ! -f "$file" ]; then
            echo "error: expected output file was not created: $file" >&2
            exit 1
        fi
    done
}

# Moves .aiff files and files over the size limit into the _local directory and writes a .sha256 file in their place
move_large_files() {
    local bank_dir="$1"
    local relative_dir="$2"

    find "$bank_dir" -type f ! -name "*.sha256" | while read -r file; do
        local size
        size=$(wc -c < "$file" | tr -d ' ')
        # .aiff files are raw PCM that is only compared locally, so they are never committed
        if [ "$size" -gt "$LARGE_FILE_BYTES" ] || [[ "$file" == *.aiff ]]; then
            local relative_path="${file#"$bank_dir"/}"
            local local_path="$LOCAL_DIR/$relative_dir/$relative_path"
            mkdir -p "$(dirname "$local_path")"
            sha256_of "$file" > "$file.sha256"
            mv "$file" "$local_path"
        fi
    done
}

build_bank() {
    local kind="$1"
    local name="$2"
    local source_dir="$REPO_ROOT/$3"
    local bank_dir="$REFERENCE_DIR/$kind/$name"
    local job_dir="$bank_dir/job"

    echo "== Building $kind bank: $name from $3"

    rm -rf "$bank_dir" "$LOCAL_DIR/$kind/$name"
    mkdir -p "$job_dir"

    local docker_args=(run --rm --platform linux/amd64 -v "$source_dir:/src:ro" -v "$bank_dir:/dest" -v "$job_dir:/job")

    if [ "$kind" = "sound" ]; then
        docker "${docker_args[@]}" "$IMAGE" create_sound_bank "$name"
        require_files "$bank_dir/$name.ctl" "$bank_dir/$name.tbl" "$bank_dir/$name.json" "$job_dir/$name.ins"
    else
        # The filtered instrument file is written next to the general midi bank inside the container, copy it out to the job dir
        docker "${docker_args[@]}" --entrypoint bash "$IMAGE" -c 'cd / && /fw64/entrypoint.sh create_sequence_bank "$0" && cp "/fw64/n64_gm/$0.ins" /job/' "$name"
        require_files "$bank_dir/$name.ctl" "$bank_dir/$name.tbl" "$bank_dir/$name.sbk" "$bank_dir/$name.json" "$job_dir/$name.ins"
    fi

    # Every input should have produced a compressed intermediate file
    local expected_ext="aifc"
    if [ "$kind" = "music" ]; then expected_ext="cmp"; fi
    local input_count compressed_count
    input_count=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).length)' "$bank_dir/$name.json")
    compressed_count=$(find "$job_dir" -name "*.$expected_ext" | wc -l | tr -d ' ')
    if [ "$input_count" != "$compressed_count" ]; then
        echo "error: $name lists $input_count inputs but $compressed_count .$expected_ext files were created" >&2
        exit 1
    fi

    move_large_files "$bank_dir" "$kind/$name"
}

# Compiles the complete General MIDI bank with ic.exe, this exercises every instrument, sound and shared sample
build_gm_bank() {
    local bank_dir="$REFERENCE_DIR/gm/n64_gm"

    echo "== Building the complete General MIDI bank"
    rm -rf "$bank_dir" "$LOCAL_DIR/gm/n64_gm"
    mkdir -p "$bank_dir"

    docker run --rm --platform linux/amd64 -v "$bank_dir:/dest" --entrypoint bash "$IMAGE" \
        -c 'cd /fw64/n64_gm && wine /fw64/sgi2pc/tool/ic.exe -On64_gm n64_gm.ins && cp n64_gm.ctl n64_gm.tbl /dest/'
    require_files "$bank_dir/n64_gm.ctl" "$bank_dir/n64_gm.tbl"

    {
        echo "# Complete General MIDI bank reference"
        echo
        echo "Generated by \`generate_reference.sh gm\` using \`ic.exe\` in the legacy \`$IMAGE\` container. Do not edit by hand."
        echo
        echo "- Generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
        echo "- Image ID: \`$(docker image inspect --format '{{.Id}}' "$IMAGE")\`"
        echo "- Image digest: \`$(docker image inspect --format '{{join .RepoDigests ", "}}' "$IMAGE")\`"
    } > "$bank_dir/README.md"

    move_large_files "$bank_dir" "gm/n64_gm"
    echo "Reference outputs written to $bank_dir"
}

mkdir -p "$REFERENCE_DIR"

if [ "${1:-}" = "gm" ]; then
    build_gm_bank
    exit 0
fi

echo "$BANKS" | while read -r kind name source_dir; do
    if [ -n "$kind" ]; then
        build_bank "$kind" "$name" "$source_dir"
    fi
done

{
    echo "# n64_libultra audio reference outputs"
    echo
    echo "Generated by \`generate_reference.sh\` using the legacy \`$IMAGE\` container. Do not edit by hand."
    echo
    echo "- Generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "- Image ID: \`$(docker image inspect --format '{{.Id}}' "$IMAGE")\`"
    echo "- Image digest: \`$(docker image inspect --format '{{join .RepoDigests ", "}}' "$IMAGE")\`"
    echo
    echo "Files larger than $LARGE_FILE_BYTES bytes and all \`.aiff\` files are stored in \`_local/\` (not committed) and replaced by a \`.sha256\` file."
    echo
    echo "## Bank contents (in container processing order)"
    echo "$BANKS" | while read -r kind name source_dir; do
        if [ -n "$kind" ]; then
            echo "- $kind/$name (\`$source_dir\`): $(node -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1]))))' "$REFERENCE_DIR/$kind/$name/$name.json")"
        fi
    done
} > "$REFERENCE_DIR/README.md"

echo "Reference outputs written to $REFERENCE_DIR"
du -sh "$REFERENCE_DIR" "$LOCAL_DIR" 2>/dev/null || true
