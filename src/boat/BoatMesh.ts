// Procedural boat models. The hull is lofted from the same plan-view taper
// and keel rise used by the buoyancy columns in Boat.ts, so what you see is
// what floats. Origin = centre of mass (keel at -KEEL_FRACTION·H).

import * as THREE from 'three';
import { KEEL_FRACTION } from './Boat';
import type { BoatType } from './BoatTypes';

function hullWidth(zn: number) {
  return zn > 0.15 ? 1 - Math.pow((zn - 0.15) / 0.85, 1.6) * 0.85 : 1 - Math.max(0, -zn - 0.7) * 0.4;
}

function buildHull(t: BoatType): THREE.BufferGeometry {
  const L = t.length, B = t.beam, H = t.hullDepth;
  const keel = -KEEL_FRACTION * H, deck = keel + H;
  const hullCol = new THREE.Color(t.hullColor);
  const bottomCol = new THREE.Color('#5a1e1a');
  const stripeCol = new THREE.Color('#f2efe6');
  const nZ = 24;
  // Cross-section profile (one side, from gunwale down to keel); x is a
  // multiple of local half-beam, y is a fraction of local depth.
  const profile: [number, number][] = [[1.04, 1.0], [1.0, 0.82], [0.97, 0.55], [0.88, 0.3], [0.62, 0.12], [0.3, 0.03], [0, 0]];
  const positions: number[] = [], colors: number[] = [];
  const sections: THREE.Vector3[][] = [];
  for (let i = 0; i <= nZ; i++) {
    const zn = (i / nZ) * 2 - 1;
    const w = hullWidth(zn) * (B / 2);
    // Sheer: deck line rises a touch at the bow.
    const sheer = Math.max(0, zn) ** 2 * H * 0.25;
    const rise = Math.max(0, zn - 0.45) * H * 0.55;
    const top = deck + sheer, bot = keel + rise;
    const sec: THREE.Vector3[] = [];
    for (const [px, py] of profile) {
      // Flare: the top of the bow section stays a bit wider than the waterline.
      const flare = 1 + (py > 0.6 ? Math.max(0, zn) * 0.25 : 0);
      sec.push(new THREE.Vector3(px * w * Math.min(flare, 1 / Math.max(hullWidth(zn), 0.15)), bot + (top - bot) * py, zn * (L / 2)));
    }
    sections.push(sec);
  }
  const colorFor = (y: number) => {
    const waterline = keel + H * 0.38;
    if (y < waterline) return bottomCol;
    if (y > deck - H * 0.12) return stripeCol;
    return hullCol;
  };
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
    for (const v of [a, b, c]) {
      positions.push(v.x, v.y, v.z);
      const col = colorFor(v.y);
      colors.push(col.r, col.g, col.b);
    }
  };
  for (let i = 0; i < nZ; i++) {
    const s0 = sections[i], s1 = sections[i + 1];
    for (let j = 0; j < profile.length - 1; j++) {
      for (const side of [1, -1]) {
        const a = s0[j].clone().setX(s0[j].x * side), b = s0[j + 1].clone().setX(s0[j + 1].x * side);
        const c = s1[j].clone().setX(s1[j].x * side), d = s1[j + 1].clone().setX(s1[j + 1].x * side);
        if (side > 0) { tri(a, c, b); tri(b, c, d); } else { tri(a, b, c); tri(b, d, c); }
      }
    }
  }
  // Transom (flat stern).
  const st = sections[0];
  for (let j = 0; j < profile.length - 1; j++) {
    const a = st[j], b = st[j + 1];
    tri(a, new THREE.Vector3(-a.x, a.y, a.z), b);
    tri(b, new THREE.Vector3(-a.x, a.y, a.z), new THREE.Vector3(-b.x, b.y, b.z));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

function buildDeck(t: BoatType): THREE.BufferGeometry {
  const L = t.length, B = t.beam, H = t.hullDepth;
  const y = -KEEL_FRACTION * H + H * 0.9;
  const shape = new THREE.Shape();
  const n = 20;
  for (let i = 0; i <= n; i++) {
    const zn = (i / n) * 2 - 1;
    const x = hullWidth(zn) * (B / 2) * 0.96;
    if (i === 0) shape.moveTo(x, zn * L / 2 * 0.98); else shape.lineTo(x, zn * L / 2 * 0.98);
  }
  for (let i = n; i >= 0; i--) {
    const zn = (i / n) * 2 - 1;
    shape.lineTo(-hullWidth(zn) * (B / 2) * 0.96, zn * L / 2 * 0.98);
  }
  const g = new THREE.ShapeGeometry(shape);
  g.rotateX(Math.PI / 2);
  g.translate(0, y, 0);
  return g;
}

export class BoatMesh {
  readonly group = new THREE.Group();
  private navLights: THREE.MeshStandardMaterial[] = [];

  constructor(t: BoatType) {
    const H = t.hullDepth, L = t.length, B = t.beam;
    const deckY = -KEEL_FRACTION * H + H * 0.9;
    const hull = new THREE.Mesh(buildHull(t), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide }));
    const deck = new THREE.Mesh(buildDeck(t), new THREE.MeshStandardMaterial({ color: 0x9a7b55, roughness: 0.9, side: THREE.DoubleSide }));
    hull.castShadow = deck.receiveShadow = true;
    this.group.add(hull, deck);

    const cabinMat = new THREE.MeshStandardMaterial({ color: t.cabinColor, roughness: 0.6 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1b2a35, roughness: 0.1, metalness: 0.6 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.7 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
      return m;
    };

    if (t.id === 'dory') {
      // Centre console, outboard motor, thwart seats.
      add(new THREE.BoxGeometry(0.8, 0.9, 0.7), cabinMat, 0, deckY + 0.45, -0.4);
      add(new THREE.BoxGeometry(0.85, 0.35, 0.05), glassMat, 0, deckY + 1.05, -0.1).rotation.x = -0.4;
      add(new THREE.BoxGeometry(0.45, 0.8, 0.5), darkMat, 0, deckY + 0.2, -L / 2 - 0.15);
      add(new THREE.BoxGeometry(B * 0.85, 0.08, 0.35), deck.material as THREE.Material, 0, deckY + 0.35, 1.2);
    } else {
      // Wheelhouse: aft on cutters, forward on the big boats.
      const fwd = t.id === 'cutter' ? -0.12 : 0.18;
      const cw = B * 0.62, ch = H * (t.id === 'longliner' ? 1.5 : 1.1), cl = L * (t.id === 'cutter' ? 0.28 : 0.24);
      const cz = fwd * L;
      add(new THREE.BoxGeometry(cw, ch, cl), cabinMat, 0, deckY + ch / 2, cz);
      add(new THREE.BoxGeometry(cw * 1.02, ch * 0.28, cl * 1.02), glassMat, 0, deckY + ch * 0.74, cz);
      add(new THREE.BoxGeometry(cw * 1.1, 0.12, cl * 1.15), darkMat, 0, deckY + ch + 0.06, cz);
      if (t.id === 'longliner') {
        add(new THREE.BoxGeometry(cw * 0.8, ch * 0.6, cl * 0.7), cabinMat, 0, deckY + ch * 1.3, cz - cl * 0.1);
        add(new THREE.BoxGeometry(cw * 0.82, ch * 0.2, cl * 0.72), glassMat, 0, deckY + ch * 1.45, cz - cl * 0.1);
      }
      // Mast with radar and the masthead light.
      const mastH = H * 2.4;
      add(new THREE.CylinderGeometry(0.06 * H, 0.08 * H, mastH, 6), darkMat, 0, deckY + ch + mastH / 2, cz);
      add(new THREE.BoxGeometry(B * 0.35, 0.08, 0.15), darkMat, 0, deckY + ch + mastH * 0.7, cz);
      // Funnel / exhaust stack.
      add(new THREE.CylinderGeometry(0.12 * B, 0.14 * B, ch * 0.9, 10), new THREE.MeshStandardMaterial({ color: t.hullColor }), 0, deckY + ch * 1.1, cz - cl * 0.7);
      // Trawl gantry at the stern.
      if (t.gear.includes('trawl')) {
        const gh = H * 1.6;
        for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.15 * H, gh, 0.15 * H), darkMat, sx * B * 0.4, deckY + gh / 2, -L * 0.43);
        add(new THREE.BoxGeometry(B * 0.85, 0.18 * H, 0.18 * H), darkMat, 0, deckY + gh, -L * 0.43);
        add(new THREE.CylinderGeometry(0.3 * H, 0.3 * H, B * 0.5, 12), new THREE.MeshStandardMaterial({ color: 0x8a3b1f }), 0, deckY + 0.3 * H, -L * 0.28).rotation.z = Math.PI / 2;
      }
      // Navigation lights: port red, starboard green, masthead white.
      const mk = (c: number, x: number, y: number, z: number) => {
        const m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0 });
        this.navLights.push(m);
        add(new THREE.SphereGeometry(0.06 * B, 8, 6), m, x, y, z);
      };
      mk(0xff2a2a, cw / 2 + 0.05, deckY + ch * 0.9, cz + cl / 2);
      mk(0x2aff5a, -cw / 2 - 0.05, deckY + ch * 0.9, cz + cl / 2);
      mk(0xffffff, 0, deckY + ch + mastH, cz);
    }
    // Bulwark rails along the gunwale.
    const railMat = new THREE.MeshStandardMaterial({ color: 0xdedbd2, roughness: 0.5 });
    const railY = -KEEL_FRACTION * H + H + 0.35 * Math.min(1, H);
    for (const side of [1, -1]) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 16; i++) {
        const zn = (i / 16) * 1.8 - 0.9;
        pts.push(new THREE.Vector3(side * hullWidth(zn) * (B / 2) * 0.98, railY + Math.max(0, zn) ** 2 * H * 0.25, zn * L / 2));
      }
      const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.03 * Math.max(1, B / 3), 5);
      this.group.add(new THREE.Mesh(tube, railMat));
    }
  }

  setNight(night: number) {
    for (const m of this.navLights) m.emissiveIntensity = 0.2 + night * 4;
  }
}
