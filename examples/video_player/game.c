#include "game.h"
#include "assets/assets.h"

#include "framework64/log.h"
#include "framework64/util/renderpass_util.h"

#include "framework64/controller_mapping/n64.h"

#include <stdio.h>

#define BUMP_ALLOCATOR_SIZE (64 * 1024)

static void on_playback_complete(fw64VideoPlayer* video_player, void* arg);

void game_init(Game* game, fw64Engine* engine) {
    game->engine = engine;
    game->playback_complete_count = 0;
    game->loop = 0;
    fw64_bump_allocator_init(&game->bump_allocator, BUMP_ALLOCATOR_SIZE);
    fw64Allocator* allocator = &game->bump_allocator.interface;

    fw64Display* display = fw64_displays_get_primary(engine->displays);
    game->renderpass = fw64_renderpass_create(display, allocator);
    fw64_renderpass_util_ortho2d(game->renderpass);

    game->spritebatch = fw64_spritebatch_create(1, allocator);
    game->font = fw64_assets_load_font(engine->assets, FW64_ASSET_font_Consolas12, allocator);

    fw64VideoPlayer* video_player = engine->video_player;
    if (!fw64_video_player_load(video_player, engine->assets, FW64_ASSET_video_video_test)) {
        return;
    }

    // center the video on the screen
    IVec2 display_size = fw64_display_get_size(display);
    int video_width, video_height;
    fw64_video_player_get_size(video_player, &video_width, &video_height);
    fw64_video_player_set_pos(video_player, (display_size.x - video_width) / 2, (display_size.y - video_height) / 2);

    fw64_video_player_set_playback_complete_callback(video_player, on_playback_complete, game);
    fw64_video_player_play(video_player);
}

void game_update(Game* game){
    fw64VideoPlayer* video_player = game->engine->video_player;
    fw64Input* input = game->engine->input;

    if (fw64_input_controller_button_pressed(input, 0, FW64_N64_CONTROLLER_BUTTON_A)) {
        if (fw64_video_player_get_status(video_player) == FW64_VIDEO_PLAYER_PLAYING) {
            fw64_video_player_pause(video_player);
        } else {
            fw64_video_player_play(video_player);
        }
    }

    if (fw64_input_controller_button_pressed(input, 0, FW64_N64_CONTROLLER_BUTTON_B)) {
        fw64_video_player_stop(video_player);
    }

    if (fw64_input_controller_button_pressed(input, 0, FW64_N64_CONTROLLER_BUTTON_START)) {
        game->loop = !game->loop;
        fw64_video_player_set_loop(video_player, game->loop);
    }
}

void game_fixed_update(Game* game){
    (void)game;
}

static const char* status_string(fw64VideoPlayerStatus status) {
    switch (status) {
        case FW64_VIDEO_PLAYER_STOPPED: return "Stopped";
        case FW64_VIDEO_PLAYER_PLAYING: return "Playing";
        case FW64_VIDEO_PLAYER_PAUSED: return "Paused";
    }

    return "";
}

void game_draw(Game* game) {
    fw64VideoPlayer* video_player = game->engine->video_player;
    char text[64];

    fw64_spritebatch_begin(game->spritebatch);

    if (fw64_video_player_is_loaded(video_player)) {
        snprintf(text, sizeof(text), "%s %.1f / %.1f", 
            status_string(fw64_video_player_get_status(video_player)),
            fw64_video_player_get_playback_time(video_player),
            fw64_video_player_get_length(video_player));
        fw64_spritebatch_draw_string(game->spritebatch, game->font, text, 4, 4);

        snprintf(text, sizeof(text), "Loop: %s Completed: %d", game->loop ? "On" : "Off", game->playback_complete_count);
        fw64_spritebatch_draw_string(game->spritebatch, game->font, text, 4, 18);
    } else {
        fw64_spritebatch_draw_string(game->spritebatch, game->font, "Failed to load video", 4, 4);
    }

    fw64_spritebatch_end(game->spritebatch);

    fw64_renderpass_begin(game->renderpass);
    fw64_renderpass_draw_video(game->renderpass, video_player);
    fw64_renderpass_draw_sprite_batch(game->renderpass, game->spritebatch);
    fw64_renderpass_end(game->renderpass);
    fw64_renderer_submit_renderpass(game->engine->renderer, game->renderpass);
}

static void on_playback_complete(fw64VideoPlayer* video_player, void* arg) {
    Game* game = (Game*)arg;
    game->playback_complete_count += 1;
    fw64_log_message("Video playback complete");

    (void)video_player;
}
