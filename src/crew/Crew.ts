// The skipper on foot.
//
// While aboard, the character lives in the BOAT's local frame (x/z on the
// deck), so they ride along with every pitch and roll for free. The deck's
// tilt and the boat's lurches are fed back as forces: in a big sea you'll
// stagger, slide into the rail, and — if you're unlucky — go over it.
// Overboard, the character switches to world space and floats on the real
// wave surface until they swim back to the stern ladder.

import * as THREE from 'three';
import { clamp, wrapAngle } from '../core/math';
import type { Game } from '../core/Game';
import { Character, type Activity, type Pose } from './Character';
import { collideDeck, type Station, type StationId } from './DeckLayout';
import { HAUL_RANGE } from '../fishing/Fishing';

export type CrewMode = 'helm' | 'walk' | 'overboard';

const RADIUS = 0.28;
const WALK = 1.2, RUN = 3.2, SWIM = 1.3;
const HYPOTHERMIA_S = 120;
/** Deck tilt (as horizontal gravity, m/s²) your boots can hold against (~13°). */
const GRIP = 2.2;

export class Crew {
  mode: CrewMode = 'helm';
  readonly character = new Character();
  /** Boat-local deck position (y unused) and velocity. */
  readonly local = new THREE.Vector3();
  readonly vel = new THREE.Vector2();
  facing = 0;
  readonly world = new THREE.Vector3();
  near: Station | null = null;
  /** Close enough to the ship's cat that E pets it. */
  petting = false;
  /** Station being operated with E held (pump/gutting). */
  using: StationId | null = null;
  light = false;
  hauler: number | null = null; // davit animation 0..1
  overboardTime = 0;
  firstPerson = false;
  camYaw = Math.PI; // relative to boat heading
  camPitch = 0.3;
  camDist = 5.5;
  private prevBoatVel = new THREE.Vector3();
  private pose: Pose = 'helm';
  /** Losing footing this frame (deck tilt / lurch beyond grip). */
  private staggering = false;
  /** The key press that stood you up must not also count as using a machine. */
  private swallowE = false;
  private warned = 0;

  constructor(private g: Game) {
    g.scene.add(this.character.group);
  }

  get layout() {
    return this.g.boatMesh.layout;
  }

  /** Called when the boat is (re)spawned. */
  reset() {
    this.mode = 'helm';
    this.using = null;
    this.light = false;
    this.hauler = null;
    this.prevBoatVel.copy(this.g.boat.body.velocity);
  }

  standUp() {
    this.swallowE = true;
    const s = this.layout.spawn;
    this.local.set(s.x, 0, s.z);
    this.vel.set(0, 0);
    this.facing = Math.PI;
    this.mode = 'walk';
    this.camYaw = this.facing + Math.PI;
    this.g.hud.toast('On deck. WASD to walk (Shift runs), E to use machines (walk back to the helm to steer), V for first person. She keeps her throttle and course while you\'re away from the helm.', 'info', 8);
  }

  takeHelm() {
    this.mode = 'helm';
    this.using = null;
    this.g.chase.reset();
  }

  /** Is the character inside the wheelhouse box? (camera goes first-person there) */
  private inWheelhouse() {
    const w = this.layout.wheelhouse;
    if (!w || this.mode !== 'walk') return false;
    return Math.abs(this.local.x - w.cx) < w.w / 2 && Math.abs(this.local.z - w.cz) < w.l / 2;
  }

  // ------------------------------------------------------------------ update
  update(dt: number) {
    const g = this.g;
    const inp = g.input;
    const boat = g.boat;
    const q = boat.body.quaternion;
    const qInv = q.clone().invert();

    if (inp.wasPressed('v') && this.mode !== 'helm') this.firstPerson = !this.firstPerson;

    if (this.mode === 'helm') {
      const h = this.layout.stations.find((s) => s.id === 'helm')!;
      this.local.set(h.x, 0, h.z);
      this.facing = 0;
      this.pose = 'helm';
      this.near = null;
      this.petting = false;
    } else if (this.mode === 'walk') {
      this.updateWalk(dt, qInv);
    } else {
      this.updateSwim(dt);
    }
    this.prevBoatVel.copy(boat.body.velocity);

    // Davit animation clock.
    if (this.hauler !== null) {
      this.hauler += dt / 3.5;
      if (this.hauler >= 1) this.hauler = null;
    }

    // Place the mesh.
    const ch = this.character.group;
    if (this.mode === 'overboard') {
      ch.position.copy(this.world);
      ch.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.facing);
    } else {
      boat.body.localToWorld(new THREE.Vector3(this.local.x, this.layout.deckY, this.local.z), ch.position);
      ch.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.facing));
    }
    const speed = this.vel.length();
    const rod = g.fishing.rod;
    const rodOut = this.mode === 'walk' && rod.state !== 'idle';
    let act: Activity = null;
    if (this.using === 'pump') act = 'pump';
    else if (this.using === 'gutting') act = 'gut';
    else if (this.staggering) act = 'stagger';
    else if (rodOut) act = rod.state === 'reeling' && rod.holding ? 'reel' : 'rod';
    this.character.animate(dt, this.pose, speed, g.realTime, act, rodOut);
    ch.visible = !(this.mode !== 'helm' && (this.firstPerson || this.inWheelhouse()));
  }

  private updateWalk(dt: number, qInv: THREE.Quaternion) {
    const g = this.g, inp = g.input, lay = this.layout, boat = g.boat;
    // --- intent: camera-relative WASD in the deck frame -----------------------------
    let ix = 0, iz = 0;
    if (inp.isDown('w', 'arrowup')) iz += 1;
    if (inp.isDown('s', 'arrowdown')) iz -= 1;
    if (inp.isDown('a', 'arrowleft')) ix += 1;
    if (inp.isDown('d', 'arrowright')) ix -= 1;
    const camFwdYaw = this.firstPerson || this.inWheelhouse() ? this.camYaw : this.camYaw + Math.PI;
    const fx = Math.sin(camFwdYaw), fz = Math.cos(camFwdYaw);
    // left = (fz, -fx) in this frame (+X is port)
    let dx = fx * iz + fz * ix, dz = fz * iz - fx * ix;
    const len = Math.hypot(dx, dz);
    const busy = this.using !== null;
    const max = busy ? 0 : inp.isDown('shift') ? RUN : WALK;
    if (len > 0) { dx /= len; dz /= len; }
    const accel = 12;
    this.vel.x += clamp(dx * max - this.vel.x, -accel * dt, accel * dt);
    this.vel.y += clamp(dz * max - this.vel.y, -accel * dt, accel * dt);

    // --- the sea fights back: deck tilt + boat lurches ---------------------------------
    const gl = new THREE.Vector3(0, -9.81, 0).applyQuaternion(qInv);
    const acc = boat.body.velocity.clone().sub(this.prevBoatVel).divideScalar(Math.max(dt, 1e-3)).applyQuaternion(qInv);
    // Apparent horizontal force = gravity's deck component − boat acceleration.
    const sx = gl.x - acc.x * 0.6, sz = gl.z - acc.z * 0.6;
    const sh = Math.hypot(sx, sz);
    this.staggering = sh > GRIP + 0.4;
    if (sh > GRIP) {
      const k = (sh - GRIP) / sh;
      this.vel.x += sx * k * dt * 1.6;
      this.vel.y += sz * k * dt * 1.6;
    }

    // --- move + collide ------------------------------------------------------------------
    this.local.x += this.vel.x * dt;
    this.local.z += this.vel.y * dt;
    const atRail = collideDeck(lay, this.local, this.vel, RADIUS);

    // Pinned against the rail by a big roll? Small boats, low rails, bad luck…
    if (atRail !== 0) {
      const outward = sx * atRail;
      const railFactor = lay.wheelhouse ? 1 : 1.6; // dories have barely any freeboard
      if (outward > 4.2 / railFactor && Math.random() < dt * 0.5 * (outward / 4.2)) this.goOverboard();
    }

    if (Math.hypot(this.vel.x, this.vel.y) > 0.2 && !busy) {
      const target = Math.atan2(this.vel.x, this.vel.y);
      this.facing += wrapAngle(target - this.facing) * (1 - Math.exp(-dt * 10));
    }
    this.pose = busy ? 'work' : 'walk';

    // --- stations ----------------------------------------------------------------------
    this.near = null;
    let bd = Infinity;
    for (const s of lay.stations) {
      const d = Math.hypot(s.x - this.local.x, s.z - this.local.z);
      if (d < s.r && d < bd) { bd = d; this.near = s; }
    }
    if (this.using && (!this.near || this.near.id !== this.using || !inp.isDown('e'))) this.using = null;
    const pressedE = inp.wasPressed('e') && !this.swallowE;
    this.swallowE = false;
    // The cat wins over a machine if it's the closer of the two.
    const cat = g.cat;
    this.petting = cat.canPet(this.local) && (!this.near || Math.hypot(cat.local.x - this.local.x, cat.local.z - this.local.z) < bd);
    if (this.petting && !busy && pressedE) {
      g.hud.toast(cat.pet());
      this.facing = Math.atan2(cat.local.x - this.local.x, cat.local.z - this.local.z);
      this.character.gestureOnce('pet');
    }
    else if (this.near && pressedE) this.interact(this.near);
    if (this.using && this.near) this.facing += wrapAngle(this.near.facing - this.facing) * (1 - Math.exp(-dt * 8));
  }

  private interact(s: Station) {
    const g = this.g;
    const ctx = g.ctx();
    switch (s.id) {
      case 'helm': this.takeHelm(); break;
      case 'light':
        this.light = !this.light;
        g.hud.toast(this.light ? 'Searchlight on.' : 'Searchlight off.');
        break;
      case 'winch':
        g.hud.toast(g.fishing.toggleTrawl(ctx));
        this.character.gestureOnce('crank');
        break;
      case 'hauler': {
        const near = g.fishing.nearestGear(ctx.x, ctx.z);
        const t = g.player.boat;
        let kind: 'pots' | 'longline' = 'pots';
        if (near && near.dist < HAUL_RANGE) kind = near.gear.kind;
        else if (ctx.depth > 90 && t.gear.includes('longline')) kind = 'longline';
        const before = g.player.gear.length;
        g.hud.toast(g.fishing.potsOrLine(kind, ctx));
        if (g.player.gear.length !== before) {
          this.hauler = 0;
          this.character.gestureOnce('throw');
        }
        break;
      }
      case 'pump':
      case 'gutting':
        this.using = s.id;
        break;
    }
  }

  goOverboard() {
    const g = this.g;
    g.boat.body.localToWorld(new THREE.Vector3(this.local.x * 1.15, 0, this.local.z), this.world);
    this.world.y = g.waves.heightAt(this.world.x, this.world.z);
    this.mode = 'overboard';
    this.using = null;
    this.firstPerson = false;
    this.overboardTime = 0;
    this.warned = 0;
    g.warpIndex = 0;
    g.hud.toast('MAN OVERBOARD! Swim to the stern ladder and press E. The boat won\'t wait for you…', 'warn', 10);
    g.hud.shake(1);
  }

  private ladderWorld() {
    const lay = this.layout;
    const H = this.g.player.boat.hullDepth;
    return this.g.boat.body.localToWorld(new THREE.Vector3(lay.ladder.x, -0.3 * H, lay.ladder.z - 0.6), new THREE.Vector3());
  }

  private updateSwim(dt: number) {
    const g = this.g, inp = g.input;
    this.overboardTime += dt;
    const s = g.waves.sample(this.world.x, this.world.z, { height: 0, nx: 0, ny: 1, nz: 0, vx: 0, vy: 0, vz: 0 });
    let ix = 0, iz = 0;
    if (inp.isDown('w', 'arrowup')) iz += 1;
    if (inp.isDown('s', 'arrowdown')) iz -= 1;
    if (inp.isDown('a', 'arrowleft')) ix += 1;
    if (inp.isDown('d', 'arrowright')) ix -= 1;
    const yaw = g.boat.heading + this.camYaw + Math.PI;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    let dx = fx * iz + fz * ix, dz = fz * iz - fx * ix;
    const len = Math.hypot(dx, dz);
    if (len > 0) { dx /= len; dz /= len; this.facing = Math.atan2(dx, dz); }
    const sp = inp.isDown('shift') ? SWIM * 1.4 : SWIM;
    this.vel.set(dx * sp, dz * sp);
    // Waves carry you (orbital motion) and the wind drifts you.
    this.world.x += (this.vel.x + s.vx * 0.8) * dt;
    this.world.z += (this.vel.y + s.vz * 0.8) * dt;
    this.world.y = s.height - this.character.waterline;
    // Don't swim through the hull.
    const lp = this.g.boat.body.position;
    const local = this.world.clone().sub(lp).applyQuaternion(this.g.boat.body.quaternion.clone().invert());
    const lay = this.layout;
    if (Math.abs(local.z) < lay.length / 2 && Math.abs(local.x) < lay.halfWidthAt(local.z) + 0.8) {
      local.x = Math.sign(local.x || 1) * (lay.halfWidthAt(local.z) + 0.8);
      const w = local.applyQuaternion(this.g.boat.body.quaternion).add(lp);
      this.world.x = w.x; this.world.z = w.z;
    }
    this.pose = 'swim';
    this.near = null;
    this.petting = false;

    const ladder = this.ladderWorld();
    const d = Math.hypot(ladder.x - this.world.x, ladder.z - this.world.z);
    if (d < 3 && inp.wasPressed('e')) {
      this.mode = 'walk';
      this.local.set(lay.ladder.x, 0, lay.zMin + 0.4);
      this.vel.set(0, 0);
      g.hud.toast('You haul yourself up the ladder, soaked and humbled.', 'info');
      return;
    }
    const t = this.overboardTime;
    if (t > 60 && this.warned < 1) { this.warned = 1; g.hud.toast('You\'re getting very cold…', 'warn'); }
    if (t > 100 && this.warned < 2) { this.warned = 2; g.hud.toast('Your arms are going numb!', 'warn'); }
    if (t > HYPOTHERMIA_S) {
      this.mode = 'helm';
      g.rescue('Hypothermia! A passing boat fished you out and brought your boat in.');
    }
  }

  /** Hold-E jobs: run each frame from Game with sim time. */
  work(dt: number, gameHours: number) {
    const g = this.g;
    if (this.using === 'pump') {
      const rate = g.boat.maxDisplacement * 0.004; // kg per second
      g.player.bilge = Math.max(0, g.player.bilge - rate * dt);
    } else if (this.using === 'gutting') {
      const did = g.player.gut(dt * (3 + g.player.boat.length * 0.25));
      if (did <= 0) { this.using = null; g.hud.toast('Nothing left to gut.'); }
    }
    void gameHours;
  }

  /** Contextual prompt for the HUD, or null. */
  prompt(): string | null {
    const g = this.g;
    if (this.mode === 'overboard') {
      const d = this.ladderWorld().distanceTo(this.world);
      const left = Math.max(0, HYPOTHERMIA_S - this.overboardTime);
      return d < 3 ? '<kbd>E</kbd> Climb the ladder' : `Swim to the stern ladder: ${d.toFixed(0)} m · ${left.toFixed(0)} s of warmth left`;
    }
    if (this.mode !== 'walk') return null;
    if (this.petting && !this.using) return `<kbd>E</kbd> Pet ${g.cat.name}${g.cat.asleep ? ' (asleep)' : ''}`;
    const s = this.near;
    if (!s) return null;
    switch (s.id) {
      case 'helm': return `<kbd>E</kbd> ${s.label}`;
      case 'light': return `<kbd>E</kbd> Searchlight ${this.light ? 'off' : 'on'}`;
      case 'winch': {
        const t = g.fishing.trawl.state;
        return t === 'stowed' ? '<kbd>E</kbd> Winch: shoot the trawl' : t === 'towing' ? `<kbd>E</kbd> Winch: haul the net (${g.fishing.netKg.toFixed(0)} kg in the bag)` : `Winch running… ${Math.round(g.fishing.trawl.progress * 100)}%`;
      }
      case 'hauler': {
        const ctx = g.ctx();
        const n = g.fishing.nearestGear(ctx.x, ctx.z);
        return n && n.dist < HAUL_RANGE ? `<kbd>E</kbd> Haul ${n.gear.kind === 'pots' ? 'pot' : 'longline'} (${n.gear.soak.toFixed(1)} h soak)` : '<kbd>E</kbd> Set a pot / longline here';
      }
      case 'pump': return this.using === 'pump' ? `Pumping… bilge ${g.player.bilge.toFixed(0)} kg` : `Hold <kbd>E</kbd> to pump the bilge (${g.player.bilge.toFixed(0)} kg of water)`;
      case 'gutting': {
        const u = g.player.ungutted();
        return this.using === 'gutting' ? `Gutting… ${u.toFixed(0)} kg to go` : u > 0 ? `Hold <kbd>E</kbd> to gut & clean the catch (${u.toFixed(0)} kg, +30% price, keeps longer)` : 'Gutting table: nothing to clean';
      }
    }
  }

  // ------------------------------------------------------------------ camera
  updateCamera(dt: number) {
    const g = this.g, inp = g.input, cam = g.camera;
    const fp = this.firstPerson || this.inWheelhouse();
    this.camYaw -= inp.dragX * 0.005;
    this.camPitch = clamp(this.camPitch + inp.dragY * 0.004 * (fp ? -1 : 1), fp ? -1.2 : -0.2, 1.3);
    this.camDist = clamp(this.camDist * (1 + inp.wheel * 0.1), 1.8, 30);
    const heading = g.boat.heading;
    const ch = this.character.group.position;
    if (fp) {
      // Eyes at head height, along the boat's "up" so the horizon heels with you.
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(g.boat.body.quaternion);
      cam.position.copy(ch).addScaledVector(up, 1.62);
      const yaw = heading + this.camYaw;
      const look = new THREE.Vector3(Math.sin(yaw) * Math.cos(this.camPitch), -Math.sin(this.camPitch), Math.cos(yaw) * Math.cos(this.camPitch));
      cam.up.copy(up).lerp(new THREE.Vector3(0, 1, 0), 0.5);
      cam.lookAt(cam.position.clone().add(look));
      return;
    }
    cam.up.set(0, 1, 0);
    const a = heading + this.camYaw;
    const target = ch.clone().add(new THREE.Vector3(0, this.mode === 'overboard' ? 0.4 : 1.4, 0));
    const cp = Math.cos(this.camPitch);
    cam.position.set(target.x + Math.sin(a) * cp * this.camDist, target.y + Math.sin(this.camPitch) * this.camDist, target.z + Math.cos(a) * cp * this.camDist);
    const w = g.waves.heightAt(cam.position.x, cam.position.z);
    if (cam.position.y < w + 0.6) cam.position.y = w + 0.6;
    cam.lookAt(target);
    void dt;
  }
}
