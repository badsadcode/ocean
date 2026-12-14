// Procedural boat models. The hull is lofted from the same plan-view taper
// and keel rise used by the buoyancy columns in Boat.ts, so what you see is
// what floats. Origin = centre of mass (keel at -KEEL_FRACTION·H).

import * as THREE from 'three';
import { KEEL_FRACTION } from './Boat';
import type { BoatType } from './BoatTypes';
import { deckLayout, hullWidth, WINCH_BASE, type DeckLayout } from '../crew/DeckLayout';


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

/** Live machine state the mesh animates each frame. */
export interface MachineState {
  rudder: number;
  /** Winch drum angular speed (rad/s), + = hauling in. */
  winchSpeed: number;
  /** 0 = net bag in the water astern, 1 = hoisted up at the gantry; null = hidden. */
  bag: number | null;
  bagFill: number; // 0..1
  /** 0..1 davit haul animation; null = idle. */
  hauler: number | null;
  light: boolean;
  /** 0..1 pump lever phase while pumping, null idle. */
  pump: number | null;
  /** Fish piled on the gutting table, 0..1. */
  table: number;
  night: number;
}

export class BoatMesh {
  readonly group = new THREE.Group();
  readonly layout: DeckLayout;
  private navLights: THREE.MeshStandardMaterial[] = [];
  private wheel: THREE.Object3D | null = null;
  private drum: THREE.Object3D | null = null;
  private bag: THREE.Mesh | null = null;
  private bagRope: THREE.Line | null = null;
  private davitArm: THREE.Group | null = null;
  private davitPot: THREE.Mesh | null = null;
  private pumpLever: THREE.Object3D | null = null;
  private tablePile: THREE.Mesh | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  readonly spot: THREE.SpotLight | null = null;
  private bagSwing = { a: 0, v: 0 };

  constructor(readonly type: BoatType) {
    const t = type;
    const H = t.hullDepth, L = t.length, B = t.beam;
    const lay = (this.layout = deckLayout(t));
    const deckY = lay.deckY;
    const hull = new THREE.Mesh(buildHull(t), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide }));
    const deck = new THREE.Mesh(buildDeck(t), new THREE.MeshStandardMaterial({ color: 0x9a7b55, roughness: 0.9, side: THREE.DoubleSide }));
    hull.castShadow = deck.receiveShadow = hull.receiveShadow = true;
    this.group.add(hull, deck);

    const cabinMat = new THREE.MeshStandardMaterial({ color: t.cabinColor, roughness: 0.6, side: THREE.DoubleSide });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1b2a35, roughness: 0.05, metalness: 0.6, transparent: true, opacity: 0.45 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.7 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x8b9298, roughness: 0.4, metalness: 0.7 });
    const orange = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.5 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = this.group) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    // Every collision box gets a visible mesh (walls, console, machines' bases).
    const boxMesh = (b: { x0: number; x1: number; z0: number; z1: number; h: number }, mat: THREE.Material) =>
      add(new THREE.BoxGeometry(b.x1 - b.x0, b.h, b.z1 - b.z0), mat, (b.x0 + b.x1) / 2, deckY + b.h / 2, (b.z0 + b.z1) / 2);

    if (lay.wheelhouse) {
      const wh = lay.wheelhouse;
      // Walls (first five boxes) + console (sixth).
      lay.boxes.slice(0, 5).forEach((b) => boxMesh(b, cabinMat));
      boxMesh(lay.boxes[5], darkMat);
      // Window band (transparent) along front and sides.
      const wy = deckY + wh.h * 0.7, wb = wh.h * 0.32;
      add(new THREE.BoxGeometry(wh.w + 0.02, wb, 0.18), glassMat, 0, wy, wh.cz + wh.l / 2 - 0.07);
      add(new THREE.BoxGeometry(0.18, wb, wh.l * 0.8), glassMat, wh.w / 2 - 0.07, wy, wh.cz);
      add(new THREE.BoxGeometry(0.18, wb, wh.l * 0.8), glassMat, -wh.w / 2 + 0.07, wy, wh.cz);
      // Roof with overhang.
      add(new THREE.BoxGeometry(wh.w * 1.12, 0.16, wh.l * 1.15), darkMat, 0, deckY + wh.h + 0.08, wh.cz);
      // Helm wheel on the console.
      const helm = lay.stations.find((s) => s.id === 'helm')!;
      const wheel = new THREE.Group();
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.03, 6, 20), new THREE.MeshStandardMaterial({ color: 0x6b3f22, roughness: 0.5 }));
      wheel.add(rim);
      for (let i = 0; i < 6; i++) {
        const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.78, 5), rim.material);
        sp.rotation.z = (i / 6) * Math.PI;
        wheel.add(sp);
      }
      wheel.position.set(helm.x, deckY + 1.15, helm.z + 0.42);
      this.group.add(wheel);
      this.wheel = wheel;
      // Upper deck house on the biggest boats.
      if (t.id === 'longliner' || t.id === 'factory') {
        add(new THREE.BoxGeometry(wh.w * 0.8, wh.h * 0.7, wh.l * 0.7), cabinMat, 0, deckY + wh.h * 1.35 + 0.16, wh.cz - wh.l * 0.05);
        add(new THREE.BoxGeometry(wh.w * 0.82, wh.h * 0.22, wh.l * 0.72), glassMat, 0, deckY + wh.h * 1.5 + 0.16, wh.cz - wh.l * 0.05);
      }
      // Processing hall forward of the wheelhouse (factory ship).
      if (lay.hall) boxMesh(lay.hall, cabinMat);
      // Mast, radar, funnel.
      const mastH = Math.max(3, H * 1.6);
      const top = deckY + wh.h + 0.16;
      add(new THREE.CylinderGeometry(0.07, 0.1, mastH, 6), darkMat, 0, top + mastH / 2, wh.cz);
      add(new THREE.BoxGeometry(Math.min(B * 0.35, 2.4), 0.08, 0.15), darkMat, 0, top + mastH * 0.7, wh.cz);
      add(new THREE.CylinderGeometry(Math.min(0.12 * B, 0.9), Math.min(0.14 * B, 1.0), wh.h * 0.9, 10), new THREE.MeshStandardMaterial({ color: t.hullColor }), wh.w * 0.3, top + wh.h * 0.4, wh.cz - wh.l * 0.35);
      // Navigation lights.
      const mk = (c: number, x: number, y: number, z: number) => {
        const m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0 });
        this.navLights.push(m);
        add(new THREE.SphereGeometry(0.1, 8, 6), m, x, y, z);
      };
      mk(0xff2a2a, wh.w / 2 + 0.08, deckY + wh.h * 0.9, wh.cz + wh.l / 2);
      mk(0x2aff5a, -wh.w / 2 - 0.08, deckY + wh.h * 0.9, wh.cz + wh.l / 2);
      mk(0xffffff, 0, top + mastH, wh.cz);
      // Searchlight on the roof.
      if (lay.light) {
        this.lampMat = new THREE.MeshStandardMaterial({ color: 0xdddddd, emissive: 0xfff2c8, emissiveIntensity: 0 });
        add(new THREE.CylinderGeometry(0.18, 0.24, 0.35, 12), darkMat, lay.light.x, lay.light.y - 0.1, lay.light.z);
        const lens = add(new THREE.CircleGeometry(0.2, 12), this.lampMat, lay.light.x, lay.light.y, lay.light.z + 0.19);
        void lens;
        const spot = new THREE.SpotLight(0xfff2d0, 0, 260, 0.22, 0.4, 1.2);
        spot.position.set(lay.light.x, lay.light.y, lay.light.z + 0.2);
        spot.target.position.set(lay.light.x, deckY - 6, lay.light.z + 60);
        this.group.add(spot, spot.target);
        (this as { spot: THREE.SpotLight | null }).spot = spot;
      }
    } else {
      // Dory: console, outboard, thwart, tiller.
      boxMesh(lay.boxes[0], cabinMat);
      add(new THREE.BoxGeometry(0.85, 0.35, 0.05), glassMat, 0, deckY + 1.1, -0.05).rotation.x = -0.4;
      add(new THREE.BoxGeometry(0.45, 0.8, 0.5), darkMat, 0, deckY + 0.2, -L / 2 - 0.15);
      add(new THREE.BoxGeometry(B * 0.85, 0.08, 0.35), deck.material as THREE.Material, 0, deckY + 0.35, 1.9);
      const wheel = new THREE.Group();
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.02, 6, 16), darkMat);
      wheel.add(rim);
      wheel.position.set(0, deckY + 0.85, -0.82);
      wheel.rotation.x = -0.5;
      this.group.add(wheel);
      this.wheel = rim;
    }

    // --- Trawl gantry, winch drum, net bag -----------------------------------------
    if (lay.winch) {
      const gh = Math.max(3.2, H * 1.5);
      for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.3, gh, 0.3), steelMat, sx * B * 0.4, deckY + gh / 2, lay.gantryZ);
      add(new THREE.BoxGeometry(B * 0.85, 0.3, 0.3), steelMat, 0, deckY + gh, lay.gantryZ);
      const w = lay.winch;
      boxMesh(lay.boxes.find((b) => Math.abs((b.z0 + b.z1) / 2 - w.z) < 0.01 && b.h === WINCH_BASE)!, darkMat);
      const drum = new THREE.Group();
      const core = new THREE.Mesh(new THREE.CylinderGeometry(w.r, w.r, w.len, 16), new THREE.MeshStandardMaterial({ color: 0x8a3b1f, roughness: 0.6 }));
      core.rotation.z = Math.PI / 2;
      drum.add(core);
      for (const e of [-1, 1]) {
        const flange = new THREE.Mesh(new THREE.CylinderGeometry(w.r * 1.5, w.r * 1.5, 0.08, 16), steelMat);
        flange.rotation.z = Math.PI / 2;
        flange.position.x = (e * w.len) / 2;
        drum.add(flange);
      }
      // Stripes so you can see it turn.
      for (let i = 0; i < 4; i++) {
        const st = new THREE.Mesh(new THREE.BoxGeometry(w.len * 0.98, 0.05, 0.08), darkMat);
        const a = (i / 4) * Math.PI * 2;
        st.position.set(0, Math.cos(a) * w.r, Math.sin(a) * w.r);
        drum.add(st);
      }
      drum.position.set(w.x, deckY + WINCH_BASE + w.r * 1.5, w.z);
      this.group.add(drum);
      this.drum = drum;
      this.bag = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), new THREE.MeshStandardMaterial({ color: 0x2f6b55, roughness: 0.9, wireframe: false }));
      this.bag.castShadow = true;
      this.bag.visible = false;
      this.group.add(this.bag);
      this.bagRope = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0x222222 }));
      this.bagRope.frustumCulled = false;
      this.bagRope.visible = false;
      this.group.add(this.bagRope);
    }

    // --- Davit (pot & line hauler) -------------------------------------------------
    {
      const hz = lay.hauler.z, hx = lay.hauler.x;
      const postH = Math.max(1.6, H * 0.8);
      add(new THREE.CylinderGeometry(0.09, 0.12, postH, 8), steelMat, hx + 0.25, deckY + postH / 2, hz);
      const arm = new THREE.Group();
      arm.position.set(hx + 0.25, deckY + postH, hz);
      const reach = Math.max(1.0, B * 0.18);
      add(new THREE.BoxGeometry(reach + 0.3, 0.1, 0.1), steelMat, -reach / 2, 0, 0, arm);
      add(new THREE.CylinderGeometry(0.16, 0.16, 0.12, 10), orange, -reach, -0.05, 0, arm).rotation.x = Math.PI / 2;
      this.davitPot = add(new THREE.BoxGeometry(0.6, 0.4, 0.6), new THREE.MeshStandardMaterial({ color: 0x3a5a3a, wireframe: true }), -reach, -1.2, 0, arm);
      this.davitPot.visible = false;
      this.group.add(arm);
      this.davitArm = arm;
    }

    // --- Gutting table ----------------------------------------------------------------
    if (lay.table) {
      const tb = lay.table;
      add(new THREE.BoxGeometry(tb.w, 0.08, tb.l), steelMat, tb.x, deckY + 0.95, tb.z);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.BoxGeometry(0.06, 0.92, 0.06), steelMat, tb.x + sx * tb.w * 0.4, deckY + 0.46, tb.z + sz * tb.l * 0.4);
      this.tablePile = add(new THREE.SphereGeometry(0.5, 10, 6), new THREE.MeshStandardMaterial({ color: 0x9aa9b4, roughness: 0.3, metalness: 0.3 }), tb.x, deckY + 1.0, tb.z);
      this.tablePile.scale.set(tb.w * 0.8, 0.01, tb.l * 0.8);
    }

    // --- Bilge pump ------------------------------------------------------------------
    {
      const p = lay.pump;
      if (lay.wheelhouse) boxMesh(lay.boxes.find((b) => Math.abs((b.x0 + b.x1) / 2 - p.x) < 0.01 && Math.abs((b.z0 + b.z1) / 2 - p.z) < 0.01)!, new THREE.MeshStandardMaterial({ color: 0x3b6e9a, roughness: 0.5 }));
      const lever = new THREE.Group();
      lever.position.set(p.x, deckY + (lay.wheelhouse ? 1.0 : 0.4), p.z);
      add(new THREE.CylinderGeometry(0.03, 0.03, 0.8, 6), new THREE.MeshStandardMaterial({ color: 0xc0392b }), 0, 0.4, 0, lever);
      this.group.add(lever);
      this.pumpLever = lever;
    }

    // --- Stern boarding ladder ---------------------------------------------------------
    {
      const ld = lay.ladder;
      const ly0 = -KEEL_FRACTION * H + H * 0.2;
      for (const sx of [-0.25, 0.25]) add(new THREE.BoxGeometry(0.05, deckY - ly0 + 0.5, 0.05), steelMat, ld.x + sx, (deckY + ly0) / 2 + 0.25, ld.z - 0.1);
      for (let y = ly0; y < deckY; y += 0.35) add(new THREE.BoxGeometry(0.5, 0.04, 0.04), steelMat, ld.x, y, ld.z - 0.1);
    }

    // Bulwark rails along the gunwale.
    const railMat = new THREE.MeshStandardMaterial({ color: 0xdedbd2, roughness: 0.5 });
    const railY = -KEEL_FRACTION * H + H + 0.9;
    for (const side of [1, -1]) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 20; i++) {
        const zn = (i / 20) * 1.86 - 0.93;
        pts.push(new THREE.Vector3(side * hullWidth(zn) * (B / 2) * 0.97, railY + Math.max(0, zn) ** 2 * H * 0.25, zn * L / 2));
      }
      const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.035, 5);
      this.group.add(new THREE.Mesh(tube, railMat));
      // Stanchions.
      for (let i = 1; i < 20; i += 2) {
        const p = pts[i];
        add(new THREE.CylinderGeometry(0.025, 0.025, railY - deckY, 4), railMat, p.x, (railY + deckY) / 2, p.z);
      }
    }
  }

  setNight(night: number) {
    for (const m of this.navLights) m.emissiveIntensity = 0.2 + night * 4;
  }

  /** Animate machines. `dt` real seconds; `roll` = boat roll rate for bag swing. */
  update(dt: number, s: MachineState, boatQuat: THREE.Quaternion) {
    this.setNight(s.night);
    if (this.wheel) this.wheel.rotation.z = -s.rudder * Math.PI * 1.2;
    if (this.drum) this.drum.rotation.x += s.winchSpeed * dt;
    const lay = this.layout;
    if (this.bag && this.bagRope) {
      const show = s.bag !== null;
      this.bag.visible = this.bagRope.visible = show;
      if (show) {
        const t = s.bag!;
        const L = lay.length, H = this.type.hullDepth;
        const gh = Math.max(3.2, H * 1.5);
        const topY = lay.deckY + gh;
        // Pendulum: the bag swings with the boat's roll when hoisted.
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(boatQuat.clone().invert());
        const k = 6 / Math.max(1, 2 - t);
        this.bagSwing.v += (-up.x * 9.81 * 0.15 - this.bagSwing.a * k) * dt;
        this.bagSwing.v *= Math.exp(-dt * 0.6);
        this.bagSwing.a += this.bagSwing.v * dt;
        const ropeLen = 1.5 + (1 - t) * 6;
        const bz = lay.gantryZ - (1 - t) * L * 0.25;
        const by = topY - ropeLen;
        const bx = Math.sin(this.bagSwing.a) * ropeLen * t;
        const size = 0.6 + s.bagFill * Math.min(2.2, lay.beam * 0.18);
        this.bag.scale.set(size, size * 0.8, size * 1.3);
        this.bag.position.set(bx, by, bz);
        const pos = this.bagRope.geometry.attributes.position as THREE.BufferAttribute;
        pos.setXYZ(0, 0, topY, lay.gantryZ);
        pos.setXYZ(1, bx, by + size * 0.8, bz);
        pos.needsUpdate = true;
      }
    }
    if (this.davitArm && this.davitPot) {
      const h = s.hauler;
      this.davitArm.rotation.y = h === null ? 0.3 : Math.sin(Math.min(1, h * 1.2) * Math.PI) * -0.9 + 0.3;
      this.davitPot.visible = h !== null && h > 0.3;
      if (h !== null) this.davitPot.position.y = -2.4 + Math.min(1, h * 1.5) * 1.6;
    }
    if (this.pumpLever) this.pumpLever.rotation.x = s.pump === null ? 0.3 : Math.sin(s.pump * Math.PI * 2) * 0.7;
    if (this.tablePile) this.tablePile.scale.y = 0.01 + s.table * 0.35;
    if (this.spot && this.lampMat) {
      this.spot.intensity = s.light ? 900 : 0;
      this.lampMat.emissiveIntensity = s.light ? 8 : 0;
    }
  }
}
