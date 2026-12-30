// An OpenVDB file's grid (src/volume.hpp): trees of floats in NanoVDB's layout, read as its PNanoVDB.h does, and springls' octrees made of them.
// "Voxels" are places in a grid where a value is at each whole number; an octree's are its coarsest depth's.
layout(std140, set = 0, binding = 1) uniform VolumeData {
  vec4 toVoxels[3];    // from the world, by rows
  vec4 low, high;      // the box, in the world; and a voxel's size, and how far distances go
  vec4 at;             // where the slices are; and whether they're in the picture
  vec4 range;          // the surface's value, those between which densities are nothing and all, and fog's extinction a unit of the world
  vec4 weights;        // the least that's meshed, the most, and whether slices are colored by them
  uvec4 is;            // how many depths an octree has or 0, whether these are distances, whether only active voxels have any, whether it's drawn as fog
  uvec4 more;          // where the weights start
  uvec4 levels[11];    // where each depth's values, blocks and tiles start
  vec4 depthColors[7];
} G;
layout(std430, set = 0, binding = 2) readonly buffer Words { uint W[]; };
const uint None = 0xffffffffu;
#define uIso G.range.x
#define uBand G.high.w
#define uDistance (G.is.y > 0u)
#define uOnlyActive (G.is.z > 0u)

vec3 voxelsOf(vec3 p) { return vec3(dot(G.toVoxels[0], vec4(p, 1.0)), dot(G.toVoxels[1], vec4(p, 1.0)), dot(G.toVoxels[2], vec4(p, 1.0))); }
vec3 voxelsAlong(vec3 d) { return vec3(dot(G.toVoxels[0].xyz, d), dot(G.toVoxels[1].xyz, d), dot(G.toVoxels[2].xyz, d)); }
// A gradient in voxels, in the world.
vec3 worldGradient(vec3 g) { return G.toVoxels[0].xyz * g.x + G.toVoxels[1].xyz * g.y + G.toVoxels[2].xyz * g.z; }

// What a tree has at a voxel: a leaf of 8³ voxels, or one value for `size`³ of them.
struct Found { uint leaf; int size; float value; bool on; };
bool bit(uint mask, uint k) { return (W[mask + (k >> 5)] >> (k & 31u) & 1u) != 0u; }
Found find(uint tree, ivec3 c) {
  uint root = tree + 184u, low = 0u, high = W[root + 6u]; // after the grid's 672 bytes and the tree's 64
  uvec3 u = uvec3(c) >> 12;
  uvec2 key = uvec2(u.z | u.y << 21, u.y >> 11 | u.x << 10);
  Found f = Found(None, 4096, uintBitsToFloat(W[root + 7u]), false);
  while (low < high) { // the root's children are sorted
    uint middle = (low + high) >> 1, tile = root + 16u + middle * 8u;
    uvec2 k = uvec2(W[tile], W[tile + 1u]);
    if (k == key) {
      if (W[tile + 2u] == 0u) { f.value = uintBitsToFloat(W[tile + 5u]); f.on = W[tile + 4u] != 0u; return f; }
      uint node = root + (W[tile + 2u] >> 2);
      u = uvec3(c >> 7) & 31u;
      uint n = u.x << 10 | u.y << 5 | u.z;
      uint entry = W[node + 2064u + n * 2u];
      if (!bit(node + 1032u, n)) return Found(None, 128, uintBitsToFloat(entry), bit(node + 8u, n));
      node += entry >> 2;
      u = uvec3(c >> 3) & 15u;
      n = u.x << 8 | u.y << 4 | u.z;
      entry = W[node + 272u + n * 2u];
      if (!bit(node + 136u, n)) return Found(None, 8, uintBitsToFloat(entry), bit(node + 8u, n));
      return Found(node + (entry >> 2), 8, 0.0, true);
    }
    if (k.y < key.y || (k.y == key.y && k.x < key.x)) low = middle + 1u; else high = middle;
  }
  return f;
}
float leafValue(uint leaf, ivec3 c, out bool on) {
  uint n = uint((c.x & 7) << 6 | (c.y & 7) << 3 | (c.z & 7));
  on = bit(leaf + 4u, n);
  return uintBitsToFloat(W[leaf + 24u + n]);
}
float voxel(uint tree, ivec3 c, out bool on) {
  Found f = find(tree, c);
  if (f.leaf != None) return leafValue(f.leaf, c, on);
  on = f.on;
  return f.value;
}

// The block around a place: a leaf's 8³ cells, or one value.
struct Region {
  vec3 low; float size;  // in voxels
  float scale;           // its own cells to a voxel, more than 1 in an octree's finer depths
  uint tree, leaf;       // the leaf, or None for one value
  float value; bool on;  // whether there's a value
  bool near;             // whether the surface may be in it
  int depth;             // in the tree, the root 0
};
// `along` says which block a place between two is in: the one that a ray that way is about to enter.
ivec3 cellOf(vec3 p, vec3 along) { return ivec3(mix(ceil(p) - 1.0, floor(p), greaterThanEqual(along, vec3(0.0)))); }
Region locate(vec3 q, vec3 along) {
  Region r;
  if (G.is.x == 0u) {
    ivec3 c = cellOf(q, along);
    r.tree = G.levels[0].x;
    Found f = find(r.tree, c);
    r.low = vec3(c & ~(f.size - 1));
    r.size = float(f.size);
    r.scale = 1.0;
    r.leaf = f.leaf;
    r.value = f.value;
    r.on = f.on;
    r.near = f.leaf != None && uintBitsToFloat(W[f.leaf + 20u]) <= uIso && uintBitsToFloat(W[f.leaf + 21u]) >= uIso; // its cells' lowest and highest
    r.depth = f.leaf != None ? 3 : f.size == 8 ? 2 : f.size == 128 ? 1 : 0;
    return r;
  }
  for (uint d = 0u; d < G.is.x; d++) {
    float scale = float(1u << d);
    ivec3 block = cellOf(q * scale / 8.0, along);
    bool on;
    int kind = int(voxel(G.levels[d].y, block, on));
    r.low = vec3(block) * 8.0 / scale;
    r.size = 8.0 / scale;
    r.scale = scale;
    r.tree = G.levels[d].x;
    r.leaf = None;
    r.value = uBand;
    r.on = r.near = false;
    r.depth = int(d);
    if (!on || kind == 0) return r;
    if (kind == 1) continue;
    r.on = true;
    if (kind == 2) { if (G.levels[d].z != None) r.value = voxel(G.levels[d].z, block, on); return r; }
    r.leaf = find(r.tree, block * 8).leaf;
    r.on = r.leaf != None;
    r.near = r.on && kind == 4;
    return r;
  }
  return r;
}

// A voxel in a leaf or right beside it.
float voxelNear(Region r, ivec3 c, out bool on) { return c >> 3 == ivec3(round(r.low * r.scale)) >> 3 ? leafValue(r.leaf, c, on) : voxel(r.tree, c, on); }
// The values at a cell's corners, x the slowest. Whether each has one.
bool corners(Region r, ivec3 cell, out float v[8]) {
  bool all_ = true;
  for (int k = 0; k < 8; k++) {
    ivec3 c = cell + ivec3(k >> 2, k >> 1 & 1, k & 1);
    bool on;
    v[k] = voxelNear(r, c, on);
    all_ = all_ && on;
  }
  return all_;
}
float between(float v[8], vec3 f) {
  vec4 a = mix(vec4(v[0], v[1], v[2], v[3]), vec4(v[4], v[5], v[6], v[7]), f.x);
  vec2 b = mix(a.xy, a.zw, f.y);
  return mix(b.x, b.y, f.z);
}
vec3 slopeOf(float v[8], vec3 f) {
  vec4 a = vec4(v[0], v[1], v[2], v[3]), b = vec4(v[4], v[5], v[6], v[7]), m = mix(a, b, f.x), s = b - a;
  vec2 n = mix(m.xy, m.zw, f.y), t = mix(s.xy, s.zw, f.y);
  return vec3(mix(t.x, t.y, f.z), mix(m.z - m.x, m.w - m.y, f.z), n.y - n.x);
}
// The value somewhere. False where there's none; for a TSDF, next to where nothing was seen too.
bool valueAt(vec3 q, out float v) {
  Region r = locate(q, vec3(1.0));
  v = r.value;
  if (r.leaf == None) return r.on || (G.is.x == 0u && !uOnlyActive); // the background counts where it's outside, not where nothing was seen
  vec3 p = q * r.scale;
  ivec3 c = ivec3(floor(p));
  float n[8];
  bool all_ = corners(r, c, n);
  v = between(n, p - vec3(c));
  return all_ || !uOnlyActive;
}
// Below 0 on the inside, for distances and densities.
float sideOf(float v) { return uDistance ? v - uIso : uIso - v; }
float densityOf(float v) { return uDistance ? clamp(-v / uBand, 0.0, 1.0) : clamp((v - G.range.y) / (G.range.z - G.range.y), 0.0, 1.0); }

vec3 densityColor(float x) {
  const vec3 C[5] = vec3[](vec3(0.16, 0.20, 0.42), vec3(0.22, 0.45, 0.70), vec3(0.45, 0.72, 0.80), vec3(0.93, 0.86, 0.70), vec3(1.0, 0.98, 0.94));
  x = clamp(x, 0.0, 1.0) * 4.0;
  int k = min(int(x), 3);
  return mix(C[k], C[k + 1], x - float(k));
}
vec3 weightColor(float x) { // gsoup-viewer's, as the slices' other colors are
  const vec3 C[5] = vec3[](vec3(50, 30, 90), vec3(40, 100, 160), vec3(40, 170, 140), vec3(150, 210, 70), vec3(250, 230, 60));
  x = clamp(x, 0.0, 1.0) * 4.0;
  int k = min(int(x), 3);
  return mix(C[k], C[k + 1], x - float(k)) / 255.0;
}
