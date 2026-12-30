// Meshes, with TEXTURED defined, their textured parts, and with MESHLETS defined, meshlets.
"use strict";
Shaders["gl-mesh-vertex"] = `
uniform mat3 uR;
uniform vec3 uT;
uniform vec4 uLens;
uniform vec2 uSize;
uniform float uNear;
in vec3 aPosition;
in vec4 aColor;            // RGB, and in A which of the triangle's edges are its polygon's (bit i: the edge facing corner i)
in vec4 aNormal;           // 0 where the file has none
out vec3 vWorld, vColor, vNormal, vBary;
out float vDepth;
flat out int vEdges;
#ifdef TEXTURED
in vec2 aUv;
out vec2 vUv;
#endif
#ifdef MESHLETS
in vec2 aUv;               // bits 3 to 5 of aColor's A: which edges are the meshlet's
out vec2 vUv;
flat out uint vTriangle;
#endif

void main() {
#ifdef TEXTURED
  vUv = aUv;
#endif
#ifdef MESHLETS
  vUv = aUv;
  vTriangle = uint(gl_VertexID / 3);
#endif
  vec3 t = uR * aPosition + uT;
  vWorld = aPosition;
  vDepth = t.z;
  vColor = aColor.rgb;
  vNormal = aNormal.xyz;
  int corner = gl_VertexID % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  vEdges = int(aColor.a * 255.0 + 0.5);
  // Pixels from the top left, as the splats number them; depth 1 - 2 near / z (no far plane), w = z for perspective.
  vec2 pixel = uLens.xy * t.xy + uLens.zw * t.z;
  gl_Position = vec4(pixel.x / uSize.x * 2.0 - t.z, t.z - pixel.y / uSize.y * 2.0, t.z - 2.0 * uNear, t.z);
}
`;
Shaders["gl-mesh-fragment"] = `
uniform mat3 uR;
uniform vec3 uEye;
uniform vec2 uDepthRange;
uniform int uMode;
uniform bool uOutline, uHasColor;
uniform float uLineWidth;  // the wireframe's width, in world units
in vec3 vWorld, vColor, vNormal, vBary;
in float vDepth;
flat in int vEdges;
out vec4 outColor;
#ifdef TEXTURED
uniform sampler2D uTexture;
in vec2 vUv;
#endif
#ifdef MESHLETS
uniform float uMeshletWidth, uUvCells;  // the meshlets' outlines' width, the UV grid's cells a unit (each 0: off)
in vec2 vUv;
flat in uint vTriangle;

vec3 hashColor(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return vec3(x & 255u, (x >> 8) & 255u, (x >> 16) & 255u) / 255.0 * 0.75 + 0.25;
}
// meshlet-viewer's light, up and to the left behind the eye, for a normal from the camera.
float meshletLight(vec3 n, vec3 toEye) {
  return 0.12 + 0.68 * max(dot(n, normalize(vec3(-0.5, -0.7, -0.6))), 0.0) + 0.25 * max(dot(n, toEye), 0.0);
}
// meshlet-viewer's UV grid: how much of the pixel a line covers, and a faint checker's shade; both fade out where cells
// are smaller than a few pixels.
vec2 uvGrid(vec2 p) {
  vec2 pixel = max(fwidth(p), vec2(1e-6)), away = abs(fract(p + 0.5) - 0.5) / pixel, line = clamp(1.125 - away, 0.0, 1.0);
  float fade = clamp(1.5 - 4.0 * max(pixel.x, pixel.y), 0.0, 1.0), checker = mod(floor(p.x) + floor(p.y), 2.0);
  return vec2(max(line.x, line.y) * fade, 1.0 - 0.1 * checker * fade);
}
#endif

void main() {
  vec3 wx = dFdx(vWorld), wy = dFdy(vWorld), flat_ = cross(wx, wy);
  vec3 n = normalize(dot(vNormal, vNormal) > 0.25 ? vNormal : flat_);
  if (dot(n, uEye - vWorld) < 0.0) n = -n;
  vec3 color;
  if (uMode == 2) color = 0.5 + 0.5 * n;
  else if (uMode == 3) color = turbo(1.0 - (vDepth - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
#ifdef MESHLETS
  else if (uMode == 0 || uMode == 4) {
    float light = meshletLight(normalize(uR * n), normalize(uR * (uEye - vWorld)));
    color = uMode == 0 ? vColor * mix(0.62, 1.0, clamp(light, 0.0, 1.0)) : hashColor(vTriangle) * light;
  }
#endif
#ifdef TEXTURED
  else if (uMode == 0) color = texture(uTexture, vUv).rgb;
#endif
  else if (uMode == 0 && uHasColor) color = vColor;
  else color = matcap(normalize(uR * n));
#ifdef MESHLETS
  if (uUvCells > 0.0) {
    vec2 grid = uvGrid(vUv * uUvCells);
    color = mix(color * grid.y, vec3(0.0), grid.x * 0.75);
  }
  if (uOutline || uMeshletWidth > 0.0) {
#else
  if (uOutline) {
#endif
    // World distances to the edges: barycentric coordinates are affine in the triangle's plane, so their world gradient
    // comes from the screen derivatives, and its length is 1 over the altitude.
    float a = dot(wx, wx), b = dot(wx, wy), c = dot(wy, wy), det = max(a * c - b * b, 1e-30);
    vec3 bx = dFdx(vBary), by = dFdy(vBary), altitude = inversesqrt(max((c * bx * bx - 2.0 * b * bx * by + a * by * by) / det, vec3(1e-30)));
    vec3 d = vBary * altitude, pixel = fwidth(vBary) * altitude;
    float cover = 0.0;
#ifdef MESHLETS
    // As meshlet-viewer's: the triangles' lines, lighter, then the meshlets' outlines, black, over them.
    float around = 0.0;
    for (int i = 0; i < 3; i++) {
      if (uOutline) cover = max(cover, lineCover(d[i], pixel[i], 0.5 * uLineWidth));
      if (uMeshletWidth > 0.0 && (vEdges & (8 << i)) != 0) around = max(around, lineCover(d[i], pixel[i], 0.5 * uMeshletWidth));
    }
    color = mix(color, uWireColor, 0.75 * cover) * (1.0 - around);
#else
    for (int i = 0; i < 3; i++) if ((vEdges & (1 << i)) != 0) cover = max(cover, lineCover(d[i], pixel[i], 0.5 * uLineWidth)); // half from each side of a shared edge
    color = mix(color, uWireColor, cover);
#endif
  }
  outColor = vec4(color, 1.0);
}
`;
