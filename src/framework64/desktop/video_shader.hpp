#pragma once

#include "framework64/desktop/shader.hpp"

namespace framework64 {

struct VideoShaderProgram : public ShaderProgram {
    GLint y_texture_location = -1;
    GLint cb_texture_location = -1;
    GLint cr_texture_location = -1;
};

/** Converts the YCbCr planes of a decoded video frame to RGB.
 * This shader is not part of the material system; the renderer binds the plane textures directly. */
class VideoShader : public Shader {
public:
    virtual void setUniforms(ShaderProgram* program, fw64Material const & material) override;
    virtual ShaderProgram* create(uint32_t primitive_attributes, uint32_t material_features, std::string const & shader_dir) override;
};

}
