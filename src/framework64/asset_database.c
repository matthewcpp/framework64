#include "asset_database.h"

#include "animation_dataset.h"

fw64AnimationDataSet* fw64_assets_load_animation_dataset(fw64AssetDatabase* asset_database, fw64AssetId asset_id, uint32_t initial_index, fw64Allocator* allocator) {
    fw64AnimationDataSet* dataset = fw64_allocator_malloc(allocator, sizeof(fw64AnimationDataSet));
    fw64_animation_dataset_init(dataset, asset_database, asset_id, initial_index, allocator);

    return dataset;
}