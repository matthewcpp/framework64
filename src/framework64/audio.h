#ifndef FW64_AUDIO_H
#define FW64_AUDIO_H

/** \file audio.h */

#include <limits.h>
#include <stdint.h>

#include "framework64/asset_database.h"

typedef struct fw64Audio fw64Audio;

typedef uint32_t fw64SoundBankIndex;
#define FW64_INVALID_SOUND_BANK_INDEX UINT32_MAX

typedef uint32_t fw64MusicBankIndex;
#define FW64_INVALID_MUSIC_BANK_INDEX UINT32_MAX

#define FW64_NO_AUDIO_BANK_LOADED INT_MAX

typedef enum {
    FW64_AUDIO_STOPPED = 0, // AL_STOPPED
    FW64_AUDIO_PLAYING = 1, // AL_PLAYING
} fw64AudioStatus;

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Loads a sound bank, replacing the current sound bank.
 * Any playing sounds are stopped.
 *
 * @return int non zero value indicates the sound bank was loaded.
 */
int fw64_audio_load_soundbank_asset(fw64Audio* audio, fw64AssetDatabase* asset_database, fw64AssetId asset_id);

/** @brief Stops any playing sounds and unloads the current sound bank. */
void fw64_audio_unload_soundbank(fw64Audio* audio);

uint32_t fw64_audio_sound_count(fw64Audio* audio);

/**
 * @brief Plays a sound from the current sound bank.
 *
 * @param sound_num index of the sound in the bank
 * @return int a handle to the playing sound which can be passed to fw64_audio_stop_sound and
 * fw64_audio_get_sound_status, or -1 if the sound could not be played due to an invalid sound handle or no free
 * slots available.
 */
int fw64_audio_play_sound(fw64Audio* audio, uint32_t sound_num);

/**
 * @brief Stops a playing sound.  A handle of -1 is ignored.
 */
void fw64_audio_stop_sound(fw64Audio* audio, int handle);

/**
 * @brief Returns the status of a playing sound.
 */
fw64AudioStatus fw64_audio_get_sound_status(fw64Audio* audio, int handle);

/**
 * @brief Loads a music bank, replacing the current music bank.
 * A music bank holds either MIDI tracks or recorded tracks.
 * Any playing music is stopped.
 *
 * @return int non zero value indicates the music bank was loaded.
 */
int fw64_audio_load_musicbank_asset(fw64Audio* audio, fw64AssetDatabase* asset_database, fw64AssetId asset_id);

/** @brief Stops any playing music and unloads the current music bank. */
void fw64_audio_unload_musicbank(fw64Audio* audio);

/**
 * @brief Start playing a new music track.
 * If the track passed in is currently playing then no action is taken; to restart it, call fw64_audio_stop_music first.
 * Any currently playing track is stopped.
 *
 * @param audio audio manager pointer
 * @param track_num index of the track to play
 * @return int non zero value indicates the new music track was successfully started.
 */
int fw64_audio_play_music(fw64Audio* audio, uint32_t track_num);

/** @brief Stops the music.  fw64_audio_get_music_status reports FW64_AUDIO_STOPPED immediately. */
void fw64_audio_stop_music(fw64Audio* audio);

/** @brief Sets the music volume, from 0.0 (silent) to 1.0 (full volume). */
void fw64_audio_set_music_volume(fw64Audio* audio, float volume);

uint32_t fw64_audio_music_track_count(fw64Audio* audio);
float fw64_audio_get_playback_speed(fw64Audio* audio);

/**
 * @brief Sets the music playback speed as a multiple of the track's tempo, for example 2.0 plays twice as fast.
 * The speed applies across tempo changes in the track and to subsequent tracks.  Values <= 0 are ignored.
 * Currently only supported for MIDI tracks on N64, recorded tracks always play at normal speed.
 */
void fw64_audio_set_music_playback_speed(fw64Audio* audio, float speed);

/**
 * @brief Returns FW64_AUDIO_PLAYING from the moment a track is requested with fw64_audio_play_music until it ends or is
 * stopped, otherwise FW64_AUDIO_STOPPED.  Games can loop a track by playing it again once this reports
 * FW64_AUDIO_STOPPED.
 */
fw64AudioStatus fw64_audio_get_music_status(fw64Audio* audio);

#ifdef __cplusplus
}
#endif

#endif
