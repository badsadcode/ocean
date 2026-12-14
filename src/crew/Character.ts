// The skipper: a fisherman in yellow oilskins, a sou'wester and wellies.
//
// The real model is a BadCharacters export (badsadcode/badcharacters, recipe in
// public/models/skipper.badchar.json; regenerate with tools/skipper.badcharacters.ts):
// a skinned, Unity-named rig with the clips we need (sailor's rolling walk, run,
// swim, float, winch cranking, pot throwing, gutting, pumping, rod work). Until it loads (or if it can't), a figure built from simple
// shapes stands in, animated by hand. Pivot is at the feet; the character faces +Z.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export type Pose = 'idle' | 'walk' | 'work' | 'helm' | 'swim';
/** What the hands are busy with (picks the clip within a pose). */
export type Activity = 'gut' | 'pump' | 'rod' | 'reel' | 'stagger' | null;
/** One-off gestures that play once over whatever the pose is. */
export type Gesture = 'crank' | 'throw' | 'pet' | 'cast';

const MODEL_URL = `${import.meta.env.BASE_URL}models/skipper.glb`;
/** Ground speed each locomotion clip covers at timeScale 1 (m/s), measured from the foot plants. */
const CLIP_SPEED: Record<string, number> = { WalkHeavy: 0.758, Run: 3.278, WalkDrunk: 0.877, Swim: 1.0 };
const GESTURE_CLIP: Record<Gesture, { clip: string; seconds: number }> = {
  crank: { clip: 'RaiseAnchor', seconds: 2.4 }, // looping clip, played for a while
  throw: { clip: 'DropAnchor', seconds: 0 }, // one-shot: its own length
  pet: { clip: 'SearchLow', seconds: 2.2 },
  cast: { clip: 'FishCast', seconds: 0 },
};
const ROD_LENGTH = 2.1;

export class Character {
  readonly group = new THREE.Group();
  private body = new THREE.Group(); // everything above the hips (tilts for swimming)
  private legL: THREE.Group;
  private legR: THREE.Group;
  private armL: THREE.Group;
  private armR: THREE.Group;
  readonly hand = new THREE.Object3D(); // right hand (fallback figure)
  /** The fishing rod, held in the right fist; shown while a line is out. */
  readonly rod = new THREE.Group();
  readonly rodTip = new THREE.Object3D();
  private phase = 0;
  private simple = new THREE.Group();
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private current: THREE.AnimationAction | null = null;
  private gesture: { action: THREE.AnimationAction; left: number } | null = null;
  private hips: THREE.Object3D | null = null;
  private chest: THREE.Object3D | null = null;
  /** How far the feet (origin) sit below the water surface while in the sea, m. */
  waterline = 0.25;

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
      this.simple.add(g);
      return g;
    };
    this.legL = leg(1);
    this.legR = leg(-1);
    this.body.position.y = 0.86;
    this.simple.add(this.body);
    this.group.add(this.simple);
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

    // Rod: a tapered blank along the hand's +Z (the BadCharacters tool-socket axis).
    const blank = new THREE.Mesh(
      new THREE.CylinderGeometry(0.006, 0.016, ROD_LENGTH, 6).rotateX(Math.PI / 2).translate(0, 0, ROD_LENGTH / 2 - 0.25),
      new THREE.MeshStandardMaterial({ color: 0x1b1b1b, roughness: 0.4 }),
    );
    blank.castShadow = true;
    this.rod.add(blank);
    this.rodTip.position.set(0, 0, ROD_LENGTH - 0.25);
    this.rod.add(this.rodTip);
    this.rod.visible = false;
    // Fallback figure: rod sticks up out of the fist.
    this.rod.rotation.x = -Math.PI / 2;
    this.hand.add(this.rod);

    new GLTFLoader().load(MODEL_URL, (gltf) => this.useModel(gltf.scene, gltf.animations), undefined, () => {
      /* keep the stand-in */
    });
  }

  private useModel(model: THREE.Object3D, clips: THREE.AnimationClip[]) {
    model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = true;
        o.frustumCulled = false;
      }
    });
    this.group.remove(this.simple);
    this.group.add(model);
    this.mixer = new THREE.AnimationMixer(model);
    for (const c of clips) {
      const a = this.mixer.clipAction(c);
      if (['DropAnchor', 'FishCast'].includes(c.name)) {
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
      }
      this.actions.set(c.name, a);
    }
    this.hips = model.getObjectByName('Hips') ?? null;
    this.chest = model.getObjectByName('UpperChest') ?? model.getObjectByName('Chest') ?? null;
    const socket = model.getObjectByName('Socket_RightHand_Tool') ?? model.getObjectByName('RightHand');
    if (socket) {
      this.rod.rotation.set(0, 0, 0);
      socket.add(this.rod);
    }
    this.play('IdleConfident', 0);
  }

  /** Play a one-off gesture (cranking the winch, throwing a pot, petting the cat…). */
  gestureOnce(g: Gesture) {
    const spec = GESTURE_CLIP[g];
    const a = this.actions.get(spec.clip);
    if (!a || !this.mixer) return;
    a.reset();
    a.timeScale = 1;
    a.enabled = true;
    a.setEffectiveWeight(1);
    a.play();
    if (this.current && this.current !== a) this.current.crossFadeTo(a, 0.2, false);
    this.current = a;
    this.gesture = { action: a, left: spec.seconds || a.getClip().duration };
  }

  private play(name: string, fade: number, timeScale = 1) {
    const a = this.actions.get(name);
    if (!a) return;
    a.timeScale = timeScale;
    if (a === this.current) return;
    a.reset();
    a.enabled = true;
    a.setEffectiveWeight(1);
    a.play();
    if (this.current) this.current.crossFadeTo(a, fade, false);
    this.current = a;
  }

  /** World position of the rod tip (where the fishing line leaves). */
  rodTipWorld(out: THREE.Vector3) {
    return this.rodTip.getWorldPosition(out);
  }

  /** @param speed m/s along the deck, used for gait */
  animate(dt: number, pose: Pose, speed: number, time: number, activity: Activity = null, rodOut = false) {
    this.rod.visible = rodOut;
    if (this.mixer) {
      this.animateModel(dt, pose, speed, activity);
      return;
    }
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

  private animateModel(dt: number, pose: Pose, speed: number, activity: Activity) {
    const mixer = this.mixer!;
    if (this.gesture) {
      this.gesture.left -= dt;
      // Moving, swimming or starting a job cancels a gesture; otherwise let it finish.
      if (this.gesture.left <= 0 || (pose === 'walk' && speed > 0.4) || pose === 'swim' || pose === 'work') this.gesture = null;
    }
    if (!this.gesture) {
      if (pose === 'swim') {
        if (speed > 0.25) this.play('Swim', 0.4, Math.max(0.6, speed / CLIP_SPEED.Swim));
        else this.play('Float', 0.5);
      } else if (pose === 'helm') this.play('IdleConfident', 0.4);
      else if (pose === 'work') this.play(activity === 'pump' ? 'Saw' : 'Craft', 0.3);
      else if (speed > 0.15) {
        if (activity === 'stagger') this.play('WalkDrunk', 0.25, Math.max(0.6, speed / CLIP_SPEED.WalkDrunk));
        else if (speed > 2.0) this.play('Run', 0.25, speed / CLIP_SPEED.Run);
        else this.play('WalkHeavy', 0.25, Math.max(0.5, speed / CLIP_SPEED.WalkHeavy));
      } else if (activity === 'reel') this.play('FishReel', 0.3);
      else if (activity === 'rod') this.play('FishIdle', 0.4);
      else this.play('IdleNatural', 0.4);
    }
    mixer.update(dt);

    // In the sea, float at the clip's own water line: the back awash when
    // swimming flat, the surface at the chest when treading water.
    if (pose === 'swim' && this.hips && this.chest) {
      this.group.updateMatrixWorld(true);
      const base = this.group.position.y;
      const v = new THREE.Vector3();
      const target = speed > 0.25 ? this.hips.getWorldPosition(v).y - base + 0.1 : this.chest.getWorldPosition(v).y - base;
      this.waterline += (target - this.waterline) * (1 - Math.exp(-dt * 3));
    }
  }
}
