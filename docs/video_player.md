# Video Player: Feature Overview & Design Notes

This document records how video playback works, the decisions made while building it (and why), and the knowledge needed to extend it or implement it on other platforms.

**Status:** implemented for Desktop and Web. N64 (libdragon / libultra) is not implemented; the `video_player` engine field is `NULL` on those platforms.

---

## 1. Feature Summary

- Fullscreen-style video playback (cutscenes). The video is drawn at its native resolution at a game-specified screen position. There is no scaling yet.
- One video player per engine, at `engine->video_player`. The engine advances playback every frame. The game controls playback and draws the video with a renderpass.
- Video audio plays on the SDL_mixer music channel.
- The asset pipeline encodes any source video into MPEG-1 video + MP2 audio (`.mpg`) using ffmpeg in Docker.
- The decoder is [pl_mpeg](https://github.com/phoboslab/pl_mpeg), vendored as a single header.

User-facing documentation (manifest format, API usage) lives on the GitHub wiki "Videos" page. The example is `examples/video_player`.

---

## 2. Design Decisions

| Decision | Rationale |
|----------|-----------|
| **pl_mpeg** as the decoder, vendored (no vcpkg port exists) | MIT license, single header, no dependencies. It compiles unchanged under Emscripten, which was required for the web build. It decodes MPEG-1, the same video codec libdragon's `mpeg2` module uses, so one encoder setup serves all platforms. FFmpeg was rejected: heavy, painful under Emscripten, and LGPL/GPL concerns. Theora and VP8/9 were rejected: they need custom demuxing and A/V sync, with no N64 counterpart. |
| **Muxed `.mpg` (video + MP2 audio)** on desktop/web | Desktop shouldn't need a separate audio file. libdragon's separate-audio approach was a detail of its feasibility prototype, not a requirement. pl_mpeg keeps the audio and video in sync. |
| **Common header + platform backends** (`framework64/video_player.h`) | Same pattern as `audio.h`, `display.h`, etc. |
| **The player lives on `fw64Engine`** and the engine always creates it | It's needed for engine-driven updates. It's cheap on desktop. We could revisit making it optional on N64, where video needs extra display buffers. |
| **The engine advances playback**, not the game | Games only call play/pause/stop and submit the draw. It also gives the completion callback a clear home. |
| **Drawing via `fw64_renderpass_draw_video(pass, player)`** | Matches `fw64_renderpass_draw_sprite_batch`. It lets games draw UI over the video in the same pass. It also maps to libdragon's YUV blitter, which draws at draw time. |
| **Native resolution, no scaling** | Kept simple for v1. Scaling is a future feature. |
| **`fw64VideoPlayerStatus`**: `STOPPED` / `PLAYING` / `PAUSED` | Mirrors `fw64AudioStatus` naming. It distinguishes paused from stopped. |
| **Stopped draws nothing; paused keeps drawing the last frame** | Matches what users expect from a media player. |
| **Completion callback is not fired while looping** | One event type per callback is clearer. A separate loop callback can be added later if needed. |
| **On completion: stop + rewind, then fire the callback last** | The callback runs on the main thread after the update has finished touching decoder state. It's documented as safe to call `load` / `unload` from inside it, e.g. to chain to the next scene. |
| **Video audio uses the music channel** (`Mix_HookMusic`) | SDL_mixer owns the audio device, so a second device isn't an option, especially on the web. Taking over music during a cutscene is acceptable. Playing a video **stops music**, which is **not** resumed afterwards. Videos without audio leave music alone. |
| **No volume control (v1)** | Keep it simple first. See the gotcha in §5: `Mix_VolumeMusic` does **not** affect hooked audio. |
| **Audio must be 44.1 kHz; anything else is a load error** | We control the pipeline, so we require the format rather than resampling at runtime. The pipeline always encodes at 44.1 kHz, and the runtime check is a safety net. |
| **Mixer opened at exactly 44.1 kHz** (`Mix_OpenAudioDevice(44100, MIX_DEFAULT_FORMAT, 2, 1024, nullptr, 0)`) | `MIX_DEFAULT_FREQUENCY` varies by SDL_mixer version. Plain `Mix_OpenAudio` also allows a frequency change, so the device may run at the hardware rate (often 48 kHz on Windows). With `allowed_changes = 0`, SDL converts internally and guarantees the spec. |
| **ffmpeg in Docker**, image `matthewcpp/framework64_ffmpeg_encode` (`config/ffmpeg/Dockerfile`) | Users shouldn't have to install ffmpeg. It follows the existing per-tool container pattern (`matthewcpp/midi2snd` in `pipeline/desktop/MusicBankProcessor.js`). The npm ffmpeg package was considered and dropped. |
| **Always re-encode** (no pass-through for `.mpg` sources) | Guarantees the exact format the runtime expects. |
| **Manifest options: `src`, `name`, `width`, `height`, `fps`** | The minimal useful set. Quality is fixed at `-q:v 4`. `fps` is validated against the MPEG-1 legal rates. |

---

## 3. Architecture (Desktop / Web)

### File Map

| File | Role |
|------|------|
| `src/framework64/video_player.h` | Public C API, the `fw64VideoPlayerStatus` enum, and the `fw64VideoPlayerCallback` typedef. |
| `src/framework64/engine.h` | Adds the `fw64VideoPlayer* video_player` field. |
| `src/framework64/render_pass.h` | Declares `fw64_renderpass_draw_video`. |
| `src/framework64/desktop/video_player.hpp/.cpp` | `struct fw64VideoPlayer`: decoder, GL textures and quad, audio ring buffer, clock, and the C API implementation. |
| `src/framework64/desktop/video_shader.hpp/.cpp` | `VideoShader` / `VideoShaderProgram`, holding the Y/Cb/Cr sampler locations. A standalone program outside the material/shading-mode system. |
| `src/framework64/desktop/glsl/video.vert.glsl`, `video.frag.glsl` | Quad shader; BT.601 limited-range YCbCr→RGB with alpha 1. Copied automatically by `scripts/PreparePlatform.js`. |
| `src/framework64/desktop/shader_cache.hpp/.cpp` | `ShaderCache::getVideoShaderProgram()`, created on first use. |
| `src/framework64/desktop/render_pass.hpp/.cpp` | `fw64RenderPass::video_player` member, set by `draw_video` and cleared in `begin()`. Desktop-only; **not** part of the shared `fw64RenderQueue`. |
| `src/framework64/desktop/renderer.hpp/.cpp` | `fw64Renderer::drawVideo()`, called from `drawRenderPass` after meshes and **before** sprite batches. |
| `src/framework64/desktop/engine.cpp` | Opens the mixer at 44.1 kHz exactly, creates and `init()`s the player after the renderer, and calls `video_player->update()` in `Engine::update`. |
| `src/framework64/desktop/pl_mpeg/pl_mpeg.h` | Vendored pl_mpeg. **Do not modify**; keep it pristine for upgrades. |
| `src/framework64/desktop/pl_mpeg/pl_mpeg_impl.c` | `PL_MPEG_IMPLEMENTATION` translation unit, plus the `fw64DataSource` → `plm_buffer_t` adapter. Compiled with warnings off. |
| `src/framework64/desktop/pl_mpeg/pl_mpeg_datasource.h` | `fw64PlmDataSource` and `fw64_plm_buffer_create_with_data_source()`. Includes `<stdio.h>` before `pl_mpeg.h`. |
| `pipeline/desktop/VideoProcessor.js` | Runs ffmpeg in Docker and registers the asset with `addVideo()`. |
| `pipeline/AssetBundle.js` | `AssetType.Video = "video"`, `addVideo()`. Produces the define `FW64_ASSET_video_<name>`. |
| `pipeline/common/PipelineProcessor.js` | Handles the `videos` manifest section. It skips with a log message when the platform has no `_videoProcessor`. |
| `pipeline/desktop/Process.js` | Creates `DesktopVideoProcessor`. Web reuses this through `runPipelineProcessor`. |
| `config/ffmpeg/Dockerfile` | Alpine + ffmpeg, `ENTRYPOINT ["ffmpeg"]`. |
| `examples/video_player/` | Example: A plays/pauses, B stops, Start toggles looping. Built for desktop/web only (guarded in `examples/CMakeLists.txt`). |

### Per-Frame Flow

1. `Engine::update()` calls `fw64VideoPlayer::update()`, which only does work while PLAYING:
   - It measures its own time delta with `SDL_GetPerformanceCounter`, capped at 0.1 s.
   - It calls `plm_decode(plm, dt)`, which fires two callbacks synchronously on the main thread:
     - **Video callback:** `uploadFrame()` uploads the Y, Cb and Cr planes to three `GL_R8` textures with `glTexSubImage2D`, then sets `has_frame`.
     - **Audio callback:** `pushAudioSamples()` converts float samples to S16 and writes them into the ring buffer under `audio_mutex`.
   - If `plm_has_ended` and looping is off, it calls `stop()` and then the completion callback.
2. The game calls `fw64_renderpass_draw_video`, which only stores the pointer.
3. `fw64Renderer::endFrame()` → `drawRenderPass()` → `drawVideo()` draws the quad if `hasFrameToDraw()`.
4. **Audio thread:** `musicHookCallback()` → `pullAudioSamples()` copies from the ring buffer under the mutex. It outputs silence when paused or when the buffer runs dry.

### Music Channel Ownership

- **`play()` → `acquireMusicChannel()`:** if the video has audio, calls `audio.stopMusic()` and then `Mix_HookMusic(musicHookCallback, this)`.
- **`stop()`, `unload()` and completion → `releaseMusicChannel()`:** calls `Mix_HookMusic(nullptr, nullptr)`. SDL_mixer locks the audio device while swapping the hook, so the callback is guaranteed not to be running afterwards.
- **`pause()`** keeps the hook installed and disables output, so the buffered samples are kept for resuming.

---

## 4. pl_mpeg Notes

- **Streaming:** the adapter in `pl_mpeg_impl.c` mirrors pl_mpeg's own `plm_buffer_*_file_callback` functions, but reads through an `fw64DataSource` and tracks the position itself (`fw64DataSource` has no `tell`).
  - The player owns its own `framework64::FileDataSource`, opened from `asset_database->getAssetPath(id)`. It doesn't take one of the asset database's 4 pooled data sources.
  - `plm_create_with_buffer(buffer, 1)` means `plm_destroy()` also frees the buffer.
- **Plane padding:** pl_mpeg pads planes to whole 16 px macroblocks (luma `((w+15)>>4)<<4`; chroma is half that). The textures are allocated at the padded size, and the quad UVs crop to `width / padded_width`.
- **Duration:** `plm_get_duration()` scans the stream, so it's computed once at load, followed by `plm_rewind()`, and cached in `length`.
- **`plm_get_time()`** runs slightly ahead of what's on screen, because of the audio lead time (`1024 / 44100` s, matching the mixer chunk size).
- **Useful but unused APIs:** `plm_seek(plm, time, seek_exact)` for seeking, `plm_get_framerate`, `plm_get_pixel_aspect_ratio`, and `plm_set_audio_stream` for multiple audio tracks.

---

## 5. Gotchas Found During Implementation

1. **`pl_mpeg.h` uses `FILE` in its public section without including `<stdio.h>`.** It only includes it in the implementation section. C++ files compiled by accident; the C implementation file failed. Fixed in `pl_mpeg_datasource.h`.
2. **`plm_buffer_signal_end()` can't be used to signal EOF with callback buffers.** It overwrites `total_size` with the current buffer length, which breaks rewinding, looping and seeking. That's why the adapter lives in the implementation TU, where it can set `self->has_ended` directly.
3. **CMake source-file properties are directory-scoped.** `set_source_files_properties` in `desktop/CMakeLists.txt` was silently ignored, because `framework64` is created in `src/framework64/`. It needs `TARGET_DIRECTORY framework64`, which requires CMake 3.18 (the project minimum was bumped to 3.18). The whole target builds with `-Werror`, so pl_mpeg must stay warning-suppressed.
4. **`main_desktop.cpp` passes `time_delta` truncated to whole milliseconds.** That's about a 3% drift at 60 fps, enough to starve the audio buffer. That's why the player keeps its own high-resolution clock. Don't switch it to `engine->time->time_delta`.
5. **`Mix_VolumeMusic` does not apply to `Mix_HookMusic` output.** Volume has to be applied manually in `pullAudioSamples()`.
6. **Renderpass draws are deferred until `endFrame()`.** Anything a draw references (textures, VAO, the player) must still be valid then. Unloading a video between `draw_video` and `endFrame` is safe because `drawVideo` checks `hasFrameToDraw()`.
7. **`Shader::bindMaterialTexture` assumes texture unit 0 is active.** `drawVideo` binds units 0–2 and must switch back to `GL_TEXTURE0` afterwards.
8. **`GL_R8` / `GL_RED`** works on desktop (GL 4.1 core) and web (WebGL2 / GLES 3.0). `GL_LUMINANCE` doesn't exist in core profiles. Use `GL_UNPACK_ALIGNMENT` 1 for the uploads and restore it to 4 afterwards.
9. **Shader overrides in this codebase are declared private**, and called through `Shader*`. `VideoShader::create` must be public, because `ShaderCache` calls it on the concrete type.
10. **N64 pipelines would crash** on unknown processors if the base class called them unconditionally. libdragon already leaves several processors unset, so the `videos` section is guarded by `if (!this._videoProcessor)`.
11. **Docker-in-Docker:** the libdragon pipeline runs *inside* its container (`pipeline/RunInDocker.js`), so it can't `docker run` the ffmpeg image. Install ffmpeg in `config/n64_libdragon/Dockerfile` instead.

---

## 6. Extending the Feature

### Volume Control
In `fw64VideoPlayer::pullAudioSamples()`, scale the samples by `Mix_VolumeMusic(-1) / (float)MIX_MAX_VOLUME`, or by `fw64Audio::music_volume`. Keep the work inside the existing mutex scope and clamp to the int16 range.

### Scaling / Fit Modes
All geometry is computed in `fw64VideoPlayer::updateVertexBuffer()`. Add a size or fit mode (stretch, letterbox, integer scale) and change the quad corners; the UV crop stays the same. Consider `GL_NEAREST` filtering for integer scaling.

### Loop Callback
In `update()`, detect wraparound with `plm_get_time()` decreasing between updates while looping, or use `plm_get_loop` together with a frame counter. Fire the new callback after `plm_decode`, following the same "fire last" rule as the completion callback.

### Seeking
`plm_seek(plm, seconds, 1)`. Clear the audio ring buffer (`clearAudioSamples()`) and reset `last_update_counter`. The video callback will deliver the new frame.

### Multiple Simultaneous Players
Currently there is one per engine, and only one owner of the music hook is possible. This would need a create/delete API, a single mixer hook that mixes several ring buffers, and a list per renderpass instead of `fw64RenderPass::video_player`.

### Additional Manifest Options
Add them to `pipeline/desktop/VideoProcessor.js`. Quality (`-q:v`, 2 is best and 31 is worst) and audio bitrate are the obvious next ones. Keep `-ar 44100 -ac 2` fixed unless the runtime requirement changes.

---

## 7. Implementing on N64 (libdragon)

There is a working feasibility prototype in `src/framework64/n64_libdragon/libdragon_main.c`, currently disabled with `#if 0`. It uses:

- **Decoding:** `mpeg2_open`, `mpeg2_next_frame`, `mpeg2_get_frame`, `mpeg2_rewind` and `mpeg2_get_framerate` from libdragon's `mpeg2` module. The file format is a raw MPEG-1 video elementary stream (`.m1v`, e.g. `rom:/robot10.m1v`).
- **Drawing:** `yuv_blitter_new_fmv(video_w, video_h, display_w, display_h, &(yuv_fmv_parms_t){.zoom = YUV_ZOOM_NONE})` and `yuv_blitter_run(&blitter, &frame)`, between `rdpq_attach` and `rdpq_detach_show`.
- **Audio:** a separate `wav64` file played on a mixer channel (`wav64_open` + `mixer_ch_play`).
- **Pacing:** `display_set_fps_limit(fps)` and `mixer_throttle(AUDIO_HZ / fps)`.

Constraints and differences from the current libdragon engine:

- **Video dimensions:** the width must be divisible by 32 and the height by 16. The prototype uses 288×160, which also leaves a margin for CRT overscan. Resolutions above 240p aren't recommended.
- **`yuv_init()`** is commented out in `libdragon_engine.c`. It must be called when video is supported.
- **Display depth:** the prototype says `DEPTH_32_BPP` is **mandatory** for video playback and uses 8 display buffers (`NUM_DISPLAY`). The engine currently initializes `DEPTH_16_BPP` with 3 buffers. This is the main design question for N64: switch modes only while a video plays, or make video support a build or engine setting (see the "always create" decision in §2).
- **Audio rate:** the libdragon engine runs audio at 48 kHz (`AUDIO_HZ`), not 44.1 kHz. libdragon converts wav64 at load time, so the 44.1 kHz rule is desktop-specific.
- **Mapping to our API:**
  - `fw64_renderpass_draw_video` needs a libdragon implementation (`libdragon_render_pass.c`). The YUV blit has to happen at the right point relative to the GL/rdpq rendering in that renderer.
  - Set `engine->interface.video_player` in `libdragon_engine.c`; it's currently NULL.
  - The completion and loop semantics should match desktop (see the header doc comments).
- **Pipeline:**
  - Create an `n64_libdragon` video processor and set `_videoProcessor` in `pipeline/n64_libdragon/Process.js`.
  - Encode `.m1v` with something like `ffmpeg -i src -vf scale=288:160 -c:v mpeg1video -an -f mpeg1video out.m1v`, then extract the audio and convert it with libdragon's `audioconv64` (already in the container).
  - Install `ffmpeg` with `apt-get` in `config/n64_libdragon/Dockerfile`, because the pipeline already runs inside that container.
  - Register both files in the DFS asset bundle (`pipeline/n64_libdragon/DfsAssets.js`).

**N64 (libultra):** there's no decoder and no plan yet. It would need a custom or third-party MPEG decoder. The `video_player` field stays NULL.

---

## 8. Building & Verification

The Claude Code safety-cage sandbox blocks **Docker** and **vcpkg re-configures**, so run these in a terminal outside Claude Code:

```sh
# encoder image (rebuild after changing config/ffmpeg/Dockerfile)
docker build -t matthewcpp/framework64_ffmpeg_encode config/ffmpeg

# regenerate the example's test clip (5 s test pattern + 440 Hz tone at 48 kHz, so the pipeline must resample it)
docker run --rm --mount type=bind,source="$PWD/assets",target=/out matthewcpp/framework64_ffmpeg_encode \
  -y -f lavfi -i testsrc2=size=288x160:rate=30 -f lavfi -i sine=frequency=440:sample_rate=48000 \
  -t 5 -c:v libx264 -pix_fmt yuv420p -c:a aac /out/video_test.mp4

# desktop
npm run prepare_example_assets -- video_player desktop
cmake --build build_desktop --target video_player
./build_desktop/bin/video_player/video_player

# web
npm run prepare_example_assets -- video_player web
cmake --build build_web --target video_player   # then serve build_web/bin/video_player with http-server
```

**Verified so far:**
- Desktop and web playback, including pause, stop and loop.
- The libdragon build still compiles and runs with the new engine field.

**Not yet verified:**
- Loading a non-44.1 kHz file fails cleanly.
- The libultra build.

---

## 9. Known Limitations / Open Items

- Music isn't resumed after a video; the game must restart it.
- Calling `fw64_audio_play_music` while a video with audio is playing won't be heard, because the hook replaces the music mixer.
- Video audio ignores the music volume.
- There's no scaling or aspect handling, and no seeking API.
- `matthewcpp/framework64_ffmpeg_encode` must be published to Docker Hub for other users.
- Pre-existing bugs noticed but left alone (not part of this feature):
  - `RunInDocker.js` plugin branch: undefined `pluginManifest`, and the plugin path is built from the asset manifest.
  - `n64_libdragon/MusicBankProcessor.js` stub: undefined variables.
  - `src/modules/media/CMakeLists.txt` sets its define on the `framework64_datalink` target.
  - `fw64Audio::loadMusicBankAsset` compares against `sound_bank_path`.
  - `cmake/framework64.web.cmake:52` uses `DESKTOP_GAME_STATIC_MODULES`.
