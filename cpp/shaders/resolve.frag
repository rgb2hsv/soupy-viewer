#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// The picture, over its background, to the canvas.
layout(set = 0, binding = 1) uniform texture2D uImage;
#ifdef FILL
layout(set = 0, binding = 2) uniform texture2D uFill;
#endif
layout(location = 0) out vec4 outColor;
void main() {
  // Alpha is how much of the pixel is covered, and above 1 where the capture's cameras show.
  vec4 c = texelFetch(uImage, ivec2(gl_FragCoord.xy), 0);
  vec3 color = c.rgb + max(1.0 - c.a, 0.0) * uBackground;
  if (uNormalize && c.a >= Covered && c.a < 1.0) color = c.rgb / c.a;
#ifdef FILL
  vec4 fill = texelFetch(uFill, ivec2(gl_FragCoord.xy), 0);
  if (c.a < Covered && fill.a > 0.0) color = fill.rgb;
#endif
  outColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
