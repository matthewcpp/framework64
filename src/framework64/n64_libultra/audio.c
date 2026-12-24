#include "framework64/n64_libultra/audio.h"
#include "framework64/n64_libultra/filesystem.h"

#include <string.h>

#define FW64_N64_MAX_VOL 0x7fff

// Sound handles encode the slot index in the low bits and the slot's generation in the remaining bits
#define FW64_N64_SOUND_HANDLE_SLOT_BITS 4
#define FW64_N64_SOUND_HANDLE_SLOT_MASK ((1 << FW64_N64_SOUND_HANDLE_SLOT_BITS) - 1)
#define FW64_N64_SOUND_HANDLE_GENERATION_MASK 0x7FFFFFF

// Number of audio frames after which the play event of a sound has certainly been processed by the audio thread
#define FW64_N64_SOUND_START_FRAMES 2

_Static_assert(NU_AU_SND_SOUND_MAX <= FW64_N64_SOUND_HANDLE_SLOT_MASK + 1, "sound slot index must fit in the sound handle");

static void fw64_n64_audio_update_sounds(fw64Audio* audio);
static void fw64_n64_audio_stop_all_sounds(fw64Audio* audio);

void fw64_n64_audio_init(fw64Audio* audio) {
    audio->music_volume = 1.0f;

    memset(&audio->sound_bank, 0, sizeof(fw64SoundBank));
    memset(&audio->music_bank, 0, sizeof(fw64MusicBank));
    memset(&audio->sound_slots[0], 0, sizeof(audio->sound_slots));

    audio->default_music_tempo = 0;
    audio->music_playback_speed = 1.0f;
    audio->music_status = FW64_AUDIO_STOPPED;
}

void fw64_n64_audio_update(fw64Audio* audio) {
    int sequence_player_status = nuAuSeqPlayerGetState(0);
    
    if (audio->music_status == FW64_AUDIO_PLAYING) {
        // the sequencer just started playing
        if (audio->default_music_tempo == 0 && sequence_player_status == AL_PLAYING) {
            audio->default_music_tempo = nuAuSeqPlayerGetTempo(0);
            nuAuSeqPlayerSetTempo(0, (int)(audio->default_music_tempo * (1.0f / audio->music_playback_speed)));
        }

        // the sequencer just stopped
        if (sequence_player_status == AL_STOPPED && audio->default_music_tempo != 0) {
            audio->default_music_tempo = 0;
            audio->music_status = FW64_AUDIO_STOPPED;
        }
    }

    fw64_n64_audio_update_sounds(audio);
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

    if (slot_index >= NU_AU_SND_SOUND_MAX) {
        return NULL;
    }

    fw64N64SoundSlot* slot = &audio->sound_slots[slot_index];

    if (slot->state == FW64_N64_SOUND_SLOT_FREE || slot->generation != generation) {
        return NULL;
    }

    return slot;
}

static void fw64_n64_audio_free_sound_slot(fw64N64SoundSlot* slot, ALSndId id) {
    alSndpDeallocate(&nuAuSndPlayer, id);
    slot->state = FW64_N64_SOUND_SLOT_FREE;
    slot->generation = (slot->generation + 1) & FW64_N64_SOUND_HANDLE_GENERATION_MASK;
    slot->stop_requested = 0;
}

static void fw64_n64_audio_update_sounds(fw64Audio* audio) {
    for (ALSndId id = 0; id < NU_AU_SND_SOUND_MAX; id++) {
        fw64N64SoundSlot* slot = &audio->sound_slots[id];

        if (slot->state == FW64_N64_SOUND_SLOT_FREE) {
            continue;
        }

        alSndpSetSound(&nuAuSndPlayer, id);
        s32 state = alSndpGetState(&nuAuSndPlayer);

        if (slot->state == FW64_N64_SOUND_SLOT_STARTING) {
            if (state == AL_PLAYING) {
                slot->state = FW64_N64_SOUND_SLOT_PLAYING;

                // a stop event sent before the sound started playing is ignored by the sound player
                if (slot->stop_requested) {
                    alSndpStop(&nuAuSndPlayer);
                }
            }
            else if (state == AL_STOPPED && nuAuFrameCounter - slot->start_frame >= FW64_N64_SOUND_START_FRAMES) {
                // the sound started and finished between updates
                fw64_n64_audio_free_sound_slot(slot, id);
            }
        }
        else if (slot->state == FW64_N64_SOUND_SLOT_PLAYING && state == AL_STOPPED) {
            fw64_n64_audio_free_sound_slot(slot, id);
        }
    }
}

static void fw64_n64_audio_stop_all_sounds(fw64Audio* audio) {
    for (ALSndId id = 0; id < NU_AU_SND_SOUND_MAX; id++) {
        fw64N64SoundSlot* slot = &audio->sound_slots[id];

        if (slot->state == FW64_N64_SOUND_SLOT_FREE) {
            continue;
        }

        slot->stop_requested = 1;

        if (slot->state == FW64_N64_SOUND_SLOT_PLAYING) {
            alSndpSetSound(&nuAuSndPlayer, id);
            alSndpStop(&nuAuSndPlayer);
        }
    }
}

typedef struct {
    uint32_t song_count;
    uint32_t ctrl_file_size;
} fw64SoundbankHeader;

typedef struct {
    uint32_t track_count;
    uint32_t bank_asset_id;
    uint32_t sequence_bank_size; // this is currently unused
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

    fw64SoundBank* sound_bank = &audio->sound_bank;

    fw64_n64_audio_stop_all_sounds(audio);

    sound_bank->song_count = header.song_count;
    sound_bank->ctrl_file_size = header.ctrl_file_size;
    sound_bank->ctrl_file_address = ctrl_file_address;
    sound_bank->tbl_file_address = tbl_file_address;
        
    nuAuSndPlayerBankSet((u8*)sound_bank->ctrl_file_address, sound_bank->ctrl_file_size, (u8*)sound_bank->tbl_file_address);
    sound_bank->bank = nuAuSndBank_ptr->bankArray[0];
    
    return 1;
}

void fw64_audio_unload_soundbank(fw64Audio* audio) {
    fw64_n64_audio_stop_all_sounds(audio);
    audio->sound_bank.song_count = 0;
}

int fw64_audio_play_sound(fw64Audio* audio, uint32_t sound_num) {
    if (sound_num >= fw64_audio_sound_count(audio)) {
        return -1;
    }

    // free the slots of any sounds which have finished since the last update
    fw64_n64_audio_update_sounds(audio);

    ALSound* sound = audio->sound_bank.bank->instArray[0]->soundArray[sound_num];
    ALSndId id = alSndpAllocate(&nuAuSndPlayer, sound);

    if (id < 0 || id >= NU_AU_SND_SOUND_MAX) {
        return -1;
    }

    fw64N64SoundSlot* slot = &audio->sound_slots[id];
    slot->state = FW64_N64_SOUND_SLOT_STARTING;
    slot->start_frame = nuAuFrameCounter;
    slot->stop_requested = 0;

    alSndpSetSound(&nuAuSndPlayer, id);
    alSndpPlay(&nuAuSndPlayer);

    return (int)((slot->generation << FW64_N64_SOUND_HANDLE_SLOT_BITS) | (uint32_t)id);
}

void fw64_audio_stop_sound(fw64Audio* audio, int handle) {
    fw64N64SoundSlot* slot = fw64_n64_audio_get_sound_slot(audio, handle);

    if (!slot) {
        return;
    }

    slot->stop_requested = 1;

    // a sound which has not started yet is stopped by fw64_n64_audio_update_sounds once it is playing
    if (slot->state == FW64_N64_SOUND_SLOT_PLAYING) {
        alSndpSetSound(&nuAuSndPlayer, (ALSndId)(handle & FW64_N64_SOUND_HANDLE_SLOT_MASK));
        alSndpStop(&nuAuSndPlayer);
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

    fw64MusicBank* music_bank = &audio->music_bank;
    music_bank->track_count = music_header.track_count;
    music_bank->seq_file_address = seq_file_address;

    music_bank->ctrl_file_address = ctrl_file_address;
    music_bank->ctrl_file_size = soundbank_header.ctrl_file_size;
    music_bank->tbl_file_address = tbl_file_address;

    fw64_audio_stop_music(audio);
    nuAuSeqPlayerBankSet((u8*)music_bank->ctrl_file_address, music_bank->ctrl_file_size, (u8*)music_bank->tbl_file_address);
    nuAuSeqPlayerSeqSet((u8*)music_bank->seq_file_address);

    return 1;
}

void fw64_audio_unload_musicbank(fw64Audio* audio) {
    fw64_audio_stop_music(audio);
    audio->music_bank.track_count = 0;
}

int fw64_audio_play_music(fw64Audio* audio, uint32_t track_num) {
    if (track_num < fw64_audio_music_track_count(audio)) {
        nuAuSeqPlayerStop(0);
        nuAuSeqPlayerSetNo(0, track_num);
        nuAuSeqPlayerPlay(0);
        audio->music_status = FW64_AUDIO_PLAYING;
        
        return 1;
    }

    return 0;
}

void fw64_audio_stop_music(fw64Audio* audio){
    nuAuSeqPlayerStop(0);
    audio->music_status = FW64_AUDIO_STOPPED;
    audio->default_music_tempo = 0;
}

void fw64_audio_set_music_volume(fw64Audio* audio, float volume) {
    audio->music_volume = volume;
    nuAuSeqPlayerSetVol(0, (s16)(volume * FW64_N64_MAX_VOL));
}

fw64AudioStatus fw64_audio_get_music_status(fw64Audio* audio) {
    return audio->music_status;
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

    if (audio->music_status == FW64_AUDIO_PLAYING) {
        nuAuSeqPlayerSetTempo(0, (int)(audio->default_music_tempo * (1.0f / audio->music_playback_speed)));
    }
}