// Fish density field + depletion. Overfish a spot and it goes quiet for a
// day or two, so you have to roam — and NPC boats fish too.

import { clamp, fbm, smoothstep } from '../core/math';
import type { GearId } from '../boat/BoatTypes';
import type { World } from '../world/WorldData';
import { WORLD_HALF } from '../world/WorldData';
import { SPECIES, type Species } from './Species';

const CELL = 500; // metres per depletion cell
const N = Math.ceil((WORLD_HALF * 2) / CELL);
/** Fraction of stock regrown per game hour (logistic). */
const REGROWTH = 0.035;

export class FishPopulation {
  /** 0..1 remaining stock per cell (shared by all species). */
  readonly stock = new Float32Array(N * N).fill(1);

  constructor(private world: World) {}

  private cellIndex(x: number, z: number) {
    const i = clamp(Math.floor((x + WORLD_HALF) / CELL), 0, N - 1);
    const j = clamp(Math.floor((z + WORLD_HALF) / CELL), 0, N - 1);
    return j * N + i;
  }

  /**
   * Relative density of one species at a point, 0..~2.
   * @param hour game time of day (0–24)
   */
  habitat(sp: Species, x: number, z: number, hour: number, depth = this.world.depthAt(x, z)): number {
    if (depth < 1.5) return 0;
    const lnD = Math.log(depth);
    const d0 = Math.log(sp.depth[0]), d1 = Math.log(sp.depth[1]);
    const dFit = smoothstep(d0 - 0.4, d0 + 0.2, lnD) * (1 - smoothstep(d1 - 0.2, d1 + 0.4, lnD));
    if (dFit <= 0) return 0;
    const w = this.world.warmth(x, z);
    const wFit = smoothstep(sp.warmth[0] - 0.12, sp.warmth[0] + 0.05, w) * (1 - smoothstep(sp.warmth[1] - 0.05, sp.warmth[1] + 0.12, w));
    if (wFit <= 0) return 0;
    // Patchy grounds: each species gets its own noise field at ~3 km scale.
    const seed = sp.id.charCodeAt(0) * 131 + sp.id.length * 7;
    const patch = smoothstep(-0.15, 0.45, fbm(x / 3200, z / 3200, 3, seed));
    const night = nightFactor(hour);
    const tod = 1 + (sp.night - 1) * night;
    return dFit * wFit * (0.15 + 1.6 * patch) * tod * sp.abundance;
  }

  /** Density of every species catchable by `gear` here, including depletion. */
  densities(x: number, z: number, hour: number, gear?: GearId): { sp: Species; d: number }[] {
    const depth = this.world.depthAt(x, z);
    const s = this.stock[this.cellIndex(x, z)];
    const out: { sp: Species; d: number }[] = [];
    for (const sp of SPECIES) {
      if (gear && !sp.gear.includes(gear)) continue;
      const d = this.habitat(sp, x, z, hour, depth) * s;
      if (d > 0.001) out.push({ sp, d });
    }
    return out;
  }

  totalDensity(x: number, z: number, hour: number, gear?: GearId) {
    return this.densities(x, z, hour, gear).reduce((a, b) => a + b.d, 0);
  }

  /** Remove fish (kg) from the local stock. */
  deplete(x: number, z: number, kg: number) {
    const i = this.cellIndex(x, z);
    // ~4 tonnes takes a fresh cell down to zero.
    this.stock[i] = Math.max(0, this.stock[i] - kg / 4000);
  }

  stockAt(x: number, z: number) {
    return this.stock[this.cellIndex(x, z)];
  }

  update(gameHours: number) {
    const r = REGROWTH * gameHours;
    for (let i = 0; i < this.stock.length; i++) {
      const s = this.stock[i];
      if (s < 1) this.stock[i] = Math.min(1, s + r * (0.15 + s) * (1 - s) * 2);
    }
  }

  /** Pick a species weighted by density; returns null if nothing's biting. */
  pick(list: { sp: Species; d: number }[], rand: number): Species | null {
    const total = list.reduce((a, b) => a + b.d, 0);
    if (total <= 0) return null;
    let x = rand * total;
    for (const e of list) if ((x -= e.d) <= 0) return e.sp;
    return list[list.length - 1].sp;
  }

  serialize() {
    // Store as compact base64 of a Uint8 quantisation.
    const q = new Uint8Array(this.stock.length);
    for (let i = 0; i < q.length; i++) q[i] = Math.round(this.stock[i] * 255);
    let s = '';
    for (let i = 0; i < q.length; i++) s += String.fromCharCode(q[i]);
    return btoa(s);
  }

  restore(b64: string) {
    const s = atob(b64);
    for (let i = 0; i < Math.min(s.length, this.stock.length); i++) this.stock[i] = s.charCodeAt(i) / 255;
  }
}

/** 0 by day, 1 deep at night, ramps over dusk/dawn. */
export function nightFactor(hour: number) {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 7 && h <= 18) return 0;
  if (h > 18 && h < 21) return (h - 18) / 3;
  if (h > 4 && h < 7) return (7 - h) / 3;
  return 1;
}
