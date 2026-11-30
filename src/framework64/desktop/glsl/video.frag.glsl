precision highp float;

in vec2 tex_coords;

uniform sampler2D video_y_sampler;
uniform sampler2D video_cb_sampler;
uniform sampler2D video_cr_sampler;

out vec4 final_color;

// BT.601 limited range YCbCr to RGB
const mat4 ycbcr_to_rgb = mat4(
    1.16438,  1.16438,  1.16438, 0.0,
    0.00000, -0.39176,  2.01723, 0.0,
    1.59603, -0.81297,  0.00000, 0.0,
   -0.87079,  0.52959, -1.08139, 1.0
);

void main() {
    float y = texture(video_y_sampler, tex_coords).r;
    float cb = texture(video_cb_sampler, tex_coords).r;
    float cr = texture(video_cr_sampler, tex_coords).r;

    vec4 rgb = ycbcr_to_rgb * vec4(y, cb, cr, 1.0);
    final_color = vec4(clamp(rgb.rgb, 0.0, 1.0), 1.0);
}
