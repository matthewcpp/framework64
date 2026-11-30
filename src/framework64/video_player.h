#pragma once

/** \file video_player.h */

#include "framework64/asset_database.h"

typedef struct fw64VideoPlayer fw64VideoPlayer;

typedef enum {
    FW64_VIDEO_PLAYER_STOPPED,
    FW64_VIDEO_PLAYER_PLAYING,
    FW64_VIDEO_PLAYER_PAUSED
} fw64VideoPlayerStatus;

/** Callback invoked when a video finishes playing.
 * This callback is invoked on the main thread after the video player has finished updating for the current frame.
 * It is safe to call \ref fw64_video_player_load or \ref fw64_video_player_unload from within this callback. */
typedef void (*fw64VideoPlayerCallback)(fw64VideoPlayer* video_player, void* arg);

#ifdef __cplusplus
extern "C" {
#endif

/** Loads a video asset.  Any previously loaded video will be unloaded.
 * After loading, the video player will be in the stopped state.
 * Returns non zero value if the video was successfully loaded. */
int fw64_video_player_load(fw64VideoPlayer* video_player, fw64AssetDatabase* assets, fw64AssetId asset_id);

/** Stops playback and frees all resources associated with the currently loaded video. */
void fw64_video_player_unload(fw64VideoPlayer* video_player);

/** Returns non zero value if a video is currently loaded. */
int fw64_video_player_is_loaded(fw64VideoPlayer* video_player);

/** Begins or resumes playback of the loaded video.
 * Note that playing a video which contains an audio track will stop any currently playing music. */
void fw64_video_player_play(fw64VideoPlayer* video_player);

/** Halts playback at the current position.  The current frame will continue to be drawn. */
void fw64_video_player_pause(fw64VideoPlayer* video_player);

/** Halts playback and resets the playback position to the beginning of the video.  Nothing will be drawn while the player is stopped. */
void fw64_video_player_stop(fw64VideoPlayer* video_player);

/** Sets the screen position of the top left corner of the video. (0,0) is the top left of the screen. */
void fw64_video_player_set_pos(fw64VideoPlayer* video_player, int x, int y);

/** Sets whether the video should loop when it reaches the end. */
void fw64_video_player_set_loop(fw64VideoPlayer* video_player, int loop);

/** Gets the dimensions, in pixels, of the loaded video. */
void fw64_video_player_get_size(fw64VideoPlayer* video_player, int* width, int* height);

/** Returns the current playback position of the video in seconds. */
float fw64_video_player_get_playback_time(fw64VideoPlayer* video_player);

/** Returns the total length of the video in seconds. */
float fw64_video_player_get_length(fw64VideoPlayer* video_player);

fw64VideoPlayerStatus fw64_video_player_get_status(fw64VideoPlayer* video_player);

/** Sets a callback which will be invoked when the video reaches its end.
 * When playback completes, the player will be stopped and its playback position reset to the beginning, equivalent to calling \ref fw64_video_player_stop.
 * Note that this callback is not invoked while the video is set to loop. */
void fw64_video_player_set_playback_complete_callback(fw64VideoPlayer* video_player, fw64VideoPlayerCallback callback, void* arg);

#ifdef __cplusplus
}
#endif
