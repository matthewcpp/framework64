#include "framework64/desktop/video_player.hpp"

#include "framework64/desktop/asset_database.hpp"
#include "framework64/log.h"

#include <SDL2/SDL_mixer.h>

#include <algorithm>
#include <cstring>

/** Upper bound on the time step passed to the decoder.  Prevents large frame hitches from skipping ahead in the video. */
static constexpr double MaxUpdateDelta = 0.1;

/** Amount of audio that the decoder should keep buffered ahead of the video.  Matches the size of the mixer's audio chunk. */
static constexpr double AudioLeadTime = 1024.0 / static_cast<double>(fw64VideoPlayer::RequiredSampleRate);

/** Capacity of the audio ring buffer: one second of interleaved stereo samples. */
static constexpr size_t AudioBufferSampleCapacity = fw64VideoPlayer::RequiredSampleRate * 2;

struct VideoVertex {
    float x, y, z;
    float u, v;
};

fw64VideoPlayer::~fw64VideoPlayer() {
    unload();

    glDeleteVertexArrays(1, &gl_vertex_array_object);
    glDeleteBuffers(1, &gl_vertex_buffer);
}

void fw64VideoPlayer::init() {
    audio_samples.resize(AudioBufferSampleCapacity);

    glGenBuffers(1, &gl_vertex_buffer);
    glGenVertexArrays(1, &gl_vertex_array_object);

    glBindVertexArray(gl_vertex_array_object);
    glBindBuffer(GL_ARRAY_BUFFER, gl_vertex_buffer);
    glBufferData(GL_ARRAY_BUFFER, sizeof(VideoVertex) * 4, nullptr, GL_DYNAMIC_DRAW);

    // enable positions in VAO
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, sizeof(VideoVertex), (void*)0);

    // enable tex coords in VAO
    glEnableVertexAttribArray(2);
    glVertexAttribPointer(2, 2, GL_FLOAT, GL_FALSE, sizeof(VideoVertex), (void*)12);

    glBindVertexArray(0);
}

bool fw64VideoPlayer::load(fw64AssetDatabase* assets, fw64AssetId asset_id) {
    unload();

    shader_program = shader_cache.getVideoShaderProgram();
    if (!shader_program) {
        fw64_log_message("fw64VideoPlayer: failed to create video shader program");
        return false;
    }

    auto asset_path = assets->getAssetPath(asset_id);
    if (asset_path.empty() || !data_source.open(asset_path)) {
        fw64_log_message("fw64VideoPlayer: failed to open video asset: %llu", static_cast<unsigned long long>(asset_id));
        return false;
    }

    plm_data_source.data_source = &data_source.interface;
    plm_buffer = fw64_plm_buffer_create_with_data_source(&plm_data_source);

    // the plm instance takes ownership of the buffer
    plm = plm_create_with_buffer(plm_buffer, 1);

    if (!plm_has_headers(plm) || plm_get_num_video_streams(plm) == 0) {
        fw64_log_message("fw64VideoPlayer: asset %llu is not a valid MPEG-1 video", static_cast<unsigned long long>(asset_id));
        unload();
        return false;
    }

    has_audio = plm_get_num_audio_streams(plm) > 0;

    if (has_audio) {
        int sample_rate = plm_get_samplerate(plm);
        if (sample_rate != RequiredSampleRate) {
            fw64_log_message("fw64VideoPlayer: video audio sample rate is %d Hz. Videos must be encoded at %d Hz.", sample_rate, RequiredSampleRate);
            unload();
            return false;
        }

        int mixer_frequency, mixer_channels;
        Uint16 mixer_format;
        if (!Mix_QuerySpec(&mixer_frequency, &mixer_format, &mixer_channels) ||
            mixer_frequency != RequiredSampleRate || mixer_format != AUDIO_S16SYS || mixer_channels != 2) {
            fw64_log_message("fw64VideoPlayer: audio mixer must be opened at %d Hz, 16 bit stereo for video playback.", RequiredSampleRate);
            unload();
            return false;
        }
    }

    width = plm_get_width(plm);
    height = plm_get_height(plm);
    length = static_cast<float>(plm_get_duration(plm));
    plm_rewind(plm);

    plm_set_audio_enabled(plm, has_audio);
    plm_set_audio_lead_time(plm, AudioLeadTime);
    plm_set_loop(plm, loop);
    plm_set_video_decode_callback(plm, videoDecodeCallback, this);
    plm_set_audio_decode_callback(plm, audioDecodeCallback, this);

    createTextures();
    updateVertexBuffer();

    status = FW64_VIDEO_PLAYER_STOPPED;
    has_frame = false;

    return true;
}

void fw64VideoPlayer::unload() {
    if (!plm) {
        return;
    }

    releaseMusicChannel();
    setAudioOutputEnabled(false);
    clearAudioSamples();

    plm_destroy(plm);
    plm = nullptr;
    plm_buffer = nullptr;
    data_source.close();

    deleteTextures();

    status = FW64_VIDEO_PLAYER_STOPPED;
    has_frame = false;
    has_audio = false;
    width = 0;
    height = 0;
    length = 0.0f;
}

void fw64VideoPlayer::update() {
    if (status != FW64_VIDEO_PLAYER_PLAYING) {
        return;
    }

    Uint64 now = SDL_GetPerformanceCounter();
    double time_delta = static_cast<double>(now - last_update_counter) / static_cast<double>(SDL_GetPerformanceFrequency());
    last_update_counter = now;

    plm_decode(plm, std::min(time_delta, MaxUpdateDelta));

    if (loop || !plm_has_ended(plm)) {
        return;
    }

    stop();

    // The callback is invoked last so that it is free to load or unload a video
    if (playback_complete_callback) {
        playback_complete_callback(this, playback_complete_callback_arg);
    }
}

void fw64VideoPlayer::play() {
    if (!plm || status == FW64_VIDEO_PLAYER_PLAYING) {
        return;
    }

    acquireMusicChannel();
    setAudioOutputEnabled(true);

    last_update_counter = SDL_GetPerformanceCounter();
    status = FW64_VIDEO_PLAYER_PLAYING;
}

void fw64VideoPlayer::pause() {
    if (status != FW64_VIDEO_PLAYER_PLAYING) {
        return;
    }

    setAudioOutputEnabled(false);
    status = FW64_VIDEO_PLAYER_PAUSED;
}

void fw64VideoPlayer::stop() {
    if (!plm) {
        return;
    }

    releaseMusicChannel();
    setAudioOutputEnabled(false);
    clearAudioSamples();

    plm_rewind(plm);
    status = FW64_VIDEO_PLAYER_STOPPED;
    has_frame = false;
}

void fw64VideoPlayer::setLoop(bool should_loop) {
    loop = should_loop;

    if (plm) {
        plm_set_loop(plm, loop);
    }
}

void fw64VideoPlayer::setPosition(int pos_x, int pos_y) {
    x = pos_x;
    y = pos_y;

    if (plm) {
        updateVertexBuffer();
    }
}

float fw64VideoPlayer::getPlaybackTime() {
    return plm ? static_cast<float>(plm_get_time(plm)) : 0.0f;
}

void fw64VideoPlayer::createTextures() {
    // pl_mpeg pads the decoded planes to a multiple of the macroblock size
    const int luma_width = ((width + 15) >> 4) << 4;
    const int luma_height = ((height + 15) >> 4) << 4;
    const std::array<std::array<int, 2>, 3> plane_sizes = {{
        {luma_width, luma_height},
        {luma_width / 2, luma_height / 2},
        {luma_width / 2, luma_height / 2}
    }};

    glGenTextures(static_cast<GLsizei>(plane_textures.size()), plane_textures.data());

    for (size_t i = 0; i < plane_textures.size(); i++) {
        glBindTexture(GL_TEXTURE_2D, plane_textures[i]);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_R8, plane_sizes[i][0], plane_sizes[i][1], 0, GL_RED, GL_UNSIGNED_BYTE, nullptr);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    }

    glBindTexture(GL_TEXTURE_2D, 0);
}

void fw64VideoPlayer::deleteTextures() {
    glDeleteTextures(static_cast<GLsizei>(plane_textures.size()), plane_textures.data());
    plane_textures.fill(0);
}

void fw64VideoPlayer::updateVertexBuffer() {
    const float left = static_cast<float>(x);
    const float top = static_cast<float>(y);
    const float right = left + static_cast<float>(width);
    const float bottom = top + static_cast<float>(height);

    // crop the padding that pl_mpeg adds to the decoded planes
    const float u = static_cast<float>(width) / static_cast<float>(((width + 15) >> 4) << 4);
    const float v = static_cast<float>(height) / static_cast<float>(((height + 15) >> 4) << 4);

    // triangle strip
    const std::array<VideoVertex, 4> vertices = {{
        {left, top, 0.0f, 0.0f, 0.0f},
        {left, bottom, 0.0f, 0.0f, v},
        {right, top, 0.0f, u, 0.0f},
        {right, bottom, 0.0f, u, v}
    }};

    glBindBuffer(GL_ARRAY_BUFFER, gl_vertex_buffer);
    glBufferSubData(GL_ARRAY_BUFFER, 0, sizeof(VideoVertex) * vertices.size(), vertices.data());
    glBindBuffer(GL_ARRAY_BUFFER, 0);
}

void fw64VideoPlayer::uploadFrame(plm_frame_t* frame) {
    const std::array<plm_plane_t*, 3> planes = {&frame->y, &frame->cb, &frame->cr};

    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);

    for (size_t i = 0; i < planes.size(); i++) {
        glBindTexture(GL_TEXTURE_2D, plane_textures[i]);
        glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, planes[i]->width, planes[i]->height, GL_RED, GL_UNSIGNED_BYTE, planes[i]->data);
    }

    glBindTexture(GL_TEXTURE_2D, 0);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);

    has_frame = true;
}

void fw64VideoPlayer::acquireMusicChannel() {
    if (!has_audio || music_channel_acquired) {
        return;
    }

    audio.stopMusic();
    Mix_HookMusic(musicHookCallback, this);
    music_channel_acquired = true;
}

void fw64VideoPlayer::releaseMusicChannel() {
    if (!music_channel_acquired) {
        return;
    }

    // Note: SDL_mixer locks the audio device while changing the hook, ensuring the callback is not running when this returns
    Mix_HookMusic(nullptr, nullptr);
    music_channel_acquired = false;
}

void fw64VideoPlayer::pushAudioSamples(plm_samples_t* samples) {
    std::lock_guard<std::mutex> lock(audio_mutex);

    const size_t capacity = audio_samples.size();
    const size_t incoming_sample_count = static_cast<size_t>(samples->count) * 2;
    const size_t sample_count = std::min(incoming_sample_count, capacity - audio_sample_count);

    size_t write_index = (audio_read_index + audio_sample_count) % capacity;

    for (size_t i = 0; i < sample_count; i++) {
        const float sample = std::clamp(samples->interleaved[i], -1.0f, 1.0f);
        audio_samples[write_index] = static_cast<int16_t>(sample * 32767.0f);
        write_index = (write_index + 1) % capacity;
    }

    audio_sample_count += sample_count;
}

void fw64VideoPlayer::pullAudioSamples(int16_t* stream, size_t sample_count) {
    std::lock_guard<std::mutex> lock(audio_mutex);

    const size_t capacity = audio_samples.size();
    const size_t available_sample_count = audio_output_enabled ? std::min(sample_count, audio_sample_count) : 0;

    for (size_t i = 0; i < available_sample_count; i++) {
        stream[i] = audio_samples[audio_read_index];
        audio_read_index = (audio_read_index + 1) % capacity;
    }

    audio_sample_count -= available_sample_count;

    // fill any remaining space with silence
    std::memset(stream + available_sample_count, 0, (sample_count - available_sample_count) * sizeof(int16_t));
}

void fw64VideoPlayer::clearAudioSamples() {
    std::lock_guard<std::mutex> lock(audio_mutex);

    audio_read_index = 0;
    audio_sample_count = 0;
}

void fw64VideoPlayer::setAudioOutputEnabled(bool enabled) {
    std::lock_guard<std::mutex> lock(audio_mutex);

    audio_output_enabled = enabled;
}

void fw64VideoPlayer::videoDecodeCallback(plm_t*, plm_frame_t* frame, void* user) {
    reinterpret_cast<fw64VideoPlayer*>(user)->uploadFrame(frame);
}

void fw64VideoPlayer::audioDecodeCallback(plm_t*, plm_samples_t* samples, void* user) {
    reinterpret_cast<fw64VideoPlayer*>(user)->pushAudioSamples(samples);
}

void fw64VideoPlayer::musicHookCallback(void* udata, Uint8* stream, int len) {
    auto* video_player = reinterpret_cast<fw64VideoPlayer*>(udata);
    video_player->pullAudioSamples(reinterpret_cast<int16_t*>(stream), static_cast<size_t>(len) / sizeof(int16_t));
}

// C API

int fw64_video_player_load(fw64VideoPlayer* video_player, fw64AssetDatabase* assets, fw64AssetId asset_id) {
    return static_cast<int>(video_player->load(assets, asset_id));
}

void fw64_video_player_unload(fw64VideoPlayer* video_player) {
    video_player->unload();
}

int fw64_video_player_is_loaded(fw64VideoPlayer* video_player) {
    return static_cast<int>(video_player->isLoaded());
}

void fw64_video_player_play(fw64VideoPlayer* video_player) {
    video_player->play();
}

void fw64_video_player_pause(fw64VideoPlayer* video_player) {
    video_player->pause();
}

void fw64_video_player_stop(fw64VideoPlayer* video_player) {
    video_player->stop();
}

void fw64_video_player_set_pos(fw64VideoPlayer* video_player, int x, int y) {
    video_player->setPosition(x, y);
}

void fw64_video_player_set_loop(fw64VideoPlayer* video_player, int loop) {
    video_player->setLoop(loop != 0);
}

void fw64_video_player_get_size(fw64VideoPlayer* video_player, int* width, int* height) {
    *width = video_player->width;
    *height = video_player->height;
}

float fw64_video_player_get_playback_time(fw64VideoPlayer* video_player) {
    return video_player->getPlaybackTime();
}

float fw64_video_player_get_length(fw64VideoPlayer* video_player) {
    return video_player->length;
}

fw64VideoPlayerStatus fw64_video_player_get_status(fw64VideoPlayer* video_player) {
    return video_player->status;
}

void fw64_video_player_set_playback_complete_callback(fw64VideoPlayer* video_player, fw64VideoPlayerCallback callback, void* arg) {
    video_player->playback_complete_callback = callback;
    video_player->playback_complete_callback_arg = arg;
}
