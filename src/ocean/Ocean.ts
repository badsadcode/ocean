// Ocean surface: one big camera-following grid whose vertex spacing grows
// geometrically with distance (0.5 m near the camera → hundreds of metres at
// the horizon). Displacement happens in the vertex shader; see oceanShader.ts.

import * as THREE from 'three';
import { WAVE_COUNT, WaveModel } from './WaveModel';
import { oceanFragment, oceanVertex } from './oceanShader';

/** Distance from centre to each grid line along one half-axis. */
function axisCoords(inner: number, growth: number, extent: number): number[] {
  const out = [0];
  let p = 0;
  while (p < extent) {
    p += Math.max(inner, p * growth);
    out.push(p);
  }
  return out;
}

function buildGrid(): THREE.BufferGeometry {
  const half = axisCoords(0.5, 0.055, 32000);
  const coords = [...half.slice(1).reverse().map((v) => -v), ...half];
  const n = coords.length;
  const pos = new Float32Array(n * n * 3);
  let o = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      pos[o++] = coords[i];
      pos[o++] = 0;
      pos[o++] = coords[j];
    }
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  o = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[o++] = a; idx[o++] = c; idx[o++] = b;
      idx[o++] = b; idx[o++] = c; idx[o++] = d;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  // The shader displaces vertices; make sure frustum culling never drops us.
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  return g;
}

export class Ocean {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  private waveA = new Float32Array(WAVE_COUNT * 4);
  private waveB = new Float32Array(WAVE_COUNT * 4);

  constructor(readonly waves: WaveModel, envMap: THREE.Texture) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: oceanVertex,
      fragmentShader: oceanFragment,
      uniforms: {
        uWaveA: { value: this.waveA },
        uWaveB: { value: this.waveB },
        uCamPos: { value: new THREE.Vector3() },
        uEnv: { value: envMap },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uDeepColor: { value: new THREE.Color(0.004, 0.035, 0.07) },
        uScatterColor: { value: new THREE.Color(0.02, 0.2, 0.18) },
        uFogColor: { value: new THREE.Color(0.6, 0.7, 0.8) },
        uFogDensity: { value: 0.00005 },
        uTime: { value: 0 },
        uHs: { value: 1 },
        uWindDir: { value: new THREE.Vector2(1, 0) },
        uWindSpeed: { value: 7 },
        uFoamAmount: { value: 0.3 },
        uEnvIntensity: { value: 1 },
      },
    });
    this.mesh = new THREE.Mesh(buildGrid(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 0;
  }

  update(camera: THREE.Camera, time: number) {
    // Snap to 2× the finest spacing so near-field vertices don't swim.
    const snap = 1.0;
    this.mesh.position.set(
      Math.round(camera.position.x / snap) * snap,
      0,
      Math.round(camera.position.z / snap) * snap,
    );
    this.waves.packUniforms(this.waveA, this.waveB);
    const u = this.material.uniforms;
    u.uCamPos.value.copy(camera.position);
    u.uTime.value = time;
    u.uHs.value = this.waves.significantHeight;
    const s = this.waves.state;
    u.uWindDir.value.set(Math.cos(s.windDir), Math.sin(s.windDir));
    u.uWindSpeed.value = s.windSpeed;
    // Whitecaps start around Beaufort 4 (~6 m/s).
    u.uFoamAmount.value = THREE.MathUtils.clamp((s.windSpeed - 5) / 14, 0, 1);
  }
}
