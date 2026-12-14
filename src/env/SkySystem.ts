// Sky dome, sun/moon lights, fog and the reflection cube map the ocean samples.
// Everything is driven by two inputs: time of day and weather (cloud/storm).

import * as THREE from 'three';
import { clamp, smoothstep } from '../core/math';

const skyVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww; // pin to the far plane
}`;

const skyFragment = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform float uCloudCover;
uniform float uStorm;
uniform float uNight;
uniform float uTime;
uniform vec2 uWind;
varying vec3 vDir;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 7.7; a *= 0.5; }
  return s;
}

void main() {
  vec3 d = normalize(vDir);
  vec3 L = normalize(uSunDir);
  float h = max(d.y, 0.0);
  vec3 col = mix(uHorizon, uZenith, pow(h, 0.45));

  float sd = max(dot(d, L), 0.0);
  float sunVis = smoothstep(-0.1, 0.02, L.y);
  col += uSunColor * (pow(sd, 6.0) * 0.18 + pow(sd, 80.0) * 0.6) * sunVis * (1.0 - 0.8 * uStorm);

  // Stars (only at night, only above the horizon).
  if (uNight > 0.01 && d.y > 0.0) {
    vec3 cell = floor(d * 280.0);
    float st = hash3(cell);
    float twinkle = 0.6 + 0.4 * sin(uTime * 3.0 + st * 50.0);
    col += vec3(0.9, 0.95, 1.0) * step(0.9975, st) * twinkle * uNight * (1.0 - uCloudCover) * 1.5;
  }

  // Sun disc (or moon disc opposite).
  float disc = smoothstep(0.99955, 0.9998, sd);
  vec3 M = -L;
  float moon = smoothstep(0.99935, 0.99965, max(dot(d, M), 0.0));

  // Clouds: a single fbm layer projected onto a plane overhead.
  float cloud = 0.0;
  if (d.y > 0.0) {
    vec2 uv = d.xz / (d.y + 0.12) * 0.9 + uWind * uTime * 0.004;
    float n = fbm(uv);
    float cov = mix(0.75, 0.25, uCloudCover);
    cloud = smoothstep(cov, cov + 0.25, n) * smoothstep(0.0, 0.12, d.y);
    float lit = 0.55 + 0.45 * fbm(uv * 2.0 + L.xz * 0.5);
    vec3 cloudCol = mix(vec3(1.0), vec3(0.35, 0.37, 0.4), uStorm) * (0.15 + 0.85 * sunVis) * lit;
    cloudCol += uSunColor * pow(sd, 4.0) * 0.4 * sunVis;
    cloudCol = mix(cloudCol, uHorizon * 1.2, uNight * 0.8);
    col = mix(col, cloudCol, cloud * 0.95);
  }
  col += uSunColor * disc * 25.0 * sunVis * (1.0 - cloud);
  col += vec3(0.8, 0.85, 0.9) * moon * 3.0 * uNight * (1.0 - cloud);

  // Haze towards the horizon, solid fog colour below it.
  float haze = exp(-max(d.y, 0.0) * mix(14.0, 5.0, uStorm));
  col = mix(col, uFogColor, haze * 0.85);
  if (d.y < 0.0) col = uFogColor;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const C = (hex: string) => new THREE.Color(hex);
// Palettes (sRGB hex → linear via THREE.Color).
const DAY = { zenith: C('#2f6fc4'), horizon: C('#b9d4ea'), sun: C('#fff3e0') };
const DUSK = { zenith: C('#2b3a6b'), horizon: C('#f2955a'), sun: C('#ff9a4d') };
const NIGHT = { zenith: C('#08122a'), horizon: C('#1c2b45'), sun: C('#9fb6d8') };
const STORM = { zenith: C('#3c434c'), horizon: C('#6e767e') };

export class SkySystem {
  readonly sky: THREE.Mesh;
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  readonly hemi = new THREE.HemisphereLight(0xbfd8ff, 0x1d3340, 0.8);
  readonly sunDir = new THREE.Vector3(0, 1, 0);
  readonly sunColor = new THREE.Color();
  /** Dominant light for water glitter: the sun by day, the moon by night. */
  readonly lightDir = new THREE.Vector3(0, 1, 0);
  readonly lightColor = new THREE.Color();
  readonly fogColor = new THREE.Color();
  readonly fog = new THREE.FogExp2(0xffffff, 0.00004);
  readonly material: THREE.ShaderMaterial;
  /** 0 at day, 1 at full night. */
  night = 0;

  // Reflection probe: renders only the sky into a small cube map.
  readonly envTarget = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType });
  private envCamera = new THREE.CubeCamera(1, 1000, this.envTarget);
  private envScene = new THREE.Scene();
  private envTimer = 0;

  constructor(scene: THREE.Scene) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uSunDir: { value: this.sunDir },
        uZenith: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uSunColor: { value: this.sunColor },
        uFogColor: { value: this.fogColor },
        uCloudCover: { value: 0.3 },
        uStorm: { value: 0 },
        uNight: { value: 0 },
        uTime: { value: 0 },
        uWind: { value: new THREE.Vector2(1, 0) },
      },
    });
    const geo = new THREE.SphereGeometry(100, 48, 24);
    this.sky = new THREE.Mesh(geo, this.material);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    scene.add(this.sky);
    this.envScene.add(new THREE.Mesh(geo, this.material));

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -40; sc.right = 40; sc.top = 40; sc.bottom = -40; sc.near = 1; sc.far = 400;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.05;
    scene.add(this.sun, this.sun.target, this.hemi);
    scene.fog = this.fog;
  }

  /**
   * @param hour game time of day, 0–24
   * @param cloud cloud cover 0–1
   * @param storm storminess 0–1 (darkens everything, thickens fog)
   */
  update(hour: number, cloud: number, storm: number, windDir: number, realTime: number) {
    // Sun path: rises in the east (+X), peaks ~60° up, sets in the west.
    const a = ((hour - 6) / 12) * Math.PI;
    this.sunDir.set(Math.cos(a), Math.sin(a) * 0.87, 0.45).normalize();
    const e = this.sunDir.y;

    const day = smoothstep(-0.02, 0.35, e);
    const dusk = clamp(1 - Math.abs(e - 0.05) / 0.22, 0, 1);
    this.night = 1 - smoothstep(-0.18, 0.02, e);

    const u = this.material.uniforms;
    const zen = u.uZenith.value as THREE.Color;
    const hor = u.uHorizon.value as THREE.Color;
    zen.copy(NIGHT.zenith).lerp(DAY.zenith, day).lerp(DUSK.zenith, dusk * 0.6);
    hor.copy(NIGHT.horizon).lerp(DAY.horizon, day).lerp(DUSK.horizon, dusk * 0.85);
    const st = storm * (1 - this.night * 0.7);
    zen.lerp(STORM.zenith.clone().multiplyScalar(0.15 + 0.85 * day), st * 0.85);
    hor.lerp(STORM.horizon.clone().multiplyScalar(0.12 + 0.88 * day), st * 0.85);

    this.sunColor.copy(DUSK.sun).lerp(DAY.sun, smoothstep(0.05, 0.4, e));
    this.fogColor.copy(hor).lerp(zen, 0.15);
    this.fog.color.copy(this.fogColor);
    this.fog.density = 0.000028 + storm * 0.00022 + cloud * 0.00001;

    u.uCloudCover.value = cloud;
    u.uStorm.value = storm;
    u.uNight.value = this.night;
    u.uTime.value = realTime;
    u.uWind.value.set(Math.cos(windDir), Math.sin(windDir));

    // Lights: sun by day, a cool dim moon by night.
    const sunUp = smoothstep(-0.05, 0.1, e);
    const dim = 1 - storm * 0.75;
    if (sunUp > 0.01) {
      this.sun.color.copy(this.sunColor);
      this.sun.intensity = 3.2 * sunUp * dim;
      this.sun.position.copy(this.sunDir).multiplyScalar(200);
    } else {
      this.sun.color.copy(NIGHT.sun);
      this.sun.intensity = 0.9 * dim;
      this.sun.position.copy(this.sunDir).multiplyScalar(-200);
      this.sun.position.y = Math.abs(this.sun.position.y) + 40;
    }
    // Glitter light: blend sun → moon through twilight.
    const moonDir = this.sunDir.clone().negate();
    if (moonDir.y < 0.15) moonDir.y = 0.15;
    moonDir.normalize();
    this.lightDir.copy(moonDir).lerp(this.sunDir, sunUp).normalize();
    this.lightColor.copy(NIGHT.sun).multiplyScalar(0.35 * dim).lerp(this.sunColor.clone().multiplyScalar(dim * 0.6 + 0.4), sunUp);
    this.hemi.color.copy(zen).lerp(hor, 0.5).multiplyScalar(1.6);
    this.hemi.groundColor.set(0x0a1e28).multiplyScalar(0.3 + 0.7 * day);
    this.hemi.intensity = (0.55 + 0.7 * day) * (1 - storm * 0.3);
  }

  /** Keep sky & shadow camera centred on the player; refresh reflections. */
  follow(renderer: THREE.WebGLRenderer, camera: THREE.Camera, focus: THREE.Vector3, dt: number) {
    this.sky.position.copy(camera.position);
    this.sun.target.position.copy(focus);
    this.sun.position.add(focus);
    this.envTimer -= dt;
    if (this.envTimer <= 0) {
      this.envTimer = 0.25;
      this.envCamera.position.set(0, 0, 0);
      this.envCamera.update(renderer, this.envScene);
    }
  }
}
