// glTF models. With DEFORM defined, those with skins or morph targets.
"use strict";
Shaders["gl-model-vertex"] = `
uniform mat3 uR;
uniform vec3 uT;
uniform vec4 uLens;
uniform vec2 uSize;
uniform float uNear;
uniform sampler2D uPose;   // 3 texels a matrix, its rows, for each node and then each joint; the targets' weights; 4 a light
uniform int uMatrixAt;
in vec3 aPosition;
in vec4 aNormal;           // 0 where the file has none
in vec4 aTangent;          // in w which way the bitangent goes, or 0 where the file has none
in vec4 aUv;               // both sets
in vec4 aColor;
out vec3 vWorld, vNormal, vBary;
out vec4 vTangent, vUv, vColor;
out float vDepth;
flat out float vOwn; // the triangle's, for its dithering
#ifdef DEFORM
in uvec4 aJoints;
in vec4 aWeights;
in uint aVertex;
uniform highp sampler2D uMorphs; // what each target adds to each vertex: its position, normal and tangent
uniform bool uSkinned;
uniform int uMorphAt, uTargets, uWeightsAt, uVertices;
vec3 morph(int texel) { return texelFetch(uMorphs, ivec2(texel & 4095, texel >> 12), 0).xyz; }
#endif
vec4 pose(int texel) { return texelFetch(uPose, ivec2(texel & 1023, texel >> 10), 0); }

void main() {
  vec3 p = aPosition, n = aNormal.xyz, t = aTangent.xyz;
  vec4 r0 = pose(uMatrixAt), r1 = pose(uMatrixAt + 1), r2 = pose(uMatrixAt + 2);
#ifdef DEFORM
  for (int k = 0; k < uTargets; k++) {
    float w = pose(uWeightsAt + (k >> 2))[k & 3];
    int from = uMorphAt + (k * uVertices + int(aVertex)) * 3;
    if (w != 0.0) { p += w * morph(from); n += w * morph(from + 1); t += w * morph(from + 2); }
  }
  if (uSkinned) {
    r0 = r1 = r2 = vec4(0.0);
    for (int k = 0; k < 4; k++) {
      int at = uMatrixAt + 3 * int(aJoints[k]);
      if (aWeights[k] > 0.0) { r0 += aWeights[k] * pose(at); r1 += aWeights[k] * pose(at + 1); r2 += aWeights[k] * pose(at + 2); }
    }
  }
#endif
  vec4 at = vec4(p, 1.0);
  vWorld = vec3(dot(r0, at), dot(r1, at), dot(r2, at));
  // Normals go by the inverse's transpose, which the rows' cross products are but for the determinant.
  vec3 c0 = cross(r1.xyz, r2.xyz), c1 = cross(r2.xyz, r0.xyz), c2 = cross(r0.xyz, r1.xyz);
  float side = dot(r0.xyz, c0) < 0.0 ? -1.0 : 1.0;
  vec3 normal = side * vec3(dot(c0, n), dot(c1, n), dot(c2, n)), tangent = vec3(dot(r0.xyz, t), dot(r1.xyz, t), dot(r2.xyz, t));
  vNormal = dot(normal, normal) > 0.0 ? normalize(normal) : vec3(0.0);
  vTangent = dot(tangent, tangent) > 0.0 ? vec4(normalize(tangent), aTangent.w * side) : vec4(0.0);
  vUv = aUv;
  vColor = aColor;
  vOwn = float(gl_VertexID / 3 & 4095);
  int corner = gl_VertexID % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  vec3 c = uR * vWorld + uT;
  vDepth = c.z;
  vec2 pixel = uLens.xy * c.xy + uLens.zw * c.z; // as the meshes'
  gl_Position = vec4(pixel.x / uSize.x * 2.0 - c.z, c.z - pixel.y / uSize.y * 2.0, c.z - 2.0 * uNear, c.z);
  gl_PointSize = 1.0;
}
`;
// How bright colors become ones to show, and an environment map's light: the background's too (gl-resolve-fragment).
Shaders["gl-environment"] = `
// The file's environment map, if it has one: 12 texels of the pose from uEnvironmentAt on, as environmentTexels has them.
uniform samplerCube uEnvironment;
uniform int uEnvironmentAt;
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
`;
// The light and the material, as in webgpu/model.js and the C++ viewer's shaders/model.frag.
Shaders["gl-model-fragment"] = `
uniform mat3 uR;
uniform vec3 uEye;
uniform vec2 uSize, uDepthRange;
uniform int uMode, uTopology;    // the topology: 0 triangles, 1 lines, 2 points
uniform bool uOutline;
uniform float uLineWidth;
uniform sampler2D uPose;
uniform int uLightsAt, uLights;
uniform vec4 uMaterial[15];      // as formats/gltf.js has it
uniform sampler2D uBase, uSurface, uNormalMap, uOcclusion, uEmissive;
in vec3 vWorld, vNormal, vBary;
in vec4 vTangent, vUv, vColor;
in float vDepth;
flat in float vOwn;
uniform bool uOpaque;            // what's see-through is dithered
out vec4 outColor;

vec4 pose(int texel) { return texelFetch(uPose, ivec2(texel & 1023, texel >> 10), 0); }
vec2 uvOf(int k) {
  vec4 a = uMaterial[5 + 2 * k], b = uMaterial[6 + 2 * k];
  vec3 uv = vec3(a.w < 0.5 ? vUv.xy : vUv.zw, 1.0);
  return vec2(dot(a.xyz, uv), dot(b.xyz, uv));
}
bool has(int k) { return uMaterial[6 + 2 * k].w > 0.5; }

// The studio: a sky and a ground that meet at the horizon, and three soft lamps, each a color * exp(sharpness * (cos - 1)) around where it is.
const vec3 Middle = vec3(0.29, 0.295, 0.305), Half = vec3(0.16, 0.17, 0.185);
const vec4 Lamps[3] = vec4[](vec4(-0.476731, 0.667424, 0.572078, 30.0), vec4(0.835505, 0.245737, 0.491473, 10.0), vec4(0.303046, 0.505076, -0.808122, 25.0));
const vec3 LampColors[3] = vec3[](vec3(8.0, 7.7, 7.2), vec3(1.2, 1.35, 1.6), vec3(4.6, 4.8, 5.0));
// What a white matte surface gives back of it. The cosine is about 1.17 exp(2.133 (cos - 1)), and a product of two such has a known integral.
vec3 studioDiffuse(vec3 n) {
  vec3 sum = Middle + Half * (0.667 * n.y);
  for (int k = 0; k < 3; k++) {
    float l = length(Lamps[k].w * Lamps[k].xyz + 2.133 * n);
    sum += LampColors[k] * (2.34 * exp(l - Lamps[k].w - 2.133) / l);
  }
  return sum;
}
// What a mirror as rough as a (roughness squared) shows toward r: each lamp, blurred by the highlight's own shape.
vec3 studioSpecular(vec3 r, float a) {
  float own = 0.5 / (a * a), wide = 0.08 + a;
  vec3 sum = Middle + Half * (r.y / sqrt(r.y * r.y + wide * wide));
  for (int k = 0; k < 3; k++) {
    float share = own / (Lamps[k].w + own);
    sum += LampColors[k] * (share * exp(Lamps[k].w * share * (dot(r, Lamps[k].xyz) - 1.0)) / (1.0 - exp(-2.0 * own)));
  }
  return sum;
}
`+ Shaders["gl-environment"] +`
void main() {
  vec4 base = uMaterial[0] * vColor;
  if (has(0)) base *= texture(uBase, uvOf(0));
  int alphaMode = int(uMaterial[3].z + 0.5);
  bool glossy = uMaterial[3].y > 0.5, unlit = uMaterial[3].x > 0.5;
  if (uMode != 16 && (alphaMode == 1 && base.a < uMaterial[1].w || alphaMode == 2 && uMode != 0 && base.a < 0.05)) discard;
  float alpha = alphaMode == 2 && uMode == 0 ? clamp(base.a, 0.0, 1.0) : 1.0;

  vec3 wx = dFdx(vWorld), wy = dFdy(vWorld), toEye = normalize(uEye - vWorld), n = vNormal;
  if (uTopology != 0) n = dot(n, n) > 0.25 ? normalize(n) : toEye;
  else {
    bool given = dot(n, n) > 0.25;
    if (given) n = normalize(n);
    else { // flat, by its front as the given ones are
      n = normalize(cross(wx, wy));
      if ((dot(n, toEye) < 0.0) == gl_FrontFacing) n = -n;
    }
    if (has(2)) {
      vec2 uv = uvOf(2), ux = dFdx(uv), uy = dFdy(uv);
      vec3 t = vTangent.xyz, b;
      if (given && abs(vTangent.w) > 0.5) { t = normalize(t - n * dot(n, t)); b = cross(n, t) * sign(vTangent.w); }
      else {
        // Along the texture's u, and against its v, from how both change on the screen.
        float d = ux.x * uy.y - uy.x * ux.y;
        vec3 u = (uy.y * wx - ux.y * wy) * sign(d), v = (uy.x * wx - ux.x * wy) * sign(d);
        u -= n * dot(n, u);
        t = dot(u, u) > 0.0 ? normalize(u) : normalize(cross(n, abs(n.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0)));
        b = cross(n, t);
        if (dot(b, v) < 0.0) b = -b;
      }
      vec3 m = texture(uNormalMap, uv).xyz * 2.0 - 1.0;
      m.xy *= uMaterial[2].z;
      n = normalize(m.x * t + m.y * b + m.z * n);
    }
    if (!gl_FrontFacing) n = -n;
  }

  // The material here. An unlit one has only its color.
  vec4 surface = has(1) ? texture(uSurface, uvOf(1)) : vec4(1.0);
  vec3 zero, diffuse, own = uMaterial[1].rgb; // what's reflected straight on, the matte color, and the light it gives off
  float rough, metal = 0.0, occlusion = has(3) ? 1.0 + uMaterial[2].w * (texture(uOcclusion, uvOf(3)).r - 1.0) : 1.0;
  if (has(4)) own *= texture(uEmissive, uvOf(4)).rgb;
  if (glossy) {
    zero = uMaterial[4].rgb * surface.rgb;
    rough = 1.0 - uMaterial[2].y * surface.a;
    diffuse = base.rgb * (1.0 - max(zero.r, max(zero.g, zero.b)));
  } else {
    metal = clamp(uMaterial[2].x * surface.b, 0.0, 1.0);
    rough = uMaterial[2].y * surface.g;
    zero = mix(vec3(0.04), base.rgb, metal);
    diffuse = base.rgb * (1.0 - metal);
  }
  if (unlit) { metal = 0.0; rough = occlusion = 1.0; zero = own = vec3(0.0); }

  vec3 color;
  if (uMode == 1) color = matcap(normalize(uR * n));
  else if (uMode == 2) color = 0.5 + 0.5 * n;
  else if (uMode == 3) color = turbo(1.0 - (vDepth - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
  // What the material has (ModelViews), as it is: numbers from black to white, and colors as they're shown, however bright.
  else if (uMode == 10) color = encode(clamp(base.rgb, 0.0, 1.0));
  else if (uMode == 11) color = vec3(metal);
  else if (uMode == 12) color = vec3(clamp(rough, 0.0, 1.0));
  else if (uMode == 13) color = encode(clamp(zero, 0.0, 1.0));
  else if (uMode == 14) color = vec3(clamp(occlusion, 0.0, 1.0));
  else if (uMode == 15) color = encode(max(own, 0.0) / max(1.0, max(own.r, max(own.g, own.b))));
  else if (uMode == 16) color = vec3(alphaMode == 0 ? 1.0 : clamp(base.a, 0.0, 1.0));
  else if (uMode == 17) color = has(2) ? texture(uNormalMap, uvOf(2)).xyz : vec3(0.5, 0.5, 1.0);
  else if (uMode == 18) color = vec3(fract(vUv.xy), 0.0);
  else if (unlit) color = encode(clamp(base.rgb, 0.0, 1.0));
  else {
    rough = clamp(rough, 0.045, 1.0);
    float a = rough * rough, facing = clamp(dot(n, toEye), 0.001, 1.0);
    // Karis's fit of how much of a rough mirror's light comes back, and what bounces more than once (Fdez-Aguera).
    vec4 q = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
    float g = min(q.x * q.x, exp2(-9.28 * facing)) * q.x + q.y;
    vec2 ab = vec2(-1.04, 1.04) * g + q.zw;
    vec3 single = zero * ab.x + ab.y, mean = zero + (1.0 - zero) / 21.0;
    float rest = 1.0 - ab.x - ab.y;
    vec3 more = single * mean * rest / (1.0 - mean * rest);
    vec3 mirrored = reflect(-toEye, n), shown = uEnvironmentAt > 0 ? environmentToward(mirrored, rough) : studioSpecular(mirrored, a), around = uEnvironmentAt > 0 ? environmentDiffuse(n) : studioDiffuse(n);
    vec3 light = single * shown + (more + diffuse * max(1.0 - single - more, 0.0)) * around;
    light *= occlusion;
    // The file's own lights.
    for (int k = 0; k < uLights; k++) {
      int at = uLightsAt + 4 * k;
      vec4 place = pose(at), way = pose(at + 1), cone = pose(at + 3);
      vec3 l = -way.xyz, shine = pose(at + 2).rgb;
      if (place.w > 0.5) {
        l = place.xyz - vWorld;
        float d2 = max(dot(l, l), 1e-8);
        l /= sqrt(d2);
        shine /= d2;
        if (way.w > 0.0) { float s = d2 / (way.w * way.w); shine *= clamp(1.0 - s * s, 0.0, 1.0); }
        if (place.w > 1.5) { float s = clamp(-dot(way.xyz, l) * cone.x + cone.y, 0.0, 1.0); shine *= s * s; }
      }
      float nl = dot(n, l);
      if (nl <= 0.0) continue;
      vec3 h = normalize(l + toEye);
      float nh = clamp(dot(n, h), 0.0, 1.0), aa = a * a, e = nh * nh * (aa - 1.0) + 1.0;
      vec3 f = zero + (1.0 - zero) * pow(1.0 - clamp(dot(toEye, h), 0.0, 1.0), 5.0);
      float smith = 0.5 / max(nl * sqrt(facing * facing * (1.0 - aa) + aa) + facing * sqrt(nl * nl * (1.0 - aa) + aa), 1e-6);
      light += nl * shine * (f * (smith * aa / (Pi * e * e)) + (1.0 - f) * diffuse / Pi);
    }
    color = encode(clamp(toneMap(light + own), 0.0, 1.0));
  }
  if (uOutline && uTopology == 0) {
    // As the meshes' lines.
    float a = dot(wx, wx), b = dot(wx, wy), c = dot(wy, wy), det = max(a * c - b * b, 1e-30);
    vec3 bx = dFdx(vBary), by = dFdy(vBary), altitude = inversesqrt(max((c * bx * bx - 2.0 * b * bx * by + a * by * by) / det, vec3(1e-30)));
    vec3 d = vBary * altitude, pixel = fwidth(vBary) * altitude;
    float cover = 0.0;
    for (int i = 0; i < 3; i++) cover = max(cover, lineCover(d[i], pixel[i], 0.5 * uLineWidth));
    color = mix(color, uWireColor, cover);
    alpha = max(alpha, cover);
  }
  if (uOpaque && alpha < 1.0) {
    if (alpha <= randomDither(vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) - 0.5, vOwn)) discard; // how see-through it is comes from how many of its pixels are there
    alpha = 1.0;
  }
  outColor = vec4(color * alpha, alpha);
}
`;
