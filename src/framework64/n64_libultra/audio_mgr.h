#ifndef FW64_N64_AUDIO_MGR_H
#define FW64_N64_AUDIO_MGR_H

/*
    Audio manager: owns the audio heap, the synthesizer, the audio thread and the sample DMA cache.  Adapted from
    NuSystem's audio manager (nualsgi: nuaumgr.c, nuaudma.c).  Audio tasks are still run by NuSystem's scheduler.
*/

#include <nusys.h>

#pragma GCC diagnostic ignored "-Wcomment"
#include <PR/n_libaudio.h>
#include <PR/n_libaudio_s_to_n.h>
#pragma GCC diagnostic pop

#include <stdint.h>

/**
 * Output rate of the synthesizer, matching N64Defs.AudioOutputRate in the pipeline.  A sound plays at its encode rate
 * when its pitch is encode rate / output rate.
 */
#define FW64_N64_AUDIO_OUTPUT_RATE 32000

/** Incremented by the audio thread after each audio frame has been processed by the RSP */
extern volatile u32 fw64_n64_audio_mgr_frame;

/**
 * Initializes the audio heap and the synthesizer.  Players should be created with the heap before calling
 * fw64_n64_audio_mgr_start.
 */
void fw64_n64_audio_mgr_init(void);

/** Starts the audio thread.  Returns 0, without starting it, if any allocation from the audio heap failed. */
int fw64_n64_audio_mgr_start(void);

ALHeap* fw64_n64_audio_mgr_get_heap(void);

/** Allocates from the audio heap.  Returns NULL if the heap is full, which causes fw64_n64_audio_mgr_start to fail. */
void* fw64_n64_audio_mgr_alloc(u32 size);

uint32_t fw64_n64_audio_mgr_get_heap_used(void);
uint32_t fw64_n64_audio_mgr_get_heap_size(void);

#ifdef FW64_N64_AUDIO_DEBUG
typedef struct {
    uint32_t heap_used;
    uint32_t heap_size;
    /** most DMA buffers in use in a single audio frame */
    uint32_t dma_buffers_max_used;
    uint32_t dma_buffer_count;
    /** number of sample DMA requests made when no buffer was free.  A voice played the wrong data each time. */
    uint32_t dma_buffer_misses;
    /** longest audio command list, overflowing the capacity corrupts memory */
    uint32_t cmd_list_max_len;
    uint32_t cmd_list_capacity;
} fw64N64AudioMgrStats;

void fw64_n64_audio_mgr_get_stats(fw64N64AudioMgrStats* stats);
#endif

#endif
