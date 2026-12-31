#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Quads.
layout(set = 0, binding = 4) uniform texture2DArray uAtlas;  // the atlas pages, a layer each
layout(set = 0, binding = 5) uniform itexture2DArray uOver;  // how far each texel's colors are past 0 to 1, in steps of uOverStep
layout(std430, set = 0, binding = 6) readonly buffer Opacities { uint texelOpacities[]; }; // 16 to a word: how much of the quad's opacity each texel is missing, in thirds (opacities.hpp)
layout(location = 0) flat in vec3 vCorner[4];
layout(location = 4) flat in vec3 vShape;
layout(location = 5) flat in vec4 vTile;
layout(location = 6) flat in vec3 vSh;
layout(location = 7) flat in ivec3 vOpacity;
layout(location = 8) flat in vec3 vStores;
layout(location = 9) flat in vec3 vP0;
layout(location = 10) flat in vec3 vE0;
layout(location = 11) flat in vec3 vE1;
layout(location = 12) flat in vec3 vNormal;
layout(location = 13) flat in vec3 vNormalCamera;
layout(location = 14) flat in vec4 vGrid;

layout(location = 0) out vec4 outColor;
#ifdef SEAMS
layout(location = 1) out vec4 outRight; // how much the quad's own color changes to the next pixel to the right, and down, for seams.comp
layout(location = 2) out vec4 outDown;
layout(location = 3) out vec4 outBase; // the color without the harmonics
#endif

// Where this pixel's ray (direction d from the eye) meets the springl's plane, in the camera's axes; a ray that misses
// it goes off toward a side, as gridCellAt takes it.
vec3 planeHit(vec3 d) {
  vec3 n = cross(vE0, vE1);
  float q = dot(n, d), h = dot(n, vP0);
  return q != 0.0 && h / q > 0.0 ? d * (h / q) : vP0 + (d - n * (q / dot(n, n))) * 1e6;
}
// The hit's (u, v) across the widened grid (gridEye).
vec2 gridUV(vec3 hit, float beyond) {
  vec3 o = hit - vP0;
  float l0 = length(vE0), l1 = length(vE1);
  return vec2((dot(o, vE0) / l0 + beyond) / (l0 + 2.0 * beyond), (dot(o, vE1) / l1 + beyond) / (l1 + 2.0 * beyond));
}

// A cell's color, at least 0, as the trainer has it before it blends them. Past the grid it's the outer cell's.
vec3 cellColor(ivec2 cell, ivec2 n) {
  ivec3 texel = ivec3(ivec2(vTile.zw) + 1 + clamp(cell, ivec2(0), n - 1), int(vTile.y));
  vec3 color = texelFetch(uAtlas, texel, 0).rgb;
  if (uOverflow) color += vec3(texelFetch(uOver, texel, 0).rgb) * uOverStep;
  return max(color + vSh, 0.0);
}

vec3 gridColor(vec2 uv, ivec2 n) {
  if (!uBlend) return cellColor(ivec2(floor(uv)), n);
  vec2 at = clamp(uv - 0.5, vec2(0.0), vec2(n - 1)), low = floor(at);
  ivec2 cell = ivec2(low);
  return mix(mix(cellColor(cell, n), cellColor(cell + ivec2(1, 0), n), at.x - low.x),
    mix(cellColor(cell + ivec2(0, 1), n), cellColor(cell + 1, n), at.x - low.x), at.y - low.y);
}

// How much of the quad's opacity there is at (u, v) of its grid, blended between the centers of its cells.
float cellOpacity(ivec2 cell) {
  int at = cell.y * vOpacity.x + cell.x, word = vOpacity.y + at / 16;
  return 1.0 - float(texelOpacities[word] >> uint(at % 16 * 2) & 3u) / 3.0;
}
float texelOpacity(vec2 uv) {
  if (vOpacity.x == 0) return 1.0;
  int most = vOpacity.x - 1;
  vec2 at = clamp(uv * float(vOpacity.x) - 0.5, vec2(0.0), vec2(most)), part = fract(at);
  ivec2 low = ivec2(at), high = min(low + 1, ivec2(most));
  return mix(mix(cellOpacity(low), cellOpacity(ivec2(high.x, low.y)), part.x), mix(cellOpacity(ivec2(low.x, high.y)), cellOpacity(high), part.x), part.y);
}

// Turbo without its darkest blue, which is lost on a dark background.
vec3 scaleColor(float x) { return turbo((1.0 + 8.0 * clamp(x, 0.0, 1.0)) / 9.0); }
// What the quad stores, in the legend's colors (quad_views.hpp). share: the texels' part of its opacity here.
vec3 quadView(float share) {
  if (uMode == 5) return vStores.x > 0.0 ? vec3(0.95, 0.55, 0.15) : vec3(0.25, 0.45, 0.70);
  if (uMode == 6) return vStores.y > 0.0 ? vec3(0.95, 0.35, 0.55) : vec3(0.30, 0.35, 0.40);
  if (uMode == 7) return scaleColor(log2(max(max(vTile.x, float(vOpacity.z)), 1.0)) / 5.0);
  if (uMode == 8) {
    if (vOpacity.x == 0) return vec3(0.20, 0.35, 0.50);
    return share < 0.5 ? mix(vec3(0.85, 0.10, 0.10), vec3(1.0, 0.85, 0.30), share * 2.0) : mix(vec3(1.0, 0.85, 0.30), vec3(1.0), share * 2.0 - 1.0);
  }
  return scaleColor((vStores.z - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
}

// The way from the eye through a pixel.
vec3 toward(vec2 p) { return vec3((p.x - (uLens.z - 0.5)) / uLens.x, (p.y - (uLens.w - 0.5)) / uLens.y, 1.0); }

void main() {
  // Pixels as the trainer numbers them: from the top left, whole numbers at their centers.
  vec2 p = gl_FragCoord.xy - 0.5;
  ivec2 n = max(ivec2(int(vTile.x), vOpacity.z), 1); // columns and rows
  vec3 hit = planeHit(toward(p));
  vec2 across = gridUV(hit, vShape.z), uv = across * vGrid.xy + vGrid.zw, uvWidth = fwidth(uv);
  // The hit's world distance to the rectangle's edges, in its plane (before any discard, for the derivative).
  vec3 o = hit - vP0;
  float l0 = length(vE0), l1 = length(vE1), s0 = dot(o, vE0) / l0, s1 = dot(o, vE1) / l1;
  float toEdge = min(min(s0, l0 - s0), min(s1, l1 - s1)), edgePixel = fwidth(toEdge);

  // polygonSplat: peak inside, peak exp(-(t / w)^n / 2) at distance t outside, or a smoothstep for n = 0. With centered edges, a share of the
  // quad's opacity instead that falls across them, half of it there.
  vec3 corners[4] = vec3[4](vCorner[0], vCorner[1], vCorner[2], vCorner[3]); // picking among the inputs themselves by a number is slow on some cards
  float best = 1e30, bestT = 0.0;
  int edge = 0;
  bool inside = true;
  for (int k = 0; k < 4; k++) {
    vec3 a = corners[k], b = corners[(k + 1) % 4];
    vec2 e = b.xy - a.xy, q = p - a.xy;
    float ee = dot(e, e), t = ee > 0.0 ? clamp(dot(q, e) / ee, 0.0, 1.0) : 0.0;
    vec2 d = q - t * e;
    float d2 = dot(d, d);
    if (d2 < best) { best = d2; bestT = t; edge = k; }
    if (e.x * q.y - e.y * q.x < 0.0) inside = false;
  }
  float tau = vShape.x, covered = 1.0;
  if (uCentered || !inside) {
    float inverse = mix(corners[edge].z, corners[(edge + 1) % 4].z, bestT);
    float w0 = vShape.y * inverse, u2 = best / (w0 * w0 + uBlur);
    if (uCentered) {
      if (!inside && 0.5 * u2 > Cutoff) discard;
      covered = normalCdf(inside ? sqrt(u2) : -sqrt(u2));
    } else if (uExponent == 0.0) {
      float x = sqrt(u2) / SmoothReach;
      if (x >= 1.0) discard;
      tau *= 1.0 - x * x * (3.0 - 2.0 * x);
    } else {
      float un = uExponent == 2.0 ? u2 : pow(u2, 0.5 * uExponent);
      if (0.5 * un > Cutoff) discard;
      tau *= exp(-0.5 * un);
    }
  }
  // Its view shows the texels that are clear too.
  float share = texelOpacity(across), alpha = -expm1(-tau) * covered * (uMode == 8 ? 1.0 : share);

  vec3 color;
  bool varies = false; // from pixel to pixel
  vec3 harmonics = vec3(0.0); // its part of the color
  if (uMode == 1) color = matcap(normalize(vNormalCamera));
  else if (uMode == 2) color = 0.5 + 0.5 * normalize(vNormal);
  else if (uMode >= 5) color = quadView(share);
  else if (uMode == 3) color = turbo(1.0 - (hit.z - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
  else {
    if (vTile.x == 0.0) color = max(0.5 + vSh, 0.0), harmonics = vSh;
    // A page that isn't in yet is empty.
    else if (uPartial && texelFetch(uAtlas, ivec3(ivec2(vTile.zw) + 1, int(vTile.y)), 0).a == 0.0) color = matcap(normalize(vNormalCamera));
    else {
      color = gridColor(uv, n);
      varies = max(n.x, n.y) > 1;
      harmonics = vSh;
    }
  }
#ifdef LAYER
  color = ShadeColor;
#endif
  if (uCells && vTile.x > 0.0) {
    vec2 f = fract(uv), toEdge = min(f, 1.0 - f) / max(uvWidth, vec2(1e-6));
    bool within = all(greaterThan(uv, vec2(0.0))) && all(lessThan(uv, vec2(n)));
    // The outer ones of those with a size of their own go on to the quad's edges, so only the lines between cells are theirs.
    if (vGrid.zw != vec2(0.0)) {
      vec2 line = floor(uv + 0.5);
      toEdge = mix(vec2(1e6), toEdge, vec2(greaterThan(line, vec2(0.0))) * vec2(lessThan(line, vec2(n))));
      within = true;
    }
    if (within && min(toEdge.x, toEdge.y) < 0.75) color *= 0.35;
  }
  if (uOutline) {
    // A band uLineWidth wide inside the rectangle's edges.
    float cover = lineCover(toEdge, edgePixel, uLineWidth) * clamp(0.5 + toEdge / max(edgePixel, 1e-20), 0.0, 1.0);
    color = mix(color, LineColor, cover);
    alpha = mix(alpha, max(alpha, 0.9), cover);
  }
#ifdef OPAQUE
  // Depth-tested: how see-through it is comes from how many of its pixels are there, in a pattern of the quad's own.
  // What's past its edges is no nearer or farther than they are.
  float low = min(min(vCorner[0].z, vCorner[1].z), min(vCorner[2].z, vCorner[3].z)), high = max(max(vCorner[0].z, vCorner[1].z), max(vCorner[2].z, vCorner[3].z));
  float past = 0.25 * (high - low) + 0.01 * high, inverse = 1.0 / hit.z;
  if (!inside && (inverse < low - past || inverse > high + past)) discard;
  if (alpha <= dither(p, mod(dot(vTile.yzw, vec3(977.0, 1.0, 61.0)), 4093.0))) discard;
  outColor = vec4(color, 1.0);
  return;
#endif
  if (alpha < 1.0 / 1024.0) discard;
#ifdef LAYER
  outColor = layer(ivec2(gl_FragCoord.xy), normalize(vNormal), color, alpha);
#else
  outColor = vec4(color * alpha, alpha);
#ifdef SEAMS
  outRight = outDown = vec4(0.0, 0.0, 0.0, alpha);
  outBase = vec4((color - harmonics) * alpha, alpha);
  if (varies) {
    outRight.rgb = (gridColor(gridUV(planeHit(toward(p + vec2(1.0, 0.0))), vShape.z) * vGrid.xy + vGrid.zw, n) - color) * alpha;
    outDown.rgb = (gridColor(gridUV(planeHit(toward(p + vec2(0.0, 1.0))), vShape.z) * vGrid.xy + vGrid.zw, n) - color) * alpha;
  }
#endif
#endif
}
