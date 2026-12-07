#pragma once

/** \file animation_controller.h */

#include "transform.h"
#include "animation_data.h"

#ifdef FW64_PLATFORM_N64_LIBULTRA
#include <nusys.h>
#endif

typedef enum {
    FW64_ANIMATION_STATE_STOPPED,
    FW64_ANIMATION_STATE_PLAYING,
    FW64_ANIMATION_STATE_PAUSED
} fw64AnimationState;

typedef struct {
    fw64AnimationSkin* skin;
    fw64AnimationData* animation_data;
    fw64Transform* parent_transform;
    fw64Transform* joint_transforms;
    fw64Matrix* matrices;
    fw64Animation* current_animation;
    float current_time;

    /** playback speed modifier.  set to a negative value to play the animation in reverse */
    float speed;

    /** if set to a non zero value, the animation will play continuously */
    int loop;

    /** the current state of the animation player. */
    fw64AnimationState state;
} fw64AnimationController;

typedef uint32_t fw64AnimationId;
#define FW64_INVALID_ANIMATION_ID UINT32_MAX

#ifdef __cplusplus
extern "C" {
#endif

/** initializes the animation controller
 * \param initial_animation the id of the initial animation to load from the underlying animation data. If you do not want to load an initial animation pass FW64_INVALID_ANIMATION_ID
 * */
void fw64_animation_controller_init(fw64AnimationController *controller, fw64AnimationSkin* skin, fw64AnimationData *animation_data, fw64AnimationId initial_animation, fw64Transform* parent_transform, fw64Allocator *allocator);

/** frees all resourced used by this animation controller.
 *  note: this will not free the underlying animation data.
 * */
void fw64_animation_controller_uninit(fw64AnimationController *controller, fw64Allocator *allocator);

/** sets the currently active animation from the underlying animation data. */
void fw64_animation_controller_set_animation(fw64AnimationController *controller, fw64AnimationId index);

/** sets the current animation time.  The passed in value will be clamped between 0 and the total length of the current animation. */
void fw64_animation_controller_set_time(fw64AnimationController *controller, float time);

/** ticks the current animation time by time_delta */
void fw64_animation_controller_update(fw64AnimationController *controller, float time_delta);

/** begins animation playback if the animation is stopped or paused. */
void fw64_animation_controller_play(fw64AnimationController* controller);

/** pauses animation playback.  Does not adjust animation time at all */
void fw64_animation_controller_pause(fw64AnimationController* controller);

/** stops animation playback and resets the current animation time to 0 */
void fw64_animation_controller_stop(fw64AnimationController* controller);

#define fw64_animation_controller_get_joint_transform(controller, index) ((controller)->joint_transforms + (index))
#define fw64_animation_controller_is_playing(controller) ((controller)->state == FW64_ANIMATION_STATE_PLAYING)
#define fw64_animation_controller_is_stopped(controller) ((controller)->state == FW64_ANIMATION_STATE_STOPPED)
#define fw64_animation_controller_is_paused(controller) ((controller)->state == FW64_ANIMATION_STATE_PAUSED)

#ifdef __cplusplus
}
#endif
