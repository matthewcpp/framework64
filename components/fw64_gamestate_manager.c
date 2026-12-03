#include "fw64_gamestate_manager.h"

#include <string.h>

void fw64_gamestate_manager_init(fw64GameStateManager* manager, fw64Engine* engine, void* game_data) {
    memset(manager, 0, sizeof(fw64GameStateManager));
    manager->engine = engine;
    manager->game_data = game_data;
}

void fw64_gamestate_manager_uninit(fw64GameStateManager* manager) {
    if (manager->current_state) {
        manager->current_state_funcs.delete_func(manager->current_state);
    }
}

void fw64_gamestate_manager_set_next_state(fw64GameStateManager* manager, const fw64GameStateFuncs* game_state_funcs) {
    manager->next_state_funcs = *game_state_funcs;
}

static void fw64_gamestate_manager_transition_to_next_state(fw64GameStateManager* manager) {
    if (!manager->next_state_funcs.create_func) {
        return;
    }

    if (manager->current_state) {
        manager->current_state_funcs.delete_func(manager->current_state);
    }

    manager->current_state_funcs = manager->next_state_funcs;
    manager->next_state_funcs.create_func = NULL;

    manager->current_state = manager->current_state_funcs.create_func(manager->engine, manager->game_data);
}

void fw64_gamestate_manager_update(fw64GameStateManager* manager) {
    fw64_gamestate_manager_transition_to_next_state(manager);

    manager->current_state_funcs.update_func(manager->current_state);
}

void fw64_gamestate_manager_fixed_update(fw64GameStateManager* manager) {
    fw64_gamestate_manager_transition_to_next_state(manager);

    manager->current_state_funcs.fixed_update_func(manager->current_state);
}

void fw64_gamestate_manager_draw(fw64GameStateManager* manager) {
    manager->current_state_funcs.draw_func(manager->current_state);
}