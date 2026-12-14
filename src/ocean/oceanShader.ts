// GLSL for the ocean surface. The Gerstner sum here MUST mirror
// WaveModel.ts (same sign conventions, same packing of uWaveA/uWaveB).

import { WAVE_COUNT } from './WaveModel';

const common = /* glsl */ `
#define WAVE_COUNT ${WAVE_COUNT}
uniform vec4 uWaveA[WAVE_COUNT]; // dirX, dirZ, k, amplitude
uniform vec4 uWaveB[WAVE_COUNT]; // qa, phase, omega, steepness
uniform vec3 uCamPos;
`;

export const oceanVertex = /* glsl */ `
${common}
varying vec3 vWorld;
varying vec2 vP0;
varying float vJacobian;
varying float vCrest;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec2 p0 = wp.xz;
  float dist = length(p0 - uCamPos.xz);
  // Local grid spacing grows with distance (see Ocean.ts); waves that the grid
  // can't resolve are faded out to avoid aliasing. Normals still get them.
  float spacing = max(0.5, dist * 0.055);

  vec3 disp = vec3(0.0);
  float sxx = 0.0, szz = 0.0, sxz = 0.0;
  for (int i = 0; i < WAVE_COUNT; i++) {
    vec4 A = uWaveA[i];
    vec4 B = uWaveB[i];
    float lambda = 6.2831853 / A.z;
    float fade = clamp((lambda / spacing - 3.0) / 3.0, 0.0, 1.0);
    float th = A.z * dot(A.xy, p0) + B.y;
    float s = sin(th), c = cos(th);
    float a = A.w * fade, qa = B.x * fade;
    disp.x -= A.x * qa * s;
    disp.z -= A.y * qa * s;
    disp.y += a * c;
    float qkc = qa * A.z * c;
    sxx += A.x * A.x * qkc;
    szz += A.y * A.y * qkc;
    sxz += A.x * A.y * qkc;
  }
  // Jacobian of the horizontal displacement: < ~0.4 means water is bunching
  // up hard — that's where whitecaps form.
  vJacobian = (1.0 - sxx) * (1.0 - szz) - sxz * sxz;
  vCrest = disp.y;
  wp.xyz += disp;
  vWorld = wp.xyz;
  vP0 = p0;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const oceanFragment = /* glsl */ `
${common}
uniform samplerCube uEnv;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uDeepColor;
uniform vec3 uScatterColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uTime;
uniform float uHs;        // significant wave height (m)
uniform vec2 uWindDir;
uniform float uWindSpeed;
uniform float uFoamAmount;
uniform float uEnvIntensity;

varying vec3 vWorld;
varying vec2 vP0;
varying float vJacobian;
varying float vCrest;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.07 + 13.1; a *= 0.5; }
  return s;
}

void main() {
  vec3 toCam = uCamPos - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;

  // ---- per-pixel normal from the full Gerstner set -----------------------
  // Pixel footprint in world space; waves shorter than ~2 pixels are faded.
  float footprint = max(length(fwidth(vP0)), 0.001);
  float sx = 0.0, sz = 0.0, sxx = 0.0, szz = 0.0, sxz = 0.0;
  for (int i = 0; i < WAVE_COUNT; i++) {
    vec4 A = uWaveA[i];
    vec4 B = uWaveB[i];
    float lambda = 6.2831853 / A.z;
    float fade = clamp(lambda / footprint * 0.25 - 0.5, 0.0, 1.0);
    float th = A.z * dot(A.xy, vP0) + B.y;
    float s = sin(th), c = cos(th);
    float ak = A.w * A.z * fade;
    sx += A.x * ak * s;
    sz += A.y * ak * s;
    float qkc = B.x * A.z * c * fade;
    sxx += A.x * A.x * qkc;
    szz += A.y * A.y * qkc;
    sxz += A.x * A.y * qkc;
  }
  vec3 tx = vec3(1.0 - sxx, -sx, -sxz);
  vec3 tz = vec3(-sxz, -sz, 1.0 - szz);
  vec3 N = normalize(cross(tz, tx));

  // ---- capillary detail: drifting noise ripples (no regular interference) ----
  float rippleStrength = 0.35 + 0.65 * clamp(uWindSpeed / 15.0, 0.0, 1.0);
  vec2 dN = vec2(0.0);
  for (int j = 0; j < 3; j++) {
    float fj = float(j);
    float scale = 0.18 * pow(2.6, fj);           // features ~5 m, 2 m, 0.8 m
    float fade = clamp((1.0 / scale) / footprint * 0.25 - 0.5, 0.0, 1.0);
    if (fade <= 0.0) continue;
    vec2 q = vWorld.xz * scale + uWindDir * uTime * (0.35 + fj * 0.3) + fj * 17.3;
    float e = 0.08;
    float h0 = vnoise(q), hx = vnoise(q + vec2(e, 0.0)), hz = vnoise(q + vec2(0.0, e));
    dN += vec2(hx - h0, hz - h0) / e * fade * rippleStrength * 0.12 / (1.0 + fj * 0.5);
  }
  N = normalize(N + vec3(-dN.x, 0.0, -dN.y));
  // Avoid back-facing normals at grazing angles (they'd shade black).
  float ndv = dot(N, V);
  if (ndv < 0.02) { N = normalize(N + V * (0.02 - ndv)); ndv = 0.02; }

  // ---- reflection -------------------------------------------------------------
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 refl = textureCube(uEnv, R).rgb * uEnvIntensity;
  float F = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  F = min(F, 0.85);

  // Sun glitter: tight highlight + broad sheen.
  vec3 L = normalize(uSunDir);
  float sunUp = smoothstep(0.0, 0.08, L.y);
  float rl = max(dot(R, L), 0.0);
  vec3 spec = uSunColor * (pow(rl, 900.0) * 60.0 + pow(rl, 90.0) * 1.2) * sunUp;

  // ---- water body + subsurface scattering ---------------------------------------
  vec3 body = uDeepColor * (0.25 + 0.75 * max(L.y, 0.0) + 0.05);
  // Light passing through thin wave crests, seen against the sun.
  float crestH = clamp(vCrest / max(uHs * 0.5, 0.15), 0.0, 1.5);
  float back = pow(max(dot(V, -vec3(L.x, 0.0, L.z) + vec3(0.0, 0.3, 0.0)), 0.0), 3.0);
  float sss = (0.25 + crestH * 0.9) * (0.4 + back) * max(L.y, 0.0);
  body += uScatterColor * uSunColor * sss * (1.0 - 0.6 * N.y) * 1.2;
  body += uScatterColor * uSunColor * 0.06 * max(dot(N, L), 0.0);

  vec3 col = mix(body, refl, F) + spec * (1.0 - 0.5 * uFoamAmount);

  // ---- foam --------------------------------------------------------------------
  // Whitecaps where the surface converges (low Jacobian) and on high crests.
  float jFoam = smoothstep(1.0 - 0.55 * uFoamAmount, 0.25, vJacobian) * (0.3 + 0.7 * uFoamAmount);
  jFoam *= smoothstep(0.35, 0.65, fbm(vWorld.xz * 0.06 + uWindDir * uTime * 0.05)) * 1.6;
  float crestFoam = smoothstep(0.7, 1.3, crestH) * uFoamAmount;
  float n = fbm(vWorld.xz * 0.35 + uWindDir * uTime * 0.4);
  float n2 = fbm(vWorld.xz * 1.7 - uWindDir * uTime * 0.25);
  float foam = clamp((jFoam + crestFoam) * (n * 1.3 + n2 * 0.6) - 0.25, 0.0, 1.0);
  // Gale-force spindrift: long streaks of foam aligned with the wind.
  vec2 wf = vec2(dot(vWorld.xz, uWindDir), dot(vWorld.xz, vec2(-uWindDir.y, uWindDir.x)));
  float streak = fbm(vec2(wf.x * 0.025 - uTime * 0.3, wf.y * 0.45));
  foam = max(foam, smoothstep(0.55, 0.85, streak) * smoothstep(0.55, 1.0, uFoamAmount) * 0.6 * n);
  foam *= 1.0 - smoothstep(600.0, 3000.0, dist);
  vec3 foamCol = vec3(0.92, 0.95, 0.97) * (0.25 + 0.75 * max(L.y, 0.05)) + refl * 0.15;
  col = mix(col, foamCol, foam * 0.9);

  // ---- atmosphere --------------------------------------------------------------
  float fog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
  col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
