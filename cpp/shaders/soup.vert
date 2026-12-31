#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Quads.
layout(std430, set = 0, binding = 1) readonly buffer Poly { vec4 poly[]; };   // 6 a quad: center and tau0; offsets 0 and 1, and the rows of the front's and back's cells (the front's with its fade past the point); front and back tiles; harmonic rows, and the grid of opacities' side and first word.
// Then, after uLattice quads, 2 each if cells have sizes of their own: the front's and back's cells' width and height (0: they divide the quad evenly), and where its center is among them
layout(std430, set = 0, binding = 2) readonly buffer Harmonics { vec4 sh[]; }; // 15 a side with harmonics: the rest of each basis (RGB)
layout(std430, set = 0, binding = 3) readonly buffer Order { uint order[]; };

layout(location = 0) flat out vec3 vCorner[4];  // pixel x, y and 1 / depth, turning with a positive area
layout(location = 4) flat out vec3 vShape;      // peak, width (the falloff's width in pixels, times the depth), and how far the grid goes past the edges
layout(location = 5) flat out vec4 vTile;       // columns of cells, layer, texel x and y of the tile's corner
layout(location = 6) flat out vec3 vSh;         // the harmonics' part of the color
layout(location = 7) flat out ivec3 vOpacity;   // the cells along the grid of opacities, 0 for none, and its first word; and the rows of cells of colors
layout(location = 8) flat out vec3 vStores;     // whether each side has its own colors, whether the seen one's have harmonics, and the area's logarithm
layout(location = 9) flat out vec3 vP0;
layout(location = 10) flat out vec3 vE0;
layout(location = 11) flat out vec3 vE1; // corner 0 and the edges to corners 1 and 3, in camera space
layout(location = 12) flat out vec3 vNormal;
layout(location = 13) flat out vec3 vNormalCamera; // the seen side's normal, toward the eye: in the world and the camera's axes
layout(location = 14) flat out vec4 vGrid;      // (u, v) across the widened rectangle, times xy, plus zw, is a place among the cells

vec4 fetch(int i) { return poly[i]; }
vec3 rest(int row, int b) { return sh[row * 15 + b - 1].rgb; }

void cull() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }

void main() {
  int base = int(order[gl_InstanceIndex]) * 6;
  vec4 t0 = fetch(base);
  vec3 center = t0.xyz, o0 = fetch(base + 1).xyz, o1 = fetch(base + 2).xyz;
  float tau0 = t0.w * uOpacity;
  vec3 w[4] = vec3[4](center + o0, center + o1, center - o0, center - o1);
  vec3 v[4];
  for (int k = 0; k < 4; k++) {
    v[k] = uR * w[k] + uT;
    // The trainer clips at the near plane; a springl that reaches it is left out here.
    if (v[k].z < Near) { cull(); return; }
  }
  // The side the eye sees (gridBack): behind the plane that corners 0, 1 and 3 turn counterclockwise in is the back.
  vec3 normal = normalize(cross(w[1] - w[0], w[3] - w[0]));
  bool back = dot(normal, uEye - w[0]) < 0.0;
  vNormal = back ? -normal : normal;
  vNormalCamera = uR * vNormal;
  vec4 tile = fetch(base + (back ? 4 : 3));
  vec4 rows = fetch(base + 5);
  float row = back ? rows.y : rows.x;
  vTile = tile;
  float down = floor(fetch(base + (back ? 2 : 1)).w);
  vOpacity = ivec3(rows.zw, down);
  // How far this one fades: what's past the front's whole rows says how many halvings from the most any does, 16 to 1.
  float fades = exp2(-16.0 * fract(fetch(base + 1).w)), sigma = uSigma * fades, beyond = uBeyond * fades;
  // Cells that divide the widened rectangle evenly, or have a size of their own, with the quad's center at a place among them.
  vGrid = vec4(max(tile.x, 1.0), max(down, 1.0), 0.0, 0.0);
  if (uLattice > 0) {
    vec4 own = fetch(uLattice * 6 + int(order[gl_InstanceIndex]) * 2 + (back ? 1 : 0));
    if (own.x > 0.0) {
      vec2 cells = (vec2(length(w[1] - w[0]), length(w[3] - w[0])) + 2.0 * beyond) / own.xy;
      vGrid = vec4(cells, own.zw - 0.5 * cells);
    }
  }
  vStores = vec3(fetch(base + 3) != fetch(base + 4), row >= 0.0, log(max(2.0 * length(cross(o0, o1)), 1e-30)));
  vSh = vec3(0.0);
  if (row >= 0.0 && uBases > 1) {
    float Y[16];
    shBasis(normalize(center - uEye), Y);
    for (int b = 1; b < 16; b++) {
      if (b >= uBases) break;
      vSh += rest(int(row), b) * Y[b];
    }
  }

  // projectPolygon: the total optical depth of thin fog in square pixels, over the 2D falloff's total.
  float face = 0.0, surface = 0.0;
  vec3 middle = vec3(0.0);
  for (int k = 1; k < 3; k++) {
    vec3 a = v[k] - v[0], b = v[k + 1] - v[0];
    float size = 0.5 * length(cross(a, b));
    face += size / (v[0].z * v[k].z * v[k + 1].z);
    surface += size;
    middle += size * (v[0] + v[k] + v[k + 1]) / 3.0;
  }
  middle = surface > 0.0 ? middle / surface : 0.25 * (v[0] + v[1] + v[2] + v[3]);
  float z = max(middle.z, Near), distance = max(length(middle), Near);
  vec2 pixel[4];
  for (int k = 0; k < 4; k++) pixel[k] = uLens.xy * v[k].xy / v[k].z;
  float area = 0.0, perimeter2 = 0.0, perimeter3 = 0.0;
  for (int k = 0; k < 4; k++) {
    int next = (k + 1) % 4;
    vec2 a = pixel[k] - pixel[0], b = pixel[next] - pixel[0];
    area += 0.5 * (a.x * b.y - a.y * b.x);
    perimeter2 += length(pixel[next] - pixel[k]);
    perimeter3 += length(v[next] - v[k]);
  }
  bool flip = area < 0.0;
  area = abs(area);
  float pixelScale = uLens.x * uLens.y * distance;
  float edges = sigma * (Pi * uJ.y * perimeter3 + 4.0 * Pi * uJ.z * sigma) / (z * z * z);
  float total = pixelScale * (face + edges / (2.0 * uJ.x));
  float focalSigma = sigma * 0.5 * (uLens.x + uLens.y);
  float wide = sqrt(focalSigma * focalSigma / (z * z) + uBlur);
  vec2 k = uExponent == 0.0 ? vec2(0.5 * SmoothReach, 0.15 * SmoothReach * SmoothReach) : uJ.xy;
  float peak = total / (uCentered ? centeredMass(area, perimeter2, wide) : area + perimeter2 * wide * k.x + 2.0 * Pi * k.y * wide * wide);
  vShape = vec3(peak * tau0, focalSigma, beyond);

  vec2 low = vec2(1e30), high = vec2(-1e30);
  float most = 0.0;
  for (int k = 0; k < 4; k++) {
    int from = flip ? 3 - k : k;
    vec2 p = pixel[from] + uLens.zw - 0.5;
    vCorner[k] = vec3(p, 1.0 / v[from].z);
    low = min(low, p);
    high = max(high, p);
    most = max(most, 1.0 / v[from].z);
  }
  // Past the cutoff, where (t / w)^n / 2 = 4.5, there's nothing to draw.
  float widest = sqrt(focalSigma * most * focalSigma * most + uBlur);
  float reach = widest * (uExponent == 0.0 ? SmoothReach : pow(2.0 * Cutoff, 1.0 / uExponent)) + 1.0;
  low -= reach;
  high += reach;
  if (high.x < -0.5 || high.y < -0.5 || low.x > uSize.x || low.y > uSize.y) { cull(); return; }
  vec2 at = vec2((gl_VertexIndex & 1) != 0 ? high.x : low.x, (gl_VertexIndex & 2) != 0 ? high.y : low.y);
  gl_Position = vec4((at.x + 0.5) / uSize.x * 2.0 - 1.0, 1.0 - (at.y + 0.5) / uSize.y * 2.0, flatDepth(z, uNear), 1.0);
  vP0 = v[0];
  vE0 = v[1] - v[0];
  vE1 = v[3] - v[0];
#ifdef OPAQUE
  // The plane's own depth instead of its center's: near / z is linear across the screen. One seen edge-on keeps its center's.
  vec3 n = cross(vE0, vE1);
  float h = dot(n, vP0);
  if (abs(h) > 1e-4 * length(n) * length(vP0)) gl_Position.z = 1.0 - uNear * dot(n, vec3((at + 0.5 - uLens.zw) / uLens.xy, 1.0)) / h;
#endif
}
