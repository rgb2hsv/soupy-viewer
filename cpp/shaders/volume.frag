#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
#include "volume.glsl"
// A grid by casting a ray for each pixel, from block to block of its tree: its surface, or fog, with slices through it.
layout(location = 0) out vec4 outColor;

vec3 o, d, o_, d_; // the ray in the world, where t is the camera's depth, and in voxels
float far_;        // the depth of what's first in the pixel
float ahead_;      // dithered, how far the next step is, in steps
uint drawn_ = 0u;  // how many random numbers were taken

// Another three from 0 to under 1, different for each pixel (PCG3D, by Jarzynski and Olano).
vec3 random3() {
  uvec3 v = uvec3(gl_FragCoord.xy, drawn_++) * 1664525u + 1013904223u;
  v.x += v.y * v.z, v.y += v.z * v.x, v.z += v.x * v.y;
  v ^= v >> 16;
  v.x += v.y * v.z, v.y += v.z * v.x, v.z += v.x * v.y;
  return vec3(v >> 8) / 16777216.0;
}

float least(vec3 v) { return min(v.x, min(v.y, v.z)); }
// Where the ray leaves the block it's in at t, and what's exactly there: on the face, so that the next block is the one after it.
float leave(vec3 low, float size, vec3 inverse, float t, inout vec3 q) {
  vec3 face = mix(low, low + size, greaterThanEqual(d_, vec3(0.0))), at = (face - o_) * inverse;
  float next = max(least(at), t);
  q = clamp(o_ + d_ * next, low, low + size);
  if (at.x <= at.y && at.x <= at.z) q.x = face.x; else if (at.y <= at.z) q.y = face.y; else q.z = face.z;
  return next;
}
vec3 inverseOf(vec3 v) { return 1.0 / mix(v, vec3(1e-20), lessThan(abs(v), vec3(1e-20))); }

// Where a surface's normal points, toward the outside, by the values a cell apart around it, or in its cell alone where some of them aren't there.
vec3 normalAt(vec3 q, float scale, vec3 own) {
  vec3 g;
  bool all_ = true;
  for (int k = 0; k < 3; k++) {
    vec3 e = vec3(0.0);
    e[k] = 1.0 / scale;
    float a, b;
    all_ = valueAt(q + e, a) && valueAt(q - e, b) && all_;
    g[k] = a - b;
  }
  vec3 n = worldGradient(all_ && dot(g, g) > 0.0 ? g : own) * (uDistance ? 1.0 : -1.0);
  float l = length(n);
  return l > 0.0 ? n / l : -normalize(d);
}
vec3 shade(vec3 n, float t) {
  if (dot(n, d) > 0.0) n = -n;
  if (uMode == 2) return 0.5 + 0.5 * n;
  if (uMode == 3) return turbo(1.0 - (t - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
  return matcap(normalize(uR * n));
}

// The first place where the values cross the surface's.
bool surface(float from, float to, out float hit, out vec3 normal) {
  vec3 inverse = inverseOf(d_), q = o_ + d_ * from;
  float t = from;
  int side = 0; // which the last cell ended on, for a crossing right between two, or 0
  for (int i = 0; i < 8192 && t < to; i++) {
    Region r = locate(q, d_);
    if (!r.near) {
      // One side all through, so what's on the other begins right here. Where nothing was seen has none.
      int now = 0;
      bool on;
      float value = r.leaf != None ? leafValue(r.leaf, ivec3(0), on) : r.value;
      if (G.is.x > 0u ? r.on : !uOnlyActive) now = value < uIso ? -1 : 1;
      if (now * side < 0) {
        hit = t;
        normal = normalAt(q, r.scale, vec3(0.0));
        return true;
      }
      side = now;
    } else {
      // Its cells, one after another. In each, the values are cubic along the ray: they cross where its ends are on different sides.
      ivec3 first = ivec3(round(r.low * r.scale)), step_ = ivec3(mix(vec3(-1.0), vec3(1.0), greaterThanEqual(d_, vec3(0.0))));
      ivec3 cell = clamp(cellOf((q - r.low) * r.scale, d_), ivec3(0), ivec3(7));
      float a = t;
      for (int k = 0; k < 24 && a < to; k++) {
        vec3 low = (vec3(first + cell)) / r.scale, face = mix(low, low + 1.0 / r.scale, greaterThanEqual(d_, vec3(0.0))), at = (face - o_) * inverse;
        float b = clamp(least(at), a, to), v[8];
        bool all_ = corners(r, first + cell, v);
        float lowest = min(min(min(v[0], v[1]), min(v[2], v[3])), min(min(v[4], v[5]), min(v[6], v[7])));
        float highest = max(max(max(v[0], v[1]), max(v[2], v[3])), max(max(v[4], v[5]), max(v[6], v[7])));
        if (!all_ && uOnlyActive) side = 0;
        else if (lowest > uIso || highest < uIso || lowest == highest) side = lowest < uIso ? -1 : 1;
        else {
          float ta = a, tb = b;
          float fa = between(v, clamp((o_ + d_ * ta - low) * r.scale, 0.0, 1.0)) - uIso, fb = between(v, clamp((o_ + d_ * tb - low) * r.scale, 0.0, 1.0)) - uIso;
          bool here = side != 0 && (fa < 0.0) != (side < 0);
          if (here || (fa < 0.0) != (fb < 0.0)) {
            if (here) tb = ta;
            for (int n = 0; n < 8 && !here; n++) { // by halves, and at the end by a line between them
              float m = 0.5 * (ta + tb), fm = between(v, clamp((o_ + d_ * m - low) * r.scale, 0.0, 1.0)) - uIso;
              if ((fm < 0.0) == (fa < 0.0)) ta = m, fa = fm; else tb = m, fb = fm;
            }
            hit = here ? ta : mix(ta, tb, clamp(fa / (fa - fb), 0.0, 1.0));
            vec3 p = o_ + d_ * hit;
            normal = normalAt(p, r.scale, slopeOf(v, clamp((p - low) * r.scale, 0.0, 1.0)));
            return true;
          }
          side = fb < 0.0 ? -1 : 1;
        }
        if (at.x <= at.y && at.x <= at.z) cell.x += step_.x; else if (at.y <= at.z) cell.y += step_.y; else cell.z += step_.z;
        if (any(lessThan(cell, ivec3(0))) || any(greaterThan(cell, ivec3(7)))) break;
        a = b;
      }
    }
    t = leave(r.low, r.size, inverse, t, q);
  }
  return false;
}

// A length of fog that has a value and its slope, `thick` as much as it dims at the most.
void absorb(float value, vec3 slope, float t, float thick, inout vec3 light, inout float through) {
  float x = densityOf(value);
  if (x <= 0.0) return;
  if (far_ < 0.0) far_ = t;
  float stays = exp(-x * thick);
  vec3 color = densityColor(x);
  if (uMode != 0) {
    vec3 g = worldGradient(slope) * (uDistance ? 1.0 : -1.0);
    color = shade(dot(g, g) > 0.0 ? normalize(g) : -normalize(d), t);
  }
  light += through * (1.0 - stays) * color;
  through *= stays;
}

// Fog from one depth to another, in front of what's there: its light, and how much gets through.
void fog(float from, float to, inout vec3 light, inout float through) {
  vec3 inverse = inverseOf(d_), q = o_ + d_ * from;
  float t = from, thick = G.range.w * length(d), fastest = length(d_);
  for (int i = 0; i < 8192 && t < to && through > 0.004; i++) {
    Region r = locate(q, d_);
    vec3 next = q;
    float end = leave(r.low, r.size, inverse, t, next), last = min(end, to);
    if (r.leaf != None && uOpaque) {
      // For slow cards: a quarter of the steps, from a different place in each pixel, and one voxel for each in place of the 8 around it, as often
      // as it'd weigh. On the whole that's the same fog, with grain.
      float dt = 3.0 / (fastest * r.scale), at = t + ahead_ * dt;
      for (int k = 0; k < 16 && at < last; k++, at += dt) {
        vec3 p = clamp((o_ + d_ * at) * r.scale, r.low * r.scale, (r.low + r.size) * r.scale - 1e-3), slope = vec3(0.0);
        float value;
        bool on = true;
        if (uMode == 0) value = voxelNear(r, ivec3(floor(p + random3())), on);
        else {
          float v[8];
          ivec3 c = ivec3(floor(p));
          on = corners(r, c, v);
          value = between(v, p - vec3(c));
          slope = slopeOf(v, p - vec3(c));
        }
        if (on || !uOnlyActive) absorb(value, slope, at, thick * dt, light, through);
      }
      ahead_ = max(0.0, (at - last) / dt);
    } else if (r.leaf != None) {
      int steps = clamp(int(ceil((last - t) * fastest * r.scale / 0.75)), 1, 24);
      float dt = (last - t) / float(steps);
      for (int k = 0; k < steps; k++) {
        float at = t + (float(k) + 0.5) * dt, v[8];
        vec3 p = clamp((o_ + d_ * at) * r.scale, r.low * r.scale, (r.low + r.size) * r.scale - 1e-3);
        ivec3 c = ivec3(floor(p));
        bool all_ = corners(r, c, v);
        if (!all_ && uOnlyActive) continue;
        absorb(between(v, p - vec3(c)), uMode == 0 ? vec3(0.0) : slopeOf(v, p - vec3(c)), at, thick * dt, light, through);
      }
    } else if (r.on || uDistance) absorb(r.value, vec3(0.0), t, thick * (last - t), light, through);
    t = end;
    q = next;
  }
}

// A slice's color where the ray crosses it, premultiplied: gsoup-viewer's blue in front of the surface, red behind it and yellow at it, or by
// weight, or by density; and glass where there's no value.
const vec4 Glass = vec4(vec3(0.62, 0.78, 0.92) * 0.16, 0.16);
vec4 slice(vec3 p, int axis, float t) {
  Region r = locate(voxelsOf(p), vec3(1.0));
  float value = r.value, dim = 1.0;
  bool there = r.on, all_ = r.on;
  if (r.leaf != None) {
    vec3 q = voxelsOf(p) * r.scale;
    float v[8];
    all_ = corners(r, ivec3(floor(q)), v);
    ivec3 nearest = ivec3(floor(q + 0.5));
    value = voxel(r.tree, nearest, there);
    if (all_ || (G.is.x > 0u)) value = between(v, fract(q)), there = all_ = true;
    if (G.more.x != None) {
      bool seen;
      float weight = voxel(G.more.x, nearest, seen);
      there = seen && weight > 0.0;
      dim = weight < G.weights.x ? 0.45 : 1.0;
      if (there && G.weights.z > 0.0) return vec4(weightColor(weight / G.weights.y) * dim, 1.0);
    }
  }
  if (!uDistance) return there ? vec4(densityColor(densityOf(value)), 1.0) : Glass;
  float x = (value - uIso) / uBand;
  if (!there || (!uOnlyActive && abs(x) > 0.999)) return Glass;
  if (all_) {
    // Yellow where a pixel or so on is on the other side.
    float reach = max(1.6 * t / uLens.x, 0.15 * G.low.w);
    for (int k = 0; k < 3; k++) if (k != axis) {
      vec3 e = vec3(0.0);
      e[k] = reach;
      float other;
      if (valueAt(voxelsOf(p + e), other) && (other < uIso) != (value < uIso)) return vec4(1.0, 215.0 / 255.0, 40.0 / 255.0, 1.0);
    }
  }
  vec3 side = x >= 0.0 ? vec3(40, 110, 220) / 255.0 : vec3(215, 60, 45) / 255.0;
  return vec4(mix(vec3(1.0), side, min(abs(x), 1.0)) * dim, 1.0);
}

void main() {
  o = uEye;
  d = transpose(uR) * vec3((gl_FragCoord.xy - uLens.zw) / uLens.xy, 1.0);
  o_ = voxelsOf(o);
  d_ = voxelsAlong(d);
  vec3 inverse = inverseOf(d), a = (G.low.xyz - o) * inverse, b = (G.high.xyz - o) * inverse;
  float from = max(max(max(min(a.x, b.x), min(a.y, b.y)), min(a.z, b.z)), uNear), to = least(max(a, b));
  if (from >= to) discard;
  far_ = -1.0;
  ahead_ = random3().x;

  // The slices that it crosses, near to far.
  float ts[3];
  int axes[3], count = 0;
  if (G.at.w > 0.0) for (int k = 0; k < 3; k++) {
    float t = (G.at[k] - o[k]) * inverse[k];
    if (abs(d[k]) < 1e-9 || t < from || t > to) continue;
    int n = count++;
    for (; n > 0 && ts[n - 1] > t; n--) ts[n] = ts[n - 1], axes[n] = axes[n - 1];
    ts[n] = t;
    axes[n] = k;
  }
  vec3 light = vec3(0.0), normal;
  float through = 1.0, hit = to;
  bool solid = false;
  if (G.is.w == 0u) solid = surface(from, to, hit, normal);
  float t = from;
  for (int k = 0; k < count && through > 0.004; k++) {
    if (solid && ts[k] > hit) break;
    if (G.is.w > 0u) fog(t, ts[k], light, through);
    t = ts[k];
    vec3 p = o + d * t;
    p[axes[k]] = G.at[axes[k]];
    vec4 c = slice(p, axes[k], t);
    if (far_ < 0.0) far_ = t;
    light += through * c.rgb;
    through *= 1.0 - c.a;
  }
  if (G.is.w > 0u && through > 0.004) fog(t, to, light, through);
  if (solid && through > 0.004) {
    if (far_ < 0.0) far_ = hit;
    light += through * shade(normal, hit);
    through = 0.0;
  }
  if (through >= 1.0) discard;
  outColor = vec4(light, 1.0 - through);
  gl_FragDepth = flatDepth(far_, uNear);
}
