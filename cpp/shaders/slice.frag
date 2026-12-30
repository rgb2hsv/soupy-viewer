#version 460
#extension GL_GOOGLE_include_directive : require
#include "volume.glsl"
// A slice across an axis, flat, as springls' viewer shows its octree: each block in its depth's color with an outline, lighter inside the
// surface, and the surface in white.
layout(push_constant) uniform Push { ivec4 axes; vec4 size; } P; // across, right and up; the picture's size, and an outline's width in it
layout(location = 0) out vec4 outColor;
vec3 placeOf(vec2 pixel) {
  vec3 p;
  p[P.axes.x] = G.at[P.axes.x];
  p[P.axes.y] = mix(G.low[P.axes.y], G.high[P.axes.y], pixel.x / P.size.x);
  p[P.axes.z] = mix(G.high[P.axes.z], G.low[P.axes.z], pixel.y / P.size.y);
  return voxelsOf(p);
}
void main() {
  vec3 q = placeOf(gl_FragCoord.xy);
  Region r = locate(q, vec3(1.0));
  float v, w, shade = 1.0;
  bool there = valueAt(q, v), surface = false;
  for (int k = 0; k < 2; k++) {
    vec2 on = gl_FragCoord.xy;
    on[k] += P.size.z;
    if (on[k] >= P.size[k]) continue;
    vec3 next = placeOf(on);
    Region s = locate(next, vec3(1.0));
    if (s.low != r.low || s.size != r.size) shade = 0.55;
    // A plain grid's blocks without voxels are on a side too, but not a TSDF's, where nothing was seen.
    bool other = valueAt(next, w);
    if ((there && other) || !uOnlyActive) surface = surface || (sideOf(v) < 0.0) != (sideOf(w) < 0.0);
  }
  vec3 color = G.depthColors[min(r.depth, 6)].rgb * shade * ((there || !uOnlyActive) && sideOf(v) < 0.0 ? 1.25 : 1.0);
  outColor = vec4(surface ? vec3(1.0) : min(color, vec3(1.0)), 1.0);
}
