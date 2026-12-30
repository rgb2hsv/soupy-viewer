#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#extension GL_EXT_demote_to_helper_invocation : require
#include "common.glsl"
#include "environment.glsl"
// glTF models: the light and the material, as in the page's shaders/webgl/model.js.
layout(push_constant) uniform Draw { int matrixAt, morphAt, targets, weightsAt, vertices, topology, skinned, material, lightsAt, lights; } D;
#define uMatrixAt D.matrixAt
#define uMorphAt D.morphAt
#define uTargets D.targets
#define uWeightsAt D.weightsAt
#define uVertices D.vertices
#define uTopology D.topology
#define uSkinned (D.skinned != 0)
#define uLightsAt D.lightsAt
#define uLights D.lights
layout(location = 0) in vec3 vWorld;
layout(location = 1) in vec3 vNormal;
layout(location = 2) in vec3 vBary;
layout(location = 3) in vec4 vTangent;
layout(location = 4) in vec4 vUv;
layout(location = 5) in vec4 vColor;
layout(location = 6) in float vDepth;
layout(location = 7) flat in float vOwn;
layout(location = 0) out vec4 outColor;

layout(std430, set = 0, binding = 2) readonly buffer Materials { vec4 materials[]; }; // 15 each, as formats/gltf.cpp has them
#define uMaterial(k) materials[D.material * 15 + (k)]
layout(set = 0, binding = 4) uniform sampler2D uBase;
layout(set = 0, binding = 5) uniform sampler2D uSurface;
layout(set = 0, binding = 6) uniform sampler2D uNormalMap;
layout(set = 0, binding = 7) uniform sampler2D uOcclusion;
layout(set = 0, binding = 8) uniform sampler2D uEmissive;

vec2 uvOf(int k) {
  vec4 a = uMaterial(5 + 2 * k), b = uMaterial(6 + 2 * k);
  vec3 uv = vec3(a.w < 0.5 ? vUv.xy : vUv.zw, 1.0);
  return vec2(dot(a.xyz, uv), dot(b.xyz, uv));
}
bool has(int k) { return uMaterial(6 + 2 * k).w > 0.5; }

// The studio: a sky and a ground that meet at the horizon, and three soft lamps, each a color * exp(sharpness * (cos - 1)) around where it is.
const vec3 Middle = vec3(0.29, 0.295, 0.305), Half = vec3(0.16, 0.17, 0.185);
const vec4 Lamps[3] = vec4[3](vec4(-0.476731, 0.667424, 0.572078, 30.0), vec4(0.835505, 0.245737, 0.491473, 10.0), vec4(0.303046, 0.505076, -0.808122, 25.0));
const vec3 LampColors[3] = vec3[3](vec3(8.0, 7.7, 7.2), vec3(1.2, 1.35, 1.6), vec3(4.6, 4.8, 5.0));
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
void main() {
  vec4 base = uMaterial(0) * vColor;
  if (has(0)) base *= texture(uBase, uvOf(0));
  int alphaMode = int(uMaterial(3).z + 0.5);
  bool glossy = uMaterial(3).y > 0.5, unlit = uMaterial(3).x > 0.5;
  if (uMode != 16 && (alphaMode == 1 && base.a < uMaterial(1).w || alphaMode == 2 && uMode != 0 && base.a < 0.05)) demote;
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
      m.xy *= uMaterial(2).z;
      n = normalize(m.x * t + m.y * b + m.z * n);
    }
    if (!gl_FrontFacing) n = -n;
  }

  // The material here. An unlit one has only its color.
  vec4 surface = has(1) ? texture(uSurface, uvOf(1)) : vec4(1.0);
  vec3 zero, diffuse, own = uMaterial(1).rgb; // what's reflected straight on, the matte color, and the light it gives off
  float rough, metal = 0.0, occlusion = has(3) ? 1.0 + uMaterial(2).w * (texture(uOcclusion, uvOf(3)).r - 1.0) : 1.0;
  if (has(4)) own *= texture(uEmissive, uvOf(4)).rgb;
  if (glossy) {
    zero = uMaterial(4).rgb * surface.rgb;
    rough = 1.0 - uMaterial(2).y * surface.a;
    diffuse = base.rgb * (1.0 - max(zero.r, max(zero.g, zero.b)));
  } else {
    metal = clamp(uMaterial(2).x * surface.b, 0.0, 1.0);
    rough = uMaterial(2).y * surface.g;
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
    if (alpha <= randomDither(gl_FragCoord.xy - 0.5, vOwn)) demote; // how see-through it is comes from how many of its pixels are there
    alpha = 1.0;
  }
  outColor = vec4(color * alpha, alpha);
}
