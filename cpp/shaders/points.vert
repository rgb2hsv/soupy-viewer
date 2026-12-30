#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Point clouds.
layout(location = 0) in vec3 aPosition;            // a point's, one each instance
layout(location = 1) in vec4 aColor;
layout(location = 2) in vec4 aNormal;              // 0 where the file has none
layout(location = 0) out vec2 vUv;
layout(location = 1) out vec3 vColor;
layout(location = 2) out vec3 vNormal;
layout(location = 3) out vec3 vCenter;
layout(location = 4) out float vRadius;

void main() {
  vec3 t = uR * aPosition + uT;
  // A square facing the camera, at least 1.5 pixels across.
  float radius = max(uPointRadius, 0.75 * t.z / uLens.x);
  vec2 corner = vec2(float(gl_VertexIndex & 1), float(gl_VertexIndex >> 1)) * 2.0 - 1.0;
  vUv = corner;
  vColor = aColor.rgb;
  vNormal = aNormal.xyz;
  vCenter = t;
  vRadius = radius;
  vec3 c = vec3(t.xy + corner * radius, t.z);
  vec2 pixel = uLens.xy * c.xy + uLens.zw * c.z;
  gl_Position = vec4(pixel.x / uSize.x * 2.0 - c.z, c.z - pixel.y / uSize.y * 2.0, c.z - uNear, c.z);
}
