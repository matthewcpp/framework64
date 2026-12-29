# n64_libultra: Removing NuSystem

The goal is to retire NuSystem entirely from the n64_libultra backend, and use libultra (and our own code) directly.
This document is the starting point for that work. It records what has been removed, what still depends on NuSystem,
and the facts and lessons that later steps need.

*Written 2026-12-27, at the end of the audio removal (Step 3b in `docs/n64_libultra_audio.md`).*

## Done: NuSystem audio (`nualsgi`)
Completed and verified on an emulator (Ares) on 2026-12-27. Hardware checks are still to do. The details are in
*Follow-up: reclaiming audio memory (Step 3b)* in `docs/n64_libultra_audio.md`.
- `src/framework64/n64_libultra/audio_mgr.c`/`.h` replace `nualsgi`'s audio manager and sample DMA cache. They
  are a close adaptation of `nuaumgr.c` and `nuaudma.c`. `audio.c` drives libaudio (`n_al*`) directly.
- `libnualsgi_n` and the unused `aspMain.o` are no longer linked. `nm` shows no `nuAu*` symbols.
- Audio memory is a 160 KB static array (measured usage 154,704 bytes). It used to be a hidden 320 KB region below
  the framebuffers.
- The framework64 heap is now all the RAM from the end of `.bss` up to the framebuffers (~2.74 MB in `audio_banks`).
  There's a linker `ASSERT` of at least 512 KB, and no per-game override (decided: no compelling use).
- Fixed along the way:
  - `entry.s` cleared `.bss` until the remaining size was exactly 0, so a size that wasn't a multiple of 8 never
    stopped. Fixed with `ALIGN(8)` in the linkerscript and `bgtz` in the loop.
  - The linkerscript said `libnutd.a` instead of `libnustd.a`.
- **The only NuSystem piece audio still uses is the scheduler.** `audio_mgr.c` calls `nuScAddClient` (for retrace
  and Pre-NMI messages), `nuScGetFrameRate`, and sends tasks to `nusched.audioRequestMQ`. Replacing the scheduler
  means changing those few lines.

## Remaining NuSystem dependencies
From a scan of `src/framework64` and `cmake` (2026-12-27, excluding `libcart`, desktop and web):

| Area | NuSystem API used | Where |
|---|---|---|
| **Boot** | `nuBoot`, `NU_SPEC_BOOT_STACK`, `NU_SPEC_BOOT_ADDR`, `nusys_rom.o`, `libnusys.a` | `asm/entry.s`, `linkerscript.ld.in`, `cmake/framework64.libultra.cmake` (link line, `nusys_rom.o`, include dirs) |
| **Scheduler** (`nuSc`) | `nuScAddClient`, `nuScGetFrameRate`, `nusched.audioRequestMQ`, `NU_SC_RETRACE_MSG`, `NU_SC_PRENMI_MSG`, `NU_SC_SWAPBUFFER`/`NU_SC_NOSWAPBUFFER` | `audio_mgr.c`, `renderer.c` |
| **Graphics** (`nuGfx`) | `nuGfxInit`, `nuGfxFuncSet`, `nuGfxDisplayOn`, `nuGfxTaskStart`, `nuGfxCfb_ptr`, `nuGfxZBuffer`, `NU_GFX_UCODE_F3DEX`/`L3DEX2`, `NU_GFX_FRAMEBUFFER_ADDR` | `engine.c`, `main_n64.c`, `renderer.c`, `linkerscript.ld.in` |
| **Game loop** | the game tick is NuSystem's graphics callback: `nuGfxFuncSet((NUGfxFunc)nusys_game_tick)`, `nusys_game_tick(int pendingGfx)` | `main_n64.c` |
| **Controllers and rumble** (`nuCont`) | `nuContInit`, `nuContRmbMgrInit`, `nuContDataGetExAll`, `nuContRmbCheck`/`ModeSet`/`Start`/`Stop`, `NUContData`, `NU_CONT_MAXCONTROLLERS` | `engine.c`, `input.c`, `input.h`, `main_n64.c` (`FW64_N64LIBULTRA_WAIT_FOR_START`) |
| **EEPROM** (`nuEeprom`) | `nuEepromMgrInit`, `nuEepromCheck`, `nuEepromRead`, `nuEepromWrite` | `engine.c`, `save_file.c` |
| **ROM reads** (`nuPi`) | `nuPiReadRom` | `filesystem.c`, `audio.c` |
| **Memory allocation** (`libnustd`, shipped with NuSystem) | `InitHeap` and `malloc`/`memalign`/`free` via `<malloc.h>` | `engine.c`, `src/framework64/allocator.c`, and many callers through the default allocator |
| **Headers only** | `#include <nusys.h>`, mostly just for libultra types (`Gfx`, `Vtx`, `Mtx`, `u32`, ...) | `types.h`, `animation_controller.h`, `mesh_instance.h`, `controller_mapping/n64.h`, `util/mesh_data_itr.h`, and most `n64_libultra/*.h` (`display_list.h`, `mesh.h`, `mesh_builder.h`, `render_pass.h`, `renderer.h`, `sprite_batch.h`, `texture_batch.h`, `vertex.h`, `filesystem.h`, `save_file.h`, `audio_mgr.h`) |

Also linked because of NuSystem graphics: `gspF3DEX2.Rej`, `gspF3DEX2.NoN`, `gspF3DLX2.Rej` and `gspS2DEX2`
(listed explicitly in the linkerscript). NuSystem's microcode table references them, but framework64 only selects
F3DEX2 and L3DEX2. When NuSystem graphics goes, check which microcodes are actually needed.

## Facts to keep in mind
- **Memory map (4 MB, no Expansion Pak):**

  | Address | Contents |
  |---|---|
  | `0x80000400` | Z buffer, 150 KB (`NU_GFX_ZBUFFER_ADDR`) |
  | `0x80025C00` | code (`NU_SPEC_BOOT_ADDR`) |
  | | `.bss`, including the 160 KB audio heap |
  | `_fw64HeapStart` | heap |
  | `0x8038F800` | 3 × 16-bit 320×240 framebuffers (`NU_GFX_FRAMEBUFFER_ADDR`) |

  - The linkerscript takes these constants from `nusys.h`. Without NuSystem they need framework64's own
    definitions.
  - The heap end follows `NU_GFX_FRAMEBUFFER_ADDR` automatically.
- **Boot:** IPL3 (CIC 6102) copies only the first 1 MB of ROM into RAM, and `entry.s` loads nothing more. So code
  plus data (not `.bss`) is limited to 1 MB; `audio_banks` uses ~285 KB. A custom boot could DMA the rest of the code
  segment if that limit ever matters.
- **Reset (Pre-NMI) requirements** from Nintendo's checklist (`caution/caution/index6.html` in the manual, all
  *Required*):
  - 6-3: stop graphics and audio tasks before the NMI;
  - 6-4: call `osAfterPreNMI` once the RSP is idle (retry if the RSP is still busy);
  - 6-2: reset the Y scale if it was changed;
  - 6-1: use `osResetType` to tell a hot start from a cold one.
  - Manual 7.10 adds: stop issuing ROM DMAs.
  - Audio already stops its tasks and DMAs (`audio_mgr.c`).
  - **Nothing in framework64 handles the graphics side yet, and `osAfterPreNMI` is never called.** That belongs with
    the scheduler and graphics work.
- **Thread priorities today:**

  | Thread | Priority |
  |---|---|
  | NuSystem scheduler event handler | 120 (`NU_SC_HANDLER_PRI`) |
  | Audio dispatcher | 110 |
  | Graphics dispatcher | 100 |
  | framework64 audio thread | 70 (ID 6) |
  | Graphics thread | lower |
  | Main thread | lowest |

  - The audio thread must stay above the game's threads: bank loading in `audio.c` busy-waits for it, bounded at 120
    audio frames.
  - Check the exact graphics and main thread priorities in the NuSystem source before replacing them.
- **Audio's frame timing** relies on one retrace message per video frame, and on the audio task running before
  graphics (NuSystem's scheduler gives audio tasks priority and lets graphics tasks yield). A replacement scheduler
  has to keep both. Manual chapter 22, *Scheduling Audio and Graphics*, describes the model.
- **Source code:**
  - The NuSystem 2.07 source ships in the n64_libultra Docker image. `nualsgi` and the NuSystem headers were copied
    to `build_n64_libultra/libsrc/` (`nualsgi/`, `nusys_include/`) for reading.
  - **Copy NuSystem's core source (boot, scheduler, graphics, controllers, PI, EEPROM) the same way before
    starting**, because the sandbox can't run Docker.
  - The SDK demos in the image (packages `n64-demos`, `nusys-demos`) include a plain libultra scheduler and boot
    code to compare against.
- **The N64 programming manual** is at `/Users/mlarocca/development/lib/n64manual` (an HTML mirror). The
  programmer's guide is under `ultra64.ca/files/documentation/online-manuals/man-v5-2/allman52/pro-man/`. Useful
  chapters: 7 (reset), 17 (audio), 22 (scheduling).

## Suggested order (to discuss with the user)
Roughly from least to most coupled. Each step is its own commit and is verified before the next.
1. **Header cleanup.** Replace `#include <nusys.h>` with `<ultra64.h>` where only libultra types are needed. This is
   mechanical and low risk, and it shows which files really use NuSystem.
2. **ROM reads.** Replace `nuPiReadRom` with framework64's own `osEPiStartDma` wrapper on a cartridge handle.
   - NuSystem creates the PI manager during boot. Until boot is replaced, reuse NuSystem's handle
     (`nuPiCartHandle`, already declared in `nusys.h`).
   - Keep the 16-byte cache-line alignment and cache invalidation that `audio.c` and `filesystem.c` rely on.
3. **Controllers, rumble and EEPROM.** These share the serial interface (SI). NuSystem runs an SI manager thread for
   them, so replace them together with libultra's `osCont*`, `osMotor*` and `osEeprom*`.
4. **Scheduler, graphics, game loop and reset**, together, since they are tightly coupled.
   - Options include adapting NuSystem's scheduler (as was done for audio), using the SDK demo scheduler, or writing
     a small one from manual chapter 22.
   - Change `audio_mgr.c`'s scheduler calls at the same time.
   - Add the graphics-side Pre-NMI handling and `osAfterPreNMI`.
5. **Boot.** Replace `nuBoot` and `nusys_rom.o` with our own idle and main thread setup. Define the memory map
   constants in framework64. Remove `libnusys` and the NuSystem include dirs.
6. **Allocator.** Decide whether to keep `libnustd`'s `malloc` (it's a separate library and could stay) or replace it
   with a framework64 allocator over `_fw64HeapStart`–`_fw64HeapEnd`.

## Adapting NuSystem code
When a NuSystem piece is replaced, **first adapt its proven source into framework64 closely**, then improve it in
later steps. This worked well for audio. `audio_mgr.c` is `nuaumgr.c` plus `nuaudma.c` with the logic unchanged, and
it worked the first time: no compile errors, and heap usage identical to NuSystem's down to the byte.
- **Adapt the low-level plumbing, not the convenience wrappers.**
  - The parts worth keeping were the hardware-facing managers: the audio thread's sample-count and AI-buffer logic,
    and the DMA cache. Those are code that has to talk to the hardware just right, and that shipped games depended
    on.
  - Every runtime bug found in Phase 3 was in NuSystem's convenience wrappers instead (`nuAuSndPlayerPlay`,
    `nuAuSeqPlayerPlay`/`SetNo`, the bank-set helpers, the Pre-NMI fade). Those were replaced with direct libultra
    calls rather than copied.
  - Expect the same split elsewhere. The scheduler, PI and SI managers and the boot code are likely good candidates
    to adapt. Read helper APIs such as `nuContRmb*` or `nuGfxTaskStart` critically before keeping their behaviour.
- **Read the source before copying.** Note defects instead of carrying them over silently. Example: the DMA
  fallback returns a buffer that's already in use when none is free. It was kept for fidelity, but it's counted
  under `FW64_N64_AUDIO_DEBUG` and documented.
- **How to adapt:**
  - Keep the control flow and constants identical in the first step.
  - Rename to framework64 conventions (`fw64_n64_*`, snake_case fields, `static` state).
  - Drop the `NU_DEBUG` blocks, replacing the useful ones with counters behind a debug flag.
  - Drop hooks framework64 doesn't use (for example `nuAuMgrFunc`).
  - Fix only what `-Wpedantic` forces.
  - Name the original file in a header comment, and list every intentional difference there (see the top of
    `audio_mgr.c`).
- **Verify that the adaptation is faithful before changing it.** Look for something measurable that should be
  identical, such as heap usage, buffer sizes or timing counters. Do behaviour changes (for example the Pre-NMI
  handling, or the thread starting after the players exist) as listed, deliberate differences.
- **Licensing:** NuSystem is Nintendo SDK source. The user decided (2026-12-27) that adapting it closely is
  acceptable for now. Revisit this if the repo's distribution situation changes.

## Process that worked for the audio removal
- Plan the steps in the doc first, then implement one step at a time. The user verifies each step (emulator, then
  hardware) and makes the commits; Claude doesn't commit.
- Adapt NuSystem's proven code closely first, and get it working before improving it.
- Measure instead of estimating. On-screen debug text behind a CMake option (`FW64_N64_AUDIO_DEBUG`) in an example
  was the easiest approach. Deterministic numbers can be measured on an emulator.
- **Check the linker map (`nm` on the `.elf`) after every change to the layout.** A layout change exposed the latent
  `.bss` clear bug: the ROM hung at boot and Ares showed "unloaded".
- **Reconfigure after changing `linkerscript.ld.in`.** It's generated at configure time.
- The sandbox can't run the N64 Docker build, so the user builds and runs everything.
- `cmake/framework64.libultra.cmake` uses CRLF line endings; keep them when editing it.
- `-Wpedantic` and warnings-as-errors are on. For example, assigning a function pointer to libaudio's `void*` config
  field doesn't compile; `audio_mgr.c` copies it with `memcpy`.

## Open items carried over
- Hardware checks for the audio work:
  - `audio_banks` with `FW64_N64_AUDIO_DEBUG` under dense music and SFX (the emulator showed DMA 33/64 with 0
    misses and a command list of 684/2048);
  - Reset on a physical console while music plays.
- Per-game audio tunables and Expansion Pak support: see *Follow-ups (noted 2026-12-27)* in
  `docs/n64_libultra_audio.md`.
- The 1 MB boot copy limit (above).
