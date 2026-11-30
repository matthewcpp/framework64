#pragma once

#include "framework64/video_player.h"

#include "framework64/desktop/audio.hpp"
#include "framework64/desktop/file_datasource.hpp"
#include "framework64/desktop/openGL.hpp"
#include "framework64/desktop/shader_cache.hpp"
#include "framework64/desktop/pl_mpeg/pl_mpeg_datasource.h"

#include <SDL2/SDL.h>

#include <array>
#include <cstdint>
#include <mutex>
#include <vector>

struct fw64VideoPlayer {
public:
    fw64VideoPlayer(framework64::ShaderCache& shader_cache, fw64Audio& audio)
        : shader_cache(shader_cache), audio(audio) {}
    ~fw64VideoPlayer();

    void init();
    void update();

    bool load(fw64AssetDatabase* assets, fw64AssetId asset_id);
    void unload();

    void play();
    void pause();
    void stop();

    void setLoop(bool loop);
    void setPosition(int x, int y);
    float getPlaybackTime();

    inline bool isLoaded() const { return plm != nullptr; }

    /** Returns true if the player has a decoded frame that should be drawn. */
    inline bool hasFrameToDraw() const { return isLoaded() && status != FW64_VIDEO_PLAYER_STOPPED && has_frame; }

public:
    /** The audio sample rate that video files are required to be encoded with. */
    static constexpr int RequiredSampleRate = 44100;

    /** Rendering data used by the renderer to draw the current frame */
    framework64::VideoShaderProgram* shader_program = nullptr;
    std::array<GLuint, 3> plane_textures = {0, 0, 0}; // y, cb, cr
    GLuint gl_vertex_array_object = 0;
    GLuint gl_vertex_buffer = 0;

    fw64VideoPlayerStatus status = FW64_VIDEO_PLAYER_STOPPED;
    int width = 0, height = 0;
    float length = 0.0f;

    fw64VideoPlayerCallback playback_complete_callback = nullptr;
    void* playback_complete_callback_arg = nullptr;

private:
    void createTextures();
    void deleteTextures();
    void updateVertexBuffer();
    void uploadFrame(plm_frame_t* frame);

    void acquireMusicChannel();
    void releaseMusicChannel();
    void pushAudioSamples(plm_samples_t* samples);
    void pullAudioSamples(int16_t* stream, size_t sample_count);
    void clearAudioSamples();
    void setAudioOutputEnabled(bool enabled);

    static void videoDecodeCallback(plm_t* plm, plm_frame_t* frame, void* user);
    static void audioDecodeCallback(plm_t* plm, plm_samples_t* samples, void* user);
    static void musicHookCallback(void* udata, Uint8* stream, int len);

private:
    framework64::ShaderCache& shader_cache;
    fw64Audio& audio;

    framework64::FileDataSource data_source;
    fw64PlmDataSource plm_data_source;
    plm_buffer_t* plm_buffer = nullptr;
    plm_t* plm = nullptr;

    int x = 0, y = 0;
    bool loop = false;
    bool has_audio = false;
    bool has_frame = false;
    bool music_channel_acquired = false;
    Uint64 last_update_counter = 0;

    /** Ring buffer of interleaved stereo samples shared with the audio thread.  Guarded by audio_mutex. */
    std::mutex audio_mutex;
    std::vector<int16_t> audio_samples;
    size_t audio_read_index = 0;
    size_t audio_sample_count = 0;
    bool audio_output_enabled = false;
};
