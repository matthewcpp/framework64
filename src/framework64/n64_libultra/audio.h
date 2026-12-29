#ifndef FW64_N64_AUDIO_H
#define FW64_N64_AUDIO_H

#include "framework64/audio.h"
#include "framework64/n64_libultra/audio_mgr.h"

#include <stdint.h>

/** Maximum number of sounds playing at once.  Physical voices (32) = sequence voices (24) + sounds (8). */
#define FW64_N64_MAX_SOUNDS 8

/**
 * Sounds allocated in the sound player: the sound effects and one for a recorded music track.  A recorded track only
 * plays when the sequence player has no sequence, so this needs no extra physical voice.
 */
#define FW64_N64_SOUND_PLAYER_SOUNDS (FW64_N64_MAX_SOUNDS + 1)

typedef struct {
    uint32_t ctrl_file_address;
    uint32_t ctrl_file_size;
    uint32_t tbl_file_address;
    uint32_t song_count;
    /** bank control data read from ROM, allocated with the default allocator */
    ALBankFile* bank_file;
    ALBank* bank;
} fw64SoundBank;

typedef enum {
    FW64_N64_SOUND_SLOT_FREE,
    /** play has been requested, but the audio thread has not started the sound yet */
    FW64_N64_SOUND_SLOT_STARTING,
    FW64_N64_SOUND_SLOT_PLAYING
} fw64N64SoundSlotState;

typedef enum {
    FW64_N64_MUSIC_STOPPED,
    /** a track has been requested, waiting for the sequence player to stop before loading it */
    FW64_N64_MUSIC_PENDING,
    /** play has been requested, but the audio thread has not started the sequence yet */
    FW64_N64_MUSIC_STARTING,
    FW64_N64_MUSIC_PLAYING
} fw64N64MusicState;

/** Tracks a sound allocated in the sound player.  Slots are indexed by the ALSndId of the sound. */
typedef struct {
    fw64N64SoundSlotState state;
    /** incremented each time the slot is freed so that handles to previous sounds can be detected */
    uint32_t generation;
    /** value of the audio frame counter when the sound was played */
    uint32_t start_frame;
    /** stop_sound was called, the sound will be stopped as soon as it is playing */
    int stop_requested;
    /** the slot plays a recorded music track rather than a sound effect, sound handles cannot refer to it */
    int is_music;
} fw64N64SoundSlot;

typedef enum {
    /** tracks are MIDI sequences played by the sequence player */
    FW64_N64_MUSIC_BANK_MIDI = 0,
    /** tracks are sounds played by the sound player, see FW64_N64_SOUND_PLAYER_SOUNDS */
    FW64_N64_MUSIC_BANK_RECORDED = 1
} fw64N64MusicBankType;

typedef struct {
    fw64N64MusicBankType type;
    uint32_t track_count;
    uint32_t seq_file_address;
    uint32_t ctrl_file_address;
    uint32_t ctrl_file_size;
    uint32_t tbl_file_address;
    /**
     * instrument bank control data and sequence bank header read from ROM, allocated with the default allocator.
     * A recorded bank has no sequence bank, seq_file is NULL.
     */
    ALBankFile* bank_file;
    ALSeqFile* seq_file;
    /** the bank's instruments, or for a recorded bank one instrument holding a sound per track */
    ALBank* bank;
} fw64MusicBank;

struct fw64Audio {
    /** libaudio players, created in fw64_n64_audio_init with memory from the audio heap */
    ALSndPlayer sound_player __attribute__((aligned(8)));
    ALCSPlayer music_player __attribute__((aligned(8)));
    ALCSeq music_sequence;
    /** buffer the current sequence is read into from ROM, FW64_N64_SEQUENCE_BUFFER_SIZE bytes */
    u8* music_sequence_data;

    float music_volume;

    fw64SoundBank sound_bank;
    fw64N64SoundSlot sound_slots[FW64_N64_SOUND_PLAYER_SOUNDS];
    /** sound player id of the slot playing a recorded music track, -1 when none is allocated */
    ALSndId music_sound_id;

    fw64MusicBank music_bank;
    fw64N64MusicState music_state;
    /** the track which is playing, or will be played once the sequence player has stopped */
    uint32_t music_track;
    /** value of the audio frame counter when the last play or stop command was sent to the sequence player */
    uint32_t music_command_frame;
    /** tempo of the current track in microseconds per quarter note, before applying the playback speed.  0 if unknown */
    int32_t music_base_tempo;
    /** tempo last sent to the sequence player */
    int32_t music_requested_tempo;
    uint32_t music_tempo_frame;
    float music_playback_speed;
};

void fw64_n64_audio_init(fw64Audio* audio);
void fw64_n64_audio_update(fw64Audio* audio);

/** Number of bytes of the audio heap used by the synthesizer, players and audio manager */
uint32_t fw64_n64_audio_get_heap_used(void);
uint32_t fw64_n64_audio_get_heap_size(void);

#endif