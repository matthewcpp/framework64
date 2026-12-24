#ifndef FW64_N64_AUDIO_H
#define FW64_N64_AUDIO_H

#include "framework64/audio.h"

#include <nusys.h>

#pragma GCC diagnostic ignored "-Wcomment"
#include <nualsgi_n.h>
#pragma GCC diagnostic pop

#include <stdint.h>

typedef struct {
    uint32_t ctrl_file_address;
    uint32_t ctrl_file_size;
    uint32_t tbl_file_address;
    uint32_t song_count;
    ALBank* bank;
} fw64SoundBank;

typedef enum {
    FW64_N64_SOUND_SLOT_FREE,
    /** play has been requested, but the audio thread has not started the sound yet */
    FW64_N64_SOUND_SLOT_STARTING,
    FW64_N64_SOUND_SLOT_PLAYING
} fw64N64SoundSlotState;

/** Tracks a sound allocated in the sound player.  Slots are indexed by the ALSndId of the sound. */
typedef struct {
    fw64N64SoundSlotState state;
    /** incremented each time the slot is freed so that handles to previous sounds can be detected */
    uint32_t generation;
    /** value of nuAuFrameCounter when the sound was played */
    uint32_t start_frame;
    /** stop_sound was called, the sound will be stopped as soon as it is playing */
    int stop_requested;
} fw64N64SoundSlot;

typedef struct {
    uint32_t track_count;
    uint32_t seq_file_address;
    uint32_t ctrl_file_address;
    uint32_t ctrl_file_size;
    uint32_t tbl_file_address;
} fw64MusicBank;

struct fw64Audio {
    float music_volume;

    fw64SoundBank sound_bank;
    fw64N64SoundSlot sound_slots[NU_AU_SND_SOUND_MAX];

    fw64MusicBank music_bank;
    int default_music_tempo;
    float music_playback_speed;
    fw64AudioStatus music_status;
};

void fw64_n64_audio_init(fw64Audio* audio);
void fw64_n64_audio_update(fw64Audio* audio);

#endif