#include "framework64/n64_libultra/audio.h"
#include "framework64/n64_libultra/filesystem.h"
#include "framework64/allocator.h"
#include "framework64/log.h"

#include <string.h>

#define FW64_N64_MAX_VOL 0x7fff

// Sound handles encode the slot index in the low bits and the slot's generation in the remaining bits
#define FW64_N64_SOUND_HANDLE_SLOT_BITS 4
#define FW64_N64_SOUND_HANDLE_SLOT_MASK ((1 << FW64_N64_SOUND_HANDLE_SLOT_BITS) - 1)
#define FW64_N64_SOUND_HANDLE_GENERATION_MASK 0x7FFFFFF

// Number of audio frames after which a command posted to the sound or sequence player has certainly been processed
// by the audio thread
#define FW64_N64_SOUND_START_FRAMES 2
#define FW64_N64_MUSIC_COMMAND_FRAMES 2

// Tempo read back from the sequence player differs slightly from the value set (it is stored per tick), so changes
// smaller than this fraction are not treated as a tempo change in the song
#define FW64_N64_MUSIC_TEMPO_TOLERANCE 0.01f

// Size of the sequence player's data buffer, also enforced by the pipeline (N64Defs.SequenceBufferSize)
#define FW64_N64_SEQUENCE_BUFFER_SIZE 0x8000

// Maximum number of audio frames to wait for sounds or music to stop before a bank is replaced.  Stopped sounds and
// notes fade out over the release time of their envelope.
#define FW64_N64_AUDIO_STOP_TIMEOUT_FRAMES 120

// incremented by the audio thread after each audio frame
#define FW64_N64_AUDIO_FRAME (fw64_n64_audio_mgr_frame)

// sequence player settings used by NuSystem (nuAuSeqpConfig)
#define FW64_N64_MUSIC_VOICES 24
#define FW64_N64_MUSIC_EVENTS 48
#define FW64_N64_MUSIC_CHANNELS 16

// Sound player events per sound.  The queue holds the player's own frame event, a pending envelope event for each
// allocated sound (two while it releases) and every event posted since the last audio frame: a recorded track posts
// three at once, stopping all sounds one per sound.  An event posted to a full queue is silently dropped.
#define FW64_N64_SOUND_PLAYER_EVENTS_PER_SOUND 4

_Static_assert(FW64_N64_SOUND_PLAYER_SOUNDS <= FW64_N64_SOUND_HANDLE_SLOT_MASK + 1, "sound slot index must fit in the sound handle");

static void fw64_n64_audio_update_sounds(fw64Audio* audio);
static void fw64_n64_audio_stop_all_sounds(fw64Audio* audio);
static void fw64_n64_audio_update_music(fw64Audio* audio);
static int fw64_n64_audio_stop_music_and_wait(fw64Audio* audio);
static void fw64_n64_audio_free_music_bank(fw64Audio* audio);
static void fw64_n64_audio_stop_music_track(fw64Audio* audio);

void fw64_n64_audio_init(fw64Audio* audio) {
    fw64_n64_audio_mgr_init();

    ALSeqpConfig seqp_config = {FW64_N64_MUSIC_VOICES, FW64_N64_MUSIC_EVENTS, FW64_N64_MUSIC_CHANNELS, 0, fw64_n64_audio_mgr_get_heap(), NULL, NULL, NULL};
    alCSPNew(&audio->music_player, &seqp_config);
    audio->music_sequence_data = fw64_n64_audio_mgr_alloc(FW64_N64_SEQUENCE_BUFFER_SIZE);

    ALSndpConfig sndp_config = {FW64_N64_SOUND_PLAYER_SOUNDS, FW64_N64_SOUND_PLAYER_SOUNDS * FW64_N64_SOUND_PLAYER_EVENTS_PER_SOUND, fw64_n64_audio_mgr_get_heap()};
    alSndpNew(&audio->sound_player, &sndp_config);

    // the audio heap is sized to the measured usage, running out of it is a fatal error
    if (!fw64_n64_audio_mgr_start()) {
        fw64_log_message("fw64_n64_audio_init: audio heap is too small (%u bytes)", (unsigned int)fw64_n64_audio_mgr_get_heap_size());
        for (;;) {}
    }

    audio->music_volume = 1.0f;

    memset(&audio->sound_bank, 0, sizeof(fw64SoundBank));
    memset(&audio->music_bank, 0, sizeof(fw64MusicBank));
    memset(&audio->sound_slots[0], 0, sizeof(audio->sound_slots));
    audio->music_sound_id = -1;

    audio->music_state = FW64_N64_MUSIC_STOPPED;
    audio->music_track = 0;
    audio->music_command_frame = 0;
    audio->music_base_tempo = 0;
    audio->music_requested_tempo = 0;
    audio->music_tempo_frame = 0;
    audio->music_playback_speed = 1.0f;
}

void fw64_n64_audio_update(fw64Audio* audio) {
    // sounds first: the state of a recorded music track follows its sound slot
    fw64_n64_audio_update_sounds(audio);
    fw64_n64_audio_update_music(audio);
}

/*
    Sounds are played with the libaudio sound player directly rather than nuAuSndPlayerPlay.  NuSystem's wrapper frees
    any sound in the AL_STOPPED state to make room for a new one, but a sound remains AL_STOPPED until the audio thread
    processes its play event, so a sound played earlier in the same frame would be freed before it is heard.
    Here a sound is only freed once it has finished: it was seen playing and is now stopped, or enough audio frames
    have elapsed that its play event has certainly been processed.
*/

static fw64N64SoundSlot* fw64_n64_audio_get_sound_slot(fw64Audio* audio, int handle) {
    if (handle < 0) {
        return NULL;
    }

    int slot_index = handle & FW64_N64_SOUND_HANDLE_SLOT_MASK;
    uint32_t generation = (uint32_t)handle >> FW64_N64_SOUND_HANDLE_SLOT_BITS;

    if (slot_index >= FW64_N64_SOUND_PLAYER_SOUNDS) {
        return NULL;
    }

    fw64N64SoundSlot* slot = &audio->sound_slots[slot_index];

    // a handle to a sound effect which has finished cannot reach a music track which reused its slot
    if (slot->state == FW64_N64_SOUND_SLOT_FREE || slot->generation != generation || slot->is_music) {
        return NULL;
    }

    return slot;
}

static void fw64_n64_audio_free_sound_slot(fw64Audio* audio, fw64N64SoundSlot* slot, ALSndId id) {
    alSndpDeallocate(&audio->sound_player, id);
    slot->state = FW64_N64_SOUND_SLOT_FREE;
    slot->generation = (slot->generation + 1) & FW64_N64_SOUND_HANDLE_GENERATION_MASK;
    slot->stop_requested = 0;

    if (slot->is_music) {
        slot->is_music = 0;
        audio->music_sound_id = -1;
    }
}

/** Sends a stop event for an allocated sound, or once it is playing if it has not started yet */
static void fw64_n64_audio_stop_sound_slot(fw64Audio* audio, fw64N64SoundSlot* slot, ALSndId id) {
    (void)audio;
    if (slot->stop_requested) {
        return;
    }

    slot->stop_requested = 1;

    // a sound which has not started yet is stopped by fw64_n64_audio_update_sounds once it is playing
    if (slot->state == FW64_N64_SOUND_SLOT_PLAYING) {
        alSndpSetSound(&audio->sound_player, id);
        alSndpStop(&audio->sound_player);
    }
}

/** Returns the number of sound effects allocated in the sound player, playing or not yet freed */
static int fw64_n64_audio_sound_effect_count(fw64Audio* audio) {
    int count = 0;

    for (int i = 0; i < FW64_N64_SOUND_PLAYER_SOUNDS; i++) {
        if (audio->sound_slots[i].state != FW64_N64_SOUND_SLOT_FREE && !audio->sound_slots[i].is_music) {
            count += 1;
        }
    }

    return count;
}

static void fw64_n64_audio_update_sounds(fw64Audio* audio) {
    for (ALSndId id = 0; id < FW64_N64_SOUND_PLAYER_SOUNDS; id++) {
        fw64N64SoundSlot* slot = &audio->sound_slots[id];

        if (slot->state == FW64_N64_SOUND_SLOT_FREE) {
            continue;
        }

        alSndpSetSound(&audio->sound_player, id);
        s32 state = alSndpGetState(&audio->sound_player);

        if (slot->state == FW64_N64_SOUND_SLOT_STARTING) {
            if (state == AL_PLAYING) {
                slot->state = FW64_N64_SOUND_SLOT_PLAYING;

                // a stop event sent before the sound started playing is ignored by the sound player
                if (slot->stop_requested) {
                    alSndpStop(&audio->sound_player);
                }
            }
            else if (state == AL_STOPPED && FW64_N64_AUDIO_FRAME - slot->start_frame >= FW64_N64_SOUND_START_FRAMES) {
                // the sound started and finished between updates
                fw64_n64_audio_free_sound_slot(audio, slot, id);
            }
        }
        else if (slot->state == FW64_N64_SOUND_SLOT_PLAYING && state == AL_STOPPED) {
            fw64_n64_audio_free_sound_slot(audio, slot, id);
        }
    }
}

/** Stops all sound effects, a recorded music track keeps playing */
static void fw64_n64_audio_stop_all_sounds(fw64Audio* audio) {
    for (ALSndId id = 0; id < FW64_N64_SOUND_PLAYER_SOUNDS; id++) {
        fw64N64SoundSlot* slot = &audio->sound_slots[id];

        if (slot->state != FW64_N64_SOUND_SLOT_FREE && !slot->is_music) {
            fw64_n64_audio_stop_sound_slot(audio, slot, id);
        }
    }
}

/*
    Banks are read into buffers allocated with the default allocator, rather than with nuAuSndPlayerBankSet,
    nuAuSeqPlayerBankSet and nuAuSeqPlayerSeqSet, which allocate from NuSystem's audio heap on every call and never
    free.  A buffer is only freed once nothing is playing from it.
*/

/** Reads data from ROM into a newly allocated buffer, returns NULL if the allocation fails */
static void* fw64_n64_audio_read_rom(uint32_t rom_address, uint32_t size) {
    // PI DMA transfers an even number of bytes, the buffer is aligned to the data cache line size
    uint32_t transfer_size = (size + 1) & ~1U;
    void* buffer = fw64_allocator_memalign(fw64_default_allocator(), 16, transfer_size);

    if (buffer) {
        nuPiReadRom(rom_address, buffer, transfer_size);
    }

    return buffer;
}

static int fw64_n64_audio_all_sounds_finished(fw64Audio* audio) {
    return fw64_n64_audio_sound_effect_count(audio) == 0;
}

/**
 * Stops all sound effects and waits for the sound player to finish them.  Returns 0 if they did not finish in time.
 * The audio thread has a higher priority than the game, so it processes the stop events while this thread waits.
 */
static int fw64_n64_audio_stop_sounds_and_wait(fw64Audio* audio) {
    uint32_t start_frame = FW64_N64_AUDIO_FRAME;
    fw64_n64_audio_stop_all_sounds(audio);

    for (;;) {
        fw64_n64_audio_update_sounds(audio);

        if (fw64_n64_audio_all_sounds_finished(audio)) {
            return 1;
        }

        if (FW64_N64_AUDIO_FRAME - start_frame > FW64_N64_AUDIO_STOP_TIMEOUT_FRAMES) {
            return 0;
        }
    }
}

static void fw64_n64_audio_free_sound_bank(fw64Audio* audio) {
    if (audio->sound_bank.bank_file) {
        fw64_allocator_free(fw64_default_allocator(), audio->sound_bank.bank_file);
    }

    memset(&audio->sound_bank, 0, sizeof(fw64SoundBank));
}

typedef struct {
    uint32_t song_count;
    uint32_t ctrl_file_size;
} fw64SoundbankHeader;

typedef struct {
    uint32_t track_count;
    uint32_t bank_asset_id;
    uint32_t sequence_bank_size; // this is currently unused
    uint32_t type; // fw64N64MusicBankType, written by the pipeline (n64_libultra/MusicBankProcessor.js)
} fw64MusicHeader;

int fw64_audio_load_soundbank_asset(fw64Audio* audio, fw64AssetDatabase* assets, fw64AssetId asset_id) {
    (void)assets;
    int handle = fw64_filesystem_open(asset_id);

    if (handle < 0) {
        return 0;
    }

    fw64SoundbankHeader header;
    fw64_filesystem_read(&header, sizeof(fw64SoundbankHeader), 1, handle);
    fw64_filesystem_close(handle);

    uint32_t rom_address = fw64_n64_filesystem_get_rom_address(asset_id);
    uint32_t ctrl_file_address = rom_address + sizeof(fw64SoundbankHeader);
    uint32_t tbl_file_address = ctrl_file_address + header.ctrl_file_size;

    // the current bank can only be freed once no sound is playing from it
    if (!fw64_n64_audio_stop_sounds_and_wait(audio)) {
        return 0;
    }

    fw64_n64_audio_free_sound_bank(audio);

    ALBankFile* bank_file = fw64_n64_audio_read_rom(ctrl_file_address, header.ctrl_file_size);

    if (!bank_file) {
        return 0;
    }

    // converts the offsets in the bank to pointers, sample data remains in ROM and is streamed by the audio DMA
    alBnkfNew(bank_file, (u8*)tbl_file_address);

    fw64SoundBank* sound_bank = &audio->sound_bank;
    sound_bank->song_count = header.song_count;
    sound_bank->ctrl_file_size = header.ctrl_file_size;
    sound_bank->ctrl_file_address = ctrl_file_address;
    sound_bank->tbl_file_address = tbl_file_address;
    sound_bank->bank_file = bank_file;
    sound_bank->bank = bank_file->bankArray[0];

    return 1;
}

void fw64_audio_unload_soundbank(fw64Audio* audio) {
    // if the sounds do not stop in time the bank is kept, freeing it would leave the sound player reading freed memory
    if (fw64_n64_audio_stop_sounds_and_wait(audio)) {
        fw64_n64_audio_free_sound_bank(audio);
    }

    audio->sound_bank.song_count = 0;
}

int fw64_audio_play_sound(fw64Audio* audio, uint32_t sound_num) {
    if (sound_num >= fw64_audio_sound_count(audio)) {
        return -1;
    }

    // free the slots of any sounds which have finished since the last update
    fw64_n64_audio_update_sounds(audio);

    // the remaining sound player slot is reserved for a recorded music track
    if (fw64_n64_audio_sound_effect_count(audio) >= FW64_N64_MAX_SOUNDS) {
        return -1;
    }

    ALSound* sound = audio->sound_bank.bank->instArray[0]->soundArray[sound_num];
    ALSndId id = alSndpAllocate(&audio->sound_player, sound);

    if (id < 0 || id >= FW64_N64_SOUND_PLAYER_SOUNDS) {
        return -1;
    }

    fw64N64SoundSlot* slot = &audio->sound_slots[id];
    slot->state = FW64_N64_SOUND_SLOT_STARTING;
    slot->start_frame = FW64_N64_AUDIO_FRAME;
    slot->stop_requested = 0;
    slot->is_music = 0;

    alSndpSetSound(&audio->sound_player, id);
    alSndpPlay(&audio->sound_player);

    return (int)((slot->generation << FW64_N64_SOUND_HANDLE_SLOT_BITS) | (uint32_t)id);
}

void fw64_audio_stop_sound(fw64Audio* audio, int handle) {
    fw64N64SoundSlot* slot = fw64_n64_audio_get_sound_slot(audio, handle);

    if (slot) {
        fw64_n64_audio_stop_sound_slot(audio, slot, (ALSndId)(handle & FW64_N64_SOUND_HANDLE_SLOT_MASK));
    }
}

fw64AudioStatus fw64_audio_get_sound_status(fw64Audio* audio, int handle) {
    fw64N64SoundSlot* slot = fw64_n64_audio_get_sound_slot(audio, handle);

    return (slot && !slot->stop_requested) ? FW64_AUDIO_PLAYING : FW64_AUDIO_STOPPED;
}

uint32_t fw64_audio_sound_count(fw64Audio* audio) {
    return audio->sound_bank.song_count;

}

int fw64_audio_load_musicbank_asset(fw64Audio* audio, fw64AssetDatabase* assets, fw64AssetId asset_id) {
    (void)assets;
    // load the music bank header which contains sequence info and also the asset ID of the sound bank
    int handle = fw64_filesystem_open(asset_id);

    if (handle < 0)
        return 0;

    fw64MusicHeader music_header;
    fw64_filesystem_read(&music_header, sizeof(fw64MusicHeader), 1, handle);
    fw64_filesystem_close(handle);

    if (music_header.type != FW64_N64_MUSIC_BANK_MIDI && music_header.type != FW64_N64_MUSIC_BANK_RECORDED) {
        return 0;
    }

    // get the rom address of the sequence file which contains the compressed midi files
    uint32_t rom_address = fw64_n64_filesystem_get_rom_address(asset_id);
    uint32_t seq_file_address = rom_address + sizeof(fw64MusicHeader);

    // read the associated Sound bank headerfor the music
    handle = fw64_filesystem_open(music_header.bank_asset_id);

    if (handle < 0)
        return 0;

    fw64SoundbankHeader soundbank_header;
    fw64_filesystem_read(&soundbank_header, sizeof(fw64SoundbankHeader), 1, handle);
    fw64_filesystem_close(handle);

    // calculate the offsets for the ctrl & table file which hold the MIDI note / sample data
    rom_address = fw64_n64_filesystem_get_rom_address(music_header.bank_asset_id);
    uint32_t ctrl_file_address = rom_address + sizeof(fw64SoundbankHeader);
    uint32_t tbl_file_address = ctrl_file_address + soundbank_header.ctrl_file_size;

    // the current bank can only be freed once nothing is playing from it
    if (!fw64_n64_audio_stop_music_and_wait(audio)) {
        return 0;
    }

    fw64_n64_audio_free_music_bank(audio);

    ALBankFile* bank_file = fw64_n64_audio_read_rom(ctrl_file_address, soundbank_header.ctrl_file_size);

    if (!bank_file) {
        return 0;
    }

    alBnkfNew(bank_file, (u8*)tbl_file_address);

    fw64MusicBank* music_bank = &audio->music_bank;
    music_bank->ctrl_file_address = ctrl_file_address;
    music_bank->ctrl_file_size = soundbank_header.ctrl_file_size;
    music_bank->tbl_file_address = tbl_file_address;
    music_bank->bank_file = bank_file;
    music_bank->bank = bank_file->bankArray[0];

    // the tracks of a recorded bank are the sounds of its instrument bank, it has no sequence bank
    if (music_header.type == FW64_N64_MUSIC_BANK_RECORDED) {
        music_bank->type = FW64_N64_MUSIC_BANK_RECORDED;
        music_bank->track_count = music_header.track_count;
        return 1;
    }

    // the sequence bank header holds the sequence count followed by the offset and length of each sequence
    u8 seq_header_data[32];
    ALSeqFile* seq_header = OS_DCACHE_ROUNDUP_ADDR(seq_header_data);
    nuPiReadRom(seq_file_address, seq_header, 4);

    ALSeqFile* seq_file = fw64_n64_audio_read_rom(seq_file_address, 4 + seq_header->seqCount * sizeof(ALSeqData));

    if (!seq_file) {
        fw64_n64_audio_free_music_bank(audio);
        return 0;
    }

    // converts the sequence offsets to ROM addresses
    alSeqFileNew(seq_file, (u8*)seq_file_address);

    music_bank->type = FW64_N64_MUSIC_BANK_MIDI;
    music_bank->track_count = music_header.track_count;
    music_bank->seq_file_address = seq_file_address;
    music_bank->seq_file = seq_file;

    alCSPSetBank(&audio->music_player, music_bank->bank);

    return 1;
}

void fw64_audio_unload_musicbank(fw64Audio* audio) {
    // if the music does not stop in time the bank is kept, freeing it would leave the player reading freed memory
    if (fw64_n64_audio_stop_music_and_wait(audio)) {
        fw64_n64_audio_free_music_bank(audio);
    }

    audio->music_bank.track_count = 0;
}

/*
    Music is played with the libaudio compact sequence player directly rather than nuAuSeqPlayerPlay.  A sequence is
    read into the player's data buffer, so a new track may only be loaded once the player has
    completely stopped: stopping is asynchronous and the previous sequence keeps reading the buffer while its notes
    release.  Until then a requested track is pending and is started by fw64_n64_audio_update_music.

    A recorded track is a sound played by the sound player, in the slot reserved for music (see
    FW64_N64_SOUND_PLAYER_SOUNDS).  The music state follows that slot, and a new track waits in the same way for the
    previous track's sound to finish its release and be freed.
*/

static void fw64_n64_audio_send_music_command(fw64Audio* audio, int play) {
    if (play) {
        alCSPPlay(&audio->music_player);
    }
    else {
        alCSPStop(&audio->music_player);
    }

    audio->music_command_frame = FW64_N64_AUDIO_FRAME;
}

/**
 * Nothing is playing from the music bank: the sequence player is stopped and has processed every command sent to it,
 * and no recorded track is allocated in the sound player.
 */
static int fw64_n64_audio_music_player_idle(fw64Audio* audio) {
    if (audio->music_bank.type == FW64_N64_MUSIC_BANK_RECORDED) {
        // frees the music slot once its sound has stopped
        fw64_n64_audio_update_sounds(audio);

        return audio->music_sound_id == -1;
    }

    return alCSPGetState(&audio->music_player) == AL_STOPPED &&
        FW64_N64_AUDIO_FRAME - audio->music_command_frame >= FW64_N64_MUSIC_COMMAND_FRAMES;
}

/** Stops the music and waits for the sequence player to stop.  Returns 0 if it did not stop in time. */
static int fw64_n64_audio_stop_music_and_wait(fw64Audio* audio) {
    uint32_t start_frame = FW64_N64_AUDIO_FRAME;
    fw64_audio_stop_music(audio);

    while (!fw64_n64_audio_music_player_idle(audio)) {
        if (FW64_N64_AUDIO_FRAME - start_frame > FW64_N64_AUDIO_STOP_TIMEOUT_FRAMES) {
            return 0;
        }
    }

    return 1;
}

static void fw64_n64_audio_free_music_bank(fw64Audio* audio) {
    fw64MusicBank* music_bank = &audio->music_bank;

    if (music_bank->bank_file) {
        fw64_allocator_free(fw64_default_allocator(), music_bank->bank_file);
    }

    if (music_bank->seq_file) {
        fw64_allocator_free(fw64_default_allocator(), music_bank->seq_file);
    }

    memset(music_bank, 0, sizeof(fw64MusicBank));
}

/**
 * Starts a recorded track in a newly allocated sound player slot.  The pitch and volume events are posted before the
 * play event with the same delay, the event queue keeps their order and the play event reads both.
 * The sound player sets a newly allocated sound's volume from the sound's sampleVolume, the pipeline writes 127 (full
 * volume) so replacing it with the music volume loses nothing.
 */
static void fw64_n64_audio_start_recorded_track(fw64Audio* audio) {
    ALBank* bank = audio->music_bank.bank;
    ALSound* sound = bank->instArray[0]->soundArray[audio->music_track];
    ALSndId id = alSndpAllocate(&audio->sound_player, sound);

    // a slot is always free: sound effects are limited to FW64_N64_MAX_SOUNDS, and the previous track has been freed
    if (id < 0 || id >= FW64_N64_SOUND_PLAYER_SOUNDS) {
        audio->music_state = FW64_N64_MUSIC_STOPPED;
        return;
    }

    fw64N64SoundSlot* slot = &audio->sound_slots[id];
    slot->state = FW64_N64_SOUND_SLOT_STARTING;
    slot->start_frame = FW64_N64_AUDIO_FRAME;
    slot->stop_requested = 0;
    slot->is_music = 1;
    audio->music_sound_id = id;

    // the bank's sample rate is the rate the tracks were encoded at
    alSndpSetSound(&audio->sound_player, id);
    alSndpSetPitch(&audio->sound_player, (f32)bank->sampleRate / FW64_N64_AUDIO_OUTPUT_RATE);
    alSndpSetVol(&audio->sound_player, (s16)(audio->music_volume * FW64_N64_MAX_VOL));
    alSndpPlay(&audio->sound_player);

    audio->music_state = FW64_N64_MUSIC_STARTING;
}

static void fw64_n64_audio_start_music_track(fw64Audio* audio) {
    if (audio->music_bank.type == FW64_N64_MUSIC_BANK_RECORDED) {
        fw64_n64_audio_start_recorded_track(audio);
        return;
    }

    ALSeqData* seq_data = &audio->music_bank.seq_file->seqArray[audio->music_track];

    // PI DMA transfers an even number of bytes
    nuPiReadRom((u32)seq_data->offset, audio->music_sequence_data, (seq_data->len + 1) & ~1);
    alCSeqNew(&audio->music_sequence, audio->music_sequence_data);
    alCSPSetSeq(&audio->music_player, &audio->music_sequence);
    fw64_n64_audio_send_music_command(audio, 1);

    audio->music_state = FW64_N64_MUSIC_STARTING;
    audio->music_base_tempo = 0;
    audio->music_requested_tempo = 0;
}

static int fw64_n64_audio_tempo_matches(int32_t a, int32_t b) {
    int32_t difference = a > b ? a - b : b - a;
    return difference <= (int32_t)(a * FW64_N64_MUSIC_TEMPO_TOLERANCE);
}

/*
    The sequence player has no playback speed setting, the speed is applied by scaling the tempo.  The song can change
    its tempo at any time, which replaces the scaled tempo, so the tempo is checked on every update: a value which does
    not match the tempo last requested is a tempo change in the song and becomes the new base tempo.
*/
static void fw64_n64_audio_update_music_tempo(fw64Audio* audio) {
    int32_t tempo = alCSPGetTempo(&audio->music_player);

    // no sequence is set
    if (tempo <= 0) {
        return;
    }

    // a requested tempo has not been processed by the audio thread yet
    if (audio->music_requested_tempo != 0 && FW64_N64_AUDIO_FRAME - audio->music_tempo_frame < FW64_N64_MUSIC_COMMAND_FRAMES) {
        return;
    }

    if (audio->music_base_tempo == 0 || audio->music_requested_tempo == 0 || !fw64_n64_audio_tempo_matches(tempo, audio->music_requested_tempo)) {
        audio->music_base_tempo = tempo;
        audio->music_requested_tempo = tempo;
    }

    if (audio->music_playback_speed == 1.0f) {
        return;
    }

    int32_t speed_tempo = (int32_t)(audio->music_base_tempo / audio->music_playback_speed);

    if (!fw64_n64_audio_tempo_matches(speed_tempo, audio->music_requested_tempo)) {
        alCSPSetTempo(&audio->music_player, speed_tempo);
        audio->music_requested_tempo = speed_tempo;
        audio->music_tempo_frame = FW64_N64_AUDIO_FRAME;
    }
}

/** The current track is playing: the sequence player is playing, or the recorded track's sound has started */
static int fw64_n64_audio_music_track_playing(fw64Audio* audio) {
    if (audio->music_bank.type == FW64_N64_MUSIC_BANK_RECORDED) {
        // the slot is PLAYING until its sound has stopped, including its release
        return audio->music_sound_id != -1 && audio->sound_slots[audio->music_sound_id].state == FW64_N64_SOUND_SLOT_PLAYING;
    }

    return alCSPGetState(&audio->music_player) == AL_PLAYING;
}

/** Sends a stop to the current track */
static void fw64_n64_audio_stop_music_track(fw64Audio* audio) {
    if (audio->music_bank.type == FW64_N64_MUSIC_BANK_RECORDED) {
        if (audio->music_sound_id != -1) {
            fw64_n64_audio_stop_sound_slot(audio, &audio->sound_slots[audio->music_sound_id], audio->music_sound_id);
        }
    }
    else {
        fw64_n64_audio_send_music_command(audio, 0);
    }
}

static void fw64_n64_audio_update_music(fw64Audio* audio) {
    switch (audio->music_state) {
        case FW64_N64_MUSIC_PENDING:
            if (fw64_n64_audio_music_player_idle(audio)) {
                fw64_n64_audio_start_music_track(audio);
            }
            break;

        case FW64_N64_MUSIC_STARTING:
            if (fw64_n64_audio_music_track_playing(audio)) {
                audio->music_state = FW64_N64_MUSIC_PLAYING;
            }
            else if (fw64_n64_audio_music_player_idle(audio)) {
                // the track started and finished between updates
                audio->music_state = FW64_N64_MUSIC_STOPPED;
            }
            break;

        case FW64_N64_MUSIC_PLAYING:
            // the track has ended (AL_STOPPING while the last notes release)
            if (!fw64_n64_audio_music_track_playing(audio)) {
                audio->music_state = FW64_N64_MUSIC_STOPPED;
            }
            break;

        case FW64_N64_MUSIC_STOPPED:
            break;
    }

    // the playback speed is applied to the tempo of a MIDI track, recorded tracks ignore it
    if (audio->music_state == FW64_N64_MUSIC_PLAYING && audio->music_bank.type == FW64_N64_MUSIC_BANK_MIDI) {
        fw64_n64_audio_update_music_tempo(audio);
    }
}

int fw64_audio_play_music(fw64Audio* audio, uint32_t track_num) {
    if (track_num >= fw64_audio_music_track_count(audio)) {
        return 0;
    }

    // the sequence is read into a fixed size buffer
    if (audio->music_bank.type == FW64_N64_MUSIC_BANK_MIDI && audio->music_bank.seq_file->seqArray[track_num].len > FW64_N64_SEQUENCE_BUFFER_SIZE) {
        return 0;
    }

    // requesting the track which is already playing does nothing
    if (track_num == audio->music_track && audio->music_state != FW64_N64_MUSIC_STOPPED) {
        return 1;
    }

    audio->music_track = track_num;

    if (audio->music_state == FW64_N64_MUSIC_STOPPED && fw64_n64_audio_music_player_idle(audio)) {
        fw64_n64_audio_start_music_track(audio);
    }
    else {
        // stop the current track, the requested track is started once the player has stopped
        if (audio->music_state != FW64_N64_MUSIC_PENDING) {
            fw64_n64_audio_stop_music_track(audio);
        }

        audio->music_state = FW64_N64_MUSIC_PENDING;
    }

    return 1;
}

void fw64_audio_stop_music(fw64Audio* audio) {
    if (audio->music_state != FW64_N64_MUSIC_STOPPED) {
        fw64_n64_audio_stop_music_track(audio);
    }

    audio->music_state = FW64_N64_MUSIC_STOPPED;
}

void fw64_audio_set_music_volume(fw64Audio* audio, float volume) {
    if (volume < 0.0f) volume = 0.0f;
    if (volume > 1.0f) volume = 1.0f;

    audio->music_volume = volume;
    alCSPSetVol(&audio->music_player, (s16)(volume * FW64_N64_MAX_VOL));

    // a recorded track which has not started yet receives the volume with its play event
    if (audio->music_sound_id != -1) {
        alSndpSetSound(&audio->sound_player, audio->music_sound_id);
        alSndpSetVol(&audio->sound_player, (s16)(volume * FW64_N64_MAX_VOL));
    }
}

fw64AudioStatus fw64_audio_get_music_status(fw64Audio* audio) {
    return audio->music_state == FW64_N64_MUSIC_STOPPED ? FW64_AUDIO_STOPPED : FW64_AUDIO_PLAYING;
}

uint32_t fw64_audio_music_track_count(fw64Audio* audio) {
    return audio->music_bank.track_count;
}

float fw64_audio_get_playback_speed(fw64Audio* audio) {
    return audio->music_playback_speed;
}

void fw64_audio_set_music_playback_speed(fw64Audio* audio, float speed) {
    if (speed <= 0.0f) return;

    audio->music_playback_speed = speed;

    // the tempo is applied by fw64_n64_audio_update_music_tempo, recorded tracks ignore the playback speed
    if (audio->music_state == FW64_N64_MUSIC_PLAYING && audio->music_bank.type == FW64_N64_MUSIC_BANK_MIDI && audio->music_base_tempo != 0) {
        int32_t speed_tempo = (int32_t)(audio->music_base_tempo / speed);
        alCSPSetTempo(&audio->music_player, speed_tempo);
        audio->music_requested_tempo = speed_tempo;
        audio->music_tempo_frame = FW64_N64_AUDIO_FRAME;
    }
}

uint32_t fw64_n64_audio_get_heap_used(void) {
    return fw64_n64_audio_mgr_get_heap_used();
}

uint32_t fw64_n64_audio_get_heap_size(void) {
    return fw64_n64_audio_mgr_get_heap_size();
}
