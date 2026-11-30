#pragma once

#include "framework64/desktop/gouraud_shader.hpp"
#include "framework64/desktop/line_shader.hpp"
#include "framework64/desktop/sprite_shader.hpp"
#include "framework64/desktop/unlit_shader.hpp"
#include "framework64/desktop/video_shader.hpp"

#include <memory>
#include <string>
#include <unordered_map>

namespace framework64 {

class ShaderCache {
public:
    ShaderCache(std::string shader_dir_path): shader_dir(shader_dir_path) {}

public:
    ShaderProgram* getShaderProgram(fw64ShadingMode shading_mode);

    /** Returns the shader program used for drawing video frames.  The program is created on first use. */
    VideoShaderProgram* getVideoShaderProgram();

    inline std::string shaderDir() const { return shader_dir; }

private:
    GouraudShader gouraud_shader;
    LineShader line_shader;
    SpriteShader sprite_shader;
    UnlitShader unlit_shader;
    VideoShader video_shader;

    std::unordered_multimap<Shader*, std::unique_ptr<ShaderProgram>> shader_programs;
    std::unique_ptr<ShaderProgram> video_shader_program;

    std::string shader_dir;
};

}
