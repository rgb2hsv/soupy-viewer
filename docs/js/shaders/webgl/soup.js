// Springls.
"use strict";
Shaders["gl-soup-vertex"] = `
uniform sampler2D uPoly;   // 6 texels a springl: center and tau0; offsets 0 and 1, and the rows of the front's and back's cells (the front's with its fade past the point); front and back tiles; harmonic rows, and the grid of opacities' side and first word
uniform int uLattice;      // over 0 if cells have sizes of their own: after so many springls, 2 texels each: the front's and back's cells' width and height (0: they divide the springl evenly), and where its center is among them
uniform sampler2D uSh;     // 15 texels a side with harmonics: the rest of each basis (RGB)
uniform int uDataWidth;
uniform mat3 uR;           // world to camera (x right, y down, z forward)
uniform vec3 uT;
uniform vec3 uEye;
uniform vec4 uLens;        // fx, fy, cx, cy in pixels (pixel centers at +0.5)
uniform float uNear;       // the overlay's near plane
uniform vec2 uSize;
uniform float uSigma, uExponent, uBlur, uOpacity, uBeyond;
uniform bool uCentered;
uniform vec3 uJ;           // makeFogConst's j[0..2]
uniform int uBases;        // 1 for none, 4, 9 or 16

in uint aId;

flat out vec3 vCorner[4];  // pixel x, y and 1 / depth, turning with a positive area
flat out vec3 vShape;      // peak, width (the falloff's width in pixels, times the depth), and how far the grid goes past the edges
flat out vec4 vTile;       // columns of cells, layer, texel x and y of the tile's corner
flat out vec3 vSh;         // the harmonics' part of the color
flat out ivec3 vOpacity;   // the cells along the grid of opacities, 0 for none, and its first word; and the rows of cells of colors
flat out vec4 vGrid;       // (u, v) across the widened rectangle, times xy, plus zw, is a place among the cells
flat out vec3 vStores;     // whether each side has its own colors, whether the seen one's have harmonics, and the area's logarithm
flat out vec3 vP0, vE0, vE1; // corner 0 and the edges to corners 1 and 3, in camera space
flat out vec3 vNormal, vNormalCamera; // the seen side's normal, toward the eye: in the world and the camera's axes

vec4 fetch(int i) { return texelFetch(uPoly, ivec2(i % uDataWidth, i / uDataWidth), 0); }
vec3 rest(int row, int b) { int i = row * 15 + b - 1; return texelFetch(uSh, ivec2(i % uDataWidth, i / uDataWidth), 0).rgb; }

void cull() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }

void main() {
  int base = int(aId) * 6;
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
    vec4 own = fetch(uLattice * 6 + int(aId) * 2 + (back ? 1 : 0));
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
  vec2 at = vec2((gl_VertexID & 1) != 0 ? high.x : low.x, (gl_VertexID & 2) != 0 ? high.y : low.y);
  gl_Position = vec4((at.x + 0.5) / uSize.x * 2.0 - 1.0, 1.0 - (at.y + 0.5) / uSize.y * 2.0, flatDepth(z, uNear), 1.0);
  vP0 = v[0];
  vE0 = v[1] - v[0];
  vE1 = v[3] - v[0];
#ifdef OPAQUE
  // The plane's own depth instead of its center's: near / z is linear across the screen. One seen edge-on keeps its center's.
  vec3 n = cross(vE0, vE1);
  float h = dot(n, vP0);
  if (abs(h) > 1e-4 * length(n) * length(vP0)) gl_Position.z = 1.0 - 2.0 * uNear * dot(n, vec3((at + 0.5 - uLens.zw) / uLens.xy, 1.0)) / h;
#endif
}
`;
Shaders["gl-soup-fragment"] = `
uniform sampler2DArray uAtlas;  // the atlas pages, RGBA8, one layer each
uniform isampler2DArray uOver;  // how far each texel's colors are past 0 to 1, in steps of uOverStep
uniform float uOverStep;
uniform highp usampler2D uTexelOpacity; // 16 to a word: how much of the quad's opacity each texel is missing, in thirds (opacities.js)
uniform int uDataWidth;
uniform vec4 uLens;
uniform vec2 uSize, uDepthRange;
uniform float uExponent, uBlur;
uniform bool uCentered;
uniform int uMode;              // 0 color, 1 matcap, 2 normals, 3 depth, 5 to 9 what the quad stores (quadView)
uniform bool uOverflow, uCells, uOutline;
uniform bool uPartial;          // some pages aren't in yet
uniform bool uBlend;            // colors blend between the centers of the cells
uniform float uLineWidth;       // the wireframe's width, in world units

flat in vec3 vCorner[4];
flat in vec3 vShape;
flat in vec4 vTile;
flat in vec3 vSh;
flat in ivec3 vOpacity;
flat in vec4 vGrid;
flat in vec3 vStores;
flat in vec3 vP0, vE0, vE1;
flat in vec3 vNormal, vNormalCamera;

out vec4 outColor;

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

// How much of the quad's opacity there is at (u, v) of its grid, blended between the centers of its cells.
float cellOpacity(ivec2 cell) {
  int at = cell.y * vOpacity.x + cell.x, word = vOpacity.y + at / 16;
  return 1.0 - float(texelFetch(uTexelOpacity, ivec2(word % uDataWidth, word / uDataWidth), 0).r >> uint(at % 16 * 2) & 3u) / 3.0;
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
// What the quad stores, in the legend's colors (quad-views.js). share: the texels' part of its opacity here.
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

void main() {
  // Pixels as the trainer numbers them: from the top left, whole numbers at their centers.
  vec2 p = vec2(gl_FragCoord.x - 0.5, uSize.y - gl_FragCoord.y - 0.5);
  ivec2 n = max(ivec2(int(vTile.x), vOpacity.z), 1); // columns and rows
  vec3 hit = planeHit(vec3((p.x - (uLens.z - 0.5)) / uLens.x, (p.y - (uLens.w - 0.5)) / uLens.y, 1.0));
  vec2 across = gridUV(hit, vShape.z), uv = across * vGrid.xy + vGrid.zw, uvWidth = fwidth(uv);
  // The hit's world distance to the rectangle's edges, in its plane (before any discard, for the derivative).
  vec3 o = hit - vP0;
  float l0 = length(vE0), l1 = length(vE1), s0 = dot(o, vE0) / l0, s1 = dot(o, vE1) / l1;
  float toEdge = min(min(s0, l0 - s0), min(s1, l1 - s1)), edgePixel = fwidth(toEdge);

  // polygonSplat: peak inside, peak exp(-(t / w)^n / 2) at distance t outside, or a smoothstep for n = 0. With centered edges, a share of the
  // quad's opacity instead that falls across them, half of it there.
  float best = 1e30, bestT = 0.0;
  int edge = 0;
  bool inside = true;
  for (int k = 0; k < 4; k++) {
    vec3 a = vCorner[k], b = vCorner[(k + 1) % 4];
    vec2 e = b.xy - a.xy, q = p - a.xy;
    float ee = dot(e, e), t = ee > 0.0 ? clamp(dot(q, e) / ee, 0.0, 1.0) : 0.0;
    vec2 d = q - t * e;
    float d2 = dot(d, d);
    if (d2 < best) { best = d2; bestT = t; edge = k; }
    if (e.x * q.y - e.y * q.x < 0.0) inside = false;
  }
  float tau = vShape.x, covered = 1.0;
  if (uCentered || !inside) {
    float inverse = mix(vCorner[edge].z, vCorner[(edge + 1) % 4].z, bestT);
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
  if (uMode == 1) color = matcap(normalize(vNormalCamera));
  else if (uMode == 2) color = 0.5 + 0.5 * normalize(vNormal);
  else if (uMode >= 5) color = quadView(share);
  else if (uMode == 3) color = turbo(1.0 - (hit.z - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
  else {
    if (vTile.x == 0.0) color = max(0.5 + vSh, 0.0);
    // A page that isn't in yet is empty.
    else if (uPartial && texelFetch(uAtlas, ivec3(ivec2(vTile.zw) + 1, int(vTile.y)), 0).a == 0.0) color = matcap(normalize(vNormalCamera));
    else if (uBlend) {
      vec2 at = clamp(uv - 0.5, vec2(0.0), vec2(n - 1)), low = floor(at);
      ivec2 cell = ivec2(low);
      color = mix(mix(cellColor(cell, n), cellColor(cell + ivec2(1, 0), n), at.x - low.x),
        mix(cellColor(cell + ivec2(0, 1), n), cellColor(cell + 1, n), at.x - low.x), at.y - low.y);
    } else color = cellColor(ivec2(floor(uv)), n);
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
#endif
}
`;
