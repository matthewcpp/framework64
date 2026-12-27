#include "framework64/n64_libultra/audio_mgr.h"

#include <string.h>

/*
    Adapted from NuSystem 2.07 nualsgi (nuaumgr.c, nuaudma.c), keeping its proven frame and DMA logic.  Differences:
    - the heap is a static array sized to the measured usage instead of a fixed region below the framebuffers
    - the audio thread is started after the players have been created
    - there is no per frame callback (nuAuMgrFunc) or sequence player fade out on reset
    - on Pre-NMI no further audio frames are built, so no audio tasks or sample DMAs are issued before the reset
*/

// Measured usage is 154,704 bytes, this leaves ~9 KB
#define FW64_N64_AUDIO_HEAP_SIZE 0x28000

#define FW64_N64_AUDIO_OUTPUT_RATE 32000
#define FW64_N64_AUDIO_PHYSICAL_VOICES 32
#define FW64_N64_AUDIO_MAX_UPDATES 128

#define FW64_N64_AUDIO_MGR_THREAD_ID 6
// must stay above the game threads, bank loading waits for the audio thread to process stop events
#define FW64_N64_AUDIO_MGR_THREAD_PRI 70
#define FW64_N64_AUDIO_MGR_STACK_SIZE 0x2000
#define FW64_N64_AUDIO_MGR_MESG_MAX 8
#define FW64_N64_AUDIO_MGR_CMD_LIST_LEN 0x800

// n_audio builds audio frames in multiples of 184 samples
#define FW64_N64_AUDIO_MGR_FRAME_SAMPLES 184
#define FW64_N64_AUDIO_MGR_AI_BUFFER_COUNT 3

#define FW64_N64_AUDIO_DMA_BUFFER_COUNT 64
#define FW64_N64_AUDIO_DMA_BUFFER_SIZE 1024
// number of audio frames an unused DMA buffer is kept before it is freed
#define FW64_N64_AUDIO_DMA_BUFFER_USE_FRAMES 1

typedef struct {
    ALLink node;
    /** ROM address of the data in the buffer */
    s32 start_addr;
    s32 frame_count;
    char* ptr;
} fw64N64AudioDmaBuffer;

typedef struct {
    int initialized;
    /** buffers in use, in ascending order of start_addr */
    fw64N64AudioDmaBuffer* first_used;
    fw64N64AudioDmaBuffer* first_free;
} fw64N64AudioDmaState;

volatile u32 fw64_n64_audio_mgr_frame = 0;

static u8 audio_heap_data[FW64_N64_AUDIO_HEAP_SIZE] __attribute__((aligned(16)));
static ALHeap audio_heap __attribute__((aligned(8)));
static int alloc_failures = 0;

static ALGlobals audio_globals __attribute__((aligned(8)));
static ALSynConfig syn_config = {
    0,                                  /* virtual voices (obsolete) */
    FW64_N64_AUDIO_PHYSICAL_VOICES,
    FW64_N64_AUDIO_MAX_UPDATES,
    0,                                  /* effect busses */
    NULL,                               /* DMA initialization callback, set at init */
    NULL,                               /* heap, set at init */
    FW64_N64_AUDIO_OUTPUT_RATE,
    AL_FX_NONE,
    0
};

static OSThread audio_thread;
static u64* audio_thread_stack;
static OSMesgQueue audio_mesg_queue __attribute__((aligned(8)));
static OSMesg audio_mesg_buf[FW64_N64_AUDIO_MGR_MESG_MAX];
static NUScClient audio_client;
static NUScTask audio_task;
/** set once a Pre-NMI message is received, only accessed by the audio thread */
static int audio_prenmi = 0;

static Acmd* cmd_list;
static s16* ai_buffers[FW64_N64_AUDIO_MGR_AI_BUFFER_COUNT];
static s32 frame_sample_size;
static s32 min_frame_sample_size;
static s32 max_frame_sample_size;

static OSMesgQueue dma_mesg_queue __attribute__((aligned(8)));
static OSMesg* dma_mesg_buf;
static OSIoMesg* dma_io_mesg_buf;
static fw64N64AudioDmaState dma_state;
static fw64N64AudioDmaBuffer* dma_buffers;
static s32 dma_next;

#ifdef FW64_N64_AUDIO_DEBUG
static fw64N64AudioMgrStats stats;
#endif

static void fw64_n64_audio_mgr_thread(void* arg);
static ALDMAproc fw64_n64_audio_mgr_dma_new(void* state);

void* fw64_n64_audio_mgr_alloc(u32 size) {
    void* ptr = alHeapAlloc(&audio_heap, 1, (s32)size);

    if (!ptr) {
        alloc_failures += 1;
    }

    return ptr;
}

ALHeap* fw64_n64_audio_mgr_get_heap(void) {
    return &audio_heap;
}

uint32_t fw64_n64_audio_mgr_get_heap_used(void) {
    return (uint32_t)(audio_heap.cur - audio_heap.base);
}

uint32_t fw64_n64_audio_mgr_get_heap_size(void) {
    return FW64_N64_AUDIO_HEAP_SIZE;
}

void fw64_n64_audio_mgr_init(void) {
    // number of samples per video frame, rounded up
    s32 frame_rate = nuScGetFrameRate();
    frame_sample_size = (FW64_N64_AUDIO_OUTPUT_RATE + frame_rate) / frame_rate;

    s32 sample_size = frame_sample_size + frame_sample_size / 4;
    sample_size = ((sample_size + FW64_N64_AUDIO_MGR_FRAME_SAMPLES - 1) / FW64_N64_AUDIO_MGR_FRAME_SAMPLES) * FW64_N64_AUDIO_MGR_FRAME_SAMPLES;
    min_frame_sample_size = sample_size;
    max_frame_sample_size = sample_size + FW64_N64_AUDIO_MGR_FRAME_SAMPLES;

    alHeapInit(&audio_heap, audio_heap_data, FW64_N64_AUDIO_HEAP_SIZE);

    cmd_list = fw64_n64_audio_mgr_alloc(FW64_N64_AUDIO_MGR_CMD_LIST_LEN * sizeof(Acmd));

    for (int i = 0; i < FW64_N64_AUDIO_MGR_AI_BUFFER_COUNT; i++) {
        ai_buffers[i] = fw64_n64_audio_mgr_alloc(max_frame_sample_size * sizeof(s32));
    }

    audio_thread_stack = fw64_n64_audio_mgr_alloc(FW64_N64_AUDIO_MGR_STACK_SIZE);

    // ALSynConfig stores the DMA callback as a data pointer, which ISO C does not allow assigning a function pointer to
    ALDMANew dma_new = fw64_n64_audio_mgr_dma_new;
    memcpy(&syn_config.dmaproc, &dma_new, sizeof(syn_config.dmaproc));
    syn_config.heap = &audio_heap;
    syn_config.outputRate = osAiSetFrequency(FW64_N64_AUDIO_OUTPUT_RATE);
    alInit(&audio_globals, &syn_config);

    audio_task.msg = 0;
    audio_task.list.t.type = M_AUDTASK;
    audio_task.list.t.ucode_boot = (u64*)rspbootTextStart;
    audio_task.list.t.ucode_boot_size = ((int)rspbootTextEnd - (int)rspbootTextStart);
    audio_task.list.t.ucode = (u64*)n_aspMainTextStart;
    audio_task.list.t.ucode_data = (u64*)n_aspMainDataStart;
    audio_task.list.t.ucode_data_size = SP_UCODE_DATA_SIZE;
    audio_task.list.t.dram_stack = NULL;
    audio_task.list.t.dram_stack_size = 0;
    audio_task.list.t.output_buff = NULL;
    audio_task.list.t.output_buff_size = 0;
    audio_task.list.t.yield_data_ptr = NULL;
    audio_task.list.t.yield_data_size = 0;

#ifdef FW64_N64_AUDIO_DEBUG
    stats.dma_buffer_count = FW64_N64_AUDIO_DMA_BUFFER_COUNT;
    stats.cmd_list_capacity = FW64_N64_AUDIO_MGR_CMD_LIST_LEN;
#endif
}

int fw64_n64_audio_mgr_start(void) {
    if (alloc_failures) {
        return 0;
    }

    osCreateThread(&audio_thread, FW64_N64_AUDIO_MGR_THREAD_ID, fw64_n64_audio_mgr_thread, NULL,
                   audio_thread_stack + FW64_N64_AUDIO_MGR_STACK_SIZE / sizeof(u64),
                   FW64_N64_AUDIO_MGR_THREAD_PRI);
    osStartThread(&audio_thread);

    return 1;
}

#ifdef FW64_N64_AUDIO_DEBUG
void fw64_n64_audio_mgr_get_stats(fw64N64AudioMgrStats* out) {
    *out = stats;
    out->heap_used = fw64_n64_audio_mgr_get_heap_used();
    out->heap_size = fw64_n64_audio_mgr_get_heap_size();
}
#endif

/*
    Sample DMA (nuaudma.c).  The synthesizer requests sample data by ROM address.  Data are DMA'd into 1 KB buffers,
    which are reused while they are requested in consecutive frames and freed otherwise.
*/

static s32 fw64_n64_audio_mgr_dma_callback(s32 addr, s32 len, void* state) {
    (void)state;

    fw64N64AudioDmaBuffer* last_dma_ptr = NULL;
    fw64N64AudioDmaBuffer* dma_ptr = dma_state.first_used;
    s32 addr_end = addr + len;

    // check whether the data are already in a buffer
    while (dma_ptr) {
        s32 buffer_end = dma_ptr->start_addr + FW64_N64_AUDIO_DMA_BUFFER_SIZE;

        // buffers are in ascending order of start_addr, so the data are not in any buffer
        if (dma_ptr->start_addr > addr) {
            break;
        }
        else if (addr_end <= buffer_end) {
            dma_ptr->frame_count = FW64_N64_AUDIO_DMA_BUFFER_USE_FRAMES;
            char* data = dma_ptr->ptr + addr - dma_ptr->start_addr;
            return (s32)osVirtualToPhysical(data);
        }

        last_dma_ptr = dma_ptr;
        dma_ptr = (fw64N64AudioDmaBuffer*)dma_ptr->node.next;
    }

    dma_ptr = dma_state.first_free;

    // no free buffer: returning a buffer in use is better than stopping, but the voice plays the wrong data
    if (dma_ptr == NULL) {
#ifdef FW64_N64_AUDIO_DEBUG
        stats.dma_buffer_misses += 1;
#endif
        return (s32)OS_K0_TO_PHYSICAL(dma_state.first_used->ptr);
    }

    dma_state.first_free = (fw64N64AudioDmaBuffer*)dma_ptr->node.next;
    alUnlink((ALLink*)dma_ptr);

    // insert the buffer in the used list, keeping it in ascending order of start_addr
    if (last_dma_ptr) {
        alLink((ALLink*)dma_ptr, (ALLink*)last_dma_ptr);
    }
    else if (dma_state.first_used) {
        last_dma_ptr = dma_state.first_used;
        dma_state.first_used = dma_ptr;
        dma_ptr->node.next = (ALLink*)last_dma_ptr;
        dma_ptr->node.prev = 0;
        last_dma_ptr->node.prev = (ALLink*)dma_ptr;
    }
    else {
        dma_state.first_used = dma_ptr;
        dma_ptr->node.next = 0;
        dma_ptr->node.prev = 0;
    }

    char* buffer = dma_ptr->ptr;
    // PI DMA addresses must be 2 byte aligned
    s32 delta = addr & 0x1;
    addr -= delta;
    dma_ptr->start_addr = addr;
    dma_ptr->frame_count = FW64_N64_AUDIO_DMA_BUFFER_USE_FRAMES;

    osPiStartDma(&dma_io_mesg_buf[dma_next++], OS_MESG_PRI_NORMAL, OS_READ,
                 (u32)addr, buffer, FW64_N64_AUDIO_DMA_BUFFER_SIZE, &dma_mesg_queue);

    return (s32)osVirtualToPhysical(buffer) + delta;
}

static ALDMAproc fw64_n64_audio_mgr_dma_new(void* state) {
    if (!dma_state.initialized) {
        dma_mesg_buf = fw64_n64_audio_mgr_alloc(FW64_N64_AUDIO_DMA_BUFFER_COUNT * sizeof(OSMesg));
        dma_io_mesg_buf = fw64_n64_audio_mgr_alloc(FW64_N64_AUDIO_DMA_BUFFER_COUNT * sizeof(OSIoMesg));
        osCreateMesgQueue(&dma_mesg_queue, dma_mesg_buf, FW64_N64_AUDIO_DMA_BUFFER_COUNT);

        dma_buffers = fw64_n64_audio_mgr_alloc(FW64_N64_AUDIO_DMA_BUFFER_COUNT * sizeof(fw64N64AudioDmaBuffer));

        if (dma_buffers) {
            dma_state.first_free = dma_buffers;
            dma_state.first_used = NULL;
            dma_buffers[0].node.prev = NULL;
            dma_buffers[0].node.next = NULL;

            int i;
            for (i = 0; i < FW64_N64_AUDIO_DMA_BUFFER_COUNT - 1; i++) {
                alLink((ALLink*)&dma_buffers[i + 1], (ALLink*)&dma_buffers[i]);
                dma_buffers[i].ptr = fw64_n64_audio_mgr_alloc(FW64_N64_AUDIO_DMA_BUFFER_SIZE);
            }
            dma_buffers[i].ptr = fw64_n64_audio_mgr_alloc(FW64_N64_AUDIO_DMA_BUFFER_SIZE);
        }

        dma_state.initialized = 1;
    }

    dma_next = 0;
    *(fw64N64AudioDmaState**)state = &dma_state;

    return fw64_n64_audio_mgr_dma_callback;
}

/** Frees DMA buffers which were not used in the last frames.  Called once each audio frame has been processed. */
static void fw64_n64_audio_mgr_clean_dma_buffers(void) {
    dma_next = 0;

#ifdef FW64_N64_AUDIO_DEBUG
    uint32_t used_count = 0;
#endif

    fw64N64AudioDmaBuffer* dma_ptr = dma_state.first_used;

    while (dma_ptr) {
        fw64N64AudioDmaBuffer* next_ptr = (fw64N64AudioDmaBuffer*)dma_ptr->node.next;

        if (!dma_ptr->frame_count--) {
            if (dma_state.first_used == dma_ptr) {
                dma_state.first_used = (fw64N64AudioDmaBuffer*)dma_ptr->node.next;
            }

            alUnlink((ALLink*)dma_ptr);

            if (dma_state.first_free) {
                alLink((ALLink*)dma_ptr, (ALLink*)dma_state.first_free);
            }
            else {
                dma_state.first_free = dma_ptr;
                dma_ptr->node.next = 0;
                dma_ptr->node.prev = 0;
            }
        }
#ifdef FW64_N64_AUDIO_DEBUG
        else {
            used_count += 1;
        }
#endif

        dma_ptr = next_ptr;
    }

#ifdef FW64_N64_AUDIO_DEBUG
    if (used_count > stats.dma_buffers_max_used) {
        stats.dma_buffers_max_used = used_count;
    }
#endif

    fw64_n64_audio_mgr_frame++;
}

/*
    Audio thread (nuaumgr.c).  On each retrace it queues the previous audio frame to the AI, runs the audio task for
    the frame built last time, then builds the next frame.  The number of samples is adjusted so that the AI always
    holds about 1.25 frames of samples.
*/
static void fw64_n64_audio_mgr_thread(void* arg) {
    (void)arg;

    OSMesgQueue task_done_queue;
    OSMesg task_done_buf;
    NUScMsg* message;
    s32 sample_size[FW64_N64_AUDIO_MGR_AI_BUFFER_COUNT];
    s32 samples = 0;
    Acmd* cmd_list_end = cmd_list;
    s32 cmd_list_len = 0;
    u32 buffer_count = 0;
    u32 write_index = 0;
    u32 read_index = 0;
    s32 target_samples = frame_sample_size * 2 + frame_sample_size / 2;

    osCreateMesgQueue(&audio_mesg_queue, audio_mesg_buf, FW64_N64_AUDIO_MGR_MESG_MAX);
    osCreateMesgQueue(&task_done_queue, &task_done_buf, 1);
    nuScAddClient(&audio_client, &audio_mesg_queue, NU_SC_RETRACE_MSG | NU_SC_PRENMI_MSG);

    for (;;) {
        (void)osRecvMesg(&audio_mesg_queue, (OSMesg*)&message, OS_MESG_BLOCK);

        // audio and graphics tasks must be stopped before reset, and so must ROM DMAs
        if (*message == NU_SC_PRENMI_MSG) {
            audio_prenmi = 1;
            continue;
        }

        if (*message != NU_SC_RETRACE_MSG || audio_prenmi) {
            continue;
        }

        if (osAiGetStatus() & AI_STATUS_FIFO_FULL) {
            continue;
        }

        s32 samples_left = osAiGetLength() >> 2;

        // queue the frame made by the last task
        if (buffer_count) {
            osAiSetNextBuffer(ai_buffers[read_index], sample_size[read_index] << 2);
            samples = sample_size[read_index];
            read_index = (read_index + 1) % FW64_N64_AUDIO_MGR_AI_BUFFER_COUNT;
            buffer_count--;
        }

        // run the task for the frame built last time
        if (cmd_list_len) {
            audio_task.list.t.data_ptr = (u64*)cmd_list;
            audio_task.list.t.data_size = (cmd_list_end - cmd_list) * sizeof(Acmd);
            audio_task.msgQ = &task_done_queue;
            osSendMesg(&nusched.audioRequestMQ, (OSMesg)&audio_task, OS_MESG_BLOCK);
            osRecvMesg(&task_done_queue, NULL, OS_MESG_BLOCK);

            fw64_n64_audio_mgr_clean_dma_buffers();
            cmd_list_len = 0;
            write_index = (write_index + 1) % FW64_N64_AUDIO_MGR_AI_BUFFER_COUNT;
            buffer_count++;
        }

        // the number of samples to build so that the AI holds about 1.25 frames
        samples = target_samples - (samples + samples_left);

        if (samples > max_frame_sample_size) {
            samples = max_frame_sample_size;
        }
        else if (samples < min_frame_sample_size) {
            samples = min_frame_sample_size;
        }
        else {
            samples = ((samples + FW64_N64_AUDIO_MGR_FRAME_SAMPLES - 1) / FW64_N64_AUDIO_MGR_FRAME_SAMPLES) * FW64_N64_AUDIO_MGR_FRAME_SAMPLES;
        }

        cmd_list_end = alAudioFrame(cmd_list, &cmd_list_len, (s16*)osVirtualToPhysical(ai_buffers[write_index]), samples);
        sample_size[write_index] = samples;
        samples = 0;

#ifdef FW64_N64_AUDIO_DEBUG
        if ((uint32_t)cmd_list_len > stats.cmd_list_max_len) {
            stats.cmd_list_max_len = (uint32_t)cmd_list_len;
        }
#endif
    }
}
