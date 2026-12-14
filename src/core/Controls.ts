// Keyboard/mouse input and the orbiting chase camera.

import * as THREE from 'three';
import { clamp } from './math';

export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  private released = new Set<string>();
  dragX = 0;
  dragY = 0;
  wheel = 0;
  private dragging = false;
  /** UI modals set this to stop the boat responding to keys. */
  blocked = false;

  constructor(el: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      const k = e.key.toLowerCase();
      if (!this.down.has(k)) this.pressed.add(k);
      this.down.add(k);
      if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      this.down.delete(k);
      this.released.add(k);
    });
    window.addEventListener('blur', () => this.down.clear());
    el.addEventListener('pointerdown', (e) => { this.dragging = true; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointerup', (e) => { this.dragging = false; el.releasePointerCapture(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.dragX += e.movementX;
      this.dragY += e.movementY;
    });
    el.addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); e.preventDefault(); }, { passive: false });
  }

  isDown(...keys: string[]) {
    return !this.blocked && keys.some((k) => this.down.has(k));
  }
  wasPressed(...keys: string[]) {
    return !this.blocked && keys.some((k) => this.pressed.has(k));
  }
  /** Like wasPressed but works while a modal is open (for closing it). */
  wasPressedRaw(...keys: string[]) {
    return keys.some((k) => this.pressed.has(k));
  }
  wasReleased(...keys: string[]) {
    return keys.some((k) => this.released.has(k));
  }
  endFrame() {
    this.pressed.clear();
    this.released.clear();
    this.dragX = this.dragY = this.wheel = 0;
  }
}

export class ChaseCamera {
  /** Orbit offset relative to the boat's heading. */
  yaw = Math.PI;
  pitch = 0.28;
  distance = 22;
  private target = new THREE.Vector3();
  private initialised = false;

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  update(dt: number, input: Input, focus: THREE.Vector3, heading: number, boatLength: number, waterHeightAt: (x: number, z: number) => number, terrainAt?: (x: number, z: number) => number) {
    this.yaw -= input.dragX * 0.005;
    this.pitch = clamp(this.pitch + input.dragY * 0.004, -0.05, 1.35);
    const minD = boatLength * 1.6, maxD = boatLength * 12 + 60;
    this.distance = clamp(this.distance * (1 + input.wheel * 0.1), minD, maxD);
    // Gently swing back behind the boat when the player isn't dragging.
    if (input.dragX === 0) this.yaw += (Math.PI - this.yaw) * (1 - Math.exp(-dt * 0.15));

    if (!this.initialised) { this.target.copy(focus); this.initialised = true; }
    this.target.lerp(focus, 1 - Math.exp(-dt * 6));
    const a = heading + this.yaw;
    const cp = Math.cos(this.pitch);
    const c = this.camera.position;
    c.set(
      this.target.x + Math.sin(a) * cp * this.distance,
      this.target.y + Math.sin(this.pitch) * this.distance + boatLength * 0.25,
      this.target.z + Math.cos(a) * cp * this.distance,
    );
    // Never dip under the waves or into hillsides.
    const w = waterHeightAt(c.x, c.z);
    if (c.y < w + 1.2) c.y = w + 1.2;
    if (terrainAt) {
      const t = terrainAt(c.x, c.z);
      if (c.y < t + 2.5) c.y = t + 2.5;
    }
    this.camera.lookAt(this.target.x, this.target.y + boatLength * 0.15, this.target.z);
  }

  /** Snap the camera when teleporting. */
  reset() {
    this.initialised = false;
  }
}
