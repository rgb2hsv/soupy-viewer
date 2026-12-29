// The capture's cameras: lines and balls.
"use strict";
Shaders["gl-overlay-vertex"] = `
// The capture's cameras: an instance is a line, uLinePixels wide, or a ball (where aFrom.w, its radius, is more than 0).
uniform mat3 uR;
uniform vec3 uT;
uniform vec4 uLens;
uniform vec2 uSize;
uniform float uNear, uLinePixels;
in vec4 aFrom;
in vec3 aTo, aColor;
out vec2 vUv;
flat out vec3 vColor;
flat out int vBall;

void place(vec2 pixel, float z) {
  gl_Position = vec4((pixel.x / uSize.x * 2.0 - 1.0) * z, (1.0 - pixel.y / uSize.y * 2.0) * z, z - 2.0 * uNear, z);
}
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  float near = uNear * 1.001;
  vUv = corner;
  vColor = aColor;
  vBall = aFrom.w > 0.0 ? 1 : 0;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec3 a = uR * aFrom.xyz + uT;
  if (vBall == 1) {
    if (a.z < near) return;
    float radius = clamp(aFrom.w * uLens.x / a.z, uLinePixels, 4.0 * uLinePixels); // 2 to 8 times as wide as the lines
    place(uLens.xy * a.xy / a.z + uLens.zw + corner * radius, a.z);
    return;
  }
  vec3 b = uR * aTo + uT;
  if (a.z < near && b.z < near) return;
  if (a.z < near) a = mix(a, b, (near - a.z) / (b.z - a.z));
  else if (b.z < near) b = mix(b, a, (near - b.z) / (a.z - b.z));
  vec2 p = uLens.xy * a.xy / a.z + uLens.zw, q = uLens.xy * b.xy / b.z + uLens.zw, along = q - p;
  float size = length(along);
  along = size > 1e-6 ? along / size : vec2(1.0, 0.0);
  vec2 side = vec2(-along.y, along.x) * corner.y * 0.5 * uLinePixels;
  if (corner.x < 0.0) place(p + side, a.z); else place(q + side, b.z);
}
`;
Shaders["gl-overlay-fragment"] = `
in vec2 vUv;
flat in vec3 vColor;
flat in int vBall;
out vec4 outColor;
void main() {
  float light = 1.0, r2 = dot(vUv, vUv);
  if (vBall == 1) {
    if (r2 > 1.0) discard;
    light = 0.3 + 0.7 * max(dot(vec3(vUv.x, -vUv.y, sqrt(1.0 - r2)), normalize(vec3(0.3, 0.5, 1.0))), 0.0); // as the viewer's
  }
  outColor = vec4(vColor * light, 2.0); // where it shows, alpha stays above 1: the gaps' fill leaves it alone
}
`;
