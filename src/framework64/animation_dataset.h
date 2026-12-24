#pragma once

#include <framework64/asset_database.h>
#include <framework64/util/bump_allocator.h>

/** Manages a set of AnimationData objects that can be individually loaded. */
struct fw64AnimationDataSet {
    fw64Allocator* allocator;
    fw64AnimationData* animation_data;
    fw64AssetDatabase* asset_database;
    fw64BumpAllocator bump_allocator;
    fw64AssetId asset_id;
    /** Table of contents holds the actual offset into the file where the animation data lives (including any data taken up by the toc itself) */
    uint32_t* toc;
    uint32_t toc_count;
};

#ifdef __cplusplus
extern "C" {
#endif

fw64AnimationData* fw64_animation_dataset_init(fw64AnimationDataSet* dataset, fw64AssetDatabase* asset_database, fw64AssetId asset_id, uint32_t inital_index, fw64Allocator* allocator);
void fw64_animation_dataset_uninit(fw64AnimationDataSet* dataset);

/** Loads the animation data with the given index into the buffer.
 * Any existing animation data is discarded
 * If index is invalid this function will return NULL and existing data will not be touched
 */
fw64AnimationData* fw64_animation_dataset_load_animation_data(fw64AnimationDataSet* dataset, uint32_t index);

#ifdef __cplusplus
}
#endif