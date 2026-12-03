#pragma once

#include <framework64/engine.h>

typedef void* (*fw64GameStateCreateFunc)(fw64Engine* engine, void* game_data);
typedef void (*fw64GameStateFunc)(void* state);

typedef struct {
    fw64GameStateCreateFunc create_func;
    fw64GameStateFunc delete_func;
    fw64GameStateFunc update_func;
    fw64GameStateFunc fixed_update_func;
    fw64GameStateFunc draw_func;
} fw64GameStateFuncs;

typedef struct {
    fw64Engine* engine;
    void* game_data;
    void* current_state;
    fw64GameStateFuncs current_state_funcs;
    fw64GameStateFuncs next_state_funcs;
} fw64GameStateManager;

void fw64_gamestate_manager_init(fw64GameStateManager* manager, fw64Engine* engine, void* game_data);
void fw64_gamestate_manager_uninit(fw64GameStateManager* manager);
void fw64_gamestate_manager_set_next_state(fw64GameStateManager* manager, const fw64GameStateFuncs* game_state_funcs);

void fw64_gamestate_manager_update(fw64GameStateManager* manager);
void fw64_gamestate_manager_fixed_update(fw64GameStateManager* manager);
void fw64_gamestate_manager_draw(fw64GameStateManager* manager);

#define FW64_DECLARE_GAME_STATE(GameStateType) \
void* _call_gamestate_create##GameStateType(fw64Engine* engine, void* game_data); \
void _call_gamestate_delete##GameStateType(void* state); \
void _call_gamestate_update##GameStateType(void* state); \
void _call_gamestate_fixed_update##GameStateType(void* state); \
void _call_gamestate_fixed_draw##GameStateType(void* state); \
void fw64_gamestate_manager_transition_to_state_##GameStateType(fw64GameStateManager* manager); \

#define FW64_DEFINE_GAME_STATE(GameStateType, GameDataType, function_prefix) \
void* _call_gamestate_create##GameStateType(fw64Engine* engine, void* game_data) { \
    return (void*) function_prefix##_create(engine, (GameDataType*)game_data); \
} \
void _call_gamestate_delete##GameStateType(void* state) { \
    function_prefix##_delete((GameStateType*)state); \
} \
void _call_gamestate_update##GameStateType(void* state) { \
    function_prefix##_update((GameStateType*)state); \
} \
void _call_gamestate_fixed_update##GameStateType(void* state) { \
    function_prefix##_fixed_update((GameStateType*)state); \
} \
void _call_gamestate_draw##GameStateType(void* state) { \
    function_prefix##_draw((GameStateType*)state); \
} \
void fw64_gamestate_manager_transition_to_state_##GameStateType(fw64GameStateManager* manager) { \
    fw64GameStateFuncs funcs; \
    funcs.create_func =  _call_gamestate_create##GameStateType; \
    funcs.delete_func = _call_gamestate_delete##GameStateType; \
    funcs.update_func = _call_gamestate_update##GameStateType; \
    funcs.fixed_update_func = _call_gamestate_fixed_update##GameStateType; \
    funcs.draw_func = _call_gamestate_draw##GameStateType; \
    fw64_gamestate_manager_set_next_state(manager, &funcs);\
}\

#define fw64_gamestate_manager_transition_to_state(manager, GameStateType) \
    fw64_gamestate_manager_transition_to_state_##GameStateType((manager))
