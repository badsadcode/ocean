// Wake foam (floats on the sea surface and spreads out) and bow spray
// (ballistic droplets). Both are GPU point sprites fed from CPU arrays.

import * as THREE from 'three';
import type { WaveModel } from '../ocean/WaveModel';

const vert = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
varying float vAlpha;
uniform float uScale;
void main() {
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uScale / -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const frag = /* glsl */ `
uniform vec3 uColor;
uniform float uSoft;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  float a = (1.0 - smoothstep(uSoft, 1.0, d)) * vAlpha;
  a *= 0.75 + 0.25 * sin(c.x * 23.0 + c.y * 17.0);
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor, a);
  #include <colorspace_fragment>
}`;

class ParticlePool {
  readonly points: THREE.Points;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly life: Float32Array;
  readonly maxLife: Float32Array;
  readonly size: Float32Array;
  readonly alpha: Float32Array;
  readonly baseSize: Float32Array;
  private next = 0;
  readonly material: THREE.ShaderMaterial;

  constructor(readonly count: number, color: THREE.ColorRepresentation, soft: number) {
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.maxLife = new Float32Array(count).fill(1);
    this.size = new Float32Array(count);
    this.alpha = new Float32Array(count);
    this.baseSize = new Float32Array(count);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      transparent: true,
      depthWrite: false,
      uniforms: { uColor: { value: new THREE.Color(color) }, uScale: { value: 600 }, uSoft: { value: soft } },
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.count;
    this.pos.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.life[i] = life;
    this.maxLife[i] = life;
    this.baseSize[i] = size;
  }

  commit() {
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.aAlpha.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
  }
}

export class Effects {
  readonly group = new THREE.Group();
  private foam = new ParticlePool(2400, 0xf4f8fa, 0.0);
  private spray = new ParticlePool(600, 0xe8f2f6, 0.0);
  private foamTimer = 0;

  constructor(private waves: WaveModel) {
    this.group.add(this.foam.points, this.spray.points);
  }

  setViewport(height: number, fovDeg: number) {
    const s = height / (2 * Math.tan((fovDeg * Math.PI) / 360));
    this.foam.material.uniforms.uScale.value = s;
    this.spray.material.uniforms.uScale.value = s;
  }

  /** Emit wake from one hull. Call per boat per frame. */
  emitBoat(
    dt: number,
    pos: THREE.Vector3,
    fwd: THREE.Vector3,
    speed: number,
    length: number,
    beam: number,
    bowWet: number,
    throttle: number,
  ) {
    const spd = Math.abs(speed);
    if (spd < 0.4 && Math.abs(throttle) < 0.05) return;
    const side = new THREE.Vector3(fwd.z, 0, -fwd.x);
    this.foamTimer += dt * (spd * 9 + Math.abs(throttle) * 14) * Math.sqrt(beam / 2.5);
    while (this.foamTimer > 1) {
      this.foamTimer -= 1;
      // Stern wash (prop) + two bow-wave arms.
      const r = Math.random();
      if (r < 0.4) {
        const sx = pos.x - fwd.x * length * 0.5 + side.x * (Math.random() - 0.5) * beam * 0.6;
        const sz = pos.z - fwd.z * length * 0.5 + side.z * (Math.random() - 0.5) * beam * 0.6;
        this.foam.spawn(sx, this.waves.heightAt(sx, sz) + 0.06, sz, -fwd.x * spd * 0.2, 0, -fwd.z * spd * 0.2, 12 + Math.random() * 10, beam * 0.45);
      } else {
        const s = Math.random() < 0.5 ? 1 : -1;
        const along = Math.random() * 0.5 + 0.2;
        const bx = pos.x + fwd.x * length * (0.5 - along) + side.x * s * beam * 0.55;
        const bz = pos.z + fwd.z * length * (0.5 - along) + side.z * s * beam * 0.55;
        // The Kelvin wake spreads outward at roughly 19.5°.
        const out = spd * 0.33;
        this.foam.spawn(bx, this.waves.heightAt(bx, bz) + 0.06, bz, side.x * s * out, 0, side.z * s * out, 7 + Math.random() * 7, beam * 0.3);
      }
    }
    // Spray when the bow slams into a wave at speed.
    if (bowWet > 0.3 && spd > 3) {
      const n = Math.floor((bowWet - 0.3) * spd * dt * 40 * (0.5 + Math.random()));
      for (let i = 0; i < n; i++) {
        const s = Math.random() < 0.5 ? 1 : -1;
        const bx = pos.x + fwd.x * length * 0.42 + side.x * s * beam * 0.3;
        const bz = pos.z + fwd.z * length * 0.42 + side.z * s * beam * 0.3;
        const up = 2 + Math.random() * spd * 0.6 * bowWet;
        const o = 1 + Math.random() * spd * 0.25;
        this.spray.spawn(bx, pos.y + 0.2, bz, side.x * s * o + fwd.x * spd * 0.6, up, side.z * s * o + fwd.z * spd * 0.6, 0.9 + Math.random() * 0.6, 0.35 + Math.random() * 0.5);
      }
    }
  }

  update(dt: number) {
    const f = this.foam;
    for (let i = 0; i < f.count; i++) {
      if (f.life[i] <= 0) { f.alpha[i] = 0; continue; }
      f.life[i] -= dt;
      const t = 1 - f.life[i] / f.maxLife[i];
      const damp = Math.exp(-dt * 0.4);
      f.vel[i * 3] *= damp;
      f.vel[i * 3 + 2] *= damp;
      f.pos[i * 3] += f.vel[i * 3] * dt;
      f.pos[i * 3 + 2] += f.vel[i * 3 + 2] * dt;
      // Sit on the actual wave surface (cheap height query, every other frame is fine).
      if ((i & 1) === (frameParity & 1)) f.pos[i * 3 + 1] = this.waves.heightAt(f.pos[i * 3], f.pos[i * 3 + 2]) + 0.06;
      f.size[i] = f.baseSize[i] * (1 + t * 2.2);
      f.alpha[i] = Math.pow(1 - t, 1.5) * 0.42 * Math.min(1, (f.maxLife[i] - f.life[i]) * 4);
    }
    const s = this.spray;
    for (let i = 0; i < s.count; i++) {
      if (s.life[i] <= 0) { s.alpha[i] = 0; continue; }
      s.life[i] -= dt;
      s.vel[i * 3 + 1] -= 9.81 * dt;
      s.pos[i * 3] += s.vel[i * 3] * dt;
      s.pos[i * 3 + 1] += s.vel[i * 3 + 1] * dt;
      s.pos[i * 3 + 2] += s.vel[i * 3 + 2] * dt;
      const t = 1 - s.life[i] / s.maxLife[i];
      s.size[i] = s.baseSize[i] * (1 + t);
      s.alpha[i] = (1 - t) * 0.8;
    }
    frameParity++;
    f.commit();
    s.commit();
  }
}

let frameParity = 0;
