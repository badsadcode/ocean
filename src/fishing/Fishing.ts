// Fishing gear behaviour. Four methods, each with its own rhythm:
//   rod      — stop, cast, wait for a bite, strike, then reel without snapping the line
//   trawl    — tow a net at 1.2–4.5 m/s over water deeper than 12 m
//   pots     — drop baited pots in shallows, come back hours later
//   longline — set a long baited line offshore, haul it for big fish

import { clamp, lerp } from '../core/math';
import type { FishPopulation } from './FishPopulation';
import { speciesById, type Species } from './Species';
import type { Player, DeployedGear } from '../economy/Player';

export type RodState = 'idle' | 'cast' | 'bite' | 'reeling';
export type TrawlState = 'stowed' | 'shooting' | 'towing' | 'hauling';
const SHOOT_SECONDS = 6;

export interface FishingContext {
  x: number;
  z: number;
  speed: number; // m/s, absolute
  hour: number;
  depth: number;
}

const POT_CAP_KG = 35;
const LONGLINE_MAX_FISH = 12;
export const HAUL_RANGE = 30;

export class Fishing {
  rod = { state: 'idle' as RodState, timer: 0, species: null as Species | null, kg: 0, tension: 0, progress: 0, run: 0, runTimer: 0, holding: false };
  trawl = {
    /** stowed → shooting (paying out warps) → towing → hauling (winching in) → stowed */
    state: 'stowed' as TrawlState,
    progress: 0,
    duration: 1,
    kg: {} as Record<string, number>,
    count: {} as Record<string, number>,
    /** True whenever the net is in the water. */
    get deployed() { return this.state !== 'stowed'; },
  };

  /** Bite-rate multiplier. A recently petted ship's cat is good luck. */
  luck = 1;

  constructor(
    private pop: FishPopulation,
    private player: Player,
    private rand: () => number = Math.random,
  ) {}

  get netCapacity() {
    return Math.round(this.player.boat.hold * 0.22 * (0.75 + 0.25 * this.player.netLevel));
  }
  get netKg() {
    return Object.values(this.trawl.kg).reduce((a, b) => a + b, 0);
  }
  private get netWidth() {
    return this.player.boat.beam * 2.2 * (0.8 + 0.2 * this.player.netLevel);
  }

  // ---------------------------------------------------------------- rod ----
  /** F key: cast, or reel in an empty line. */
  toggleRod(ctx: FishingContext): string | null {
    if (this.rod.state !== 'idle') { this.rod.state = 'idle'; return 'Line reeled in.'; }
    if (ctx.speed > 1.5) return 'Slow down to cast (under 3 knots).';
    if (this.trawl.deployed) return 'Can\'t cast with the trawl out.';
    if (ctx.depth < 2) return 'Too shallow to fish here.';
    Object.assign(this.rod, { state: 'cast', timer: 0, tension: 0, progress: 0 });
    return 'Line cast. Wait for a bite…';
  }

  /** SPACE pressed/released: strike on a bite, or reel while held. */
  setReel(held: boolean): string | null {
    const r = this.rod;
    r.holding = held;
    if (held && r.state === 'bite') {
      r.state = 'reeling';
      r.progress = 0.15;
      r.tension = 0.2;
      return `Fish on! It feels like ${describeWeight(r.kg)}. Hold SPACE to reel, ease off when the line strains.`;
    }
    return null;
  }

  private updateRod(dt: number, ctx: FishingContext, timeScale: number, msgs: string[]) {
    const r = this.rod;
    if (r.state === 'idle') return;
    if (ctx.speed > 2.5) {
      r.state = 'idle';
      msgs.push('You\'re moving too fast — line reeled in.');
      return;
    }
    if (r.state === 'cast') {
      const list = this.pop.densities(ctx.x, ctx.z, ctx.hour, 'rod');
      const dens = list.reduce((a, b) => a + b.d, 0);
      // Bites are a Poisson process; time warp speeds them up too.
      if (this.rand() < dt * timeScale * 0.09 * this.luck * dens) {
        const sp = this.pop.pick(list, this.rand());
        if (sp) {
          r.species = sp;
          r.kg = lerp(sp.weight[0], sp.weight[1], Math.pow(this.rand(), 2.2));
          r.state = 'bite';
          r.timer = 1.6; // reaction window, real seconds
          msgs.push('BITE! Press SPACE to strike!');
        }
      }
    } else if (r.state === 'bite') {
      r.timer -= dt;
      if (r.timer <= 0) {
        r.state = 'cast';
        msgs.push('Missed it. The bait\'s still out.');
      }
    } else if (r.state === 'reeling') {
      // The fish alternates between resting and making runs.
      r.runTimer -= dt;
      if (r.runTimer <= 0) {
        r.run = r.run > 0 ? 0 : clamp(0.3 + r.kg / 80, 0.3, 1);
        r.runTimer = r.run > 0 ? 0.6 + this.rand() * 1.5 : 0.8 + this.rand() * 2.5;
      }
      const heavy = 1 + r.kg / 18;
      if (r.holding) {
        r.progress += (dt * 0.32) / heavy * (r.run > 0 ? 0.2 : 1);
        r.tension += dt * (0.18 + r.run * 0.95);
      } else {
        r.tension -= dt * 0.55;
        r.progress -= dt * 0.04 * r.run;
      }
      r.tension = Math.max(0, r.tension);
      if (r.tension >= 1) {
        r.state = 'idle';
        msgs.push(`SNAP! The line broke. That ${r.species!.name.toLowerCase()} got away.`);
      } else if (r.progress <= 0) {
        r.state = 'idle';
        msgs.push('It threw the hook. Gone.');
      } else if (r.progress >= 1) {
        const sp = r.species!;
        const stored = this.player.addFish(sp.id, r.kg, 1);
        r.state = 'idle';
        if (stored <= 0) msgs.push('Landed it… but the hold is full. You let it go.');
        else {
          this.pop.deplete(ctx.x, ctx.z, r.kg);
          const b = this.player.stats.biggest;
          const record = r.kg > b.kg;
          if (record) this.player.stats.biggest = { species: sp.name, kg: r.kg };
          msgs.push(`Landed a ${sp.name} — ${r.kg.toFixed(1)} kg!${record ? ' New personal best!' : ''}`);
        }
      }
    }
  }

  // -------------------------------------------------------------- trawl ----
  toggleTrawl(ctx: FishingContext): string {
    if (!this.player.boat.gear.includes('trawl')) return 'This boat has no trawl winch. (Cutter or bigger.)';
    const t = this.trawl;
    if (t.state === 'shooting' || t.state === 'hauling') return 'The winch is already running.';
    if (t.state === 'stowed') {
      if (ctx.depth < 12) return 'Too shallow to shoot the net (need 12 m+).';
      this.rod.state = 'idle';
      Object.assign(t, { state: 'shooting', progress: 0, duration: SHOOT_SECONDS });
      return 'Paying out the warps… keep her moving ahead.';
    }
    // Towing → start winching in. Heavier bags take longer.
    Object.assign(t, { state: 'hauling', progress: 0, duration: Math.min(30, 7 + this.netKg / 150) });
    return `Winching in ${this.netKg > 1 ? `~${this.netKg.toFixed(0)} kg` : 'the net'}…`;
  }

  /** Winch drum speed for the animation (rad/s, + = hauling). */
  get winchSpeed() {
    return this.trawl.state === 'shooting' ? -4 : this.trawl.state === 'hauling' ? 2.5 : 0;
  }

  private haulTrawl(): string {
    this.trawl.state = 'stowed';
    let stored = 0, lost = 0;
    for (const [id, kg] of Object.entries(this.trawl.kg)) {
      const put = this.player.addFish(id, kg, this.trawl.count[id] ?? 1);
      stored += put;
      lost += kg - put;
    }
    this.trawl.kg = {};
    this.trawl.count = {};
    if (stored < 0.5 && lost < 0.5) return 'Net\'s aboard. Empty: wrong spot?';
    return `Bag's aboard: ${stored.toFixed(0)} kg into the hold${lost > 1 ? `, ${lost.toFixed(0)} kg spilled (hold full)` : ''}.`;
  }

  /** Bring the net straight aboard (e.g. arriving in harbour). */
  forceHaul(): string | null {
    return this.trawl.state === 'stowed' ? null : this.haulTrawl();
  }

  /** Lose the net in the water (snag, sinking…). */
  loseNet() {
    this.trawl.state = 'stowed';
    this.trawl.kg = {};
    this.trawl.count = {};
  }

  private updateTrawl(dt: number, ctx: FishingContext, timeScale: number, msgs: string[]) {
    const t = this.trawl;
    if (t.state === 'stowed') return;
    if (t.state === 'shooting' || t.state === 'hauling') {
      t.progress += (dt * timeScale) / t.duration;
      if (t.progress >= 1) {
        if (t.state === 'shooting') { t.state = 'towing'; msgs.push('Net\'s down. Tow at 2.5–8 kn over deep water.'); }
        else msgs.push(this.haulTrawl());
      }
      if (t.state !== 'towing') return;
    }
    if (ctx.depth < 9) {
      this.loseNet();
      this.player.damage = Math.min(100, this.player.damage + 8);
      msgs.push('CRUNCH — net snagged on the bottom and tore! Catch lost, gear damaged.');
      return;
    }
    if (ctx.speed > 5.2 && this.rand() < dt * 0.15) {
      const spill = this.netKg * 0.5;
      for (const id in this.trawl.kg) this.trawl.kg[id] *= 0.5;
      msgs.push(`Towing too fast! The net split and spilled ${spill.toFixed(0)} kg.`);
    }
    if (ctx.speed < 1.2 || ctx.speed > 5.2) return;
    const room = this.netCapacity - this.netKg;
    if (room <= 0) return;
    const list = this.pop.densities(ctx.x, ctx.z, ctx.hour, 'trawl');
    const rate = 0.12 * ctx.speed * this.netWidth; // kg/s at density 1
    for (const { sp, d } of list) {
      // Schooling fish fill nets; solitary fish trickle in.
      const kg = Math.min(room, rate * d * (sp.school ? 1 : 0.35) * dt * timeScale);
      if (kg <= 0) continue;
      this.trawl.kg[sp.id] = (this.trawl.kg[sp.id] ?? 0) + kg;
      this.trawl.count[sp.id] = (this.trawl.count[sp.id] ?? 0) + kg / ((sp.weight[0] + sp.weight[1]) / 2);
      this.pop.deplete(ctx.x, ctx.z, kg);
    }
    if (this.netKg >= this.netCapacity * 0.999) msgs.push('The net is full! Haul it in (N).');
  }

  /** Drag the net adds to the boat, in the Boat.extraDrag units. */
  trawlDrag(boatDragLong: number) {
    if (!this.trawl.deployed) return 0;
    return boatDragLong * (1.2 + 2 * (this.netKg / this.netCapacity));
  }

  // ------------------------------------------------------ pots & lines ----
  /** Deploy new gear here, or haul the nearest buoy within range. */
  potsOrLine(kind: 'pots' | 'longline', ctx: FishingContext): string {
    const p = this.player;
    const near = this.nearestGear(ctx.x, ctx.z, kind);
    if (near && near.dist < HAUL_RANGE) return this.haulGear(near.gear);
    if (!p.boat.gear.includes(kind)) return kind === 'pots' ? 'No pot hauler on this boat.' : 'Longlining needs a Side Trawler or bigger.';
    if (ctx.speed > 2) return 'Slow down to set gear.';
    const count = p.gear.filter((g) => g.kind === kind).length;
    const max = kind === 'pots' ? p.boat.maxPots : 2;
    if (count >= max) return `All your ${kind === 'pots' ? 'pots' : 'longlines'} are already out (${max}).`;
    if (kind === 'pots' && ctx.depth > 90) return 'Too deep for pots (under 90 m).';
    if (kind === 'longline' && ctx.depth < 40) return 'Too shallow for a longline (40 m+).';
    p.gear.push({ kind, x: ctx.x, z: ctx.z, soak: 0, catchKg: {}, catchCount: {} });
    return kind === 'pots'
      ? `Pot ${count + 1}/${max} dropped in ${ctx.depth.toFixed(0)} m. Come back in a few hours.`
      : `Longline set over ${ctx.depth.toFixed(0)} m of water. Give it a good soak.`;
  }

  nearestGear(x: number, z: number, kind?: DeployedGear['kind']) {
    let best: DeployedGear | null = null, bd = Infinity;
    for (const g of this.player.gear) {
      if (kind && g.kind !== kind) continue;
      const d = Math.hypot(g.x - x, g.z - z);
      if (d < bd) { bd = d; best = g; }
    }
    return best ? { gear: best, dist: bd } : null;
  }

  private haulGear(g: DeployedGear): string {
    const p = this.player;
    let stored = 0, n = 0;
    for (const [id, kg] of Object.entries(g.catchKg)) {
      stored += p.addFish(id, kg, g.catchCount[id] ?? 1);
      n += g.catchCount[id] ?? 0;
    }
    p.gear.splice(p.gear.indexOf(g), 1);
    const what = g.kind === 'pots' ? 'Pot' : 'Longline';
    if (stored < 0.1) return `${what} hauled: empty. ${g.soak < 2 ? 'Give it longer next time.' : 'Nothing lives here?'}`;
    const species = Object.keys(g.catchKg).map((id) => speciesById(id).name).join(', ');
    return `${what} hauled after ${g.soak.toFixed(1)} h: ${Math.round(n)} × ${species} (${stored.toFixed(1)} kg).`;
  }

  private updateGear(gameHours: number) {
    for (const g of this.player.gear) {
      g.soak += gameHours;
      const list = this.pop.densities(g.x, g.z, 12, g.kind);
      if (g.kind === 'pots') {
        let total = Object.values(g.catchKg).reduce((a, b) => a + b, 0);
        for (const { sp, d } of list) {
          if (total >= POT_CAP_KG) break;
          const kg = Math.min(POT_CAP_KG - total, d * 4 * gameHours);
          g.catchKg[sp.id] = (g.catchKg[sp.id] ?? 0) + kg;
          g.catchCount[sp.id] = (g.catchCount[sp.id] ?? 0) + kg / ((sp.weight[0] + sp.weight[1]) / 2);
          total += kg;
        }
      } else {
        const fish = Object.values(g.catchCount).reduce((a, b) => a + b, 0);
        for (const { sp, d } of list) {
          if (fish >= LONGLINE_MAX_FISH) break;
          // Expected hooked fish per hour; draw discretely.
          if (this.rand() < d * 0.9 * gameHours) {
            const kg = lerp(sp.weight[0], sp.weight[1], Math.pow(this.rand(), 1.8));
            g.catchKg[sp.id] = (g.catchKg[sp.id] ?? 0) + kg;
            g.catchCount[sp.id] = (g.catchCount[sp.id] ?? 0) + 1;
            this.pop.deplete(g.x, g.z, kg);
          }
        }
      }
    }
  }

  /**
   * @param dt real seconds
   * @param gameHours game hours elapsed this frame
   * @param timeScale current time-warp multiplier
   */
  update(dt: number, gameHours: number, timeScale: number, ctx: FishingContext): string[] {
    const msgs: string[] = [];
    this.updateRod(dt, ctx, timeScale, msgs);
    this.updateTrawl(dt, ctx, timeScale, msgs);
    this.updateGear(gameHours);
    return msgs;
  }

  /** What the echo sounder shows under the boat. */
  sounder(ctx: FishingContext) {
    const list = this.pop.densities(ctx.x, ctx.z, ctx.hour).sort((a, b) => b.d - a.d);
    return { depth: ctx.depth, total: list.reduce((a, b) => a + b.d, 0), top: list.slice(0, 3) };
  }
}

function describeWeight(kg: number) {
  if (kg < 1) return 'a tiddler';
  if (kg < 5) return 'a decent fish';
  if (kg < 20) return 'something heavy';
  if (kg < 80) return 'a real brute';
  return 'a MONSTER';
}
