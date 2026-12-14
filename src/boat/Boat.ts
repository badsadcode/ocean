// Boat physics. The hull is approximated by a grid of vertical "columns".
// Each column samples the real wave surface, contributes buoyancy in
// proportion to how much of it is under water, and feels anisotropic drag
// relative to the *moving* water (wave orbital velocity) — so boats surge on
// swells, heel in turns and pitch into head seas without any scripted motion.
//
// Body frame: +Z = bow (forward), +Y = up, +X = port (left).

import * as THREE from 'three';
import { clamp } from '../core/math';
import { RigidBody } from '../physics/RigidBody';
import type { WaveModel, WaveSample } from '../ocean/WaveModel';
import type { BoatType } from './BoatTypes';

export const WATER_DENSITY = 1025;
/** Centre of mass height above the keel, as a fraction of hull depth. */
export const KEEL_FRACTION = 0.3;
const G = 9.81;

interface Column {
  local: THREE.Vector3; // bottom-centre of the column, body space
  area: number; // m² of waterplane this column represents
  height: number; // keel → deck
  /** 0..1, set each step: how much of this column is submerged. */
  wet: number;
}

export interface TerrainQuery {
  heightAt(x: number, z: number): number;
}

export class Boat {
  readonly body = new RigidBody();
  readonly columns: Column[] = [];
  readonly type: BoatType;
  /** Body-space y of the keel. The body origin is the centre of mass,
   *  which sits low in the hull (engine + ballast), not at mid-depth. */
  readonly keelY: number;

  /** -0.4 (astern) … 1 (full ahead) */
  throttle = 0;
  /** -1 (hard port) … 1 (hard starboard) */
  rudder = 0;
  /** Extra mass on board (catch, cargo, fuel), kg. */
  payload = 0;
  /** Extra longitudinal drag (e.g. a trawl net in the water), N per (m/s)². */
  extraDrag = 0;
  /** Set when the hull hit something hard this step (impact speed, m/s). */
  lastImpact = 0;
  /** True if the engine has fuel. */
  engineOn = true;

  private dragLong: number;
  private dragLat: number;
  private heaveDamp: number;
  private waterplane = 0;
  private sample: WaveSample = { height: 0, nx: 0, ny: 1, nz: 0, vx: 0, vy: 0, vz: 0 };

  // scratch
  private wp = new THREE.Vector3();
  private pt = new THREE.Vector3();
  private v = new THREE.Vector3();
  private f = new THREE.Vector3();
  private qInv = new THREE.Quaternion();
  private fwd = new THREE.Vector3();

  constructor(type: BoatType) {
    this.type = type;
    const L = type.length, B = type.beam, H = type.hullDepth;
    this.keelY = -KEEL_FRACTION * H;
    const nL = 9, nB = 3;
    for (let i = 0; i < nL; i++) {
      const zn = (i + 0.5) / nL * 2 - 1; // -1 stern … +1 bow
      // Plan-view taper: full beam aft, narrowing to a point at the bow.
      const w = zn > 0.15 ? 1 - Math.pow((zn - 0.15) / 0.85, 1.6) * 0.85 : 1 - Math.max(0, -zn - 0.7) * 0.4;
      // The keel rises towards the bow (forefoot) for a realistic trim.
      const rise = Math.max(0, zn - 0.45) * H * 0.55;
      for (let j = 0; j < nB; j++) {
        const xn = (j + 0.5) / nB * 2 - 1;
        // Deadrise: outer columns sit a little higher than the keel line.
        const dead = Math.abs(xn) * H * 0.12;
        const area = (L / nL) * (B * w / nB);
        this.columns.push({
          local: new THREE.Vector3(xn * (B / 2) * w * 0.85, this.keelY + rise + dead, zn * (L / 2)),
          area,
          height: H - rise - dead,
          wet: 0,
        });
        this.waterplane += area;
      }
    }
    // Drag calibrated so that thrust == drag at the design top speed.
    this.dragLong = type.thrust / (type.topSpeed * type.topSpeed);
    this.dragLat = this.dragLong * 28;
    // Heave damping ~35% of critical for a box of this waterplane.
    const k = WATER_DENSITY * G * this.waterplane;
    this.heaveDamp = 0.35 * 2 * Math.sqrt(k * type.mass);
    this.updateMass();
  }

  /** Mass of water the hull displaces when submerged to the deck, kg. */
  get maxDisplacement() {
    return this.columns.reduce((a, c) => a + c.area * c.height * 0.82, 0) * WATER_DENSITY;
  }

  get totalMass() {
    return this.type.mass + this.payload;
  }

  /** Call after payload changes. Centre of mass is kept low (ballast). */
  updateMass() {
    const t = this.type;
    this.body.setBoxInertia(this.totalMass, t.beam, t.hullDepth, t.length);
    // Boats are long thin things with weight spread fore-aft: boost pitch/yaw.
    this.body.inertia.y *= 1.1;
  }

  /** Forward speed through the water (m/s), positive ahead. */
  get speed() {
    this.fwd.set(0, 0, 1).applyQuaternion(this.body.quaternion);
    return this.body.velocity.dot(this.fwd);
  }

  /** Heading in radians, 0 = +Z, increasing towards +X (clockwise from above … in this world, "east"). */
  get heading() {
    this.fwd.set(0, 0, 1).applyQuaternion(this.body.quaternion);
    return Math.atan2(this.fwd.x, this.fwd.z);
  }

  /** Place the boat at rest on the surface. */
  placeAt(x: number, z: number, heading: number, waves: WaveModel) {
    const b = this.body;
    b.position.set(x, waves.heightAt(x, z), z);
    b.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading);
    b.velocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
  }

  step(dt: number, waves: WaveModel, terrain: TerrainQuery) {
    const b = this.body;
    const t = this.type;
    const s = this.sample;
    this.qInv.copy(b.quaternion).invert();
    this.lastImpact = 0;

    let wetTotal = 0;
    for (const c of this.columns) {
      b.localToWorld(c.local, this.wp);
      waves.sample(this.wp.x, this.wp.z, s);
      const depth = s.height - this.wp.y;
      const wet = clamp(depth / c.height, 0, 1);
      c.wet = wet;
      if (wet <= 0) continue;
      wetTotal += wet * c.area;

      // --- Buoyancy (Archimedes), applied at the centre of submerged volume.
      const vol = c.area * c.height * wet * 0.82;
      this.f.set(0, WATER_DENSITY * G * vol, 0);
      const pt = this.pt.copy(this.wp);
      pt.y += Math.min(depth, c.height) * 0.5;
      b.applyForceAt(this.f, pt);

      // --- Hydrodynamic drag relative to moving water, in body space.
      // Friction drag follows wetted *surface*, which is nearly all there as
      // soon as the column bottom is a few cm under.
      const contact = clamp(depth / (0.12 * t.hullDepth), 0, 1);
      const share = (c.area / this.waterplane) * contact;
      const vel = b.pointVelocity(pt, this.v);
      vel.x -= s.vx; vel.y -= s.vy; vel.z -= s.vz;
      vel.applyQuaternion(this.qInv);
      const fx = -(this.dragLat * vel.x * Math.abs(vel.x) + this.dragLat * 0.6 * vel.x) * share;
      const fz = -((this.dragLong + this.extraDrag) * vel.z * Math.abs(vel.z) + this.dragLong * 0.4 * vel.z) * share;
      const fy = -(this.heaveDamp * vel.y + this.dragLat * 0.5 * vel.y * Math.abs(vel.y)) * share;
      this.f.set(fx, fy, fz).applyQuaternion(b.quaternion);
      b.applyForceAt(this.f, pt);
    }

    // --- Propulsion & steering act at the stern, below the waterline.
    const sternCol = this.columns[1]; // centre column of the aftmost row
    const propWet = sternCol.wet > 0.05 ? 1 : 0.15; // prop out of water = racing, no grip
    const throttle = this.engineOn ? this.throttle : 0;
    const stern = b.localToWorld(this.v.set(0, this.keelY + t.hullDepth * 0.05, -t.length * 0.45), new THREE.Vector3());
    this.f.set(0, 0, throttle * t.thrust * propWet).applyQuaternion(b.quaternion);
    b.applyForceAt(this.f, stern);

    // Rudder: side force from flow past the blade (hull speed + prop wash).
    const local = this.v.copy(b.velocity).applyQuaternion(this.qInv);
    const flow = local.z * Math.abs(local.z) + Math.max(0, throttle) * (t.thrust / this.dragLong) * 0.25;
    const rudderForce = this.rudder * this.dragLong * 0.5 * flow * propWet;
    this.f.set(rudderForce, 0, 0).applyQuaternion(b.quaternion);
    b.applyForceAt(this.f, stern);

    // Rotational damping (water resists roll/pitch/yaw beyond the column drag).
    const wd = 0.2 * (wetTotal / this.waterplane);
    this.f.copy(b.angularVelocity).multiplyScalar(-wd * this.totalMass * t.length);
    b.applyTorque(this.f);

    // Wind pushes on the topsides a little (applied in the caller via windForce).

    this.collideTerrain(terrain);
    b.step(dt);
  }

  /** Simple penalty-based grounding against island terrain. */
  private collideTerrain(terrain: TerrainQuery) {
    const b = this.body;
    const t = this.type;
    const probes = [
      [0, this.keelY + t.hullDepth * 0.3, t.length * 0.5],
      [0, this.keelY, -t.length * 0.5],
      [t.beam * 0.5, this.keelY + t.hullDepth * 0.2, 0],
      [-t.beam * 0.5, this.keelY + t.hullDepth * 0.2, 0],
      [0, this.keelY, 0],
    ];
    const p = new THREE.Vector3(), vel = new THREE.Vector3();
    for (const [x, y, z] of probes) {
      b.localToWorld(p.set(x, y, z), p);
      const h = terrain.heightAt(p.x, p.z);
      const pen = h - p.y;
      if (pen <= 0) continue;
      // Push out along the terrain normal (finite differences).
      const e = 2;
      const nx = terrain.heightAt(p.x - e, p.z) - terrain.heightAt(p.x + e, p.z);
      const nz = terrain.heightAt(p.x, p.z - e) - terrain.heightAt(p.x, p.z + e);
      const n = new THREE.Vector3(nx, 2 * e, nz).normalize();
      b.pointVelocity(p, vel);
      const vn = vel.dot(n);
      if (-vn > this.lastImpact) this.lastImpact = -vn;
      // Stiff enough to stop a boat at full speed within a metre or two,
      // capped so a deeply embedded hull is eased out instead of launched.
      const k = this.totalMass * 150;
      const c = this.totalMass * 25;
      const fn = Math.min(this.totalMass * 40, Math.max(0, k * Math.min(pen, 0.6) - c * vn));
      this.f.copy(n).multiplyScalar(fn);
      // Friction: scraping along rock bleeds speed quickly.
      const vt = vel.clone().addScaledVector(n, -vn);
      this.f.addScaledVector(vt, -this.totalMass * 2);
      b.applyForceAt(this.f, p);
    }
  }

  /** Approximate draft at the midships keel (for the UI and tests). */
  draft(waves: WaveModel) {
    const keel = this.body.localToWorld(new THREE.Vector3(0, this.keelY, 0), new THREE.Vector3());
    return waves.heightAt(keel.x, keel.z) - keel.y;
  }
}
