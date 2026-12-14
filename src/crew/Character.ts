// The skipper: a low-poly fisherman in yellow oilskins and a sou'wester.
// Pivot is at the feet. Poses: stand / walk / run / work / helm / swim.

import * as THREE from 'three';

export type Pose = 'idle' | 'walk' | 'work' | 'helm' | 'swim';

export class Character {
  readonly group = new THREE.Group();
  private body = new THREE.Group(); // everything above the hips (tilts for swimming)
  private legL: THREE.Group;
  private legR: THREE.Group;
  private armL: THREE.Group;
  private armR: THREE.Group;
  readonly hand = new THREE.Object3D(); // right hand: rod tip attaches here
  private phase = 0;

  constructor() {
    const oil = new THREE.MeshStandardMaterial({ color: 0xf2c012, roughness: 0.45 });
    const boots = new THREE.MeshStandardMaterial({ color: 0x1d2a22, roughness: 0.6 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xd9a37e, roughness: 0.8 });
    const beard = new THREE.MeshStandardMaterial({ color: 0x8a8580, roughness: 1 });
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    const leg = (side: number) => {
      const g = new THREE.Group();
      g.position.set(side * 0.11, 0.86, 0);
      mk(new THREE.CylinderGeometry(0.075, 0.07, 0.5, 8), oil, g, 0, -0.27, 0);
      mk(new THREE.CylinderGeometry(0.08, 0.09, 0.36, 8), boots, g, 0, -0.66, 0.0);
      mk(new THREE.BoxGeometry(0.15, 0.08, 0.26), boots, g, 0, -0.82, 0.05);
      this.group.add(g);
      return g;
    };
    this.legL = leg(1);
    this.legR = leg(-1);
    this.body.position.y = 0.86;
    this.group.add(this.body);
    mk(new THREE.CylinderGeometry(0.2, 0.22, 0.62, 10), oil, this.body, 0, 0.31, 0); // torso
    mk(new THREE.SphereGeometry(0.14, 12, 10), skin, this.body, 0, 0.8, 0.01); // head
    mk(new THREE.SphereGeometry(0.11, 10, 8, 0, Math.PI * 2, Math.PI * 0.45, Math.PI * 0.5), beard, this.body, 0, 0.77, 0.04); // beard
    mk(new THREE.CylinderGeometry(0.16, 0.25, 0.12, 12), oil, this.body, 0, 0.93, -0.03); // sou'wester
    mk(new THREE.SphereGeometry(0.15, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), oil, this.body, 0, 0.96, -0.01);
    const arm = (side: number) => {
      const g = new THREE.Group();
      g.position.set(side * 0.27, 0.56, 0);
      mk(new THREE.CylinderGeometry(0.06, 0.055, 0.56, 8), oil, g, 0, -0.27, 0);
      mk(new THREE.SphereGeometry(0.06, 8, 6), skin, g, 0, -0.58, 0);
      this.body.add(g);
      return g;
    };
    this.armL = arm(1);
    this.armR = arm(-1);
    this.hand.position.set(0, -0.6, 0);
    this.armR.add(this.hand);
  }

  /** @param speed m/s along the deck, used for gait */
  animate(dt: number, pose: Pose, speed: number, time: number) {
    const lerp = (o: THREE.Object3D, x: number, k = 12) => (o.rotation.x += (x - o.rotation.x) * (1 - Math.exp(-dt * k)));
    this.body.rotation.x += ((pose === 'swim' ? 1.3 : 0) - this.body.rotation.x) * (1 - Math.exp(-dt * 5));
    this.body.position.y = pose === 'swim' ? 0.3 : 0.86;
    if (pose === 'walk' && speed > 0.15) {
      this.phase += dt * (3 + speed * 2.2);
      const sw = Math.min(0.9, 0.3 + speed * 0.15);
      lerp(this.legL, Math.sin(this.phase) * sw, 30);
      lerp(this.legR, -Math.sin(this.phase) * sw, 30);
      lerp(this.armL, -Math.sin(this.phase) * sw * 0.8, 30);
      lerp(this.armR, Math.sin(this.phase) * sw * 0.8, 30);
      this.body.position.y = 0.86 + Math.abs(Math.cos(this.phase)) * 0.03;
    } else if (pose === 'swim') {
      this.phase += dt * 4;
      lerp(this.armL, -2.6 + Math.sin(this.phase) * 1.2, 20);
      lerp(this.armR, -2.6 - Math.sin(this.phase) * 1.2, 20);
      lerp(this.legL, 0.4 + Math.sin(this.phase * 2) * 0.3, 20);
      lerp(this.legR, 0.4 - Math.sin(this.phase * 2) * 0.3, 20);
    } else if (pose === 'work') {
      // Busy arms: cranking, pumping, gutting.
      lerp(this.armL, -1.2 + Math.sin(time * 7) * 0.35, 20);
      lerp(this.armR, -1.2 - Math.sin(time * 7) * 0.35, 20);
      lerp(this.legL, 0); lerp(this.legR, 0);
    } else if (pose === 'helm') {
      lerp(this.armL, -1.15); lerp(this.armR, -1.15);
      lerp(this.legL, 0); lerp(this.legR, 0);
    } else {
      lerp(this.legL, 0); lerp(this.legR, 0);
      lerp(this.armL, Math.sin(time * 1.3) * 0.05); lerp(this.armR, -Math.sin(time * 1.3) * 0.05);
    }
  }
}
