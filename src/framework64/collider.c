#include "framework64/collider.h"

#include "framework64/collision.h"
#include "framework64/matrix.h"
#include "framework64/node.h"

#include <stddef.h>

static void fw64_collider_init(fw64Collider* collider, fw64Node* node, fw64ColliderType type, Box* box) {
    collider->type = type;
    collider->source = *box;
    collider->node = node;
    collider->flags = FW64_COLLIDER_FLAG_ACTIVE;

    node->collider = collider;

    fw64_collider_update(collider);
}

void fw64_collider_init_box(fw64Collider* collider, fw64Node* node, Box* box) {
    collider->collision_mesh = NULL;
    fw64_collider_init(collider, node, FW64_COLLIDER_BOX, box);
}

void fw64_collider_init_sphere(fw64Collider* collider, fw64Node* node, const Vec3* center, float radius) {
    collider->collision_mesh = NULL;
    collider->type = FW64_COLLIDER_SPHERE;

    collider->source.min = *center;
    collider->source.max.x = radius;

    collider->node = node;
    collider->flags = FW64_COLLIDER_FLAG_ACTIVE;
    node->collider = collider;
    fw64_collider_update(collider);
}

void fw64_collider_init_collision_mesh(fw64Collider* collider, fw64Node* node, fw64CollisionMesh * collision_mesh) {
    collider->collision_mesh = collision_mesh;
    fw64_collider_init(collider, node, FW64_COLLIDER_COLLISION_MESH, &collision_mesh->box);
}

void fw64_collider_update(fw64Collider* collider) {
    switch (collider->type) {
        // TODO: Is there a better way to deal with this?
        // transform our source box and then compute a new sphere/
        case FW64_COLLIDER_SPHERE:
            vec3_add((const Vec3*)&collider->node->transform.world_matrix[12], &collider->source.min, &collider->bounding.min);
            // TODO: extract scale from world matrix or compute the scale?
            collider->bounding.max.x = collider->node->transform.scale.x * collider->source.max.x;
            break;

        case FW64_COLLIDER_BOX:
            matrix_transform_box(collider->node->transform.world_matrix, &collider->source, &collider->bounding);
            break;

        case FW64_COLLIDER_COLLISION_MESH:
            break;
    }
    
}

int fw64_collider_test_sphere(const fw64Collider* collider, const Vec3* center, float radius, Vec3* out_point) {
    switch (collider->type) {
        case FW64_COLLIDER_SPHERE:
            return fw64_collision_spheres_overlap(&collider->bounding.min, collider->bounding.max.x, center, radius);

        case FW64_COLLIDER_BOX:
            return fw64_collision_test_box_sphere(&collider->bounding, center, radius, out_point);

        case FW64_COLLIDER_COLLISION_MESH: {
            int result = fw64_collision_test_box_sphere(&collider->bounding, center, radius, out_point);
            return result && fw64_collision_mesh_test_sphere(collider->collision_mesh, &collider->node->transform, center, radius, out_point);
        }
    }

    return 0;
}

int fw64_collider_test_ray(const fw64Collider* collider, const Vec3* origin, const Vec3* direction, Vec3* out_point, float* out_dist) {
    switch(collider->type) {
        case FW64_COLLIDER_SPHERE:
            return fw64_collision_test_ray_sphere(origin, direction, &collider->bounding.min, collider->bounding.max.x, out_point, out_dist);

        case FW64_COLLIDER_BOX:
            return fw64_collision_test_ray_box(origin, direction, &collider->bounding, out_point, out_dist);

        case FW64_COLLIDER_COLLISION_MESH: {
            int result = fw64_collision_test_ray_box(origin, direction, &collider->bounding, out_point, out_dist);
            return result && fw64_collision_mesh_test_ray(collider->collision_mesh, &collider->node->transform, origin, direction, out_point, out_dist);
        }
    }

    return 0;
}

int fw64_collider_test_box(const fw64Collider* collider, const Box* box) {
    switch (collider->type) {
        case FW64_COLLIDER_SPHERE: {
            Vec3 unused;
            return fw64_collision_test_box_sphere(box, &collider->bounding.min, collider->bounding.max.x, &unused);
        }

        case FW64_COLLIDER_BOX:
            return box_intersection(&collider->bounding, box);

        case FW64_COLLIDER_COLLISION_MESH:
            return box_intersection(&collider->collision_mesh->box, box);
    }
    
}
