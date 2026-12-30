#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Meshes, with TEXTURED defined, their textured parts, and with MESHLETS defined, meshlets.
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec4 aColor;            // RGB, and in A which of the triangle's edges are its polygon's (bit i: the edge facing corner i)
layout(location = 2) in vec4 aNormal;           // 0 where the file has none
layout(location = 0) out vec3 vWorld;
layout(location = 1) out vec3 vColor;
layout(location = 2) out vec3 vNormal;
layout(location = 3) out vec3 vBary;
layout(location = 4) out float vDepth;
layout(location = 5) flat out int vEdges;
#ifdef TEXTURED
layout(location = 3) in vec2 aUv;
layout(location = 6) out vec2 vUv;
#endif
#ifdef MESHLETS
layout(location = 3) in vec2 aUv;               // bits 3 to 5 of aColor's A: which edges are the meshlet's
layout(location = 6) out vec2 vUv;
layout(location = 7) flat out uint vTriangle;
#endif

void main() {
#ifdef TEXTURED
  vUv = aUv;
#endif
#ifdef MESHLETS
  vUv = aUv;
  vTriangle = uint(gl_VertexIndex / 3);
#endif
  vec3 t = uR * aPosition + uT;
  vWorld = aPosition;
  vDepth = t.z;
  vColor = aColor.rgb;
  vNormal = aNormal.xyz;
  int corner = gl_VertexIndex % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  vEdges = int(aColor.a * 255.0 + 0.5);
  // Pixels from the top left, as the splats number them; depth 1 - near / z (no far plane), w = z for perspective.
  vec2 pixel = uLens.xy * t.xy + uLens.zw * t.z;
  gl_Position = vec4(pixel.x / uSize.x * 2.0 - t.z, t.z - pixel.y / uSize.y * 2.0, t.z - uNear, t.z);
}
