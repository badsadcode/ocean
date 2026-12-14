// NPC fishing fleet. Each skipper runs a little loop:
//   pick a ground → steam there → fish (depleting stocks) → pick the best
//   market for the catch → steam there → sell (moving prices) → repeat.
// Near the player an NPC gets a real physics Boat; far away it's a cheap
// kinematic point that still steers around islands and trades.

import * as THREE from 'three';
import { clamp, rng, wrapAngle, type Rng } from '../core/math';
import type { WaveModel } from '../ocean/WaveModel';
import type { World, PortDef } from '../world/WorldData';
import type { FishPopulation } from '../fishing/FishPopulation';
import type { Economy } from '../economy/Market';
import { Boat } from './Boat';
import { BoatMesh } from './BoatMesh';
import { boatType, type BoatType } from './BoatTypes';

const NAMES = ['Mary Rose II', 'Northern Lass', 'Kittiwake', 'Brine Shrimp', 'Persistence', 'Halcyon', 'Old Faithful', 'Silver Darling', 'Bonny Jean', 'Gannet', 'Reaper', 'Nell of Grimsholm', 'Sea Biscuit', 'Wandering Aengus'];
const PHYSICS_RANGE = 1200;
const VISIBLE_RANGE = 7000;

type NpcState = 'toGround' | 'fishing' | 'toPort' | 'docked';

/** Steering with simple look-ahead obstacle avoidance. Returns heading to steer. */
export function avoidTerrain(world: World, x: number, z: number, desired: number, lookAhead: number): number {
  const clear = (h: number) => {
    for (const d of [lookAhead * 0.3, lookAhead * 0.6, lookAhead]) {
      if (world.heightAt(x + Math.sin(h) * d, z + Math.cos(h) * d) > -4) return false;
    }
    return true;
  };
  if (clear(desired)) return desired;
  for (let k = 1; k <= 10; k++) {
    const off = k * 0.22;
    if (clear(desired + off)) return desired + off;
    if (clear(desired - off)) return desired - off;
  }
  return desired + Math.PI * 0.75;
}

/** Spots off the harbour where NPC boats lie, clear of the player's berth. */
function anchorage(port: PortDef, slot: number) {
  const dx = Math.cos(port.dockHeading), dz = Math.sin(port.dockHeading);
  const side = -(22 + slot * 18); // opposite side of the pier from the player
  const out = 30 + (slot % 2) * 25;
  return { x: port.dockX + dx * out - dz * side, z: port.dockZ + dz * out + dx * side };
}

export class Npc {
  x: number;
  z: number;
  heading: number;
  speed = 0;
  state: NpcState = 'docked';
  timer = 0; // game hours
  target = { x: 0, z: 0 };
  targetPort: PortDef | null = null;
  catchKg: Record<string, number> = {};
  boat: Boat | null = null;
  mesh: BoatMesh;
  readonly type: BoatType;

  constructor(readonly name: string, typeId: string, port: PortDef) {
    this.type = boatType(typeId);
    const a = anchorage(port, 0);
    this.x = a.x;
    this.z = a.z;
    this.heading = Math.atan2(Math.cos(port.dockHeading), Math.sin(port.dockHeading));
    this.mesh = new BoatMesh(this.type);
    this.mesh.group.visible = false;
  }
}

export class NpcFleet {
  readonly group = new THREE.Group();
  readonly npcs: Npc[] = [];
  private r: Rng;
  private tmpN = { height: 0, nx: 0, ny: 1, nz: 0, vx: 0, vy: 0, vz: 0 };

  constructor(private world: World, private pop: FishPopulation, private economy: Economy, private waves: WaveModel, seed = 31337) {
    this.r = rng(seed);
    const types = ['cutter', 'cutter', 'cutter', 'trawler', 'cutter', 'trawler', 'dory', 'cutter', 'trawler', 'longliner', 'dory', 'cutter'];
    types.forEach((t, i) => {
      const port = world.ports[i % world.ports.length];
      const npc = new Npc(NAMES[i], t, port);
      npc.timer = this.r.range(0, 3);
      this.npcs.push(npc);
      this.group.add(npc.mesh.group);
    });
  }

  private chooseGround(n: Npc) {
    let best = { x: n.x, z: n.z }, bestD = -1;
    for (let i = 0; i < 25; i++) {
      const a = this.r.range(0, Math.PI * 2), d = this.r.range(1500, 9000);
      const x = clamp(n.x + Math.cos(a) * d, -21000, 21000), z = clamp(n.z + Math.sin(a) * d, -21000, 21000);
      if (this.world.depthAt(x, z) < 20) continue;
      const dens = this.pop.totalDensity(x, z, 12, 'trawl');
      if (dens > bestD) { bestD = dens; best = { x, z }; }
    }
    n.target = best;
    n.state = 'toGround';
  }

  private chooseMarket(n: Npc) {
    let best = this.world.ports[0], bestV = -1;
    for (const p of this.world.ports) {
      let v = 0;
      for (const [id, kg] of Object.entries(n.catchKg)) v += this.economy.fishPrice(p.id, id) * kg;
      const dist = Math.hypot(p.dockX - n.x, p.dockZ - n.z);
      v -= dist * 0.08; // fuel & time cost
      if (v > bestV) { bestV = v; best = p; }
    }
    n.targetPort = best;
    n.target = anchorage(best, this.r.int(0, 3));
    n.state = 'toPort';
  }

  update(dt: number, gameHours: number, hour: number, player: THREE.Vector3, terrain: { heightAt(x: number, z: number): number }, night: number) {
    for (const n of this.npcs) {
      const distP = Math.hypot(n.x - player.x, n.z - player.z);

      // --- decisions ----------------------------------------------------------
      const distT = Math.hypot(n.target.x - n.x, n.target.z - n.z);
      if (n.state === 'docked') {
        n.timer -= gameHours;
        if (n.timer <= 0) this.chooseGround(n);
      } else if (n.state === 'toGround' && distT < 120) {
        n.state = 'fishing';
        n.timer = this.r.range(1.5, 4);
      } else if (n.state === 'fishing') {
        n.timer -= gameHours;
        // Trawl along a slow lap; catch depletes the same stocks you fish.
        const list = this.pop.densities(n.x, n.z, hour, 'trawl');
        for (const { sp, d } of list) {
          const kg = d * n.type.hold * 0.05 * gameHours * (sp.school ? 1 : 0.35);
          n.catchKg[sp.id] = (n.catchKg[sp.id] ?? 0) + kg;
          this.pop.deplete(n.x, n.z, kg);
        }
        const total = Object.values(n.catchKg).reduce((a, b) => a + b, 0);
        if (n.timer <= 0 || total > n.type.hold * 0.8) this.chooseMarket(n);
        else if (distT < 80) {
          const a = this.r.range(0, Math.PI * 2);
          n.target = { x: n.x + Math.cos(a) * 600, z: n.z + Math.sin(a) * 600 };
        }
      } else if (n.state === 'toPort' && distT < 70 && n.targetPort) {
        for (const [id, kg] of Object.entries(n.catchKg)) this.economy.sellFish(n.targetPort.id, id, kg);
        n.catchKg = {};
        n.state = 'docked';
        n.timer = this.r.range(1, 5);
      }

      // --- steering -------------------------------------------------------------
      const desired = Math.atan2(n.target.x - n.x, n.target.z - n.z);
      const steer = avoidTerrain(this.world, n.x, n.z, desired, 80 + n.speed * 20);
      const cruise = n.state === 'docked' ? 0 : n.state === 'fishing' ? 2.2 : n.type.topSpeed * 0.75;
      const slow = n.state === 'toPort' ? clamp(distT / 200, 0.25, 1) : 1;

      if (distP < PHYSICS_RANGE) {
        // Real physics: hand control to an autopilot driving throttle/rudder.
        if (!n.boat) {
          n.boat = new Boat(n.type);
          n.boat.placeAt(n.x, n.z, n.heading, this.waves);
          n.boat.body.velocity.set(Math.sin(n.heading) * n.speed, 0, Math.cos(n.heading) * n.speed);
        }
        const b = n.boat;
        const err = wrapAngle(steer - b.heading);
        b.rudder = clamp(-err * 2.5, -1, 1);
        b.throttle = n.state === 'docked' ? 0 : clamp(((cruise * slow - b.speed) * 0.6 + 0.5) * (cruise > 0 ? 1 : 0), -0.3, 1);
        const steps = Math.max(1, Math.ceil(dt * 60));
        for (let i = 0; i < steps; i++) b.step(dt / steps, this.waves, terrain);
        n.x = b.body.position.x;
        n.z = b.body.position.z;
        n.heading = b.heading;
        n.speed = b.speed;
        n.mesh.group.position.copy(b.body.position);
        n.mesh.group.quaternion.copy(b.body.quaternion);
      } else {
        n.boat = null;
        n.heading += clamp(wrapAngle(steer - n.heading), -0.25 * dt, 0.25 * dt);
        n.speed += clamp(cruise * slow - n.speed, -1 * dt, 0.5 * dt);
        n.x += Math.sin(n.heading) * n.speed * dt;
        n.z += Math.cos(n.heading) * n.speed * dt;
        if (distP < VISIBLE_RANGE) {
          // Fake the float: sit on the surface, tilt with the wave normal.
          this.waves.sample(n.x, n.z, this.tmpN);
          n.mesh.group.position.set(n.x, this.tmpN.height, n.z);
          const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), n.heading);
          const tilt = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(this.tmpN.nx, this.tmpN.ny, this.tmpN.nz));
          n.mesh.group.quaternion.copy(tilt.multiply(q));
        }
      }
      n.mesh.group.visible = distP < VISIBLE_RANGE;
      n.mesh.setNight(night);
    }
  }

  serialize() {
    return this.npcs.map((n) => ({ x: n.x, z: n.z, heading: n.heading, state: n.state, timer: n.timer, target: n.target, port: n.targetPort?.id ?? null, catchKg: n.catchKg }));
  }

  restore(d: ReturnType<NpcFleet['serialize']>) {
    d.forEach((s, i) => {
      const n = this.npcs[i];
      if (!n) return;
      Object.assign(n, { x: s.x, z: s.z, heading: s.heading, state: s.state, timer: s.timer, target: s.target, catchKg: s.catchKg });
      n.targetPort = s.port ? this.world.port(s.port) : null;
    });
  }
}
