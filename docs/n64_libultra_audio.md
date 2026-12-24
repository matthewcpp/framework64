# n64_libultra Audio Pipeline: Investigation and Decisions

This document records how we decided to retire the
[framework64-audio-container](https://github.com/matthewcpp/framework64-audio-container) (the `matthewcpp/framework64-audio`
Docker image) and fold its work into the n64_libultra pipeline. It covers what we investigated, what we
found, and what we decided along the way. It is updated at the end of each phase.

Status: **Phase 0 and Phase 1 complete. Intended changes 1–5 complete. Retiring the container repo is pending. Phase 3 (runtime fixes) complete. Open follow-ups: Step 3b (reclaim audio memory), retiring the container repo, and the SoundFont custom bank phase.**

## Background: the original architecture

The n64_libultra pipeline runs on the host. `pipeline/n64_libultra/SoundBankProcessor.js` and
`MusicBankProcessor.js` call `docker run matthewcpp/framework64-audio <create_sound_bank|create_sequence_bank> <name>`
with the source directory mounted at `/src` and a temp directory at `/dest`. Inside the container, Node scripts
run these tools:

| Step | Tool | Kind |
|---|---|---|
| Any format to mono 16-bit AIFF (sound banks) | `snd2aiff` | Own C++ (libsndfile) |
| Build a VADPCM predictor codebook | `tabledesign.exe` | SGI tool under Wine |
| VADPCM encode to `.aifc` | `ADPCMENC.EXE` | SGI tool under Wine |
| Bank JSON to `.ins`, filtering the GM bank to the instruments the MIDIs use | `json2ins` | Own C++ |
| `.ins` to `.ctl`/`.tbl` | `ic.exe` | SGI tool under Wine |
| MIDI type 1 to type 0 | `MIDICVT.EXE` | SGI tool under Wine |
| MIDI to compact sequence | `midicomp.exe` | SGI tool under Wine |
| Pack sequences into `.sbk` | `SBC.EXE` | SGI tool under Wine |

The pipeline then wraps the outputs in framework64's own `.soundbank`, `.instrumentbank` and `.musicbank` files
and writes `sound_bank_<name>.h` / `music_bank_<name>.h` index headers.

### What `json2ins` does
It is only used for music banks.
1. It loads `n64_gm.json`, the N64 General MIDI bank in JSON form: 128 programs, 129 instruments, 294 sounds and
   keymaps, and 18 envelopes. Program 128 is the drum kit (`Standard_Kit`, set as `percussionDefault`).
2. It replays each type-0 MIDI and tracks the current program on each channel. Every channel starts on program 0,
   except channel 10, which starts on the drum kit.
3. For each note-on, it picks the first sound in the channel's instrument whose keymap covers the note and velocity,
   and marks that sound, its keymap, envelope and instrument as needed.
4. It writes a `.ins` containing only the marked objects, keeping each `instrument [program]` slot so program
   numbers still match. `ic` then builds a `.ctl`/`.tbl` containing only the samples the songs need.

Sound banks don't use `json2ins`. `sound_bank_data.js` generates a one-instrument bank in the same JSON form.

## Goals
- Retire the audio container repo and image completely.
- Run the n64_libultra pipeline inside the `matthewcpp/framework64_n64_libultra` container (this was a TODO in
  `pipeline/RunInDocker.js`). That also removes the need to run docker from inside a container.
- Fix the audio bugs seen in practice: SFX at the wrong pitch, unreliable sound status/stop, and music problems
  (wrong instruments, wrong tempo, unreliable start/stop).
- Keep NuSystem (`nualsgi`) for now, but it should be retired later, so the pipeline sticks to libultra-level
  formats (`.ctl`/`.tbl`, compact sequences) and adds no new NuSystem coupling.

## Investigation results

### Tools already in the n64_libultra image
Running `dpkg -L`/`ls` in `matthewcpp/framework64_n64_libultra` showed that all six SGI tools are already there,
pulled in as dependencies:

| Tool | Package | Implementation |
|---|---|---|
| `/usr/bin/tabledesign`, `/usr/bin/vadpcm_enc`, `/usr/bin/vadpcm_dec` | `vadpcm-tools` 1.0.3 | Native ELF; usage `tabledesign [-o order -s bits -t thresh -i refine_iter -f frame_size] aifcfile`, `vadpcm_enc [-t -l min_loop_length] -c codebook aifcfile compressedfile` |
| `/opt/crashsdk/bin/ic` | `vadpcm-tools` 1.0.3 | `sh` wrapper that runs the original IRIX binary via `qemu-irix` |
| `/opt/crashsdk/bin/midicvt` | `n64-midi-tools` 1.0.1 | Native ELF, usage `[-v] [-s] [-o] <infile> <outfile>` |
| `/opt/crashsdk/bin/midicomp` | `n64-midi-tools` 1.0.1 | `sh` wrapper around the IRIX binary via `qemu-irix` |
| `/opt/crashsdk/bin/sbc` | `n64-midi-tools` 1.0.1 | Python 3 port, usage `-o outfile file1 file2 ...` (lowercase `-o`, where `SBC.EXE` used `-O`) |
| `midiprint`, `midistat` | `n64-midi-tools` 1.0.1 | MIDI debugging helpers |

Notes:
- The `qemu-irix` wrappers pass `$@` unquoted, so arguments containing spaces get split. Two example MIDIs have
  spaces in their names (`erudnext 7.mid`, `freportn 5.mid`), so the pipeline calls `qemu-irix` directly with an
  argument array.
- The existing `.ins` files use no PC-only `ic` syntax (`//` comments, `#include`, `loopCount`, time units,
  backslash paths), so the IRIX `ic` accepts them as they are.
- The image builds from Ubuntu noble under amd64 emulation on Apple Silicon. `qemu-irix` adds a second emulation
  layer, which is acceptable for small inputs.
- The Dockerfile removes the apt lists, so we can't tell whether the crashoveride95 repo keeps old package
  versions. Package versions are **not** pinned; the reference-output tests detect any change in tool
  behaviour instead.

### Bugs and risks found
Pipeline and container:
- **SFX bank sample rate:** `snd2aiff` keeps each file's sample rate, but the bank is hard-coded to
  `sampleRate: 44100`. libultra applies one rate to the whole bank, so SFX at other rates play at the wrong pitch.
- **json2ins and channel 10:** a program change on channel 10 (the GM drum channel) makes drum notes resolve
  against a melodic instrument, so the drum sounds are left out of the bank. Three of the eight example MIDIs do
  this: `freportn 5.mid` (program 51), `gfaydark.mid` (48) and `bomb_omb.mid` (0). We still need to check how
  libultra's compact sequence player handles a program change on channel 10 at runtime.
- **json2ins edge cases:** if no notes match, it writes the *entire* GM bank (8.9 MB). Notes outside every keymap
  range are skipped without a warning.
- **Track/sound order:** header indices come from `readdirSync` on the host, while bank order comes from
  `readdirSync` inside the container. Node doesn't guarantee that order, so defines could point at the wrong track.
  The desktop processors have the same unsorted listing.
- **Swallowed errors:** the container ran the Wine steps through a generated shell script and ignored its exit
  code.
- **The container repo was mid-refactor and doesn't build:** the Dockerfile `RUN` chain is broken by a comment line,
  the CMake subdirectories are duplicated, and the `COPY` and tool paths are stale. The published Hub image still
  works.
- **`RunInDocker.js` plugin branch:** it uses the undefined `pluginManifest`, builds the container path from the
  asset manifest's basename instead of the plugin manifest's, and uses `path.join` rather than `path.posix`.
- **Containerized pipeline:** `Pipeline.js` removes the output directory with `rimraf`, which fails when that
  directory is a mount point. `execFile` also buffers all container output.

Runtime (`src/framework64/n64_libultra/audio.c`), to be fixed after the pipeline work:
- `nuAuSndPlayerPlay` can return -1, which is stored as an active channel and later passed to
  `nuAuSndPlayerSetSound`.
- A newly started sound is still `AL_STOPPED` until the audio thread processes it, so the next update drops it
  from tracking. This breaks `fw64_audio_get_sound_status` and the 8-channel limit.
- `fw64_audio_stop_sound` doesn't validate its handle.
- The music status and tempo bookkeeping need review against the start/stop and tempo symptoms.

### Tool-by-tool comparison against the legacy outputs (step 1.1)
`scripts/n64_libultra/check_audio.sh` re-ran each tool in the n64_libultra image on the reference intermediate files,
so every difference could be traced to one tool. Results:

| Tool | Result |
|---|---|
| `tabledesign` (native) | Identical apart from line endings; `tabledesign.exe` wrote CRLF. |
| `vadpcm_enc` (native) | `SSND` audio data and `VADPCMCODES` codebook byte-identical. Only the `INST` chunk differs: `ADPCMENC.EXE` filled it with **uninitialized memory** (the same nonsense values in every file, e.g. `lowNote` 50, `highNote` 0), while `vadpcm_enc` writes zeros. |
| `midicomp` (IRIX via `qemu-irix`) | Byte-identical on all 8 songs. |
| `ic` (IRIX via `qemu-irix`) | `.tbl` byte-identical. `.ctl` has two serious quirks, described below. |
| `midicvt` (native) | Same events, apart from the order of some events on the same tick, but **every `MTrk` length is 8 bytes short**, so readers lose the last events and the end-of-track marker. |
| `sbc` (Python) | Doesn't 8-byte align or pad the sequences; `SBC.EXE` did (offsets 32/2536/5536 versus 28/2528/5528, odd lengths). Risky for N64 DMA. |

`ic` quirks, confirmed by a follow-up experiment that compared `.ctl` contents rather than offsets:
1. **Keymaps get overridden by the sample's `INST` chunk** whenever `keymap = ...` comes before `use (...)` in a sound block.
   `json2ins` writes keys alphabetically, so `keymap` always comes first. All 294 GM samples carry generic `INST`
   values (mostly `velocity 1-127, keys 36-96, base 60`), so every multi-sample instrument collapsed onto one range.
   That gave wrong pitches, and `musicbank1` failed with `keymaps __objID_82 and __objID_130 overlap`. With
   `use` first, all three music banks matched the reference exactly. With the original order and the new zero-`INST`
   samples, every SFX keymap came out as zeros.
2. **Sounds that share a keymap come out reversed.** In the SFX banks, `soundArray` came out reversed, so
   `nuAuSndPlayerPlay(n)` would play the wrong sound. The music instruments, whose keymaps are distinct and in
   ascending order, kept their order.

The `.ctl` object layout also differs from `ic.exe`, so IRIX `ic` output can never be byte-identical to the
reference. **Superseded:** see *How playback pitch is determined* below. The bank's `sampleRate` field turned out to have no effect; what matters is each sample's rate relative to the 32 kHz output rate.

### `ic.exe` bank layout (reproduced by `BankCompiler.js`)
Worked out from the reference `.ctl` files and libultra's `libaudio.h` structs. All values are big-endian.
- `ALBankFile` header (`B1` revision, bank count, bank offsets), then the objects **in the order they are defined in the `.ins`**.
- Every object starts on an 8-byte boundary, and padding bytes are zero. The file is padded to 8 bytes at the end.
- Envelopes and keymaps are written where they are defined.
- A sound is written as `[ALADPCMBook][ALADPCMloop, if the sample has a loop][ALWaveTable][ALSound]`.
  - The book and loop come from the AIFC `VADPCMCODES` and `VADPCMLOOPS` application chunks.
  - Only the first loop is used. The `.ins` `loopCount` overrides the loop's count, and 0 means forever.
- Sounds that `use` the same sample file share one wavetable, book and loop, and the sample is stored in `.tbl` once.
- An instrument is written after its sounds. A bank comes last, with `instCount` = highest program + 1; unused programs are NULL.
- `.tbl` is the concatenated `SSND` VADPCM data, each sample padded to 8 bytes.
- Defaults for omitted properties follow the PC `ic` manual. Note that keymap `velocityMin` defaults to **1**.
  The SGI bank spells the tremolo properties `tremelo*`; both spellings are accepted.

### `MIDICVT.EXE -o -s` and `SBC.EXE` behaviour (reproduced by `MidiType0.js` and `SequenceBank.js`)
Worked out by comparing the example MIDIs with the reference outputs. All 8 files and all 3 sequence banks reproduce byte for byte.
- `-s` keeps every channel message and the tempo meta event (`0x51`). It drops all other meta events (time and key
  signatures, track names, MIDI port), and the reference inputs contained no sysex.
- Note-offs (`0x8n`) become note-ons with velocity 0, whatever their original velocity.
- All tracks are merged into one, and a single end-of-track marker goes **one tick after the last event**.
- `-o` orders the events on each tick as **tempo, program change, pitch bend, notes, other channel events**.
  Events with the same priority keep their source order (track, then position), so note-ons and note-offs keep
  their relative order. This also applies to type-0 inputs.
- The output uses running status, which is cancelled after meta events.
- `SBC.EXE`: `S1` revision, a count, then `{offset, length}` pairs. The header is padded to 8 bytes with **`0xff`**.
  Each sequence is padded to 8 bytes with zeros, and the stored length includes the padding.
- Not covered by the reference inputs: channel and poly pressure (ordered with "other" events), sysex (removed), and
  sequences whose length is already a multiple of 8 (not padded). The end-of-track position for files whose own
  end-of-track markers come after their last event is also untested.

## Decisions

| Topic | Decision |
|---|---|
| Container repo | Retire it fully; framework64 stops depending on it. |
| Wine | Not used at all. With the tools above in the image, no step needs it. |
| `tabledesign` / `vadpcm_enc` | Use the versions from `vadpcm-tools`. (Building decomp reimplementations was the earlier plan, and is no longer needed.) |
| `midicomp` | Use the IRIX binary from `n64-midi-tools`, calling `qemu-irix` directly with an argument array. |
| `ic` | **Replace with a JS `.ctl`/`.tbl` writer** (decided after the step 1.1 comparison). It targets byte-identical output against the `ic.exe` reference, and still writes `.ins` as a debug file. |
| `midicvt` / `sbc` | **Replace with JS** matching `MIDICVT.EXE` and `SBC.EXE` (decided after the step 1.1 comparison). |
| `snd2aiff` | Replace with **plain ffmpeg** (`-ac 1 -c:a pcm_s16be -f aiff`). An experiment showed ffmpeg can't reproduce `snd2aiff` exactly. `snd2aiff` used libsndfile, which decodes with libvorbis and converts with `lrint(x * 32767)` and no clipping. ffmpeg's samples differ by at most 1 LSB, and it trims 2 of the 11 example files by 128 samples (it honours the Vorbis end trim). Emulating libsndfile's conversion in JS only reduced the differences to 1–52 samples per file, because the decoders differ, so we chose standard ffmpeg behaviour (with clipping). Sound banks are therefore verified in two parts: the reference `.aiff` files fed through the rest of the chain must give byte-identical banks, and ffmpeg's PCM must be within 1 LSB and 128 samples of the reference. |
| `json2ins` | Port to JS in `pipeline/n64_libultra`. The channel-10 fix goes into the port. |
| GM bank (`n64_gm`, 8.9 MB) | Keep it out of git. Host a tarball on Google Drive (could move to S3 later); the Dockerfile downloads it via a URL `ARG` and checks a SHA-256. |
| SFX sample rate | ~~Optional per-bank `sampleRate`, default 22050~~ (intended change 2). Superseded by intended change 5: SFX are always encoded at the fixed **32000 Hz** output rate. |
| File order | Sort explicitly on **all** platforms (`Util.sortedDirectoryListing`, comparing by character code, not locale). Changing existing track and sound indices is acceptable. The legacy container's order was already sorted for every example bank, so this changed no example output. The image atlas frame listings (`frameDir`) are still unsorted; that's outside this work. |
| Verification | Port first and match the Hub image's outputs byte for byte. Then make each intended change its own commit with regenerated reference files. If `ic` output can't match byte for byte, compare parsed `.ctl`/`.sbk` dumps instead. |
| Tests | `node:test` in `pipeline/tests`, with reference outputs there too. |
| Order of work | Pipeline first; runtime fixes once the samples work. |
| Workflow | Docker steps run on the user's Mac. Each step is one commit, made by the user after verifying it. |

GM bank tarball:
- URL: `https://drive.google.com/uc?export=download&id=1QGQpquTUF-mGVRDu_uoso3srHg0JJyMy`
- SHA-256: `842d82e6e50c95962c1936bfbf2ccaf39f6d8ed72632efd046d6d470ded0f297`
- Contents: `n64_gm/{n64_gm.json, n64_gm.ins, sounds/*.aifc}` (410 samples)

### libnaudio compact sequence player (source in the image under `/usr/src/PR/libsrc/libnaudio`)
framework64 links `nualsgi_n` and `n_audio`. Reading `n_csplayer.c` and `n_seqplayer.c`:
- When the bank is set, every channel is given the **first non-NULL instrument** in the bank, and channel 10 is given
  `bank->percussion` (the `percussionDefault` drum kit).
- A **program change is honoured on every channel, including channel 10**: the channel switches to
  `bank->instArray[program]`. So a program change on channel 10 really does play the drum part with a melodic instrument.
- Program changes with `program >= instCount` are ignored. **A program change to a NULL slot (`program < instCount`)
  calls `__n_setInstChanState(NULL)`, which dereferences NULL.** `json2ins` only keeps instruments that play notes, so a
  program change on a channel with no notes leaves a NULL slot. `erudnext 7` and `qeynos6` do this at tick 0, and they
  sound "weird" on an emulator and on hardware, although they don't lock up. `alBnkfNew` isn't part of `libnaudio`, so
  exactly how NULL offsets are patched at load time hasn't been checked.
- Notes with no matching keymap are skipped (`__n_lookupSoundQuick` returns 0).

### How playback pitch is determined (NuSystem `nualsgi` and libnaudio)
This **corrects an earlier wrong assumption** in this document, that the bank's `sampleRate` set the playback rate.
- `ALBank.sampleRate` is **not read anywhere** in libnaudio or NuSystem.
- A voice plays at **output rate × pitch**. NuSystem's output rate is **32000 Hz** (`nuAuSynConfig.outputRate`, default
  `NU_AU_OUTPUT_RATE`, "reset by the program"). The resampler clamps pitch at `MAX_RATIO` (about 2×).
- **Sound effects:** `nuAuSndPlayerPlay` never sets a pitch, and `n_sndpallocate` initialises it to **1.0**. So a sound
  effect plays at its correct speed only if it's stored at the output rate (32 kHz). Legacy banks (44.1 kHz sources)
  played 0.725× slow and low; `teleport` (32 kHz) was the only correct one. With the 22050 Hz default from intended
  change 2, SFX play about 1.45× fast and high, unless the runtime sets pitch to `sampleRate / outputRate`.
- **Music:** pitch is `2^((key - keyBase) * 100 + detune cents)`. The General MIDI bank's keymaps compensate for each
  sample's recording rate relative to a **44.1 kHz** output (for example `Goblins_C5.22k` has `keyBase` 84, one octave
  above C5). So at 32 kHz **all music plays about 5.5 semitones flat**. This was confirmed by A/B listening against GarageBand.
- `erudnext 7` sounds bad mainly because of its content, not the pipeline. Program 101 is `Goblins`, a single 22 kHz
  effects sample, while GarageBand plays a "Wave Space" pad. The harp is a single 16 kHz sample stretched about four
  octaves down (notes 46–82 against `keyBase` 93).

### Channel 10 program changes (intended change 3)
In General MIDI, a program change on channel 10 selects a **drum kit**, and the N64 General MIDI bank has a single kit.
`MidiType0` therefore removes channel-10 program changes from the sequence, and `Json2Ins` ignores them, so percussion
always plays the kit and the kit's sounds are included in the bank. Both take a `keepPercussionProgramChanges` option
that restores the legacy behaviour; the legacy reference comparisons use it. Affected examples: `freportn 5` (program 51,
whose 652 drum notes previously played as `Synth2Strg`, and whose bank had no kit), `gfaydark` (48) and `bomb_omb` (0).

### NULL instrument slots (intended change 4)
`Json2Ins` now includes the instrument for **every program a song selects**, even on channels that never play a note.
Such instruments are written with no sounds, which is about 20 bytes of `.ctl` and no sample data. So no program change
can select a NULL slot, and the channel gets the instrument's real pan, volume, priority and bend range. The option
`includeAllSelectedInstruments: false` restores the legacy behaviour for the reference comparisons.
Example impact: `musicbank1` gains 3 empty instruments (+104 bytes of `.ctl`), `musicbank2` gains 7 (+144 bytes), and
`bomb_omb_music` is unchanged. Programs that aren't in the General MIDI bank at all now fail the build, because they
would select a NULL slot at runtime.

## Audio output rate (intended change 5)
The synthesizer output rate is **fixed at 32000 Hz**: NuSystem's default (`NU_AU_OUTPUT_RATE`, used by `nuAuInit`).
The pipeline constant `N64Defs.AudioOutputRate` must match it. We decided against a per-game manifest setting: a
setting would need a link from the pipeline to the C runtime and could get out of sync, while a fixed rate needs no runtime
change at all. A different rate (22050 to save RSP time, or 44100 for fidelity) can be added later if a game needs it.
- **Sound effects** are always resampled to the output rate, because the sound player plays them at a pitch of 1.0.
  This replaces the per-bank `sampleRate` from intended change 2, which was based on the wrong pitch model and made
  sound effects play about 1.45× fast. A manifest that still sets `soundBanks[].sampleRate` gets a warning and the
  field is ignored. Measured cost: SFX use 32/44.1 = 73% of the ROM they used at 44.1 kHz.
- **Music:** `Json2Ins` retunes every keymap from the bank's design rate (its `sampleRate`, 44100 for the N64 General
  MIDI bank) to the output rate. For 44100 → 32000 that's +555 cents, written as `keyBase − 6, detune − 45` (detune stays
  within ±50). The compiled bank's `sampleRate` is set to the output rate. This fixes music playing about 5.5 semitones flat.
- **Pitch limit:** the synthesizer clamps pitch at about 2× (`MAX_RATIO`). After retuning, the top ~6 keys of 110 of the
  294 General MIDI keymaps (11% of mapped keys) exceed it, and 662 keys already exceeded it as Nintendo designed the bank.
  Clamped notes play flat, which is no worse than before the retune. The pipeline warns when a song actually plays such a
  note. None of the example songs do.
- The legacy reference comparisons use an output rate of 44100, which reproduces the old banks exactly (no resampling
  and no retuning).

## Future phase: custom instrument banks from SoundFonts
*Status: not started. Requested by the user after Phase 3, as a future phase. This section collects everything worked
out so far, so it can be picked up in a new session.*

### Why
The N64 General MIDI bank limits how faithfully songs sound:
- **Single-sample instruments stretched far from their recorded pitch.** The harp is one 16 kHz sample played from
  note 46 to 82 against `keyBase` 93, and every pad (programs 88–95, 98) is a single sample.
- **Some sound choices don't match General MIDI.** Program 101 is a goblin sound effect, where GarageBand plays a
  "Wave Space" pad.

`erudnext 7` (`musicbank1`) shows both problems and is a good acceptance test. Multi-sampled SoundFont instruments
would fix them, and keymaps computed from each sample's metadata would make the tuning correct by construction.

### What already exists to build on
- **JSON bank description:** the format of `n64_gm.json` (envelopes, keymaps, sounds, instruments, bank).
  - `bank.instruments` maps a GM `program` to an instrument index, and `bank.percussionDefault` gives the drum kit's
    instrument index (128).
  - `bank.sampleRate` is the output rate the keymaps are tuned for. `Json2Ins` retunes from it to
    `N64Defs.AudioOutputRate` (32000).
  - **A SoundFont converter should produce this same JSON**, so everything downstream is reused.
- **`Json2Ins.js`:**
  - filters the bank to the instruments the songs actually use (per music bank);
  - includes an empty instrument for every selected program (no NULL slots);
  - ignores program changes on channel 10;
  - retunes, and warns about notes over the 2× pitch limit.
- **`BankCompiler.js`** writes `.ctl`/`.tbl` from an `.ins` file plus `.aifc` samples:
  - it reads the codebook and the first loop from the AIFC `VADPCMCODES`/`VADPCMLOOPS` chunks;
  - the `.ins` `loopCount` overrides the loop count;
  - it **keeps sounds in `.ins` order** (see the sorting requirement below).
- **`AudioTools.js`:** `convertToAiff` (ffmpeg, mono 16-bit, optional `-ar`), `tableDesign`, `vadpcmEncode`.
  `AudioBankBuilder.buildSoundBank` shows the encode chain.
- **Integration point:** `AudioBankBuilder.buildMusicBank` always uses the GM bank (`generalMidiDirectory()`, i.e.
  `FW64_N64_GM_DIR`). A custom bank needs a manifest option on `musicBanks` entries (for example
  `"instrumentBank": "path/to/bank.sf2"`), with the GM bank as the default.
- **Tests:** the helpers in `pipeline/tests/n64_libultra/ReferenceData.js` (`ctlInstruments`, `selectedPrograms`) and
  the synthetic MIDI writer in `Json2Ins.test.js`.

### Runtime facts the design must respect
These come from the libnaudio and NuSystem source, copied out under `build_n64_libultra/libsrc/`.
- **Playback speed = output rate (32000) × pitch ratio.** For music, the ratio is
  `2^(((key − keyBase) × 100 + detune) / 1200)`, from the keymap alone. Neither the sample's rate nor the bank's
  `sampleRate` is used.
- **Computing a keymap** for a sample with rate `R`, root key `K` and fine tune `F` cents (SF2 `originalPitch` /
  `overridingRootKey` and `pitchCorrection` / `fineTune`), so that note `n` plays at the right pitch:
  - total cents = `(n − K) × 100 + F + 1200 × log2(R / 32000)`;
  - so `keyBase = K − round(c / 100)` and `detune = round(c − 100 × round(c / 100))`, where
    `c = F + 1200 × log2(R / 32000)`;
  - `detune` must stay within ±50, and `keyBase` within 0–127.
  - Alternatively, emit keymaps for 44100 Hz with `bank.sampleRate = 44100`, and let the existing `Json2Ins` retune
    handle the rest.
- **Pitch limit:** the resampler clamps the ratio at `MAX_RATIO` (≈ 1.99996). Every key in a zone must satisfy
  `(keyMax − keyBase) × 100 + detune ≤ 1200`. A sample can be **resampled down** to gain headroom (and save ROM): at
  encode rate `R'`, the top key needs `R' ≤ 2 × 32000 × 2^((K − keyMax) / 12)`. Choose `R'` per sample within that limit.
- **Sorting requirement:** `__n_lookupSoundQuick` (`n_seqplayer.c`) picks a note's sound with a **binary search**
  over the instrument's `soundArray`.
  - It goes left when `key < keyMin`, or when `vel < velocityMin && key <= keyMax`, and right otherwise.
  - So an instrument's sounds must be **sorted by key range, and by velocity range within the same key range, with no
    overlaps**, or some notes will silently find no sound.
  - The GM bank satisfies this. `Json2Ins` uses a linear search, so it won't catch a violation. A converter (or
    `BankCompiler`) should sort and validate.
  - This probably explains why the IRIX `ic` reordered sounds. The SFX bank is unaffected, because the sound player
    indexes `soundArray` directly.
- **One sound per note:** each note plays exactly one `ALSound`, so SF2 layered zones (several zones sounding at once)
  have to be reduced to one.
- **Envelope:** `ALEnvelope` has `attackTime`, `attackVolume`, `decayTime`, `decayVolume` and `releaseTime` (times in
  microseconds, volumes 0–127).
- **Per-sound and per-instrument settings:** `samplePan`/`sampleVolume` per sound. Per instrument: volume, pan,
  priority, bend range (default 200 cents), and tremolo/vibrato type, rate, depth and delay.
- **Limits:** 24 sequence voices (`NU_AU_SEQ_VOICE_MAX`) and 32 physical voices.
  - `.ctl` data is held in RAM, in framework64's 512 KB heap since Phase 3 step 3; for scale, the full GM bank's `.ctl`
    is 54 KB.
  - `.tbl` sample data stays in ROM and is streamed by DMA.
  - Sequences are limited to 32 KB each.

### SF2 → JSON mapping (proposed)
- **Presets:** bank 0 presets map to GM programs (`bank.instruments`); bank 128 preset 0 maps to the drum kit
  (`percussionDefault`). Each preset zone's instrument zones become sounds with keymaps (`keyRange`/`velRange`
  generators).
- **Envelopes:** SF2 times are timecents (`seconds = 2^(tc / 1200)`) and sustain is an attenuation in centibels.
  - `attackTime = delayVolEnv + attackVolEnv`, `attackVolume = 127`;
  - `decayTime = holdVolEnv + decayVolEnv`, `decayVolume = 127 × 10^(−sustainVolEnv / 200)`;
  - `releaseTime = releaseVolEnv`.
- **Volume and pan:** `initialAttenuation` gives `sampleVolume`; `pan` (−500…500) gives `samplePan` (0–127,
  64 = centre).
- **Loops:** `sampleModes` 1 or 3 means looped, using the sample header's `startloop`/`endloop`. The other modes are
  one-shot.
- **Stereo samples:** linked left/right pairs have to be mixed or reduced to mono.
- **Cannot be represented:** filters (`initialFilterFc`/`Q`), modulators, modulation envelopes, and exclusive classes.
  LFOs could roughly map onto libultra's tremolo and vibrato.

### New pipeline work needed
- **An SF2 reader in JS** (a RIFF `sfbk`: `INFO`, `sdta/smpl` 16-bit PCM, and `pdta` with
  `phdr/pbag/pmod/pgen/inst/ibag/imod/igen/shdr`). It's simple enough to write ourselves; if an npm package is used
  instead, check its licence and maintenance first.
- **Writing AIFF files with loop markers** (`MARK` plus `INST` sustain loop), so that `vadpcm_enc` emits
  `VADPCMLOOPS`. ffmpeg doesn't write loop markers, so write the AIFF in JS from the PCM, or patch ffmpeg's output.
  - Check `vadpcm_enc -l min_loop_length` and how it aligns loops to 16-sample ADPCM frames.
  - Loop points must be scaled when a sample is resampled.
  - The same work would allow exact resampling of the GM samples that exceed the pitch limit at 32 kHz (761 keys).
- **Per-song size budgeting:** `Json2Ins` already filters by song. Report the `.ctl`/`.tbl` size per bank, and
  optionally drop or downsample zones to fit a ROM budget.
- **Validation:** sorted, non-overlapping keymaps per instrument; `detune`/`keyBase` ranges; the pitch limit, using the
  existing warnings.

### Smaller stepping stone (discussed)
Custom banks from **user-supplied samples plus a small JSON bank**, for example a harp and a pad bounced from
GarageBand at a few pitches each. It needs the keymap computation, sorting, loop-marker AIFF writing and the manifest
option, but no SF2 parser, so it's a natural first step that SF2 support builds on.

### Open questions for the user
- Which SoundFont to target, and its licence. GeneralUser GS, FluidR3_GM and MuseScore_General are common GM sets;
  check each licence before use.
- The ROM budget for music samples.
- Whether to keep the N64 GM bank as the default.
- The per-sample rate policy: the source rate, a fixed cap, or chosen automatically from the pitch limit.

### Related work and ordering
Step 3b (reclaiming audio memory) frees RAM for larger `.ctl` data, so it may be worth doing first.

## Phase 3: runtime fixes (`src/framework64/n64_libultra/audio.c`)

### Findings (NuSystem `nusys-2.07/nualsgi` and libnaudio source, read from the image)
framework64 used NuSystem's sound and sequence wrappers (`nuAuSndPlayer*`, `nuAuSeqPlayer*`). Most of the runtime
bugs the user saw come from how those wrappers behave:
- **A new sound is `AL_STOPPED` until the audio thread processes its play event.** That happens in the next audio frame
  (`n_sndplayer.c`, `AL_SNDP_PLAY_EVT`). `fw64_n64_audio_update` treated `AL_STOPPED` as finished, so new sounds were
  dropped from tracking and their status reported STOPPED.
- **Playing two sounds in one frame loses the first.** To find a free slot, `nuAuSndPlayerPlay` deallocates any sound
  whose state is `AL_STOPPED`, which includes the sound started earlier in the same frame, before it ever plays.
- **Stopping a sound that hasn't started yet is ignored** (`AL_SNDP_STOP_EVT` requires `AL_PLAYING`), so the sound
  then plays anyway.
- **Sound handles are slot indices (`ALSndId`) that get reused**, so a stale handle can stop or report a different
  sound. `-1` (no free slot) was stored as an active sound.
- **Switching tracks overwrites the playing sequence.** `fw64_audio_play_music` called `Stop`, then `SetNo`, then
  `Play`. Stopping is asynchronous, and `SetNo` immediately DMAs the new sequence into `data_ptr`, which the old
  sequence is still reading while its notes release. `nuAuSeqPlayerPlay` then sees the player isn't stopped, stops it
  again and sets `NU_AU_SEQ_MODE_PLAYPENDING`; `nuAuSeqPlayerControl` starts the song once the player stops.
  `stop_music` never cleared that flag, so a pending song could start after being stopped.
- **The music status** only became STOPPED after playback had been observed, and asking for the track already playing
  restarted it, even though `audio.h` says it should do nothing.
- **Playback speed:** the base tempo was captured once, and tempo events in the song override the speed.
- **The bank loaders leak the audio heap.** `nuAuSndPlayerBankSet`, `nuAuSeqPlayerBankSet` and `nuAuSeqPlayerSeqSet`
  allocate from `nuAuHeap`, a 320 KB bump allocator (`NU_AU_HEAP_SIZE`), on every call and never free. Every bank load
  used up more of the heap.
- **The sequence buffer is 32 KB per player** (`nuAuInit`: `nuAuSeqPlayerInit(..., 0x8000, ...)`), and `SetNo` reads
  a sequence into it without checking its size.
- **Limits:** 8 sounds (`NU_AU_SND_SOUND_MAX`), 24 sequence voices, 32 physical voices.
- **Useful NuSystem globals:** `nuAuSndPlayer`, `nuAuSeqPlayer[]` (`player`, `sequence`, `data_ptr`, `mode`), and
  `nuAuFrameCounter`, which the audio thread increments each audio frame.

### Decisions (2026-12-24)
- Call libaudio directly (`al*`, which `nualsgi_n.h` maps to `n_al*`) for sounds, music and bank loading. Keep
  `nuAuInit` and NuSystem's audio manager thread. This is also a step toward retiring NuSystem.
- Sound handles are unique on N64 (slot plus generation). Stale handles report STOPPED and are ignored by `stop_sound`.
- `play_music` on the track already playing does nothing, as `audio.h` documents, on N64 and desktop.
- Verification is manual, using the existing examples on an emulator and hardware.

### Steps
All steps are complete; each was verified manually by the user and committed separately.

0. Record these findings and decisions. *(done)*
1. Sound player: own slot table with STARTING/PLAYING states, deferred stop, unique handles.
2. Music player: state machine (STOPPED / PENDING / STARTING / PLAYING) that loads a sequence only once the player is
   stopped; tempo tracking for playback speed.
3. Bank loading with buffers from the framework64 allocator, freed once nothing plays from them (no `nuAuHeap` leak).
4. A pipeline check for the 32 KB sequence buffer; desktop's `play_music` doing nothing for the current track; the
   desktop `load_musicbank_asset` path bug; documenting the semantics in `audio.h`.

**Follow-up requested by the user:** reclaim audio memory (Step 3b). See *Follow-up: reclaiming audio memory
(Step 3b)* below.

### Step 1: sound player
*Status: complete. The user verified it manually (emulator and hardware) with the `audio_banks` example: rapid repeated
play, stop right after play, stop after the sound finished (a stale handle), and switching banks while a sound played.
Everything behaved as expected.*
- `audio.c` plays sounds with `alSndpAllocate`, `alSndpSetSound`, `alSndpPlay`, `alSndpStop`, `alSndpGetState` and
  `alSndpDeallocate` on `nuAuSndPlayer`. No `nuAuSndPlayer*` wrapper is used except `nuAuSndPlayerBankSet` (replaced
  in step 3).
- **Slot table:** `fw64Audio.sound_slots[NU_AU_SND_SOUND_MAX]`, indexed by `ALSndId`. Each slot has a state (FREE,
  STARTING, PLAYING), a generation, `start_frame` (the value of `nuAuFrameCounter` at play) and `stop_requested`.
- **When a sound is freed:** only once it has finished. That's either PLAYING followed by `AL_STOPPED`, or STARTING
  that is still `AL_STOPPED` two or more audio frames after play, meaning the play event was processed and the sound
  has already ended. This is checked in `fw64_n64_audio_update` and before every `play_sound`. So several sounds
  played in the same frame all play.
- **Handles:** `(generation << 4) | slot`, which is never negative. A slot's generation is incremented when it's freed,
  so stale handles report STOPPED and `stop_sound` ignores them. `-1` means the sound couldn't be played (invalid
  sound number, or all 8 slots busy).
- **`stop_sound`:** on a STARTING sound it sets `stop_requested`, and the stop is sent as soon as the sound reports
  `AL_PLAYING`. A stopped sound reports STOPPED immediately, as on desktop.
- Loading or unloading a sound bank stops every sound. Waiting for them to finish before freeing the bank is step 3.

### Step 2: music player
*Status: complete. The user verified it manually (emulator and hardware):*
- *`audio_banks`: requesting the same track twice doesn't restart it; rapid track changes are clean; stopping during
  a switch means nothing starts afterwards; stop then immediate restart works; switching banks while music plays works.*
- *`audio_playback`: the song loops cleanly via the status poll, and the playback speed holds through the song and
  after it loops.*
- `audio.c` drives the compact sequence player `nuAuSeqPlayer[0].player` directly (`alCSPPlay`, `alCSPStop`,
  `alCSPGetState`, `alCSPGetTempo`, `alCSPSetTempo`, `alCSPSetVol`, `alCSeqNew`, `alCSPSetSeq`). The only NuSystem
  call left is `nuAuSeqPlayerSetNo`, which is just a ROM read into `data_ptr`.
- **States:** STOPPED, PENDING, STARTING and PLAYING (`fw64Audio.music_state`). The player counts as **idle** when it
  reports `AL_STOPPED` and at least 2 audio frames have passed since the last play or stop command
  (`music_command_frame`).
- **A sequence is loaded only when the player is idle**, so `SetNo` never overwrites a sequence that is still being
  read.
  - `play_music` on another track, while music is playing, stopping or starting, sends a stop and goes to PENDING.
  - `fw64_n64_audio_update` starts the PENDING track once the player is idle.
  - A later request while PENDING just replaces the pending track.
- **`play_music` on the track that's already playing, pending or starting does nothing**, as `audio.h` documents.
- **`stop_music`** sends a stop and reports STOPPED immediately. Every play or stop also clears NuSystem's
  `NU_AU_SEQ_MODE_PLAYPENDING`, so `nuAuSeqPlayerControl` can never start a sequence on its own.
- **Status:** PLAYING for PENDING, STARTING and PLAYING. It becomes STOPPED as soon as the track ends (`AL_STOPPING`),
  so games that loop by polling the status (`audio_playback`) restart cleanly. The restart waits in PENDING while the
  last notes release.
- **Playback speed:** while PLAYING, the tempo is read each update. A value that doesn't match the last requested tempo
  within **1%** is a tempo change in the song and becomes the new base tempo; `base / speed` is then applied. The
  tolerance is needed because tempo is stored per tick (`uspt = tempo * qnpt`, truncated), so it doesn't read back
  exactly. At speed 1.0 the tempo is never modified.
- **`set_music_volume`** clamps to 0–1.

### Step 3: bank loading without leaking the audio heap
*Status: complete. The user verified it manually with the `audio_banks` and `audio_playback` examples: repeated
music and sound bank switching followed by playback, switching banks while audio played, and regression checks of the
step 1 and step 2 behaviour. Everything behaved as expected.*
- `nuAuSndPlayerBankSet`, `nuAuSeqPlayerBankSet` and `nuAuSeqPlayerSeqSet` are no longer used. A bank's `.ctl` data
  and the sequence bank header (`ALSeqFile`) are read with `nuPiReadRom` into buffers from
  `fw64_allocator_memalign(fw64_default_allocator(), 16, size)`. The 16-byte alignment matches the data cache line,
  which `nuPiReadRom` invalidates. Then `alBnkfNew(bank, tbl_rom_address)` / `alSeqFileNew(seqfile, sbk_rom_address)`
  are called, and `alCSPSetBank` for music. `nuAuSeqFile_ptr` and `nuAuSeqBank_ptr` are set to the new buffers,
  because `nuAuSeqPlayerSetNo` reads `nuAuSeqFile_ptr`.
- **A buffer is freed only once nothing plays from it.**
  - Loading or unloading a sound bank stops all sounds, then waits until every slot has been freed.
  - Loading or unloading a music bank stops the music, then waits until the player is idle.
  - The wait is a busy loop on the game thread, bounded at 120 audio frames (about 2 s). That's safe because the
    audio manager thread (priority 70) preempts the graphics thread (50) and the main thread (10), so it keeps
    processing the stop events, including envelope releases.
  - If the wait times out, the load returns 0 and the old bank is kept rather than freed.
  - `nuAuFrameCounter` is read through a `volatile` cast (`FW64_N64_AUDIO_FRAME`), since NuSystem doesn't declare it
    volatile and the wait loop would otherwise be miscompiled.
- **Loads return 0 on failure:** the asset can't be opened, the allocation fails, or the wait times out.
- **`play_music` returns 0 for a sequence longer than the 32 KB sequence buffer**, which `nuAuSeqPlayerSetNo` would
  otherwise overflow. Step 4 adds the same check at build time.
- **Result:** bank memory comes from framework64's 512 KB heap and is reused. The audio heap now only holds n_audio's
  fixed allocations from `nuAuInit` (reclaiming those is the Step 3b follow-up).

### Step 4: pipeline sequence check, desktop consistency and API documentation
*Status: complete. The user verified it: the pipeline tests (on the host and in the container), a desktop build of
`audio_banks` (same track doesn't restart, music bank switching, sound play and stop), and an N64 rebuild as a sanity
check.*
- **Pipeline:**
  - `N64Defs.SequenceBufferSize = 0x8000` matches the sequence buffer allocated by `nuAuInit`.
  - `SequenceBank.create`/`writeFile` take `maxSequenceSize`, and `AudioBankBuilder.buildMusicBank` passes the buffer
    size. A song whose compressed sequence, padded to 8 bytes, exceeds 32 KB fails the build and names the file.
    (The runtime check added in step 3 still guards ROMs built some other way.)
  - The largest example sequence is 4,747 bytes.
  - Unit test: `MidiTools.test.js`.
- **Desktop (`src/framework64/desktop/audio.cpp`):**
  - `play_music` on the track that's already playing does nothing (`setCurrentMusicTrack` returns early while
    `Mix_PlayingMusic()`), matching N64 and `audio.h`.
  - `loadMusicBankAsset` compared the new path against `sound_bank_path` instead of `music_bank_path`.
  - A `-1` sound handle is ignored by `stop_sound` and reports STOPPED. SDL_mixer treats channel -1 as *all channels*,
    so stopping an unplayable sound previously stopped every sound, and its status reported PLAYING.
- **`src/framework64/audio.h`:** documents what the loads return and how they replace banks (including the N64 wait),
  the sound handles (`-1` means not played; unique on N64; desktop channels can be reused), immediate STOPPED after
  stop, `play_music` doing nothing for the current track (restart with stop then play), music status from request to
  end (and looping by polling it), the volume range, and the playback speed semantics (N64 only for now).

## Follow-up: reclaiming audio memory (Step 3b)
*Status: not started. Requested by the user during Phase 3 step 3, as a follow-up after Phase 3. Phase 3 stopped bank
loads leaking the audio heap; this step is about shrinking the heap itself.*

### Memory layout today (4 MB RDRAM, no Expansion Pak)
| Address | Contents | Size |
|---|---|---|
| `0x80000000` | exception vectors | 1 KB |
| `0x80000400` | Z buffer (`NU_GFX_ZBUFFER_ADDR`) | 150 KB |
| `0x80025C00` | code, data and `.bss`, including framework64's heap (`memory_heap[1024*512]` in `engine.c`) | up to ~3.1 MB |
| `0x8033F800` | **NuSystem audio heap** (`NU_AU_HEAP_ADDR = NU_GFX_FRAMEBUFFER_ADDR - NU_AU_HEAP_SIZE`) | **320 KB** (`0x50000`) |
| `0x8038F800` | 3 framebuffers (`NU_GFX_FRAMEBUFFER_ADDR`, 320×240×16-bit) | 450 KB |

- The audio heap is a **fixed address region that the linker doesn't know about**.
  `src/framework64/n64_libultra/linkerscript.ld.in` documents the Z buffer, code segment and framebuffers but not the
  audio heap, and it has **no `ASSERT` that code, data and `.bss` end below `0x8033F800`**. A game that grows past that
  would silently overlap the audio heap. Adding that assert is a cheap safety fix, worth doing even without the rest of
  this step.
- Freeing audio heap space doesn't help anything by itself: the region just sits unused below the framebuffers.
  To make the savings usable, either **move the heap into a static array in `.bss`** (sized exactly, so the linker
  accounts for it), or grow framework64's heap or move the framebuffer layout. The static array is the simplest.

### What uses the audio heap
`nuAuInit` (`nusys-2.07/nualsgi/src/nuauinit.c`, copied to `build_n64_libultra/libsrc/`) is only a few public calls:
```c
nuAuMgrInit((void*)NU_AU_HEAP_ADDR, NU_AU_HEAP_SIZE, &nuAuSynConfig);   // heap, synthesizer, audio thread
nuAuSeqPlayerInit(&nuAuSeqpConfig, 0x8000, NU_AU_SEQ_PLAYER0);          // sequence player 0 + 32 KB data buffer
nuAuSeqPlayerInit(&nuAuSeqpConfig, 0x8000, NU_AU_SEQ_PLAYER1);          // sequence player 1: unused by framework64
nuAuSndPlayerInit(&nuAuSndpConfig);                                    // sound player (8 sounds, 16 events)
nuAuMgrFuncSet(nuAuSeqPlayerControl);                                  // per-audio-frame callback
nuAuPreNMIFuncSet(nuAuPreNMIProc);                                     // reset handling
return nuAuHeapGetUsed();
```
`nuAuMgrInit` (`nuaumgr.c`) calls `nuAuHeapInit(&nuAuHeap, heap_ptr, size)`, then allocates the command list
(`nuAuAcmdLen` Acmds), three output buffers (`maxFrameSampleSize` × 4 bytes, derived from the output rate), the
audio thread stack (`NU_AU_STACK_SIZE` = 8 KB), and the synthesizer through `alInit`. The synthesizer's DMA setup
(`nuaudma.c`) allocates `nuAuDmaBufNum` × `nuAuDmaBufSize` buffers for streaming samples from ROM.

Estimated usage, from NuSystem's constants (**measure before deciding**):

| Piece | Setting | Approx. size |
|---|---|---|
| Synthesizer | 32 physical voices (`NU_AU_SYN_PVOICE_MAX`), 128 updates | ~26 KB |
| Sequence player 0 | 24 voices, 48 events, 16 channels, **32 KB data buffer** | ~34 KB |
| **Sequence player 1** | same, **never used by framework64** | **~34 KB** |
| DMA buffers | `nuAuDmaBufNum` 64 × `nuAuDmaBufSize` 1024 | ~66 KB |
| Command list | `nuAuAcmdLen` `0x800` Acmds | ~16–32 KB |
| Output buffers, stack, sound player | | ~17 KB |
| **Total** | | **~200–210 KB of 320 KB** |

### Ideas, from safest to riskiest
1. **Measure first.** Show `nuAuHeapGetUsed()` and `nuAuHeapGetFree()` on screen in an example (for instance
   `audio_banks`), after init and after loading and playing banks. Since Phase 3 step 3, bank loads no longer allocate
   from this heap, so the "used" value after init is the whole requirement.
2. **Custom audio init in `engine.c`,** replacing `nuAuInit()` at `engine.c:69` with the calls above, but:
   - **Only initialise sequence player 0.** framework64 only uses `nuAuSeqPlayer[0]`; see
     `FW64_N64_MUSIC_PLAYER` in `audio.c`. That saves about 34 KB.
   - **Drop `nuAuMgrFuncSet(nuAuSeqPlayerControl)`.** Since Phase 3, framework64 manages pending plays itself and
     clears `NU_AU_SEQ_MODE_PLAYPENDING`, and fades aren't used. This only saves a little CPU per audio frame.
     **Keep** `nuAuPreNMIFuncSet`.
   - **Pass a heap that is a static, 16-byte-aligned array** sized to the measured usage plus a margin, instead of
     `NU_AU_HEAP_ADDR`/`NU_AU_HEAP_SIZE`.
3. **Size the sequence buffer to the game's needs.** The `0x8000` argument is also the hard limit enforced by the
   pipeline (`N64Defs.SequenceBufferSize`) and the runtime (`FW64_N64_SEQUENCE_BUFFER_SIZE` in `audio.c`); **all three
   must change together.** The largest example sequence is 4,747 bytes, so 8–16 KB might be enough, but that
   restricts games with long songs. Keep 32 KB unless memory is tight, or make it a build setting.
4. **Tune the DMA buffers.** `nuAuDmaBufNum`, `nuAuDmaBufSize` and `nuAuAcmdLen` are globals (`nuaudma.c`,
   `nuaumgrparams.c`, declared in `nualsgi.h`), so they can be set before init without rebuilding NuSystem. Too few
   DMA buffers makes sample streaming glitch when many voices play, so test with dense music plus SFX on hardware
   before reducing them.

**Expected gain:** ~100–140 KB, mostly from the unused sequence player and the unused remainder of the 320 KB.

### Things to keep consistent
- The output rate stays 32000 (`nuAuSynConfig.outputRate`, matching `N64Defs.AudioOutputRate`). The custom init must
  not change it.
- `audio.c` relies on these NuSystem globals: `nuAuSndPlayer`, `nuAuSeqPlayer[0]` (`player`, `sequence`,
  `data_ptr`, `mode`), `nuAuFrameCounter`, `nuAuSeqFile_ptr`, `nuAuSeqBank_ptr`, and `nuAuSeqPlayerSetNo`. They're
  all still set up by the individual init calls.
- The audio thread priority (`NU_AU_MGR_THREAD_PRI` 70) must stay above the game threads. The bounded waits in
  Phase 3 step 3 rely on it.
- This is also a step toward retiring NuSystem: once framework64 owns audio initialisation, the remaining NuSystem
  dependencies are the audio manager thread and DMA callback (`nuAuMgrInit`), the PI ROM reads, and the scheduler.

### Verification
Manual, like Phase 3:
- show the heap numbers on screen;
- run `audio_banks` and `audio_playback` on hardware with dense music plus rapid SFX, watching for crackles or
  dropouts (the sign of too few DMA buffers);
- bank switching, looping, and playback speed regression checks;
- check the linker map, or the new `ASSERT`, to confirm code, data and `.bss` fit.

## Plan

- **Phase 0 – Reference outputs:** `pipeline/tests/n64_libultra/generate_reference.sh` runs the Hub image on the
  example banks and stores the final and intermediate outputs, plus the image digest.
- **Phase 1 – Port:** *(done)*
  1. Dockerfile: list the tool packages explicitly, add the GM bank download, add tool checks.
  2. Port the audio steps into `pipeline/n64_libultra`: `AudioTools.js` (ffmpeg, `tabledesign`, `vadpcm_enc`,
     `midicomp`), `Json2Ins.js`, `SoundBankData.js`, plus JS replacements for `ic` (`.ctl`/`.tbl` writer),
     `midicvt` (type 1 to type 0) and `sbc`.
  3. Run the n64_libultra pipeline in its container (`RunInDocker.js`, `Pipeline.js`).
  4. Tests, a `.ctl`/`.sbk` dump tool, and `scripts/n64_libultra/check_audio.sh`.
- **Intended changes (separate commits):** *(done, except retiring the container repo)*
  1. sorted file listings on all platforms;
  2. per-bank sample rate, later superseded by change 5;
  3. the channel-10 fix;
  4. no NULL instrument slots;
  5. the fixed 32 kHz output rate;
  then retiring the container repo.
- **Phase 3 – Runtime fixes** in `audio.c`: see *Phase 3* below.
- **Future phase:** custom instrument banks from SoundFonts (see above).

## Open items
- Check how libultra's compact sequence player handles a program change on channel 10.
