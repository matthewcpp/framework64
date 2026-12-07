#include "framework64/skinned_mesh.h"

#include "framework64/mesh.h"

typedef struct {
    uint32_t joint_count;
    uint32_t joint_hierarchy_size;
    uint32_t animation_data;
} fw64SkinnedMeshInfo;

static fw64AnimationSkin* fw64_animation_skin_load_from_datasource(fw64DataSource* data_source, fw64SkinnedMeshInfo info, fw64Allocator* allocator);

fw64SkinnedMesh* fw64_skinned_mesh_load_from_datasource(fw64DataSource* data_source, fw64AssetDatabase* assets, fw64Allocator* allocator) {
    fw64Mesh* mesh = fw64_mesh_load_from_datasource(assets, data_source, allocator);

    if (!mesh) {
        return NULL;
    }

    fw64SkinnedMeshInfo info;
    fw64_data_source_read(data_source, &info, sizeof(fw64SkinnedMeshInfo), 1);


    fw64AnimationSkin* skin = fw64_animation_skin_load_from_datasource(data_source, info, allocator);
    fw64AnimationData* animation_data = fw64_animation_data_load_from_datasource(data_source, allocator);

    fw64SkinnedMesh* skinned_mesh = fw64_allocator_malloc(allocator, sizeof(fw64SkinnedMesh));
    skinned_mesh->mesh = mesh;
    skinned_mesh->skin = skin;
    skinned_mesh->animation_data = animation_data;

    return skinned_mesh;
}

static fw64AnimationSkin* fw64_animation_skin_load_from_datasource(fw64DataSource* data_source, fw64SkinnedMeshInfo info, fw64Allocator* allocator) {
    fw64AnimationSkin* skin = fw64_allocator_malloc(allocator, sizeof(fw64AnimationSkin));

    skin->joint_count = info.joint_count;
    char* data_ptr = fw64_allocator_malloc(allocator, info.joint_hierarchy_size);
    fw64_data_source_read(data_source, data_ptr, info.joint_hierarchy_size, 1);
    skin->joints = (fw64AnimationJoint *)data_ptr;
    skin->hierarchy = (uint16_t*)(data_ptr + info.joint_count * sizeof(fw64AnimationJoint));

    size_t inv_bind_matrices_size = info.joint_count * 16 * sizeof(float);
    skin->inverse_bind_matrices = fw64_allocator_malloc(allocator, inv_bind_matrices_size);
    fw64_data_source_read(data_source, skin->inverse_bind_matrices, info.joint_count, 16 * sizeof(float));

    return skin;
}

void fw64_skinned_mesh_delete(fw64SkinnedMesh* skinned_mesh, fw64AssetDatabase* assets, fw64Allocator* allocator) {
    fw64_mesh_delete(skinned_mesh->mesh, assets, allocator);

    if (skinned_mesh->animation_data) {
        fw64_animation_data_delete(skinned_mesh->animation_data, allocator);
    }

    fw64_allocator_free(allocator, skinned_mesh->skin->joints); // note: joint hierarchy consists of single allocation
    fw64_allocator_free(allocator, skinned_mesh->skin->inverse_bind_matrices);

    fw64_allocator_free(allocator, skinned_mesh);
}
