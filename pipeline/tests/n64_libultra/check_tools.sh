#!/usr/bin/env bash

# Runs inside the n64_libultra container (see scripts/n64_libultra/check_audio.sh).
# Re-runs each native audio tool used by the pipeline on the reference intermediate files produced by the legacy
# audio container and compares the results.  Each tool is fed reference inputs so that a difference can be attributed
# to a single tool.  Known, expected differences from the legacy Windows tools are ignored:
#   - tabledesign.exe wrote CRLF line endings
#   - ADPCMENC.EXE filled the AIFC INST chunk with uninitialized memory

set -uo pipefail

REFERENCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/reference"
WORK_DIR="$(mktemp -d)"
IRIX_ROOT=/opt/crashsdk/irix

pass_count=0
fail_count=0

sha256_of() {
    sha256sum "$1" | cut -d ' ' -f 1
}

# Prints the path of a reference file, which may be committed or stored in _local
reference_file() {
    if [ -f "$REFERENCE_DIR/$1" ]; then
        echo "$REFERENCE_DIR/$1"
    elif [ -f "$REFERENCE_DIR/_local/$1" ]; then
        echo "$REFERENCE_DIR/_local/$1"
    fi
}

report() {
    local label="$1" matches="$2"
    if [ "$matches" = "yes" ]; then
        echo "PASS  $label"
        pass_count=$((pass_count + 1))
    else
        echo "DIFF  $label: $matches"
        fail_count=$((fail_count + 1))
    fi
}

# Exact comparison against a reference file
compare_bytes() {
    local produced="$1" reference
    reference="$(reference_file "$2")"
    if [ ! -f "$produced" ]; then echo "no output produced"; return; fi
    if [ "$(sha256_of "$produced")" = "$(sha256_of "$reference")" ]; then echo "yes"; else echo "$(wc -c < "$produced") bytes, reference $(wc -c < "$reference") bytes"; fi
}

# Text comparison ignoring carriage returns in the reference
compare_text() {
    local produced="$1" reference
    reference="$(reference_file "$2")"
    if [ ! -f "$produced" ]; then echo "no output produced"; return; fi
    if cmp -s "$produced" <(tr -d '\r' < "$reference"); then echo "yes"; else echo "contents differ"; fi
}

# AIFC comparison of every chunk except INST
compare_aifc() {
    local produced="$1" reference
    reference="$(reference_file "$2")"
    if [ ! -f "$produced" ]; then echo "no output produced"; return; fi
    node -e '
        const fs = require("fs");
        function chunks(path) {
            const data = fs.readFileSync(path);
            const result = [];
            for (let offset = 12; offset < data.length;) {
                const id = data.toString("latin1", offset, offset + 4);
                const size = data.readUInt32BE(offset + 4);
                if (id !== "INST") result.push(id + ":" + data.subarray(offset + 8, offset + 8 + size).toString("hex"));
                offset += 8 + size + (size & 1);
            }
            return result.join("\n");
        }
        console.log(chunks(process.argv[1]) === chunks(process.argv[2]) ? "yes" : "chunks other than INST differ");
    ' "$produced" "$reference"
}

json_list() {
    node -e 'for (const item of JSON.parse(require("fs").readFileSync(process.argv[1]))) console.log(item)' "$1"
}

echo "=== Tool information"
for tool in tabledesign vadpcm_enc qemu-irix ffmpeg; do
    tool_path="$(command -v $tool)"
    echo "-- $tool: $tool_path  package: $(dpkg -S "$tool_path" 2>/dev/null | cut -d: -f1)"
done
echo "-- midicomp: $IRIX_ROOT/usr/sbin/midicomp  package: $(dpkg -S "$IRIX_ROOT/usr/sbin/midicomp" 2>/dev/null | cut -d: -f1)"
echo "-- GM bank: $FW64_N64_GM_DIR ($(find "$FW64_N64_GM_DIR/sounds" -name '*.aifc' | wc -l) samples)"

echo
echo "=== Sound banks"
for bank_dir in "$REFERENCE_DIR"/sound/*/; do
    bank="$(basename "$bank_dir")"
    job="sound/$bank/job"
    out="$WORK_DIR/sound/$bank"
    mkdir -p "$out"

    while IFS= read -r name; do
        aiff="$(reference_file "$job/$name.aiff")"
        if [ -z "$aiff" ]; then
            report "$bank/$name" "reference $name.aiff not found (it is stored in _local, rerun generate_reference.sh)"
            continue
        fi

        tabledesign "$aiff" > "$out/$name.table" 2> "$out/$name.tabledesign.log"
        report "$bank/$name tabledesign" "$(compare_text "$out/$name.table" "$job/$name.table")"

        # encode using the reference table so that a tabledesign difference does not carry over
        vadpcm_enc -c "$(reference_file "$job/$name.table")" "$aiff" "$out/$name.aifc" > "$out/$name.vadpcm_enc.log" 2>&1
        report "$bank/$name vadpcm_enc" "$(compare_aifc "$out/$name.aifc" "$job/$name.aifc")"
    done < <(json_list "$bank_dir/$bank.json")
done

echo
echo "=== Music banks"
for bank_dir in "$REFERENCE_DIR"/music/*/; do
    bank="$(basename "$bank_dir")"
    job="music/$bank/job"
    out="$WORK_DIR/music/$bank"
    mkdir -p "$out"

    while IFS= read -r name; do
        qemu-irix -silent -L "$IRIX_ROOT" "$IRIX_ROOT/usr/sbin/midicomp" "$(reference_file "$job/$name.mid")" "$out/$name.cmp" > "$out/$name.midicomp.log" 2>&1
        report "$bank/$name midicomp" "$(compare_bytes "$out/$name.cmp" "$job/$name.cmp")"
    done < <(json_list "$bank_dir/$bank.json")
done

echo
echo "=== Summary: $pass_count passed, $fail_count failed or differ"
if [ -n "${KEEP_OUTPUT:-}" ]; then
    cp -r "$WORK_DIR" "$KEEP_OUTPUT"
    echo "Tool outputs and logs copied to $KEEP_OUTPUT"
fi

[ "$fail_count" -eq 0 ]
