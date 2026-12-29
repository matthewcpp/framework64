# n64_libultra Audio Pipeline: Investigation and Decisions

This document records how we decided to retire the
[framework64-audio-container](https://github.com/matthewcpp/framework64-audio-container) (the `matthewcpp/framework64-audio`
Docker image) and fold its work into the n64_libultra pipeline. It covers what we investigated, what we
found, and what we decided along the way. It is updated at the end of each phase.

Status: **Phase 0 and Phase 1 complete. Intended changes 1–5 complete. Retiring the container repo is pending. Phase 3 (runtime fixes) complete. Phase 4 (SoundFont instrument banks) steps 1–6 complete, and step 7 (listening and tuning) done for the `audio_banks` songs. Step 3b (remove NuSystem audio) done on an emulator, hardware checks pending. Sound effect envelopes (no fade) complete. Recorded music tracks: Step 1 (pipeline) complete, Steps 1–4 complete on an emulator and desktop, hardware pending. Open follow-ups: retiring `matthewcpp/midi2snd`, GS drum kit selection, layer loudness compensation, desktop SoundFont rendering, and retiring the container repo.**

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
  effects sample, while GarageBand plays a "Wave Space" pad. (`Goblins` is in fact the General MIDI instrument for
  program 101; see *Phase 4*.) The harp is a single 16 kHz sample stretched about four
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

## Phase 4: custom instrument banks from SoundFonts
*Status: planned on 2026-12-24, not started. Requested by the user after Phase 3. The design and decisions below were
agreed with the user; each step is verified by the user and committed separately, as in earlier phases.*

### Why
The N64 General MIDI bank limits how faithfully songs sound. Many of its instruments are **single samples stretched far
from their recorded pitch**: the harp is one 16 kHz sample played from note 46 to 82 against `keyBase` 93, and every
pad (programs 88–95, 98) is a single sample. Multi-sampled SoundFont instruments fix this, and keymaps computed from
each sample's metadata make the tuning correct by construction.

**Correction:** program 101 being a goblin sound is *not* a bank error. General MIDI program 102 (101 counting from 0)
is *FX 6 (goblins)*, and both test SoundFonts also name it "Goblin". GarageBand's "Wave Space" is the non-standard
choice. So an SF2 will not change program 101 in `erudnext 7`, but it should fix that song's harp (46), pad (88),
strings and brass. `erudnext 7` (`musicbank1`) is still the main acceptance test.

### Test SoundFonts
The user downloaded two GM SoundFonts to `/Users/mlarocca/development/soundfonts` (outside the repo). A throwaway
Python inspector produced these numbers:

| | GeneralUser GS 1.471 | FluidR3_GM2-2 |
|---|---|---|
| File | raw `.sf2`, version 2.01, 31 MB (30 MB of samples), no `sm24` | raw `.SF2`, version 2.02, 148 MB, no `sm24` |
| GM coverage | all 128 bank-0 programs, drum kit at bank 128 preset 0 | same |
| Samples | 864, **all mono**; rates mostly 44.1k, 22.05k, 32k and 48k, plus odd ones such as 27174 | 1418, **970 of them in linked L/R stereo pairs**; mostly 44.1k and 32k |
| Layering: the most zones sounding at once for any key and velocity, over the 129 GM presets | 1: 61 presets, 2: 64, 3: 3, 4: 1 | 1: 33, 2: 76, 3: 14, 4: 6; 72 presets use stereo |
| Licence | Permissive, including commercial use. The author asks not to hot-link their download files; hosting your own copy is explicitly fine. | Its `ICMT` says **"DO NOT REDISTRIBUTE ANY OF THESE SAMPLES"**: use locally only, never host it. |

**GeneralUser GS is the target SoundFont.** The user re-hosted the raw `.sf2` on Google Drive with file id
`1t7gVlWR_HDQ17UpqrCr24VeljtL9TYEV`.

What the example songs need (`erudnext 7` uses programs 0, 14, 46, 48, 49, 56, 58, 60, 73, 88, 101 and 116, plus the
drum kit):
- **LFOs are almost unused:** in GeneralUser, `vibLfoToPitch` appears only in Trumpet (one zone) and Goblin, and no
  preset uses `modLfoToPitch` or `modLfoToVolume`.
- **Filters are used heavily:** `initialFilterFc` and `modEnvToFilterFc` appear in Stereo Grand (48 preset zones),
  French Horns, Fantasia (88), Taiko and the drum kit. libultra can't represent them, so those instruments will sound
  brighter than in a SoundFont player.
- **`scaleTuning`** is set to something other than 100 in 14 drum-kit zones and in Taiko, so their pitch doesn't follow
  the key.
- **`exclusiveClass`** (hi-hat choke) is used by 17 drum-kit zones. libultra can't represent it.
- **Pitch bend:** `erudnext 7` has 13 bends, `runnyeye` 716, `wakening` 166 and `courseclear` 127 (which also sets the
  bend range through RPN 0). The SF2 default bend range (2 semitones) matches libultra's default `bendRange` of 200
  cents.
- **Layer pans:** "Stereo Strings" layers two instruments with different pans (one near centre, one panned right).
  "Stereo Grand" pans each note by key (low notes left, high notes right) and is split into many velocity zones, so it
  will produce many keymaps.

### Decisions (2026-12-24)
| Topic | Decision |
|---|---|
| Manifest | Optional `"soundFont": "<path or URL>"` on each `musicBanks` entry. A value starting with `http://` or `https://` is a URL; anything else is a path **relative to the asset directory**, which is already mounted in the container. |
| Default | Without `soundFont`, the N64 General MIDI bank is used, unchanged. Existing games and the legacy reference tests are unaffected. |
| URL downloads | Raw `.sf2` only, no archives. No hash checking. Cached as `<cacheDirectory>/soundfonts/<url-hash>-<name>.sf2`, or `<url-hash>.sf2` when the URL has no `.sf2` file name (Google Drive links), and never downloaded again until the cache is deleted. Downloaded inside the container with Node's built-in `fetch` (Node 24). |
| Cache directory | `prepareAssets` takes a new, optional `cacheDirectory` parameter, exposed as `Environment.cacheDirectory`. Callers that know the platform build directory pass `build_<platform>/cache`. Without it, the pipeline uses a temp directory, so URLs still work but are downloaded on every run. |
| Encoded-sample cache | Yes. VADPCM `.aifc` files are cached in `<cacheDirectory>/soundfont_samples`, so `tabledesign`/`vadpcm_enc` (slow under emulation) run once per sample. |
| GM layout | v1 assumes a GM-layout SoundFont: bank 0 preset `p` is program `p`, and bank 128 preset 0 is the drum kit. No program remapping in v1. |
| Missing presets | A program (or the drum kit) that the SoundFont doesn't define **fails the build**, naming the song and program, consistent with intended change 4. The lookup is a separate function, so a "nearest preset" fallback (option 3 in the discussion) can be added later. |
| Layering | **Stereo pairs are mixed to mono** offline. Other overlapping layers are reduced to the **most prominent zone** (lowest attenuation, then widest range), with a per-bank warning. The kept zone's pan is the average of the merged layers' pans, so "Stereo Strings" stays centred. |
| Encode rate | **Revised during step 4:** `min(source rate, maxSampleRate)`, where `maxSampleRate` is an optional per-bank setting that **defaults to the output rate (32000)**. Rates are never lowered for the pitch limit; notes above it clamp flat, with the existing warning. The original plan computed the pitch limit from every zone's full key range. That would have cut about 20% of GeneralUser's GM samples, 103 of them below half their rate (`Trumpet-B5` 44.1 kHz → 7.2 kHz), because zones usually stretch up to key 127. With the 32 kHz cap, none of the 4,696 notes in the 8 example songs clamp; without any cap, 144 Orchestral Harp notes clamp, by up to 3.7 semitones. The cap also anti-aliases (the synthesizer can't reproduce anything above 16 kHz) and saves ROM. |
| Fidelity in v1 | **Core only:** key and velocity ranges, root key and tuning (`overridingRootKey`, `coarseTune`, `fineTune`, `pitchCorrection`), `scaleTuning`, loops (`sampleModes`, with the loop and address offset generators), `initialAttenuation`, `pan`, and the volume envelope. Everything else is ignored. LFOs, filters and the bend-range modulator are areas to explore later, see below. |
| SF2 reader | Our own, in `pipeline/n64_libultra`, with no npm dependency. (The npm registry is also blocked from the assistant's sandbox.) |
| Budget | v1 reports sizes only: `.ctl` (RAM) and `.tbl` (ROM) per bank and per instrument, with a warning when `.ctl` exceeds 64 KB. Nothing is dropped automatically. |
| Order | Straight to SF2, with no hand-written JSON bank stepping stone first. The shared pieces (keymap calculation, sorting and validation, loop AIFF writer, manifest and cache plumbing) are written as general modules, so JSON banks can reuse them later. |
| Desktop | Out of scope. Follow-up: desktop renders MIDI with the same SoundFont and retires the `matthewcpp/midi2snd` container. |
| Testing | Unit tests build tiny SF2 files in memory, like the synthetic MIDI writer. Integration tests use `FW64_TEST_SOUNDFONT`, a path to a real SF2, and are skipped without it. Acceptance is by listening on an emulator and on hardware. |
| Example | Both `audio_banks` music banks (`musicbank1` and `musicbank2`) use the hosted GeneralUser URL. The second bank exercises the download cache. |

### Design

**Flow for a music bank with a `soundFont`** (in `AudioBankBuilder.buildMusicBank`):
1. Resolve the SoundFont to a local file (`SoundFontSource.js`): either an asset-relative path, or a cached download.
   After downloading, check that the file starts with `RIFF....sfbk`. Google Drive can return an HTML warning page
   instead of the file (its virus-scan interstitial for large files). If that happens, fail with a clear message, or use
   the `drive.usercontent.google.com/download?id=...&export=download&confirm=t` form of the URL.
2. MIDI to type 0, compress, and build the sequence bank: unchanged.
3. Read the SF2 (`Sf2File.js`) and convert it to the existing **bank JSON** (`Sf2Bank.js`). The conversion writes
   metadata only, no audio. Each sound's `use` names a virtual sample file such as `s0123_r22050.aifc`, identifying the
   sample (or stereo pair) and its encode rate. `bank.sampleRate` is the output rate, so `Json2Ins` doesn't retune.
4. `Json2Ins` filters the bank to the songs, exactly as for the GM bank: empty instruments for selected programs, the
   channel-10 rule, and the pitch-limit warnings.
5. Extract and encode **only the samples the filtered `.ins` uses**, through the encoded-sample cache, into the work
   directory.
6. `BankCompiler` compiles `.ctl`/`.tbl` from the work directory; then print the size report.

**SF2 reader (`Sf2File.js`):** parses RIFF `sfbk` (`INFO`, `sdta/smpl`, and `pdta` with
`phdr/pbag/pmod/pgen/inst/ibag/imod/igen/shdr`). Global zones are honoured, and `sm24` is ignored. It returns presets
and instruments with their zones and generators, plus sample headers. Sample PCM is read lazily from the `smpl` offset,
so a 148 MB file isn't copied around.

**Bank conversion (`Sf2Bank.js`):** see step 4 for the implemented details.
- **Zone flattening:** for each preset, every preset zone is intersected with every instrument zone of its
  instrument. Generators combine per the SF2 spec: instrument values are absolute (global zone, then local), preset
  values are *added* (global zone, then local), and key and velocity ranges intersect.
- **Layout:** the keyboard is split into **key columns** at every zone boundary, and each column into velocity layers.
  Each cell keeps one sound: stereo pairs are mixed, then the most prominent layer is chosen and the pans are averaged.
  Adjacent cells and columns that play the same way are merged.
- **`scaleTuning` ≠ 100:** the column is split into one keymap per key.

**Keymaps:** for an encode rate `R'`, root key `K` and tuning `F` cents (`pitchCorrection`, `coarseTune` and
`fineTune` folded together):
- `c = F + 1200 × log2(R' / 32000)`;
- `keyBase = K − round(c / 100)` and `detune = round(c − 100 × round(c / 100))`.

**Envelope, volume and pan:**
- `attackTime = delay + attack`;
- `decayTime = hold + decay × sustain / 1000`, because the SF2 decay time is for a 100 dB change;
- `releaseTime = release`;
- all times are converted from timecents to µs, and key-scaled hold and decay are evaluated at each key range's middle
  key;
- `decayVolume = 127 × 10^(−sustain / 200)`;
- `sampleVolume = 127 × 10^(−0.4 × initialAttenuation / 200)`. The 0.4 scale is EMU and FluidSynth behaviour; see
  *Instrument balance* in step 6;
- `samplePan` maps −500…500 onto 0–127, with 64 as centre.

**Sample extraction and the encoded-sample cache:** see step 5.

### Steps
1. **Cache directory plumbing.** *Status: complete. The user verified it: `prepare_example_assets` for `audio_banks`
   on desktop and n64_libultra, and `scripts/n64_libultra/check_audio.sh` (the tool checks plus every pipeline test
   in the container, including the temporary cache fallback in `Pipeline.test.js`).*
   - `prepareAssets(manifestFile, assetDirectory, platform, outputDirectory, pluginManifest, cacheDirectory = null)`
     creates the directory if needed.
   - Without a cache directory, a `tmp` directory is used for the run and removed afterwards, so
     `Environment.cacheDirectory` is always valid.
   - Every platform's process function passes it to `Environment`. `processDesktop` and `processWeb` now `await`
     the shared desktop processor. Before this change they returned before processing finished, which lost errors and
     would also have removed the temporary cache mid-run.
   - `RunInDocker` creates the directory on the host, mounts it at `/cache_dir` and passes `--cache-dir /cache_dir`
     to `RunPipeline.js`. Without a cache directory, the docker arguments are unchanged.
   - `PrepareBuiltinAssets.js`, `PrepareGameAssets.js` and `examples/media/PrepareMediaDir.js` pass
     `build_<platform>/cache`. `RunPipeline.js` (the data link service) takes an optional `--cache-dir`, and
     `Pipeline.test.js` passes nothing, so it uses the temporary fallback.
   - Tests: `RunInDocker.test.js` covers the cache mount, the argument order, and resolving relative paths.
2. **SoundFont source.** *Status: complete. The unit tests pass on the host. The user verified the real download in
   the n64_libultra container: the `drive.google.com/uc?export=download&id=...` link for GeneralUser GS downloaded
   into `build_n64_libultra/cache/soundfonts/` without errors. Google Drive didn't serve its warning page for this
   31 MB file, so the plain `uc` link can be used in manifests.*
   - `SoundFontSource.resolve(soundFont, assetDirectory, cacheDirectory, {fetch})` returns a local `.sf2` path.
   - **Paths:** a value that isn't a URL is joined to the asset directory. The build fails if the file is missing.
   - **URLs:** a cached file is reused without contacting the URL. Otherwise the file is downloaded with `fetch`,
     streamed to `<destination>.download-<pid>`, checked, then renamed into place. A failed or invalid download leaves
     nothing in the cache.
   - **Header check:** every SoundFont, local or downloaded, must start with `RIFF....sfbk`. An HTML response gets an
     error suggesting the `drive.usercontent.google.com/download?id=...&export=download&confirm=t` link form. The
     pipeline doesn't rewrite links itself.
   - **Cache file names:** a 16-character SHA-256 prefix of the URL, plus the URL's file name when it ends in `.sf2`.
   - **Tests:** `SoundFontSource.test.js`, using a fake `fetch`. Not yet called by `buildMusicBank`; that's step 6.
3. **SF2 reader.** *Status: complete. The unit tests pass on the host, and the real-SoundFont test passes with
   both GeneralUser GS and FluidR3_GM2-2 (each loads in about 30 ms). The user verified all 15 `Sf2File.test.js`
   tests in the n64_libultra container with `FW64_TEST_SOUNDFONT` set to GeneralUser GS.*
   - `Sf2File.load(path)` reads `INFO` and `pdta` into memory. For `sdta/smpl` it records only the offset and length.
     `readSamples(sample)` reads one sample's 16-bit points from the file into an `Int16Array`. `sm24` is ignored.
   - It returns `info` (version, name, copyright, comment, engineer), plus:
     - `presets`: `{name, bank, program, globalZone, zones}`;
     - `instruments`: `{name, globalZone, zones}`;
     - `samples`: each header as stored in the file.
   - A zone is `{generators, keyRange, velRange}`. `generators` is a `Map` from operator to amount: signed, except
     that `instrument`/`sampleID` are indices and the ranges are `{lo, hi}`. Generators are **not** combined; that's
     step 4. Modulator chunks are size-checked and ignored.
   - **Global zones** follow the spec: only the first zone can be global, when it lacks the terminal generator
     (`instrument` or `sampleID`). Later zones without one are ignored, and so are generators after the terminal
     generator.
   - **Errors:**
     - files that aren't SF2;
     - SF3 (version 3), and other versions that aren't 2.x;
     - missing chunks;
     - chunk sizes that aren't a multiple of their record size;
     - zone or generator indices that decrease or don't match the file;
     - zones referring to instruments or samples that don't exist;
     - sample ranges outside `smpl`.
     ROM samples fail only if they're read.
   - Exports `Generator` (operator names) and `SampleType`.
   - Tests: `Sf2File.test.js`, using the in-memory builder `tests/n64_libultra/Sf2Writer.js`. With
     `FW64_TEST_SOUNDFONT` set, it also checks a real General MIDI SoundFont. For GeneralUser GS 1.471 that includes
     its known counts and preset names.
4. **Bank conversion.** *Status: complete. The unit tests pass on the host, and the real-SoundFont tests pass with
   both GeneralUser GS and FluidR3_GM2-2. The user verified it in the n64_libultra container:
   `scripts/n64_libultra/check_audio.sh` (including the GM `Json2Ins` reference tests, which show the percussion fix
   leaves GM output unchanged), and `Sf2Bank.test.js` plus `Sf2File.test.js` with `FW64_TEST_SOUNDFONT` set to
   GeneralUser GS.*
   - `Sf2Bank.convert(sf2, {outputRate, maxSampleRate})` returns `{bank, samples, warnings}`.
     - `bank` is bank JSON in the `n64_gm.json` format, so `Json2Ins` uses it unchanged; `bank.sampleRate` is the
       output rate, so nothing is retuned.
     - Each sound's `use` is a virtual file name: `sf<sample>[_<linked>]_r<rate>[_loop][_o<hash>].aifc`.
     - `samples` maps each name to `{sample, linkedSample, linkedStart, start, end, loop, sourceRate, encodeRate}`,
       which step 5 extracts. Points are positions in the SoundFont's sample data.
   - **Presets:**
     - Bank 0 programs become instruments `p<program>_<name>`, and bank 128 preset 0 becomes `drums_<name>`
       (`percussionDefault`). Other banks are ignored.
     - Duplicates get a warning and only the first is used.
     - A program the SoundFont lacks fails in `Json2Ins`, naming the song.
   - **Generators:**
     - instrument defaults, overridden by the instrument's global zone, then its local zone;
     - preset values (global, then local) are added;
     - instrument-only generators are ignored at preset level;
     - values are clamped to the spec ranges.
   - **Layout:** key columns at every zone boundary, each with velocity layers. Within a cell:
     - linked L/R samples with the same rate, length and relative loop are mixed;
     - then the lowest-attenuation layer is kept, with ties going to the larger zone, then file order;
     - the pan is the average of every layer in the cell.
     Adjacent cells and columns that play the same way (compared by content, not by zone) are merged. A column
     containing a `scaleTuning` ≠ 100 layer is split into one keymap per key, for **all** of its layers, so every
     layer in a column keeps the same key range.
   - **`keyBase`** may be 0–**255**: it's a `u8`, and both sequence players compute `(key − keyBase) × 100` as an
     `int`. FluidR3's Gun Shot needs 128. Values outside that range are clamped, with a warning.
   - **Loops:** `sampleModes` 1 and 3 loop (3 is played as 1). An invalid loop plays one-shot, with a warning. Address
     offsets are applied, and add a hash to the sample name.
   - **Warnings:**
     - one per preset that reduced layers;
     - one per preset with stereo samples that couldn't be paired: FluidR3's synth saws have L/R loops 2 points apart,
       so they're played as separate layers and reduced to one, centred;
     - invalid loops and ranges.
   - `Sf2Bank.lookupSound` is a port of `__n_lookupSoundQuick`. The tests check, for every instrument, every
     key/velocity pair against a brute-force scan, including the real SoundFonts.
   - **`Json2Ins` percussion fix:** channel 10 now starts on a percussion marker that selects `percussionDefault`.
     Previously it reused the drum kit's *instrument index* as a program number, which only worked because the GM
     bank's kit is at index 128. A missing program's error now names the song.
   - **Results:**

     | | GeneralUser GS | FluidR3_GM2-2 |
     |---|---|---|
     | Full conversion | ~35 ms; 4,350 sounds, 865 envelopes, 707 samples, 71 warnings (68 layer reductions, 3 invalid loops) | ~35 ms; 7,616 sounds, 845 samples, 55 warnings |
     | Clamped notes in the example songs | 0 | 2 in `runnyeye` (Slow Strings, up to 1 semitone flat) |

     After `Json2Ins` filtering with GeneralUser, the estimated `.tbl` sizes are:

     | Bank | Instruments | Sounds | Samples | `.tbl` | GM `.tbl` |
     |---|---|---|---|---|---|
     | `musicbank1` | 15 | 122 | 65 | ~1.45 MB | 641 KB |
     | `musicbank2` | 18 | 57 | 37 | ~620 KB | 288 KB |
     | `bomb_omb_music` | 8 | 49 | 41 | ~690 KB | 400 KB |
   - **Tests:**
     - `Sf2Bank.test.js` (19 synthetic tests, plus 2 with `FW64_TEST_SOUNDFONT`);
     - three `Json2Ins.test.js` tests for the percussion fix that run without the GM bank. The drum kit test fails
       without the fix.
5. **Sample extraction.** *Status: complete. The host tests pass, and the user verified it in the n64_libultra
   container with `scripts/n64_libultra/check_audio.sh`, including the real VADPCM encode test. The 726-point loop
   was stretched to 1,452, the 1,024-point loop kept, and the one-shot has no loop.*
   - **`vadpcm_enc` loop experiment** (`scripts/n64_libultra/vadpcm_loop_experiment.sh`, run by the user in the
     container). It encodes synthetic AIFFs with seamless loops and reports the results:
     - **loop points are kept exactly**, with no frame alignment (1001–2001 stays 1001–2001);
     - the loop state is the 16-point frame containing the loop start;
     - **the loop count is always `0xFFFFFFFF`** (forever);
     - **seams are within ADPCM noise**: about ±25 for normal loops, about ±120 for a 30-point loop;
     - **loops shorter than 800 points are repeated** up to at least 800 by default (100 → 800, 726 → 1452; `-l 16`
       turns this off). This is kept: the manual allows at most two loop crossings per audio frame, and at 32 kHz,
       60 fps and up to 2× pitch a frame reads about 1,070 source points;
     - **`SSND` size:** when the number of 9-byte frames is odd, `vadpcm_enc` includes the chunk's pad byte in the
       `SSND` size. So `Aifc.soundData`, and the `.tbl` data, has one extra byte. That matches the `ic.exe`
       references (the GM and SFX banks are byte-identical), and the byte after the last frame is never decoded.
       The `-t` sizes in the experiment (1,738 = 193 × 9 + 1 and 1,144 = 127 × 9 + 1) are this padding. They were
       first misread as an 8-byte length bug, until the container encode test showed the padding.
     - **`-t`** truncates after the frame following the loop end. The pipeline doesn't use it and truncates looped
       samples itself (see the resampler), which gives the same length and keeps the point data under its control;
     - `vadpcm_dec` writes big-endian points.
   - **`Resampler.js`:** a Kaiser-windowed sinc (β 8, 16 zero crossings, cutoff 0.95 × the lower Nyquist frequency),
     using a 512-phase table.
     - **Loops:** a looped sample's points from the output loop start `s' = ceil(start × ratio)` onwards are
       interpolated from the source loop's periodic extension, so the output loop is **exactly periodic and seamless**.
       The ratio must give a whole number of loop points.
     - **Truncation:** looped output stops one frame after the frame containing the loop end, filled with the
       repeating loop. That part is never played.
     - **Quality:** a 1 kHz sine at 44.1 → 32 kHz is within about 1 LSB, a 20 kHz tone is removed (peak 1), and one
       second of 44.1 kHz audio takes about 13 ms.
   - **`Sf2Bank` exact loop rates:** a looped sample that is resampled is encoded at `R'' = R × L'/L`, where
     `L' = max(2, round(L × R'/R))`, so its loop is a whole number of points. The keymap is tuned from `R''`, which
     may be fractional: for example 1000 points at 44.1 kHz give L' = 726 and R'' = 32016.6 Hz. The virtual name keeps
     `_r<R'>`.
   - **`Sf2File.readPoints(start, end)`** reads any range of the sample data, for address offsets and linked samples.
   - **`AiffWriter.js`:** mono 16-bit AIFF with `COMM` (the rate as an 80-bit extended value, rounded to an integer;
     the header rate isn't used downstream), plus `MARK` and an `INST` forward sustain loop, and `SSND`.
   - **`Sf2Samples.js`:**
     - `preparePoints` reads the points, mixes stereo pairs as `(l + r) / 2`, and resamples or truncates.
     - `encode` writes the AIFF, runs `tabledesign` and `vadpcm_enc` (default `-l`), and checks the AIFC loop: the
       same start, and a length that is a whole number of repeats.
     - `extract(sf2, samples, names, destDirectory, {cacheDirectory, soundFontKey, encode})` copies each sample from
       `<cacheDirectory>/soundfont_samples/<soundFontKey>/v<CacheVersion>/<name>`, encoding it first if it isn't
       cached. It encodes in a temporary directory inside the cache, then renames the file into place, so a failed
       encode leaves nothing behind. It returns `{encoded, cached}`.
     - `soundFontKey(filePath)` hashes the absolute path, size and mtime.
     - `CacheVersion` must be bumped whenever the encode output changes.
   - **Tests:**
     - `Resampler.test.js`: accuracy, anti-aliasing, exact periodicity and seams, short loops, clipping;
     - `AiffWriter.test.js`: the chunk layout, 80-bit rates and loop markers;
     - `Sf2Samples.test.js`: mixing, resampling, cache hits and misses, failed encodes, the SoundFont key, and a
       container-only real encode that checks the loop points, including the 800-point stretch;
     - a new `Sf2Bank.test.js` test for `R''`.
6. **Integration.** *Status: implemented 2026-12-24. The host tests pass. The user built and listened to the
   `audio_banks` ROM: `erudnext 7` sounds close to VLC and GarageBand, and after the attenuation and release fixes
   below, the other songs are in the ballpark of VLC and `gfaydark` is much improved. The user then ran
   `scripts/n64_libultra/check_audio.sh` and the `Pipeline.test.js` SoundFont test in the container, including after
   the report file change, and both pass.*
   - **Manifest:** `musicBanks` entries take two optional fields.
     - `soundFont`: a URL, or a path relative to the asset directory.
     - `maxSampleRate`: a positive integer, defaulting to the output rate. It's only valid with `soundFont`; without
       it, it gets a warning and is ignored.

     Without `soundFont`, the N64 GM bank is used, unchanged. The desktop pipeline ignores both fields.
     ```json
     {"name": "musicbank2", "dir": "music/bank2",
      "soundFont": "https://drive.google.com/uc?export=download&id=1t7gVlWR_HDQ17UpqrCr24VeljtL9TYEV",
      "maxSampleRate": 22050}
     ```
   - **`MusicBankProcessor`** resolves the SoundFont with `SoundFontSource` (downloading into the cache directory),
     validates `maxSampleRate`, and only looks for the GM bank when no SoundFont is used.
   - **`AudioBankBuilder`:**
     - **`buildInstrumentBank`** is the instrument half of `buildMusicBank`, so the SoundFont path can be tested on the
       host. With `options.soundFont = {path, cacheDirectory, maxSampleRate, encode}` it runs `Sf2Bank.convert`, then
       `Json2Ins` filtering, then `Sf2Samples.extract` for the `use` files of the written `.ins`, then `BankCompiler`.
     - **Warnings:** only the SoundFont warnings of instruments in the bank are printed, plus bank-wide ones such as
       duplicate presets. `Sf2Bank.convert` returns `warningsByInstrument` for this.
     - **Report file** (requested by the user): the builder returns the size report and the warnings (`report`,
       `warnings`) instead of printing them. `MusicBankProcessor` writes them to `<outputDirectory>/<bank>.report.txt`,
       next to the `.musicbank` and `.instrumentbank` files, and prints one summary line:
       `Music bank musicbank1: .tbl 1.42 MB, 2 warnings, report: …/musicbank1.report.txt`.
       - The file lists the instrument source (the SoundFont, or the N64 General MIDI bank), the size report, and
         the warnings: SoundFont conversion warnings for the bank's instruments, `Json2Ins` pitch-limit warnings, and
         a warning when the `.ctl` exceeds 64 KB.
       - It isn't added to the asset bundle, so it never reaches the ROM.
       - Manifest problems, such as `maxSampleRate` without `soundFont`, and the sample encoding notice still go to
         the build output.
     - **Size report**, for every music bank, GM included (`bankSizeReport`, also returned as `report`). For example:
       `Music bank musicbank1: .ctl 9.4 KB (RAM), .tbl 1.42 MB (ROM); 15 instruments, 122 sounds, 65 samples (0 encoded, 65 cached)`.
       It's followed by each instrument's sample data, largest first (shared samples count for each instrument).
   - **`Sf2Samples.extract`** prints `Encoding SoundFont samples, which are cached for later builds...` before its
     first encode.
   - **`audio_banks`:** both music banks use the GeneralUser URL.
     - `musicbank1` (`erudnext 7`) uses the default 32 kHz cap.
     - `musicbank2` sets `maxSampleRate` to 22050, at the user's request, so both rate paths are exercised and step 7
       can compare quality and size.
     - The banks don't share encoded samples, because the rate is part of the sample name.
   - **Instrument balance (found by listening, 2026-12-24).** The first ROM sounded clear and bright, and
     `erudnext 7` was close to VLC and GarageBand. But `gfaydark` sounded like the wrong instruments at the right
     pitch.
     - **Not a lookup bug.** A diagnostic built both banks from GeneralUser with a fake encoder that stores each
       sample's name in its data. It replayed every note of every song (2,852) through a port of the runtime's binary
       search over the compiled `.ctl`, and every note reached the sample the converter intended; none was silent.
       Loop-seam continuity (647 of 694 looped samples) confirms the sample data is read from the right offsets.
     - **`erudnext 7` only plays two instruments,** the harp (channel 6) and the goblin sound (channel 11). Its other
       program changes are on silent channels. `gfaydark` is the first song to exercise the piano, the strings
       (channels 2/3, 303 of its 647 notes) and four brass instruments.
     - **Cause: the attenuation scale.** With the spec formula, GeneralUser's strings came out at volume 23 (about
       −15 dB) against 127 for trumpet, trombone and tuba, so the brass covered the string melody. The old GM bank
       has every instrument and sound for these parts at volume 127 (its balance is in the sample levels), which is
       why `gfaydark` sounded close to VLC on the old path.
     - **Fix:** `Sf2Bank.AttenuationScale = 0.4` is applied to `initialAttenuation` (not to the sustain level).
       - The EMU sound cards the SF2 format was made for apply only 0.4 of the attenuation, and so does FluidSynth,
         which renders MIDI in VLC.
       - Most GM SoundFonts were balanced by ear on such players, so this is a player convention, not a property of
         GeneralUser, and it applies to every SoundFont. A SoundFont balanced on a player that follows the spec exactly
         would need 1; that could become a per-bank option if one is ever used.
       - Strings go from 23 to 64, horns from 101 to 116, and the piano from 90–127 to 111–127.
       - Volume is in the `.ctl`, so the encoded-sample cache stays valid.
     - **Drum kit:** `gfaydark` also selects GS kit 48 ("Orchestral") on channel 10. Its 30 timpani hits (keys 49,
       52, 53) play GeneralUser's Standard kit cymbals instead, as they did on the old GM path. See *Follow-ups*.
     - **Result (user listening):** all six `audio_banks` songs except `gfaydark` were then "within the ballpark" of
       VLC, and `gfaydark` improved but seemed to be missing instruments, notably the French horn.
   - **Dropped notes (2026-12-24).**
     - **Cause:** the compact sequence player has 24 voices (`NU_AU_SEQ_VOICE_MAX`) and never steals one.
       `__n_mapVoice` takes a voice from a free list, and when it's empty the note is silently dropped
       (`ALFlagFailIf(!vstate, …)` in `n_csplayer.c`).
     - **How long a voice is held:** it's only freed by the `AL_NOTE_END_EVT` that `__n_seqpReleaseVoice` posts when
       its release ends. Nothing frees it when a one-shot sample runs out. The sustain pedal holds voices until
       pedal-up, then the release runs.
     - **Why GeneralUser makes it worse:** its releases were designed for players with many voices (FluidSynth has
       256), and are much longer than the N64 GM bank's: strings 1.5 s against 0.2 s, piano 1.0 s against 0.4 s,
       and the crash cymbal 48.5 s for a sample of about 3 s.
     - **Simulation:** a voice-pool simulation (`/tmp`, not committed) replays each song with real timing, the pedal,
       and each sound's release, following the libnaudio rules above. In `gfaydark`, the N64 GM bank drops about 150
       of 617 notes (11 horn notes). GeneralUser as first converted dropped about 470 of 647, including **34 of the
       38 horn notes**, which matches what the user heard. 48 voices would drop about 30 with GM, but still about 320
       with GeneralUser's releases, so release length is the main lever.
     - **Fixes in `Sf2Bank`:**
       - **One-shot releases** are limited to the time the sample plays at its lowest key (pitch ratio clamped at 2).
         The voice is silent after that anyway, so there's no audible cost.
       - **All releases** are limited to `maxReleaseTime`, `DefaultMaxReleaseTime = 0.25` s. Like the 32 kHz output
         rate, **this is a limit of the N64's 24 non-stealing voices, not of a SoundFont**. The N64 GM bank uses
         0.2–0.4 s. A sparse song can afford more, so it's a per-bank manifest option.
     - **Effect:**
       - `gfaydark` models at about 178 dropped notes (18 horn notes), close to the GM bank;
       - `erudnext 7` at 69, against 66 for GM;
       - `runnyeye` and `wakening` drop none, and `freportn 5` drops 7.
       - `qeynos6` still drops about 220 of 343. Its harp holds the sustain pedal for most of the song, which fills
         the voices on the GM bank too; the dropped notes are hidden by the ringing harp.
     - **Manifest:** `maxReleaseTime` (seconds, a positive number, only with `soundFont`), validated by
       `MusicBankProcessor` and passed through `buildInstrumentBank`.
     - **Result (user listening, 2026-12-24):** the release limits "definitely moved the needle" for `gfaydark`.
       Remaining levers, if needed: more sequence voices (see *Follow-ups*), a lower `maxReleaseTime` for that bank,
       layer loudness compensation for the strings (see *Areas to explore*), and GS drum kit selection for its timpani.
   - **Tests:**
     - `SoundFontMusicBank.test.js` (host): uses a synthetic SF2 and a fake encoder that writes AIFC files of the
       right size. It covers instrument filtering, the warning filter, cache reuse with identical output,
       `maxSampleRate`, the size report, and the processor's option validation.
     - `Pipeline.test.js` (container): the GM test now uses a copy of the manifest with `soundFont` and
       `maxSampleRate` removed, so it never downloads. A new test, which also needs `FW64_TEST_SOUNDFONT`, builds both
       banks from that file through the whole pipeline with a cache directory, then rebuilds them directly. It checks
       that the rebuild reads every sample from the cache and produces an identical `.ctl`/`.tbl`, that rates respect
       the cap, and that the song headers are unchanged.
7. **Listening and tuning.** *Status: done for the `audio_banks` songs (2026-12-24). The user compared all six songs
   with VLC and GarageBand, and they all sound "really good".* The tuning is the attenuation scale and the release
   limits, recorded under step 6. Layer loudness compensation was explained and deferred (see *Areas to explore*).

### Areas to explore if it doesn't sound right
In rough order of expected benefit:
1. **Layer loudness compensation.** When overlapping layers are reduced to one, give the kept layer their combined
   loudness, capped at 127: the amplitude sum for the same sample, the power sum for different samples. GeneralUser's
   "Stereo Strings" are two layered string instruments, and FluidSynth plays both, so keeping one loses about 3–6 dB.
   This is the first thing to try if the strings are still quiet after the 0.4 attenuation scale.
2. **Bake a static low-pass** at `initialFilterFc` into each sample with ffmpeg. This is the biggest gap for piano,
   brass and drums.
3. **Map LFOs** onto libultra's per-instrument vibrato and tremolo.
4. **Read the bend-range modulator** (pitch wheel sensitivity), instead of assuming 200 cents.
5. **Mix overlapping layers** offline, instead of keeping one.
6. **Lower encode rates for the pitch limit,** if high notes clamp audibly. In this order:
   - first, compute the limit from the SoundFont's full key ranges, but never go below a floor such as
     `max(source / 2, 16 kHz)`;
   - then, compute it from the notes the songs actually play. `Json2Ins` would report each sound's highest played key,
     and the used samples are retuned in a second pass.
7. **Fall back to the nearest preset** for programs the SoundFont doesn't define.
8. **Enforce a size budget,** by lowering rates or dropping velocity layers to fit.

### Follow-ups
- **More sequence voices:** NuSystem gives the music player 24 voices (`NU_AU_SEQ_VOICE_MAX`) out of 32 physical
  voices (`NU_AU_SYN_PVOICE_MAX`), shared with the sound player's 8. More would need the custom audio init from
  Step 3b, plus RSP time and audio heap. It would reduce dropped notes in dense songs on any bank: in the simulation,
  32 voices take `gfaydark` from about 178 to about 97 dropped notes with GeneralUser.
- **Dropped-note report:** the pipeline could run the voice-pool simulation per song and warn about notes that will
  be dropped, like the existing pitch-limit warnings. That would make voice problems visible without listening.
- **GS drum kit selection** (a phase after Phase 4, requested by the user). In GS, which GeneralUser and VLC's
  FluidSynth follow, a program change on channel 10 selects a drum kit: bank 128, preset = program. Examples:
  `gfaydark` selects 48 "Orchestral" (timpani), `freportn 5` selects 51 (GeneralUser has no kit 51, so the Standard
  kit is right), and `bomb_omb` selects 0.
  - libultra has a single percussion instrument per bank, and treats a program change on channel 10 as a melodic
    program, so intended change 3 removes those program changes.
  - Possible approach for SoundFont banks: when a song selects a kit the SoundFont has, move that song's channel-10
    notes to a channel the song doesn't use (`gfaydark` leaves 12–16 free), and point it at a spare program slot that
    holds the converted kit.
  - This touches `MidiType0`, `Json2Ins` and `Sf2Bank`. GeneralUser's kits are 0, 1, 8, 16, 24, 25, 26, 32, 40, 48
    and 56.
- **Desktop:** render MIDI with the same SoundFont (for example fluidsynth in the desktop pipeline) and retire the
  `matthewcpp/midi2snd` container. Then both platforms sound alike.
- **Hand-written JSON banks** (user samples plus a small JSON bank), reusing the Phase 4 modules.
- Step 3b (reclaiming audio memory) frees RAM for larger `.ctl` data. Do it first if the GeneralUser banks prove large.

### Runtime facts the design must respect
These come from the libnaudio and NuSystem source, copied out under `build_n64_libultra/libsrc/`.
- **Playback speed = output rate (32000) × pitch ratio.** For music, the ratio is
  `2^(((key − keyBase) × 100 + detune) / 1200)`, from the keymap alone. Neither the sample's rate nor the bank's
  `sampleRate` is used.
- **Pitch limit:** the resampler clamps the ratio at `MAX_RATIO` (≈ 1.99996). Every key in a zone must satisfy
  `(keyMax − keyBase) × 100 + detune ≤ 1200`.
- **Sorting requirement:** `__n_lookupSoundQuick` (`n_seqplayer.c`) picks a note's sound with a **binary search**
  over the instrument's `soundArray`.
  - It goes left when `key < keyMin`, or when `vel < velocityMin && key <= keyMax`, and right otherwise.
  - So an instrument's sounds must be **sorted by key range, and by velocity range within the same key range, with no
    overlaps**, or some notes will silently find no sound.
  - **That isn't sufficient on its own:** every velocity layer that shares keys must have the **same key range**
    (key columns).
    - Counter-example: A = keys 0–60 at velocity 1–64, B = keys 0–40 at velocity 65–127, C = keys 41–60 at velocity
      65–127. These are sorted and don't overlap, but key 50 at velocity 10 isn't found. The search tests B, goes
      right, then tests C and goes left past A.
    - `Sf2Bank` therefore builds key columns.
  - The GM bank satisfies this. `Json2Ins` uses a linear search, so it won't catch a violation.
  - This probably explains why the IRIX `ic` reordered sounds. The SFX bank is unaffected, because the sound player
    indexes `soundArray` directly.
- **One sound per note:** each note plays exactly one `ALSound`.
- **Envelope:** `ALEnvelope` has `attackTime`, `attackVolume`, `decayTime`, `decayVolume` and `releaseTime` (times in
  microseconds, volumes 0–127).
- **Per-sound and per-instrument settings:** `samplePan`/`sampleVolume` per sound. Per instrument: volume, pan,
  priority, bend range (default 200 cents), and tremolo/vibrato type, rate, depth and delay.
- **Limits:**
  - 24 sequence voices (`NU_AU_SEQ_VOICE_MAX`) and 32 physical voices.
  - `.ctl` data is held in RAM, in framework64's heap since Phase 3 step 3 (512 KB then; since Step 3b step 4 it
    is all the free RAM); for scale, the full GM bank's
    `.ctl` is 54 KB.
  - `.tbl` sample data stays in ROM and is streamed by DMA.
  - Sequences are limited to 32 KB each.

### What already exists to build on
- **Bank JSON:** the `n64_gm.json` format.
  - `bank.instruments` maps a GM program to an instrument index, and `bank.percussionDefault` gives the drum kit.
  - `bank.sampleRate` is the rate the keymaps are tuned for.
- **`Json2Ins.js`:**
  - filters the bank to the songs;
  - adds empty instruments for selected programs;
  - applies the channel-10 rule;
  - retunes, and warns about the pitch limit.
- **`BankCompiler.js`:**
  - writes `.ctl`/`.tbl` from an `.ins` plus `.aifc` files;
  - reads the codebook and the first loop from the AIFC chunks;
  - keeps sounds in `.ins` order.
- **`AudioTools.js`:** `convertToAiff` (ffmpeg), `tableDesign` and `vadpcmEncode`.
- **Tests:** the `ReferenceData.js` helpers (`ctlInstruments`, `selectedPrograms`) and the synthetic MIDI writer in
  `Json2Ins.test.js`.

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
*Status: complete on an emulator, 2026-12-27. Still to do on hardware: run `audio_banks` with
`FW64_N64_AUDIO_DEBUG` under dense music plus SFX (DMA misses must stay 0), and press Reset on the console while
music plays. Requested by the user during Phase 3 step 3. Phase 3 stopped bank loads
leaking the audio heap. This step goes further: it removes NuSystem audio (`nualsgi`) entirely, which shrinks the
audio memory and makes it visible to the linker. The game heap then gets the free RAM. This is the first step toward
retiring NuSystem.*

### Memory layout before Step 3b (4 MB RDRAM, no Expansion Pak)
For the layout after Step 3b, see *Memory layout after Step 3b* at the end of the steps.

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

### Findings (2026-12-27): what `nualsgi` still does
Since Phase 3, framework64 only uses NuSystem audio for plumbing. Everything else goes through libaudio (`n_al*`)
directly.

| What `nualsgi` still does | Source |
|---|---|
| Audio manager thread: on each retrace it computes the number of samples, calls `alAudioFrame`, sends the RSP task to `nusched.audioRequestMQ`, waits for it and queues the AI buffer (3 buffers) | `nuaumgr.c` (~120 lines) |
| Sample DMA cache (64 × 1 KB buffers, freed after one unused frame, `osPiStartDma`) | `nuaudma.c` (~100 lines) |
| Heap wrappers (`alHeapInit` / `alHeapAlloc`) and the player init helpers | `nuauheap.c`, `nuauseqplayerinit.c`, `nuausndplayerinit.c` |
| `nuAuSeqPlayerSetNo`: a `nuPiReadRom` of a sequence into `data_ptr` | `nuauseqplayersetno.c` |
| Pre-NMI handling: fade both sequence players, stop the audio task 28 retraces later | `nuauprenmiproc.c`, `nuauseqplayercontrol.c` |
| `nuAuFrameCounter`, incremented after each audio task | `nuaudma.c` (`nuAuCleanDMABuffers`) |

- **Mixing** is done by libaudio and the RSP, not NuSystem. The sequence player and the sound player are both
  clients of the one synthesizer and share its 32 physical voices. `alAudioFrame` builds the command list (ADPCM
  decode, resample, envelope, pan, mix into the main bus, interleave), and `n_aspMain` runs it on the RSP.
- The only other NuSystem piece audio needs is the **scheduler** (`nuScAddClient` for retrace and Pre-NMI messages,
  `nusched.audioRequestMQ` for tasks). Graphics uses it too, so it stays for now.
- **The earlier plan had a hole.** It kept `nuAuPreNMIFuncSet(nuAuPreNMIProc)` and dropped
  `nuAuMgrFuncSet(nuAuSeqPlayerControl)`. But `nuAuPreNMIProc` only sets a fade flag, and the fade itself runs in
  `nuAuSeqPlayerControl`.
  - With player 1 uninitialised but the control callback kept, the fade would call `SetVol`/`Stop` on an
    uninitialised `ALCSPlayer`.
  - The fade also restores the volume to `0x7fff` afterwards, overriding `fw64_audio_set_music_volume`.
- **Stopping the audio task on reset is required.** Nintendo's checklist (`caution/index6.html`, 6-3, *Required*)
  says audio and graphics tasks must stop before the NMI, or the RSP may not work after reset. Manual 7.10 adds:
  stop issuing ROM DMAs. The fade is optional and is dropped.
  - framework64 has no graphics-side Pre-NMI handling (and no `osAfterPreNMI`, also *Required*). Note this for the
    NuSystem graphics step.
- **The DMA fallback is unsafe.** When no DMA buffer is free, `nuAuDmaCallBack` returns the first buffer in use, so
  the voice plays the wrong sample data. It's kept as is for now (it's proven code), but it's counted when
  `FW64_N64_AUDIO_DEBUG` is on.
- **There is already ~2 MB of unused RAM.** In `audio_banks.elf`:
  - code and data: `0x80025C00`–`0x8006D1D0` (~285 KB);
  - `.bss`: up to `0x8012B450` (~762 KB, including the 512 KB heap);
  - unused: `0x8012B450`–`0x8033F800` (**~2.08 MB**).

  Reclaiming the audio heap adds ~120–150 KB to that.
- **The 1 MB boot copy limit.** The CIC 6102 boot code copies only the first 1 MB of ROM into RAM, and `entry.s`
  doesn't load any more. So code plus data (not `.bss`) is limited to 1 MB however much RAM is free. Freed RAM is
  usable for heap and `.bss`, not for more code. This is out of scope for now. Going past 1 MB needs `entry.s` to DMA
  the rest of the code segment, or overlays.
- **Linkerscript issues found along the way.** `/usr/lib/n64/PR/aspMain.o` (the non-`n_` audio microcode) is linked
  even though only `n_aspMain` is used. The NOLOAD section says `*/libnutd.a` where it should say `libnustd.a`.

### Decisions (2026-12-27)
- **Remove NuSystem audio entirely** instead of the custom `nuAuInit` from the earlier ideas.
- **Keep NuSystem's scheduler** for this step: tasks still go to `nusched.audioRequestMQ`. Keep the changes targeted.
- **Closely adapt `nuaumgr.c` and `nuaudma.c`** (proven code first), including `osPiStartDma`.
- **Audio limits stay fixed engine constants.** See the follow-ups below.
- **Pre-NMI:** no fade. Stop sending audio tasks and sample DMAs as soon as the Pre-NMI message arrives.
- **Debug counters** behind the CMake option `FW64_N64_AUDIO_DEBUG`, shown as on-screen text in `audio_banks`. Heap
  usage is deterministic, so an emulator is enough to measure it.
- **The game heap takes the free RAM** (last step). It runs from the end of `.bss` to the framebuffers, with a
  linker `ASSERT` of at least 512 KB.
  - A per-game `HEAP_SIZE` override was planned at first, then dropped (2026-12-27): there was no compelling use.
    Memory that has to stay out of the heap (fixed buffers, overlays) would be a linkerscript section, which moves
    the heap start automatically. Budget testing can allocate a dummy block. libdragon also has no override.
- One commit per step. The user verifies and commits.

### Steps
0. Record these findings, decisions and steps. *(done)*
1. **Own the players and a static audio heap; keep `nuAuMgrInit`. Measure.**
   - `fw64Audio` owns one `ALCSPlayer`, `ALCSeq` and `ALSndPlayer`, and a sequence buffer of
     `FW64_N64_SEQUENCE_BUFFER_SIZE` from the audio heap.
   - The sequence is read with `nuPiReadRom` from the music bank's own `seq_file`. There's no second sequence
     player, no `nuAuSeqPlayerControl`, and no `PLAYPENDING` or `nuAuSeqFile_ptr` handling.
   - `nuAuInit()` is removed from `engine.c`. `fw64_n64_audio_init` calls
     `nuAuMgrInit(static array, FW64_N64_AUDIO_HEAP_SIZE, &nuAuSynConfig)`.
   - `nuAuPreNMIProc` is kept for this step only. Its fade does nothing now that nothing runs it, and it still stops
     the task.
   - `audio_banks` shows the heap usage with `FW64_N64_AUDIO_DEBUG`. The heap starts at 320 KB, then shrinks to the
     measured value plus a margin.
   - *Status: complete. The user verified it on an emulator (Ares): `Audio heap: 154704 / 163840`, the Phase 3
     regression checks in `audio_banks` and `audio_playback` passed, and an emulator reset worked. Reset on a
     physical console is still to be tested, once hardware is available.*
     - **Measured (2026-12-27): 154,704 bytes** (`Audio heap: 154704 / 327680`). That's at the low end of the
       150–200 KB estimate. It's mostly the 64 KB of DMA buffers, the 32 KB sequence buffer, the 16 KB command list,
       ~11 KB of AI buffers and the 8 KB thread stack.
     - `FW64_N64_AUDIO_HEAP_SIZE` is set to **`0x28000` (160 KB)**, which leaves ~9 KB of margin. The audio memory
       drops from 320 KB to 160 KB, now visible to the linker.
     - **Boot bug found and fixed.** The first build didn't boot: Ares stayed at "unloaded" and no breakpoint was
       hit.
       - `entry.s` clears `.bss` 8 bytes at a time until the remaining size is exactly 0 (`bnez`). The new array
         made `_codeSegmentBssSize` `0x10E44C`, which isn't a multiple of 8, so the loop never stopped and zeroed
         memory past `.bss`. The old size, `0xBE280`, happened to be a multiple of 8.
       - Fixed twice: `. = ALIGN(8);` at the end of the NOLOAD section in `linkerscript.ld.in`, and the loop now
         uses `bgtz`. The user confirmed the ROM boots with the alignment fix and committed both separately.
2. **Own audio manager (`audio_mgr.c`)** adapted from `nuaumgr.c` and `nuaudma.c`.
   - It provides the heap, synthesizer, command list, AI buffers, the thread (ID 6, priority 70), the DMA cache and
     the frame counter.
   - On Pre-NMI it stops calling `alAudioFrame` and stops sending tasks.
   - Debug counters: heap used, the most DMA buffers in use, DMA buffer exhaustion, command list high-water mark,
     allocation failures.
   - Without the debug flag, an allocation failure during init still logs and halts.
   - `nualsgi_n.h` is no longer included.
   - *Status: complete (emulator). Implemented 2026-12-27. The user verified it on Ares: it compiled cleanly, the
     regression checks passed, and an emulator reset during playback worked. Hardware testing, including Reset on a
     physical console, is still to be done once hardware is available. With a MIDI sequence playing and as many
     sounds as possible fired over it, `audio_banks` showed:*
     - *`Audio heap: 154704 / 163840`, exactly the step 1 measurement;*
     - *`DMA buffers: 33 / 64`, misses 0;*
     - *`Command list: 684 / 2048`.*

     *Both limits have plenty of margin: about half the DMA buffers and a third of the command list are used. That's
     data for the tunables follow-up: the command list could probably drop to 1024 (saving 8 KB), and the DMA
     buffers to about 48 (saving 16 KB). Confirm those values on hardware with the densest music first.*
     - `src/framework64/n64_libultra/audio_mgr.c`/`.h` hold the heap (`FW64_N64_AUDIO_HEAP_SIZE` moved here from
       `audio.c`), the synthesizer, the thread, the DMA cache and the frame counter `fw64_n64_audio_mgr_frame`.
     - `fw64_n64_audio_mgr_init()` sets up the heap and synthesizer. `audio.c` then creates the players (configs
       copied from `nuauconfig.c`), and `fw64_n64_audio_mgr_start()` starts the thread. Starting after the players
       exist removes a small race that `nuAuInit` had.
     - If any allocation from the audio heap failed, `start` returns 0, and `fw64_n64_audio_init` logs and halts.
       Allocations made inside libaudio (`alInit`, `alCSPNew`, `alSndpNew`) aren't checked. Their size is fixed and
       covered by the measurement.
     - The heap allocations are made in the same order and with the same sizes as in step 1, so `audio_banks` should
       show exactly 154,704 bytes used.
     - `audio_banks` with `FW64_N64_AUDIO_DEBUG` also shows the most DMA buffers in use per frame, DMA misses (no
       free buffer, the wrong sample data played) and the command list high-water mark against its 2048 capacity.
     - `nualsgi_n` is still on the link line, but nothing references it any more. It's removed in step 3.
3. **Link cleanup.**
   - Remove `libnualsgi_n` from the linkerscript and from the link line, and `aspMain.o` from the linkerscript.
   - Fix the `libnutd` typo.
   - Add `ASSERT(_codeSegmentBssEnd <= NU_GFX_FRAMEBUFFER_ADDR)`, and update the memory map comment.
   - *Status: complete. The user verified it 2026-12-27: no link errors, the examples run (including `spin_n64`), `nm`
     shows no `nuAu*` or `aspMain` symbols.*
     - **Result, `audio_banks` against the step 1 build:**
       - `_codeSegmentEnd` went from `0x8006D130` to `0x8006C490`: code and data are 3.2 KB smaller, net of the new
         `audio_mgr.c`.
       - `_codeSegmentBssEnd` went from `0x8017B57C` to `0x801525A0`: `.bss` is ~164 KB smaller, from the 160 KB heap
         reduction plus NuSystem's audio globals.
       - **~2.24 MB** is now unused between `.bss` and the framebuffers. The old 320 KB region at `0x8033F800` is
         part of it, and step 4 gives this space to the heap.
     - `linkerscript.ld.in`:
       - the `libnualsgi_n.a` `.text`/`.data`/`.rodata`/`.bss` entries and `aspMain.o` `.text`/`.data` are removed;
       - `libnutd.a` → `libnustd.a`, so libnustd's `.bss` is no longer discarded;
       - the `ASSERT` follows `END_NOLOAD(code)`;
       - the header memory map mentions the audio heap and the unused gap.
     - `cmake/framework64.libultra.cmake`: `-lnualsgi_n` is gone from the link line.
     - Expected: code and data shrink by the size of `aspMain` (visible as a smaller `_codeSegmentEnd`), and `nm`
       shows no `nuAu*` symbols. If `libnusys` referenced an audio symbol, the link would fail and name it.
4. **Game heap takes the free RAM.**
   - The linkerscript defines `_fw64HeapStart` (end of `.bss`, aligned to 16) and `_fw64HeapEnd`
     (`NU_GFX_FRAMEBUFFER_ADDR`), and asserts that the heap is at least 512 KB.
   - `engine.c` zeroes the region (the old heap array was zeroed `.bss`) and calls `InitHeap`.
   - *Status: complete. The user verified it 2026-12-27: reconfigured, rebuilt, and the examples behaved as
     expected.*
     - **Result for `audio_banks`:** `_codeSegmentBssEnd` = `_fw64HeapStart` = `0x800D2580`, and `_fw64HeapEnd` =
       `0x8038F800`.
       - The **heap is 2,871,936 bytes (~2.74 MB)**, up from 512 KB.
       - `.bss` is now ~407 KB.
     - `linkerscript.ld.in`, after the `.bss` `ASSERT`:
       ```
       _fw64HeapStart = ALIGN(_codeSegmentBssEnd, 16);
       _fw64HeapEnd = NU_GFX_FRAMEBUFFER_ADDR;
       ASSERT(_fw64HeapEnd - _fw64HeapStart >= 0x80000, ...)
       ```
     - `engine.c`: `memory_heap` and `FW64_N64_HEAP_SIZE` are removed. The heap is `_fw64HeapStart`–`_fw64HeapEnd`,
       zeroed, then `InitHeap`.
     - No CMake changes.

### Memory layout after Step 3b (4 MB RDRAM, no Expansion Pak)
| Address | Contents | Size |
|---|---|---|
| `0x80000000` | exception vectors | 1 KB |
| `0x80000400` | Z buffer (`NU_GFX_ZBUFFER_ADDR`) | 150 KB |
| `0x80025C00` | code and data (loaded from ROM; the 1 MB boot copy limit applies) | ~285 KB in `audio_banks` |
| | `.bss`, including the 160 KB audio heap (`audio_mgr.c`) | ~407 KB in `audio_banks` |
| `0x800D2580` (`_fw64HeapStart` in `audio_banks`) | framework64 heap: up to the framebuffers | ~2.74 MB in `audio_banks` |
| `0x8038F800` | 3 framebuffers (`NU_GFX_FRAMEBUFFER_ADDR`, 320×240×16-bit) | 450 KB |

### Things to keep consistent
- The output rate stays 32000 (`N64Defs.AudioOutputRate`).
- The audio thread priority (70) must stay above the game threads. The bounded waits in Phase 3 step 3 rely on it.
- The sequence buffer size (`0x8000`) is also enforced by the pipeline (`N64Defs.SequenceBufferSize`) and by
  `FW64_N64_SEQUENCE_BUFFER_SIZE`.
- Physical voices (32) = sequence voices (24) + sounds (8).

### Verification
Manual, like Phase 3. Every step:
- run `audio_banks` and `audio_playback` (emulator and hardware);
- run the Phase 3 regression checks: rapid sound play/stop, stale handles, same-track no-op, rapid track changes,
  bank switching while playing, looping, playback speed.

Per step:
- **Step 1:** the heap numbers on screen.
- **Step 2:** dense music plus rapid SFX on hardware (listen for crackles or dropouts); the debug counters (no DMA
  exhaustion, command list below its limit); pressing Reset on the console while music plays (a clean reboot, no
  buzz).
- **Step 3:** the link succeeds without `nualsgi_n`; `nm` shows no `nuAu*` symbols; the `ASSERT` passes.
- **Step 4:** `_fw64HeapStart`/`_fw64HeapEnd` in `nm`; several examples run.

### Follow-ups (noted 2026-12-27)
- **Per-game audio tunables.** For now the audio limits stay fixed engine constants: physical voices (32 = 24 sequence
  + 8 sound), maximum sounds (8), the sequence buffer (32 KB), the DMA buffer count and size (64 × 1 KB), the command
  list length (`0x800`) and the audio heap size. Later, consider exposing some of them as per-game CMake settings.
  - Base the defaults on measurements (the optional audio debug counters: DMA buffers in use or exhausted, command
    list high-water mark) rather than guesses.
  - The sequence buffer size also has to reach the pipeline (`N64Defs.SequenceBufferSize`), so a per-game value has
    to be passed to the asset build as well as the C build.
  - The voice counts trade sequence polyphony against simultaneous sounds.
- **Expansion Pak (8 MB) support: initial thoughts.**
  - Detect it at runtime with `osGetMemSize()` (`0x800000` with the pak). Decide per game whether the pak is
    unsupported, optional or required, perhaps through a CMake setting. Optional means the game still has to fit in
    4 MB.
  - Code and data are linked at fixed addresses below 4 MB. The extra 4 MB is most naturally **more heap**:
    - either the allocator manages a second region at `0x80400000`–`0x80800000`;
    - or the framebuffers (and Z buffer) move to the top of 8 MB at runtime (`nuGfxSetCfb`, `nuGfxSetZBuffer`; today
      `NU_GFX_FRAMEBUFFER_ADDR` is a compile-time constant), so the heap is one contiguous block from the end of
      `.bss` to the framebuffers.
  - Higher resolutions (e.g. 640×480, 600 KB per 16-bit buffer) are realistically only possible with the pak, and
    they affect the framebuffer layout, so the two decisions go together.
  - The 1 MB boot copy limit on code and data (IPL3 copies 1 MB of ROM) is unaffected by the pak.
  - Testing has to cover both configurations, on emulators (most let you toggle the pak) and on hardware.

## Sound effect envelopes (2026-12-28)

### Finding
The user added a 225 s song (`a_ki_feeling.ogg`, stereo 44.1 kHz) to `sound_effects/bank1` to test playing
recorded audio as a sound. The pipeline encoded all of it (the bank is 4.2 MB), but it played as silence, then a short,
quiet fragment, then nothing.
- Every sound in a sound bank shared one envelope from `SoundBankData.js`, inherited from the container:
  `attackTime 0, attackVolume 127, decayTime 4000000, decayVolume 0, releaseTime 200000`.
- The libnaudio sound player (`n_sndplayer.c`) follows it exactly: `AL_SNDP_DECAY_EVT` ramps the volume to
  `decayVolume` over `decayTime / pitch`, then posts `AL_SNDP_STOP_EVT`, which applies the release and stops the voice.
  So **every sound faded to silence over 4 s and was stopped at about 4.2 s**. Short effects faded too: a 1 s effect
  ended at 75% volume or less.
- The song also begins with 3.0 s of digital silence, so only the faded start of the music could be heard.
- Past the end of a sample the ADPCM loader (`n_load.c`) decodes zeros, so a sound whose envelope outlasts its sample
  is silent until it is stopped.

### Decisions
- **No fade:** each sound gets its own envelope that holds full volume (`decayVolume 127`) for the sound's length.
- **`decayTime`** is the length at a pitch of 1.0: `ceil(samples × 1e6 / outputRate)`, where samples counts only
  whole VADPCM frames (16 samples in 9 bytes, the loader rounds `len` down). It uses the output rate rather than the
  encode rate because the player divides by the pitch, so it stays correct for sounds played at a lower pitch.
  `decayTime` is an s32, which limits a sound to about 35 minutes; the pipeline rejects longer sounds. It is never `-1`,
  which the player treats as "hold forever".
- **Release: 20 ms** (was 200 ms). It only applies when a sound is stopped: short enough to stop promptly and free the
  voice soon after a sound ends, long enough to avoid a click.
- The reference tests reproduce the legacy shared envelope with the `legacyEnvelope` option of `SoundBankData` and
  `buildSoundBank`.
- No runtime changes: `audio.c` already treats `AL_STOPPED` as finished, and desktop never had an envelope.

### Changes
- `SoundBankData.js`: `addSound(aifcFile, durationMicroseconds)` adds an envelope per sound; `legacyEnvelope` option.
- `AudioBankBuilder.js`: `soundDuration(aifc, outputRate)`, used by `buildSoundBank`.
- `AudioBankBuilder.test.js`: the reference comparisons use `legacyEnvelope`; new tests for the envelopes, the duration
  calculation and the s32 limit, and a container test reading the envelopes back from a built `.ctl`.
- *Status: complete and committed. The user listened on an emulator (2026-12-28): the 225 s song played in full at
  constant volume, starting after its 3 s of leading silence.*

## Recorded music tracks

A music bank can hold recorded tracks (for example a song with vocals) instead of MIDI sequences. On N64 they play
through the sound player as long VADPCM sounds, streamed from ROM like any sound effect. Desktop already plays `.ogg`
tracks from music banks with SDL_mixer (`Mix_LoadMUS`). This depends on *Sound effect envelopes* (no fade).

### Decisions (2026-12-28)
| Topic | Decision |
|---|---|
| Bank contents | A music bank is **all MIDI or all recorded**. Mixing them is a pipeline error on both platforms. |
| File types | **`.ogg` only** for now. Desktop copies it unchanged, N64 converts it with ffmpeg. |
| Bank type | A 4th field in the `.musicbank` header: `0` MIDI, `1` recorded. |
| Encode rate | A per-bank `sampleRate` setting, **default 22050** (about 750 KB of ROM per minute), at most 32000. Tracks play at a pitch of `sampleRate / 32000`. |
| Stereo | Downmixed to mono on N64. Desktop keeps stereo. |
| Playback speed | Ignored for recorded tracks for now. |
| Looping | As now: play the track again once it reports `FW64_AUDIO_STOPPED`. |
| Test asset | Generated tones, committed. |
| Sound player events | **4 per sound** (36 for 9 sounds), up from 2 per sound. |
| Track length | The N64 pipeline **fails** if a recorded track is longer than **35 minutes** (real time, at its encode rate). |
| `sampleRate` on a MIDI bank | Ignored with a warning. |

### Design
**Bank format**
- The `.musicbank` header grows from 12 to 16 bytes:
  1. `track_count`;
  2. `bank_asset_id`;
  3. `sequence_bank_size`;
  4. new: `type`.

  MIDI banks are unchanged apart from field 4.
- A recorded bank's `.instrumentbank` is built like a sound bank (`SoundBank.writeFile`: header, `.ctl`, `.tbl`),
  with one sound per track in sorted file order. The `.musicbank` has `sequence_bank_size` 0 and no sequence data.
- The encode rate is stored in the compiled bank's `ALBank.sampleRate`, which nothing else reads (see *How playback
  pitch is determined*). The runtime pitch is `bank->sampleRate / FW64_N64_AUDIO_OUTPUT_RATE`.
- Envelopes come from `soundDuration(aifc, outputRate)`. It uses the output rate, not the encode rate, because the
  player divides `decayTime` by the pitch.

**Voices and sound slots**
- libnaudio supports only one sound player: `n_alSndpNew` registers itself as `n_syn->n_sndp`, and the `alSndp*`
  macros drop the player argument. But `alSndpAllocate` takes any `ALSound*`, so music and effects can share it.
- The sound player is created with `FW64_N64_SOUND_PLAYER_SOUNDS = FW64_N64_MAX_SOUNDS + 1` (9).
  `alSndpAllocate` returns the lowest free id, so the music track can land in any slot.
  - `sound_slots` grows to 9 entries, each with an `is_music` flag.
  - `fw64Audio` gets `music_sound_id` (-1 when none).
  - Effects stay limited to 8 at once: `play_sound` counts the effect slots in use and returns -1 at 8, before
    allocating.
- **Event queue: 4 events per sound** (`FW64_N64_SOUND_PLAYER_SOUNDS * 4` = 36, was `FW64_N64_MAX_SOUNDS * 2` = 16).
  The queue holds the player's own frame event, one pending envelope event per allocated sound (two while it
  releases: the pending `STOP` and the `END`), and every API event posted since the last audio frame. A recorded
  track posts 3 at once (pitch, volume, play), and `stop_all_sounds` posts up to 8. 16 could already overflow with 8
  effects. When the queue is full, `n_alEvtqPostEvent` drops the event silently, and a dropped stop would leave a
  track that can't be stopped, so `stop_music_and_wait` would time out. A queue item (`N_ALEventListItem`) is about
  32 bytes, so the change costs about 1 KB of the audio heap. Check the heap reading in the `audio_banks` debug
  overlay.
- Physical voices stay at 32 (24 sequence + 8 sounds). In recorded mode the sequence player has no sequence, so its
  voices are free. In MIDI mode the 9th sound is never allocated.
- The handle and slot helpers skip music slots:
  - `fw64_n64_audio_get_sound_slot` rejects them, so an effect handle can never reach the music;
  - `stop_all_sounds` and `all_sounds_finished` ignore them, so loading a sound bank doesn't stop the music.
- `update_sounds` runs over all 9 slots. When the music slot is freed, it sets `music_sound_id = -1`. The 4 handle
  slot bits already fit 9 slots.

**Music path (`audio.c`)**
- **Structs:** `fw64MusicHeader` gets `uint32_t type`. `fw64MusicBank` gets `type` and `ALBank* bank`.
- **Loading:** a recorded bank reads only the `.ctl` (`fw64_n64_audio_read_rom` and `alBnkfNew`, as for sound banks).
  It has no `seq_file` and doesn't call `alCSPSetBank`.
- **Idle check:** `music_player_idle` depends on the type:
  - MIDI: as now;
  - recorded: `music_sound_id == -1`, after `update_sounds`.

  `stop_music_and_wait`, the PENDING state (a track change waits for the old track's 20 ms release) and bank
  switching all reuse it. The music state machine is unchanged.
- **Starting a recorded track:**
  1. `alSndpAllocate(bank->instArray[0]->soundArray[track])`, and mark the slot STARTING with `is_music` set;
  2. `alSndpSetSound(id)`, `alSndpSetPitch(rate / output rate)`, `alSndpSetVol(music_volume × MAX_VOL)`;
  3. `alSndpPlay`.

  **Checked (2026-12-29):** the pitch and volume events are posted with no delay before the play event, and this
  works. `n_alEvtqPostEvent` only inserts an item before another when `delta < nextItem->delta`, so events with the
  same delta stay in the order they were posted. The `PITCH` and `VOL` handlers store `state->pitch` and `state->vol`
  even while the sound is stopped, and `AL_SNDP_PLAY_EVT` reads both.

  `alSndpAllocate` sets the starting volume to `32767 × sound->sampleVolume / AL_VOL_FULL`. `alSndpSetVol` replaces
  it, which is correct while the pipeline writes `sampleVolume` 127. Say so in a comment.
- **STARTING to PLAYING:** follows the music slot. When the slot is freed, the state goes to STOPPED.
- **Stopping:** `alSndpStop` on the music slot, reusing `stop_requested` for a stop sent before the track has
  started.
- **`play_music`:** the sequence length check only applies to MIDI banks.
- **`set_music_volume`:** with an active music slot, `alSndpSetSound` then `alSndpSetVol`.
- **Playback speed:** stored, but the tempo update only runs for MIDI. Document this in `audio.h`.

**Pipeline**
- **`AudioBankBuilder.js`:**
  - `musicBankType(sourceDirectory)` returns `"midi"` or `"recorded"`. It throws when `.mid`/`.midi` and `.ogg` are
    mixed, or when there are no tracks. `.desktop_ogg` and other files are ignored, as now.
  - `buildSoundBank` gains:
    - `options.sampleRate`: the encode rate, defaulting to `outputRate`, validated as an integer between 1 and
      `outputRate`; it goes to `convertToAiff` and `SoundBankData`;
    - `options.fileTypes`, defaulting to `SupportedSoundFileTypes`.

    Durations keep using `outputRate`.
  - New `buildRecordedMusicBank(sourceDir, name, workDir, {sampleRate = 22050})` wraps `buildSoundBank` with
    `fileTypes {".ogg"}`. It returns `{ctlPath, tblPath, tracks}`.
  - **Track length limit:** `buildRecordedMusicBank` throws, naming the file and its length, if a track is longer than
    `MaxRecordedTrackSeconds` (35 × 60). The length is real time: whole VADPCM frames × 16 ÷ the encode rate.
    - **Why:** the sound player divides `decayTime` by the pitch and caps the result at `INT_MAX` µs, about
      35.8 minutes (`_DivS32ByF32` in `n_sndplayer.c`). A longer track would end early with no error.
    - The existing `decayTime` s32 check doesn't catch this. It allows about 52 minutes at 22050 Hz, because
      `decayTime` uses the output rate.
- **`SoundBankData.js` cleanup:** the constructor comment says libultra "plays every sound in a bank at this rate",
  which is wrong (see *How playback pitch is determined*). Correct it: the runtime ignores the field, except as the
  encode rate of a recorded music bank.
- **`n64_libultra/MusicBankProcessor.js`:**
  - Choose the build by type.
  - For recorded banks, validate `sampleRate`. Warn that `soundFont`, `maxSampleRate` and `maxReleaseTime` are
    ignored, like `_instrumentOptions`.
  - For MIDI banks, warn that `sampleRate` only applies to recorded music banks and is ignored, in the same form as
    the `maxSampleRate` warning.
  - Write the 16-byte header (MIDI banks get type 0).
  - Write a short report: the rate, `.tbl` size and each track's duration.
  - Write the `AudioHeader` track names from the source file names (`0_scale.ogg`), as desktop does, so both platforms
    generate the same defines. MIDI banks keep `${song}.mid`.
- **`desktop/MusicBankProcessor.js`:** throw when `.mid` and `.ogg` are mixed, so track indices can't differ between
  platforms. `sampleRate` is ignored on desktop.

**Test asset and example**
- `scripts/n64_libultra/generate_recorded_test_tracks.sh` runs ffmpeg (`aevalsrc`) in the n64_libultra container and
  writes two `.ogg` files to `assets/music/recorded/`, which are committed. It encodes with `-c:a libvorbis`, which needs the
  rebuilt image, see Step 1.
  - `0_scale.ogg`: 15 s, a C major scale from C4 up to C5 and back down, with one note per second. A wrong pitch or speed is obvious by ear and
    against desktop, and the length can be timed.
  - `1_stereo.ogg`: about 8 s, 440 Hz left and 660 Hz right. Both tones should be heard on N64.
- `examples/audio_banks`: add `musicbank3` (`{"dir": "music/recorded"}`) to `assets.json`, and add it to
  `music_banks` in `game.c` (`MUSIC_BANK_COUNT` 3).

### Steps
Each step ends with the user building and testing outside the sandbox.
1. **Pipeline:** `musicBankType`, `buildSoundBank` `sampleRate`/`fileTypes`, `buildRecordedMusicBank`, both
   `MusicBankProcessor`s and the 16-byte header.
   - Also: the 35-minute track check, the `sampleRate` warning for MIDI banks, the `AudioHeader` track names and the
     `SoundBankData.js` comment fix.
   - Host tests:
     - `musicBankType`: all MIDI, all `.ogg`, mixed, empty, `.desktop_ogg` ignored;
     - `sampleRate` validation, and the warning on a MIDI bank;
     - the header layout;
     - the track length check: 35 minutes passes, one VADPCM frame more fails;
     - track names: the N64 and desktop processors give `AudioHeader` the same names for the same `.ogg` directory,
       so the generated defines match.
   - Container tests: `buildRecordedMusicBank` on ffmpeg-generated tones in a temp directory:
     - `bankSampleRate(ctl)` is 22050;
     - the `.aiff` files are mono at 22050 Hz;
     - `decayTime` equals the frame count × 1e6 / 32000;
     - track order follows the sorted listing;
     - a mix is rejected.
   - The runtime must read the 16-byte header in the same change (`fw64MusicHeader` gets `type`), or MIDI banks
     break.
   - **Changes (2026-12-29):**
     - New `pipeline/MusicBankType.js`, shared by both platforms: `detect(sourceDirectory, name)` returns `"midi"` or
       `"recorded"`, and holds the file type sets. It replaces the planned `AudioBankBuilder.musicBankType`, because
       desktop needs the same check.
     - `AudioBankBuilder.js`:
       - `buildSoundBank` gains the `sampleRate`, `fileTypes` and `maxSoundSeconds` options, and also returns `files`
         (the source file names) and `sampleCounts`;
       - new `buildRecordedMusicBank`, which returns `{ctlPath, tblPath, tracks, files, durations, sampleRate}`;
       - new helpers `soundFiles`, `soundSampleCount`, `validateSampleRate` and `validateSoundLength`;
       - new constants `DefaultRecordedSampleRate` (22050) and `MaxRecordedTrackSeconds` (2100).
     - `n64_libultra/MusicBankProcessor.js`:
       - is split into `_processMidi` and `_processRecorded`;
       - new `musicBankHeader(trackCount, index, sequenceBankSize, type)` writes the 16-byte header;
       - new `trackFiles(type, result)` gives the names for `AudioHeader`;
       - new `_recordedOptions` and `recordedReportText`;
       - `_instrumentOptions` warns about `sampleRate`.
     - `desktop/MusicBankProcessor.js` calls `MusicBankType.detect` before writing anything.
     - `SoundBankData.js`: the `sampleRate` comment is corrected.
     - `audio.c`: `fw64MusicHeader` gets `type`, and the `FW64_N64_MUSIC_BANK_TYPE_*` defines are added.
       `fw64_audio_load_musicbank_asset` returns 0 for a recorded bank until Step 2.
     - Tests:
       - new `pipeline/tests/n64_libultra/RecordedMusicBank.test.js` (9 host tests, 2 container tests);
       - `Pipeline.test.js` checks the type field and reads the sequence bank from offset 16.
     - The mixed-bank rejection is a host test, on both processors, rather than a container test.
   - **Finding:** the container's ffmpeg (`ffmpeg-hvqm2`, built with `--disable-autodetect`) had no libvorbis, only
     ffmpeg's own Vorbis encoder, which is experimental and stereo only.
     - The Dockerfile now builds ffmpeg with `--enable-libvorbis` (`libvorbis-dev` in the build stage, `libogg0`,
       `libvorbis0a` and `libvorbisenc2` in the image).
     - The tool checks also require the `libvorbis` encoder, the `ogg` muxer and the `aevalsrc` filter.
     - Decoding still uses ffmpeg's native Vorbis decoder, which ffmpeg prefers over libvorbis, so existing sound
       banks are unchanged.
     - The container tests and the Step 3 generator use `-c:a libvorbis`.
   - **Case-independent extensions (2026-12-29):**
     - `MusicBankType.fileExtension` lowercases the extension. `detect`, both music bank processors and the N64
       `buildMusicBank` use it.
     - The desktop sound bank processor also compares in lower case, as N64 already did.
     - N64 MIDI banks now accept `.midi` as well as `.mid`, as desktop did, so a `.midi` file can't shift track
       numbers between platforms.
     - No example asset is affected.
   - *Status: complete (2026-12-29). The user rebuilt the image with libvorbis, and `check_audio.sh` passes (tool
     checks and all pipeline tests). `audio_banks` works as before on n64_libultra and desktop.*
2. **Runtime:** the sound slots and the music path above. Document in `audio.h` that the playback speed is ignored
   for recorded tracks.
   - Also: the event queue goes to 4 events per sound, and a comment explains the `sampleVolume` assumption.
   - Record the audio heap reading before and after.
   - **Changes (2026-12-29):**
     - `audio.h`:
       - adds `FW64_N64_SOUND_PLAYER_SOUNDS` (9) and the `fw64N64MusicBankType` enum;
       - `fw64N64SoundSlot.is_music`;
       - `fw64MusicBank` gets `type` and `bank`;
       - `fw64Audio` gets `music_sound_id`, and `sound_slots` grows to 9.
     - `audio_mgr.h`: `FW64_N64_AUDIO_OUTPUT_RATE` moved here from `audio_mgr.c`, for the pitch.
     - `audio.c`, sounds:
       - the sound player has 9 sounds and 36 events (`FW64_N64_SOUND_PLAYER_EVENTS_PER_SOUND`);
       - `play_sound` refuses a 9th effect (`fw64_n64_audio_sound_effect_count`);
       - handles never reach a music slot;
       - `stop_all_sounds` and `all_sounds_finished` skip it;
       - freeing the music slot clears `music_sound_id`.
       - New `fw64_n64_audio_stop_sound_slot` is shared by `stop_sound`, `stop_all_sounds` and the music path. It
         sends a stop once per sound: a second stop would only cost an event, because the player ignores a stop for a
         sound that is already releasing.
     - `audio.c`, music:
       - `load_musicbank_asset` reads only the `.ctl` for a recorded bank;
       - `music_player_idle` depends on the type (recorded: runs `update_sounds`, then checks
         `music_sound_id == -1`);
       - new `fw64_n64_audio_start_recorded_track`, `fw64_n64_audio_music_track_playing` and
         `fw64_n64_audio_stop_music_track`;
       - the sequence length check, the tempo update and `set_music_playback_speed` only apply to MIDI;
       - `set_music_volume` also sets the volume of the music slot.
     - **Change from the design:** `fw64_n64_audio_update` now updates sounds before music, so a recorded track's
       state follows its slot in the same frame. MIDI is unaffected.
     - `src/framework64/audio.h`: documents recorded tracks (their own slot, sound bank loads don't stop them) and
       that the playback speed only applies to MIDI tracks.
   - **Verification** (the recorded path can only be heard after Step 3):
     - the N64 and desktop builds;
     - `audio_banks` MIDI banks and sound effects behave as before, including 8 effects at once with a 9th refused;
     - the audio heap reading (154,704 bytes before).
   - **Build fix:** `fw64_n64_audio_stop_sound_slot` needs `(void)audio;`. The libnaudio `alSndp*` macros drop
     their player argument, so `audio` counts as unused, and warnings are errors.
   - **Audio heap:** 155,312 / 163,840 bytes, up 608 bytes from 154,704 (20 more queue events and a 9th sound
     state). 8,528 bytes remain free.
   - *Status: complete on Ares (2026-12-29). The user built `audio_banks`, and MIDI music and sound effects work as
     before.*
3. **Test asset and example:** the generator script, `assets/music/recorded/`, and `musicbank3` in `audio_banks`.
   - **Changes (2026-12-29):**
     - `scripts/n64_libultra/generate_recorded_test_tracks.sh` runs ffmpeg in the container (libvorbis, `-q:a 6`,
       44.1 kHz). It writes `assets/music/recorded/0_scale.ogg` and `1_stereo.ogg`, then prints their format with
       ffprobe. Each note and tone fades in and out over a few milliseconds so the note changes don't click.
       - `0_scale.ogg` is mono: 15 notes of 1 s each, joined with `concat`.
       - `1_stereo.ogg` is stereo.
     - `examples/audio_banks`:
       - `musicbank3` (`music/recorded`, default `sampleRate`) in `assets.json`, and `MUSIC_BANK_COUNT` 3 in
         `game.c`;
       - the music column also shows the music state (`fw64_audio_get_music_status`) and the volume;
       - L and R lower and raise the music volume in steps of 0.1 (`AudioState.music_volume`, in tenths).
     - The user asked for text only, with no button sprites, because they plan to rework the example.
   - **Fix:** the script's ffprobe check passed both files to one ffprobe call, which accepts only one input. It now
     runs ffprobe once per file.
   - *Status: complete (2026-12-29). The tracks are 15.000 s mono and 8.000 s stereo at 44.1 kHz. Bank 3 loads and
     plays on n64_libultra (Ares) and desktop.*
4. **Listening** on Ares, then on hardware:
   - bank 3, track 0: the scale plays at the right pitch and speed (compare with desktop), and the state goes to
     Stopped at about 15 s;
   - track 1: both tones are heard;
   - switching tracks and banks while playing, stopping, the same-track no-op and the volume control all work;
   - effects play over a recorded track (up to 8), and loading a sound bank doesn't stop the music;
   - MIDI banks behave as before;
   - the debug counters show no DMA misses;
   - desktop: bank 3 plays in stereo.
   - *Status: passed on Ares and desktop (2026-12-29). Every item passed the user's listening tests. Hardware is
     pending.*

### Follow-ups
- **Retire `matthewcpp/midi2snd`.** The desktop pipeline still converts MIDI to `.ogg` with this Docker image. The
  user plans to retire it in a follow-up change, for example by rendering MIDI with the same SoundFont in the desktop
  pipeline (see Phase 4 *Follow-ups*).
- Other formats for recorded tracks (`.wav`, `.flac`), which need a desktop conversion to `.ogg` or a runtime change.
- A seamless loop using VADPCM loop points, which doesn't fit the current "play once, report stopped" model.
- Playback speed for recorded tracks (a pitch change, like speeding up a tape).
- **Republish `matthewcpp/framework64_n64_libultra`** with the libvorbis ffmpeg build. Until then, the published
  image fails the Dockerfile's new tool checks and the recorded music container tests.
- A hardware run of the Step 4 checklist.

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
- **Phase 4 – SoundFont instrument banks:** planned, see *Phase 4* above.
- **Step 3b – remove NuSystem audio and give the heap the free RAM:** done (emulator), see *Follow-up: reclaiming audio
  memory (Step 3b)*. Hardware checks are pending.
- **Recorded music tracks:** done (emulator and desktop), see *Recorded music tracks*. Hardware checks are pending.

## Open items
- Check how libultra's compact sequence player handles a program change on channel 10.
