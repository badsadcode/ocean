// Visuals for fishing gear: pot/longline buoys bobbing on the real waves,
// the rod line + float, and trawl warps streaming astern.

import * as THREE from 'three';
import type { WaveModel, WaveSample } from '../ocean/WaveModel';
import type { Player } from '../economy/Player';
import type { Fishing } from './Fishing';
import type { Boat } from '../boat/Boat';

export class GearView {
  readonly group = new THREE.Group();
  private buoys: THREE.Group[] = [];
  private rodLine: THREE.Line;
  private bobber: THREE.Mesh;
  private warps: THREE.Line;
  private netFloats: THREE.Mesh[] = [];
  private s: WaveSample = { height: 0, nx: 0, ny: 1, nz: 0, vx: 0, vy: 0, vz: 0 };

  constructor(private waves: WaveModel) {
    const lineMat = new THREE.LineBasicMaterial({ color: 0x222222 });
    this.rodLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), lineMat);
    this.rodLine.frustumCulled = false;
    this.bobber = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), new THREE.MeshStandardMaterial({ color: 0xff4a1c, emissive: 0x401000 }));
    const warpPts = Array.from({ length: 6 }, () => new THREE.Vector3());
    this.warps = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(warpPts), lineMat);
    this.warps.frustumCulled = false;
    const floatMat = new THREE.MeshStandardMaterial({ color: 0xffa21c, roughness: 0.4 });
    for (let i = 0; i < 7; i++) {
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), floatMat);
      this.netFloats.push(f);
      this.group.add(f);
    }
    this.group.add(this.rodLine, this.bobber, this.warps);
  }

  private makeBuoy(kind: 'pots' | 'longline') {
    const g = new THREE.Group();
    const color = kind === 'pots' ? 0xff6a1a : 0xffe11a;
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 10), new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.2, 5), new THREE.MeshStandardMaterial({ color: 0x333333 }));
    pole.position.y = 1.1;
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.45), new THREE.MeshStandardMaterial({ color: kind === 'pots' ? 0x1a3cff : 0xff1a1a, side: THREE.DoubleSide, emissive: 0x111111 }));
    flag.position.set(0.35, 1.95, 0);
    body.castShadow = true;
    g.add(body, pole, flag);
    return g;
  }

  update(player: Player, fishing: Fishing, boat: Boat, time: number, rodTipWorld?: THREE.Vector3) {
    // Buoys: one per deployed gear, floating on the sampled surface.
    while (this.buoys.length < player.gear.length) {
      const b = this.makeBuoy('pots');
      this.buoys.push(b);
      this.group.add(b);
    }
    this.buoys.forEach((b, i) => {
      const g = player.gear[i];
      b.visible = !!g;
      if (!g) return;
      if (b.userData.kind !== g.kind) {
        this.group.remove(b);
        const nb = this.makeBuoy(g.kind);
        nb.userData.kind = g.kind;
        this.buoys[i] = nb;
        this.group.add(nb);
        b = nb;
      }
      this.waves.sample(g.x, g.z, this.s);
      b.position.set(g.x, this.s.height + 0.1, g.z);
      b.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(this.s.nx, this.s.ny, this.s.nz));
      b.rotateY(time * 0.2 + i);
    });

    const body = boat.body;
    const t = boat.type;
    // Rod: line from a rod tip on the starboard side out to a float.
    const rodOn = fishing.rod.state !== 'idle';
    this.rodLine.visible = this.bobber.visible = rodOn;
    if (rodOn) {
      const tip = rodTipWorld ?? body.localToWorld(new THREE.Vector3(-t.beam * 0.5 - 1.2, t.hullDepth + 1.4, 0), new THREE.Vector3());
      // Float lands ~9 m out from wherever the rod is, on the nearer side.
      const tipLocal = tip.clone().sub(body.position).applyQuaternion(body.quaternion.clone().invert());
      const side = tipLocal.x >= 0 ? 1 : -1;
      const out = body.localToWorld(new THREE.Vector3(side * (t.beam * 0.5 + 9), 0, tipLocal.z + 2), new THREE.Vector3());
      const bite = fishing.rod.state === 'bite' || fishing.rod.state === 'reeling';
      const bob = this.waves.heightAt(out.x, out.z) + (bite ? -0.25 + Math.sin(time * 25) * 0.1 : 0.05);
      out.y = bob;
      this.bobber.position.copy(out);
      const pos = this.rodLine.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, tip.x, tip.y, tip.z);
      pos.setXYZ(1, out.x, out.y, out.z);
      pos.needsUpdate = true;
    }

    // Trawl: two warps from the gantry down into the water astern, with a
    // row of headline floats showing where the net mouth is.
    const trawlOn = fishing.trawl.deployed;
    this.warps.visible = trawlOn;
    this.netFloats.forEach((f) => (f.visible = trawlOn));
    if (trawlOn) {
      const pos = this.warps.geometry.attributes.position as THREE.BufferAttribute;
      const back = t.length * 3 + 25;
      const spread = t.beam * 1.4;
      [-1, 1].forEach((s, k) => {
        const a = body.localToWorld(new THREE.Vector3(s * t.beam * 0.4, t.hullDepth * 1.4, -t.length * 0.43), new THREE.Vector3());
        const b = body.localToWorld(new THREE.Vector3(s * spread, 0, -back), new THREE.Vector3());
        b.y = this.waves.heightAt(b.x, b.z) - 6;
        pos.setXYZ(k * 2, a.x, a.y, a.z);
        pos.setXYZ(k * 2 + 1, b.x, b.y, b.z);
      });
      pos.needsUpdate = true;
      this.netFloats.forEach((f, i) => {
        const p = body.localToWorld(new THREE.Vector3(((i / 6) * 2 - 1) * spread, 0, -back - 4 - Math.abs(i - 3) * -0.8), new THREE.Vector3());
        p.y = this.waves.heightAt(p.x, p.z) + 0.05;
        f.position.copy(p);
      });
    }
  }
}
