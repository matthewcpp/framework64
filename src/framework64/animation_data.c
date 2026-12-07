#include "framework64/animation_data.h"
#include "framework64/filesystem.h"

typedef struct {
    uint32_t animation_count;
    uint32_t track_data_size;
    uint32_t keyframe_data_size;
} fw64AnimationInfo;

fw64AnimationData* fw64_animation_data_load_from_datasource(fw64DataSource* data_source, fw64Allocator* allocator) {
    fw64AnimationData* data = fw64_allocator_malloc(allocator, sizeof(fw64AnimationData));

    fw64AnimationInfo info;
    fw64_data_source_read(data_source, &info, sizeof(fw64AnimationInfo), 1);

    data->animation_count = info.animation_count;
    data->animations = fw64_allocator_malloc(allocator, sizeof(fw64Animation) * info.animation_count);
    fw64_data_source_read(data_source, data->animations, sizeof(fw64Animation), info.animation_count);

    data->tracks = fw64_allocator_malloc(allocator, info.track_data_size);
    fw64_data_source_read(data_source, data->tracks, 1, info.track_data_size);

    data->keyframe_data = fw64_allocator_malloc(allocator, info.keyframe_data_size);
    fw64_data_source_read(data_source, data->keyframe_data, 1, info.keyframe_data_size);

    return data;
}

fw64Animation* fw64_animation_data_get_animation(fw64AnimationData* animation_data, int index) {
    return animation_data->animations + index;
}

void fw64_animation_data_delete(fw64AnimationData* data, fw64Allocator* allocator) {
    fw64_allocator_free(allocator, data->animations);
    fw64_allocator_free(allocator, data->tracks);
    fw64_allocator_free(allocator, data->keyframe_data);
    fw64_allocator_free(allocator, data);
}
