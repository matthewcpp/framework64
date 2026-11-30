#include "framework64/desktop/video_shader.hpp"

#include <memory>

namespace framework64 {

ShaderProgram* VideoShader::create(uint32_t, uint32_t, std::string const & shader_dir) {
    std::string const vertex_path = shader_dir + "video.vert.glsl";
    std::string const frag_path = shader_dir + "video.frag.glsl";

    GLuint handle = Shader::createFromPaths(vertex_path, frag_path, {});

    if (!handle) {
        return nullptr;
    }

    auto program = std::make_unique<VideoShaderProgram>();
    program->shader = this;
    program->handle = handle;

    program->mesh_transform_uniform_block_index = glGetUniformBlockIndex(program->handle, "fw64MeshTransformData");
    program->y_texture_location = glGetUniformLocation(program->handle, "video_y_sampler");
    program->cb_texture_location = glGetUniformLocation(program->handle, "video_cb_sampler");
    program->cr_texture_location = glGetUniformLocation(program->handle, "video_cr_sampler");

    if (program->mesh_transform_uniform_block_index == GL_INVALID_INDEX ||
        program->y_texture_location == -1 || program->cb_texture_location == -1 || program->cr_texture_location == -1) {
        return nullptr;
    }

    return program.release();
}

void VideoShader::setUniforms(ShaderProgram*, fw64Material const &) {}

}
