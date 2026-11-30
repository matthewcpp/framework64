#include "framework64/desktop/engine.hpp"

#include "framework64/desktop/asset_database.hpp"
#include "framework64/desktop/audio.hpp"
#include "framework64/desktop/filesystem.hpp"
#include "framework64/desktop/input.hpp"
#include "framework64/desktop/modules.hpp"
#include "framework64/desktop/renderer.hpp"
#include "framework64/desktop/video_player.hpp"

#include <SDL2/SDL_image.h>
#include <SDL2/SDL_mixer.h>

#include <iostream>

namespace framework64 {
bool Engine::init(Settings const & app_settings) {
    settings = app_settings;
    application_name = settings.application_name;

    if (settings.save_file_type == fw64SaveFile::SaveFileType::Unknown) {
        std::cout << "`Unknown` is not a valid save file type for engine initialization." << std::endl;
        return false;
    }

    const std::string base_path = SDL_GetBasePath();
    const std::string asset_dir_path = base_path + "assets/";
    const std::string shader_dir_path = base_path + "glsl/";
    const std::string save_file_path = base_path + application_name + ".save";
    const std::string media_dir = base_path + settings.media_dir_name;

    SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMECONTROLLER | SDL_INIT_AUDIO);

    if (!display.init(settings)) {
        return false;
    }

    int result = IMG_Init(IMG_INIT_PNG);

    if ((result & IMG_INIT_PNG) != IMG_INIT_PNG) {
        std::cout << "Failed to initialize SDL_Image" << std::endl;
        return false;
    }

    // Note: allowed changes is 0 to ensure the mixer runs at the exact sample rate the asset pipeline encodes video audio with.
    result = Mix_OpenAudioDevice(44100, MIX_DEFAULT_FORMAT, 2, 1024, nullptr, 0);
    if (result) {
        std::cout << "Failed to initialize audio output" << std::endl;
        return false;
    }

    result = Mix_Init(MIX_INIT_OGG);

    if ((result & MIX_INIT_OGG) != MIX_INIT_OGG) {
        std::cout << "SDL_Mixer: Failed to initialize OGG Library" << std::endl;
        return false;
    }

    _fw64_default_allocator_init();

    n64_input_interface = std::make_unique<N64InputInterface>();
    shader_cache = std::make_unique<ShaderCache>(shader_dir_path);

    displays = new fw64Displays(&display);
    renderer = new fw64Renderer(display, *shader_cache);
    save_file = new fw64SaveFile();
    assets = new fw64AssetDatabase(asset_dir_path, *shader_cache);
    audio = new fw64Audio();
    input = new fw64Input();
    modules = new fw64Modules();

    time = new fw64Time();
    memset(time, 0, sizeof(fw64Time));
    time->fixed_time_delta = 1.0f / static_cast<float>(settings.fixed_update_rate);

    if (!assets->init()) {
        std::cout << "Failed to initialize Asset Database" << std::endl;
        return false;
    }

    if (!renderer->init(settings.screen_width, settings.screen_height)) {
        std::cout << "Failed to initialize renderer" << std::endl;
        return false;
    }

    video_player = new fw64VideoPlayer(*shader_cache, *audio);
    video_player->init();

    input->init(*n64_input_interface, *time);
    input->setController0KeyboardEmulation(settings.controller0KeyoardEmulation);
    save_file->init(save_file_path, settings.save_file_type);

    Filesystem::init(asset_dir_path, *assets);

    return true;
}

void Engine::update(float time_delta, float accumulator_progress) {
    input->update();
    modules->update();

    time->time_delta = time_delta;
    time->accumulator_progress = accumulator_progress;
    time->total_time += time_delta;

    save_file->update(time_delta);
    video_player->update();
}

}
