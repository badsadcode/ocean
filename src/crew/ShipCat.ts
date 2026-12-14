// Haddock, the ship's cat.
//
// The model is a BadZoo export (badsadcode/badzoo: `npm run cli -- export cat 1`):
// a skinned, rigged GLB with Idle / Walk / Trot / Sit / Sleep / Eat / Attack clips.
// Like the skipper, the cat lives in the boat's local frame and collides with
// the same deck layout. Its brain is a small state machine: wander, sit, nap,
// beg at the gutting table, shelter in the wheelhouse when the sea gets up, and
// tolerate being petted (which is good luck, up to a point).

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { wrapAngle } from '../core/math';
import type { Game } from '../core/Game';
import { collideDeck, deckFree, type DeckLayout } from './DeckLayout';

export const CAT_NAME = 'Haddock';
const MODEL_URL = `${import.meta.env.BASE_URL}models/ship-cat.glb`;
const RADIUS = 0.2;
const SCALE = 1.15;
const STROLL = 0.45, HURRY = 1.3; // m/s
/** Game hours of extra bite luck after a pet. */
const LUCK_HOURS = 2;
export const CAT_LUCK = 1.15;

type CatState = 'sit' | 'nap' | 'wander' | 'follow' | 'beg' | 'eat' | 'shelter' | 'petted' | 'swat';
type Clip = 'Idle' | 'Walk' | 'Trot' | 'Sit' | 'Sleep' | 'Eat' | 'Attack';

interface Pt { x: number; z: number }

export class ShipCat {
  readonly group = new THREE.Group();
  state: CatState = 'sit';
  /** Boat-local deck position and velocity (vel.y is the z component). */
  readonly local = new THREE.Vector3();
  readonly vel = new THREE.Vector2();
  facing = Math.PI;
  /** Game hours of pet-luck left. */
  luck = 0;
  private timer = 3;
  private route: Pt[] = [];
  private speed = STROLL;
  private stall = { t: 0, d: Infinity };
  private pets: number[] = []; // real-time stamps of recent pets
  private sulkUntil = -Infinity;
  private meowIn = 6;
  private layoutRef: DeckLayout | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private clipSpeed = new Map<string, number>();
  private current: THREE.AnimationAction | null = null;
  private roughness = 0;

  constructor(private g: Game) {
    g.scene.add(this.group);
    new GLTFLoader().load(MODEL_URL, (gltf) => {
      const model = gltf.scene;
      model.scale.setScalar(SCALE);
      model.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          o.castShadow = true;
          o.frustumCulled = false; // skinned bounds lag the animation
        }
      });
      this.group.add(model);
      this.mixer = new THREE.AnimationMixer(model);
      for (const clip of gltf.animations) {
        const a = this.mixer.clipAction(clip);
        if (clip.name === 'Attack') { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
        this.actions.set(clip.name, a);
        this.clipSpeed.set(clip.name, (clip.userData as { speed?: number })?.speed ?? 0);
      }
      // GLTFLoader puts glTF animation extras on the clip's userData only in some
      // versions; fall back to the measured BadZoo cat cycle speeds.
      if (!this.clipSpeed.get('Walk')) this.clipSpeed.set('Walk', 0.227 * SCALE);
      else this.clipSpeed.set('Walk', this.clipSpeed.get('Walk')! * SCALE);
      if (!this.clipSpeed.get('Trot')) this.clipSpeed.set('Trot', 0.876 * SCALE);
      else this.clipSpeed.set('Trot', this.clipSpeed.get('Trot')! * SCALE);
      this.play('Sit', 0);
    }, undefined, () => {
      // No model, no cat. The boat sails on, sadly.
      this.group.visible = false;
    });
  }

  get name() { return CAT_NAME; }
  get lucky() { return this.luck > 0; }
  get asleep() { return this.state === 'nap' || (this.state === 'shelter' && this.route.length === 0); }

  /** Put the cat somewhere sensible on a (new) boat. */
  private settleOn(lay: DeckLayout) {
    this.layoutRef = lay;
    const p = this.napSpots(lay)[0];
    this.local.set(p.x, 0, p.z);
    this.vel.set(0, 0);
    this.route = [];
    this.setState('nap', 20);
  }

  // ------------------------------------------------------------------ places
  /** Inside the wheelhouse, beside the warm pump, or tucked by the console. */
  private napSpots(lay: DeckLayout): Pt[] {
    const out: Pt[] = [];
    const w = lay.wheelhouse;
    if (w) out.push({ x: w.cx - w.w / 2 + 0.55, z: w.cz });
    out.push({ x: lay.pump.x + 0.75, z: lay.pump.z + 0.2 });
    if (!w) out.push({ x: 0, z: 0.35 });
    return out.filter((p) => deckFree(lay, p.x, p.z, RADIUS * 0.9));
  }

  private shelterSpot(lay: DeckLayout): Pt {
    const w = lay.wheelhouse;
    return w ? { x: w.cx + w.w / 2 - 0.55, z: w.cz - w.l / 2 + 0.6 } : { x: 0, z: 0.35 };
  }

  /** Route to a point, going through the wheelhouse doorway when one end is inside. */
  private routeTo(target: Pt) {
    const lay = this.layoutRef!, w = lay.wheelhouse;
    this.route = [];
    if (w) {
      const inside = (p: Pt) => Math.abs(p.x - w.cx) < w.w / 2 && Math.abs(p.z - w.cz) < w.l / 2;
      const a = inside({ x: this.local.x, z: this.local.z }), b = inside(target);
      const doorOut = { x: w.cx, z: w.cz - w.l / 2 - 0.45 }, doorIn = { x: w.cx, z: w.cz - w.l / 2 + 0.45 };
      if (a && !b) this.route.push(doorIn, doorOut);
      if (!a && b) this.route.push(doorOut, doorIn);
    }
    this.route.push(target);
    this.stall = { t: 0, d: Infinity };
  }

  private randomDeckPoint(): Pt | null {
    const lay = this.layoutRef!;
    for (let i = 0; i < 30; i++) {
      const z = lay.zMin + Math.random() * (lay.zMax - lay.zMin);
      const hw = lay.halfWidthAt(z);
      const x = (Math.random() * 2 - 1) * hw;
      if (deckFree(lay, x, z, RADIUS + 0.1)) return { x, z };
    }
    return null;
  }

  // ------------------------------------------------------------------ brain
  private setState(s: CatState, seconds: number) {
    this.state = s;
    this.timer = seconds;
  }

  private think() {
    const g = this.g, lay = this.layoutRef!, crew = g.crew;
    const r = Math.random();
    if (this.roughness > 0.55) {
      this.setState('shelter', 30);
      this.speed = HURRY;
      this.routeTo(this.shelterSpot(lay));
      return;
    }
    if (crew.mode === 'walk' && crew.using === 'gutting') {
      this.setState('beg', 8);
      this.speed = HURRY;
      const p = crew.local;
      this.routeTo({ x: p.x - 0.45, z: p.z - 0.75 });
      return;
    }
    const sleepy = g.sky.night ? 0.55 : 0.25;
    if (r < sleepy) {
      const spots = this.napSpots(lay);
      this.setState('nap', 25 + Math.random() * 50);
      this.speed = STROLL;
      if (spots.length) this.routeTo(spots[Math.floor(Math.random() * spots.length)]);
    } else if (r < sleepy + 0.15 && crew.mode === 'walk') {
      this.setState('follow', 12);
      this.speed = STROLL * 1.6;
      this.route = [];
    } else if (r < sleepy + 0.45) {
      const p = this.randomDeckPoint();
      this.setState('wander', 15);
      this.speed = STROLL;
      if (p) this.routeTo(p);
    } else {
      this.setState('sit', 5 + Math.random() * 9);
      this.route = [];
    }
  }

  /** Is the skipper close enough to pet? */
  canPet(p: { x: number; z: number }) {
    return this.group.visible && this.mixer !== null && Math.hypot(p.x - this.local.x, p.z - this.local.z) < 1.1;
  }

  /** Returns a line for the HUD. */
  pet(): string {
    const now = this.g.realTime;
    if (now < this.sulkUntil) return `${CAT_NAME} is sulking and will not be touched. Give it a minute.`;
    this.pets = this.pets.filter((t) => now - t < 30);
    this.pets.push(now);
    this.route = [];
    this.vel.set(0, 0);
    if (this.pets.length > 4) {
      this.pets = [];
      this.luck = 0;
      this.sulkUntil = now + 45;
      this.setState('swat', 1.4);
      this.play('Attack', 0.1);
      this.g.sound.meow();
      this.g.hud.shake(0.2);
      return `${CAT_NAME} has had quite enough of that, thank you. (Luck gone.)`;
    }
    const woke = this.asleep;
    this.setState('petted', 4);
    this.luck = LUCK_HOURS;
    this.g.sound.purr(3);
    return woke
      ? `${CAT_NAME} wakes, glares, then purrs anyway. Bites come a little quicker for a while.`
      : `${CAT_NAME} purrs like an outboard. The fish seem friendlier (+15% bites for ${LUCK_HOURS} h).`;
  }

  // ------------------------------------------------------------------ update
  update(dt: number, gameHours: number) {
    const g = this.g;
    const lay = g.boatMesh.layout;
    if (lay !== this.layoutRef) this.settleOn(lay);
    this.luck = Math.max(0, this.luck - gameHours);

    // How rough is it? Smoothed deck tilt plus the weather.
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(g.boat.body.quaternion);
    const tilt = Math.acos(Math.min(1, up.y)); // radians
    const rough = Math.max(tilt / 0.2, g.weather.storm);
    this.roughness += (rough - this.roughness) * (1 - Math.exp(-dt / (rough > this.roughness ? 0.5 : 20)));

    // --- decisions ------------------------------------------------------------------
    this.timer -= dt;
    if (this.state === 'swat' || this.state === 'petted') {
      if (this.timer <= 0) this.setState('sit', 3);
    } else if (this.roughness > 0.55 && this.state !== 'shelter') {
      this.think();
    } else if (this.state === 'beg' || this.state === 'eat') {
      const crew = g.crew;
      if (crew.using === 'gutting') {
        this.timer = Math.max(this.timer, 2);
        if (this.route.length === 0 && this.state === 'beg' && Math.random() < dt / 5) {
          this.setState('eat', 2.5 + Math.random() * 2); // a scrap falls off the table
        } else if (this.state === 'eat' && this.timer <= 0.1) this.setState('beg', 4);
      }
      if (this.timer <= 0) this.think();
    } else if (this.timer <= 0 || (g.crew.using === 'gutting' && this.state !== 'nap')) {
      this.think();
    }

    if (this.state === 'follow') {
      const p = g.crew.local;
      if (g.crew.mode !== 'walk') this.timer = 0;
      else if (Math.hypot(p.x - this.local.x, p.z - this.local.z) > 1.4) this.route = [{ x: p.x, z: p.z - 0.6 }];
      else this.route = [];
    }

    // --- movement -----------------------------------------------------------------------
    let want = 0;
    const tgt = this.route[0];
    if (tgt) {
      const dx = tgt.x - this.local.x, dz = tgt.z - this.local.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.15) {
        this.route.shift();
      } else {
        want = Math.min(this.speed, d * 2.5 + 0.15);
        this.vel.x += ((dx / d) * want - this.vel.x) * (1 - Math.exp(-dt * 8));
        this.vel.y += ((dz / d) * want - this.vel.y) * (1 - Math.exp(-dt * 8));
        // Stuck behind something? Give up on this errand.
        this.stall.t += dt;
        if (this.stall.t > 2.5) {
          if (d > this.stall.d - 0.2) { this.route = []; this.timer = Math.min(this.timer, 0.5); }
          this.stall = { t: 0, d };
        }
      }
    }
    if (!this.route.length) this.vel.multiplyScalar(Math.exp(-dt * 10));
    this.local.x += this.vel.x * dt;
    this.local.z += this.vel.y * dt;
    collideDeck(lay, this.local, this.vel, RADIUS);
    const sp = this.vel.length();
    if (sp > 0.08) this.facing += wrapAngle(Math.atan2(this.vel.x, this.vel.y) - this.facing) * (1 - Math.exp(-dt * 8));
    else if (this.state === 'beg' || this.state === 'petted' || this.state === 'follow') {
      // Look at the skipper.
      const p = g.crew.local;
      this.facing += wrapAngle(Math.atan2(p.x - this.local.x, p.z - this.local.z) - this.facing) * (1 - Math.exp(-dt * 5));
    }

    // --- voice ---------------------------------------------------------------------------
    const near = g.camera.position.distanceTo(this.group.position) < 18;
    this.meowIn -= dt;
    if (this.meowIn <= 0) {
      this.meowIn = this.state === 'beg' ? 3 + Math.random() * 4 : 25 + Math.random() * 60;
      if (near && !this.asleep && this.state !== 'eat') g.sound.meow();
    }

    // --- animation -------------------------------------------------------------------------
    if (this.state !== 'swat') {
      if (sp > 0.75) this.play('Trot', 0.25, sp / this.clipSpeed.get('Trot')!);
      else if (sp > 0.06) this.play('Walk', 0.25, Math.max(0.6, sp / this.clipSpeed.get('Walk')!));
      else {
        const rest: Record<CatState, Clip> = {
          sit: 'Sit', nap: 'Sleep', wander: 'Idle', follow: 'Sit', beg: 'Sit', eat: 'Eat', shelter: 'Sleep', petted: 'Sit', swat: 'Attack',
        };
        this.play(rest[this.state], 0.45);
      }
    }
    this.mixer?.update(dt);

    // --- place on the deck ------------------------------------------------------------------
    g.boat.body.localToWorld(new THREE.Vector3(this.local.x, lay.deckY, this.local.z), this.group.position);
    this.group.quaternion.copy(g.boat.body.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.facing));
  }

  private play(name: Clip, fade: number, timeScale = 1) {
    const a = this.actions.get(name);
    if (!a) return;
    a.timeScale = timeScale;
    if (a === this.current) return;
    if (name === 'Attack') a.reset();
    a.enabled = true;
    a.play();
    if (this.current) this.current.crossFadeTo(a, fade, false);
    else a.setEffectiveWeight(1);
    this.current = a;
  }
}
