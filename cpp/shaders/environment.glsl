// How bright colors become ones to show, and an environment map's light: the background's too (resolve.frag).
layout(std430, set = 0, binding = 1) readonly buffer Pose { vec4 poses[]; }; // 3 to a matrix, its rows, for each node and then each joint; the targets' weights; 4 a light; the environment's
vec4 pose(int texel) { return poses[texel]; }
// The file's environment map, if it has one: 12 texels of the pose from uEnvironmentAt on, as environmentTexels has them.
layout(set = 0, binding = 9) uniform samplerCube uEnvironment;
vec3 environmentToward(vec3 way, float rough) {
  vec4 a = pose(uEnvironmentAt), b = pose(uEnvironmentAt + 1), c = pose(uEnvironmentAt + 2);
  return b.w * textureLod(uEnvironment, vec3(dot(a.xyz, way), dot(b.xyz, way), dot(c.xyz, way)), rough * a.w).rgb;
}
vec3 environmentDiffuse(vec3 n) {
  vec3 d = vec3(dot(pose(uEnvironmentAt).xyz, n), dot(pose(uEnvironmentAt + 1).xyz, n), dot(pose(uEnvironmentAt + 2).xyz, n));
  float of[9] = float[](1.0, d.y, d.z, d.x, d.x * d.y, d.y * d.z, 3.0 * d.z * d.z - 1.0, d.x * d.z, d.x * d.x - d.y * d.y);
  vec3 sum = vec3(0.0);
  for (int k = 0; k < 9; k++) sum += of[k] * pose(uEnvironmentAt + 3 + k).rgb;
  return max(sum, 0.0);
}
// Khronos's PBR Neutral, which keeps colors as they are but for the brightest.
vec3 toneMap(vec3 color) {
  float x = min(color.r, min(color.g, color.b));
  color -= x < 0.08 ? x - 6.25 * x * x : 0.04;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < 0.76) return color;
  float top = 1.0 - 0.0576 / (peak + 0.24 - 0.76);
  return mix(vec3(top), color * (top / peak), 1.0 / (0.15 * (peak - top) + 1.0));
}
vec3 encode(vec3 c) { return mix(12.92 * c, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
