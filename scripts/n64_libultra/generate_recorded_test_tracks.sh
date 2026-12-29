#!/usr/bin/env bash

# Generates the recorded music test tracks in assets/music/recorded with ffmpeg in the
# matthewcpp/framework64_n64_libultra container.  The tracks are committed, run this only to regenerate them.
# Run this on the host (it requires docker):
#   ./scripts/n64_libultra/generate_recorded_test_tracks.sh
#
#   0_scale.ogg   C major scale from C4 up to C5 and back down, one note per second (15 s).  A wrong pitch or speed is
#                 obvious by ear and against desktop, and the track should report stopped after 15 s.
#   1_stereo.ogg  440 Hz in the left channel and 660 Hz in the right (8 s).  N64 downmixes to mono, both should be heard.

set -euo pipefail

IMAGE="${IMAGE:-matthewcpp/framework64_n64_libultra}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUTPUT_DIR="$REPO_ROOT/assets/music/recorded"

mkdir -p "$OUTPUT_DIR"

docker run --rm --platform linux/amd64 \
    -v "$OUTPUT_DIR:/output" \
    "$IMAGE" \
    bash -c '
        set -euo pipefail

        # each note fades in and out over a few milliseconds so that the note changes do not click
        fades="afade=t=in:d=0.01,afade=t=out:st=0.95:d=0.05"

        # semitones above C4 (261.63 Hz) of each note
        filters=""
        inputs=""
        index=0
        for semitones in 0 2 4 5 7 9 11 12 11 9 7 5 4 2 0; do
            frequency=$(awk "BEGIN { printf \"%.2f\", 261.63 * 2 ^ ($semitones / 12) }")
            filters+="aevalsrc=0.5*sin(2*PI*${frequency}*t):s=44100:d=1,${fades}[n${index}];"
            inputs+="[n${index}]"
            index=$((index + 1))
        done
        filters+="${inputs}concat=n=${index}:v=0:a=1"

        ffmpeg -v error -y -filter_complex "$filters" -map_metadata -1 -c:a libvorbis -q:a 6 /output/0_scale.ogg

        ffmpeg -v error -y -f lavfi -i "aevalsrc=0.5*sin(2*PI*440*t)|0.5*sin(2*PI*660*t):s=44100:d=8,afade=t=in:d=0.01,afade=t=out:st=7.95:d=0.05" \
            -map_metadata -1 -c:a libvorbis -q:a 6 /output/1_stereo.ogg

        # ffprobe reads a single input
        for track in /output/0_scale.ogg /output/1_stereo.ogg; do
            echo "$track: $(ffprobe -v error -show_entries stream=channels,sample_rate:format=duration -of compact "$track" | tr "\n" " ")"
        done
    '

echo "Wrote: $(ls "$OUTPUT_DIR")"
