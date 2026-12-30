// Point clouds.
"use strict";
Shaders["gl-points-vertex"] = `
uniform mat3 uR;
uniform vec3 uT;
uniform vec4 uLens;
uniform vec2 uSize;
uniform float uNear;
uniform float uPointRadius;  // a typical point's, in world units
uniform int uShape;
in vec3 aPosition;            // a point's, one each instance
in vec4 aColor;
in vec4 aNormal;              // 0 where the file has none
in float aRadius;             // over the typical one
out vec2 vUv;
out vec3 vColor, vNormal, vCenter;
out float vRadius;

void main() {
  vec3 t = uR * aPosition + uT;
  // A square facing the camera, or across a surfel's normal, at least 1.5 pixels across.
  float radius = max(uPointRadius * aRadius, 0.75 * t.z / uLens.x);
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vUv = corner;
  vColor = aColor.rgb;
  vNormal = aNormal.xyz;
  vCenter = t;
  vRadius = radius;
  vec3 c = vec3(t.xy + corner * radius, t.z);
  if (uShape == 3 && dot(aNormal.xyz, aNormal.xyz) > 0.25) {
    vec3 n = normalize(uR * aNormal.xyz), a = normalize(cross(n, abs(n.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
    vCenter = c = t + radius * (corner.x * a + corner.y * cross(n, a));  // where on the surfel the pixel is
  }
  vec2 pixel = uLens.xy * c.xy + uLens.zw * c.z;
  gl_Position = vec4(pixel.x / uSize.x * 2.0 - c.z, c.z - pixel.y / uSize.y * 2.0, c.z - 2.0 * uNear, c.z);
}
`;
Shaders["gl-points-fragment"] = `
uniform mat3 uR;
uniform vec2 uDepthRange;
uniform int uMode;
uniform bool uOutline, uHasColor;
uniform float uLineWidth;  // the ring's width, in world units
uniform float uNear;
uniform int uShape;        // 0 a disc, 1 a right cone under each point (its tip the point, toward the camera's plane), 2 a sphere, 3 a surfel
in vec2 vUv;
in vec3 vColor, vNormal, vCenter;
in float vRadius;
out vec4 outColor;

void main() {
  float r2 = dot(vUv, vUv), r = sqrt(r2), pixel = fwidth(r) * vRadius;  // before the discard, as derivatives need
  if (r2 > 1.0) discard;
  // A cone's surface is as far behind its tip as it is out from its axis (45°): where cones meet, the nearer wins. A
  // sphere's front is in front of its center: spheres meet where they intersect.
  float z = vCenter.z + (uShape == 1 ? r * vRadius : uShape == 2 ? -sqrt(max(0.0, 1.0 - r2)) * vRadius : 0.0);
  // As the vertex shader's projection has it at the disc. A surfel's sinks a little toward its edge, so of those that overlap in
  // one surface the one with the nearest center shows, whatever their order.
  gl_FragDepth = 1.0 - uNear / (uShape == 3 ? z + 0.1 * r2 * vRadius : z);
  // As the camera sees it: the file's normal, turned toward the eye, else a sphere's or the cone's.
  vec3 n;
  if (dot(vNormal, vNormal) > 0.25) { n = normalize(uR * vNormal); if (dot(n, vCenter) > 0.0) n = -n; }
  else if (uShape == 1) n = r > 1e-4 ? normalize(vec3(vUv / r, -1.0)) : vec3(0.0, 0.0, -1.0);
  else n = vec3(vUv, -sqrt(1.0 - r2));
  vec3 color;
  if (uMode == 2) color = 0.5 + 0.5 * (n * uR);  // in world space
  else if (uMode == 3) color = turbo(1.0 - (z - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
  else if (uMode == 0 && uHasColor) color = vColor;
  else color = matcap(n);
  if (uOutline) color = mix(color, uWireColor, lineCover((1.0 - r) * vRadius, pixel, uLineWidth));
  outColor = vec4(color, 1.0);
}
`;
