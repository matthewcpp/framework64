#include "animation_dataset.h"

typedef struct {
    /* Number of AnimationData's in this set */
    uint32_t toc_count;

    /** The total size needed for this buffer, this includes the TOC */
    uint32_t allocator_size;
} fw64AnimationDatasetInfo;

static void fw64_animation_dataset_load_animation_data_from_datasource(fw64AnimationDataSet* dataset, fw64DataSource* datasource, uint32_t index);

fw64AnimationData* fw64_animation_dataset_init(fw64AnimationDataSet* dataset, fw64AssetDatabase* asset_database, fw64AssetId asset_id, uint32_t inital_index, fw64Allocator* allocator) {
    dataset->allocator = allocator;
    dataset->asset_database = asset_database;
    dataset->asset_id = asset_id;
    dataset->animation_data = NULL;
    
    fw64DataSource* datasource = fw64_assets_open_datasource(asset_database, asset_id);
    if (!datasource) {
        return NULL;
    }

    fw64AnimationDatasetInfo info;
    fw64_data_source_read(datasource, &info, sizeof(fw64AnimationDatasetInfo), 1);

    char* buffer = fw64_allocator_malloc(allocator, info.allocator_size);
    fw64Allocator* bump_allocator_interface = fw64_bump_allocator_init_from_buffer(&dataset->bump_allocator, buffer, info.allocator_size);

    dataset->toc_count = info.toc_count;
    dataset->toc = fw64_allocator_malloc(bump_allocator_interface, sizeof(uint32_t) * dataset->toc_count );
    fw64_data_source_read(datasource, dataset->toc, sizeof(uint32_t), dataset->toc_count);

    if (inital_index >= dataset->toc_count) {
        return NULL;
    }

     fw64_animation_dataset_load_animation_data_from_datasource(dataset, datasource, inital_index);

    fw64_assets_close_datasource(asset_database, datasource);

    return dataset->animation_data;
}

void fw64_animation_dataset_uninit(fw64AnimationDataSet* dataset) {
    // We always initialize the bump allocator from the raw allocator that was passed into our init method
    // It is safe to delete it directly as fw64_bump_allocator_uninit here would effectively be a no-op
    fw64_allocator_free(dataset->allocator, fw64_bump_allocator_get_buffer(&dataset->bump_allocator));
}

static void fw64_animation_dataset_load_animation_data_from_datasource(fw64AnimationDataSet* dataset, fw64DataSource* datasource, uint32_t index) {
    fw64_bump_allocator_reset(&dataset->bump_allocator);
    fw64_data_source_seek(datasource, dataset->toc[index]);
    dataset->animation_data = fw64_animation_data_load_from_datasource(datasource, &dataset->bump_allocator.interface);
}

fw64AnimationData* fw64_animation_dataset_load_animation_data(fw64AnimationDataSet* dataset, uint32_t index) {
    if (index >= dataset->toc_count) {
        return NULL;
    }

    fw64DataSource* datasource = fw64_assets_open_datasource(dataset->asset_database, dataset->asset_id);
    fw64_animation_dataset_load_animation_data_from_datasource(dataset, datasource, index);
    fw64_assets_close_datasource(dataset->asset_database, datasource);

    return dataset->animation_data;
}