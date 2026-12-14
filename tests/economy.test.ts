import { describe, it, expect } from 'vitest';
import { World } from '../src/world/WorldData';
import { Economy, freshnessValue } from '../src/economy/Market';
import { Player } from '../src/economy/Player';
import { FishPopulation } from '../src/fishing/FishPopulation';
import { SPECIES } from '../src/fishing/Species';
import { Fishing } from '../src/fishing/Fishing';
import { rng } from '../src/core/math';

const world = new World();

describe('World', () => {
  it('puts every harbour on the coast with deep water at the pier', () => {
    for (const p of world.ports) {
      expect(world.heightAt(p.shoreX - Math.cos(p.dockHeading) * 30, p.shoreZ - Math.sin(p.dockHeading) * 30)).toBeGreaterThan(0);
      expect(world.depthAt(p.dockX, p.dockZ)).toBeGreaterThan(3);
    }
  });
  it('is large and has plenty of islands', () => {
    expect(world.islands.length).toBeGreaterThan(25);
  });
  it('every species lives somewhere', () => {
    const pop = new FishPopulation(world);
    const r = rng(5);
    for (const sp of SPECIES) {
      let best = 0;
      for (let i = 0; i < 4000; i++) {
        const x = r.range(-23000, 23000), z = r.range(-23000, 23000);
        best = Math.max(best, pop.habitat(sp, x, z, sp.night > 1.5 ? 1 : 12));
        if (best > 0.3) break;
      }
      expect(best, sp.id).toBeGreaterThan(0.3);
    }
  });
});

describe('Economy', () => {
  it('dumping fish lowers the price, which recovers over time', () => {
    const e = new Economy(world.ports);
    const p0 = e.fishPrice('grimsholm', 'herring');
    const rev = e.sellFish('grimsholm', 'herring', 3000);
    expect(rev).toBeLessThan(p0 * 3000);
    const p1 = e.fishPrice('grimsholm', 'herring');
    expect(p1).toBeLessThan(p0 * 0.8);
    e.update(24);
    expect(e.fishPrice('grimsholm', 'herring')).toBeGreaterThan(p1);
  });

  it('demand differs between ports', () => {
    const e = new Economy(world.ports);
    // Normalise out random starting stock.
    for (const m of e.markets.values()) m.fishStock.tuna = 100;
    expect(e.fishPrice('halloway', 'tuna')).toBeGreaterThan(e.fishPrice('grimsholm', 'tuna'));
  });

  it('there is a profitable trade route for commodities', () => {
    const e = new Economy(world.ports);
    let best = 0;
    for (const a of world.ports) for (const b of world.ports) {
      for (const c of a.produces) if (b.consumes.includes(c)) best = Math.max(best, e.sellPrice(b.id, c) / e.buyPrice(a.id, c));
    }
    expect(best).toBeGreaterThan(1.5);
  });

  it('rotten fish is worthless', () => {
    expect(freshnessValue(0.1)).toBe(0);
    expect(freshnessValue(1)).toBe(1);
  });
});

describe('Player & fishing', () => {
  it('fish spoils faster without ice', () => {
    const a = new Player(), b = new Player();
    a.ice = 0; b.ice = 100;
    a.addFish('cod', 50, 5); b.addFish('cod', 50, 5);
    a.update(12); b.update(12);
    expect(a.lots[0].freshness).toBeLessThan(b.lots[0].freshness);
  });

  it('the hold has a limit', () => {
    const p = new Player();
    p.ice = 0;
    const stored = p.addFish('mackerel', 10000, 10000);
    expect(stored).toBeCloseTo(p.boat.hold, 3);
  });

  it('pots catch crabs over time in the shallows', () => {
    const pop = new FishPopulation(world);
    const p = new Player();
    const f = new Fishing(pop, p, rng(1).next);
    // Find a shallow spot with crabs.
    const r = rng(3);
    let spot: { x: number; z: number; depth: number } | null = null;
    for (let i = 0; i < 20000 && !spot; i++) {
      const x = r.range(-20000, 20000), z = r.range(-20000, 20000);
      const depth = world.depthAt(x, z);
      if (depth > 5 && depth < 40 && pop.totalDensity(x, z, 12, 'pots') > 0.5) spot = { x, z, depth };
    }
    expect(spot).not.toBeNull();
    const ctx = { ...spot!, speed: 0, hour: 12 };
    expect(f.potsOrLine('pots', ctx)).toMatch(/dropped/);
    f.update(1 / 60, 6, 1, ctx);
    const msg = f.potsOrLine('pots', ctx);
    expect(msg).toMatch(/hauled after/);
    expect(p.fishKg()).toBeGreaterThan(5);
  });
});

describe('Trawling', () => {
  it('fills the net while towing over a good ground, depletes the stock, and hauls into the hold', () => {
    const pop = new FishPopulation(world);
    const p = new Player();
    p.boatId = 'cutter';
    const f = new Fishing(pop, p, rng(2).next);
    const r = rng(9);
    let spot: { x: number; z: number; depth: number } | null = null;
    for (let i = 0; i < 20000 && !spot; i++) {
      const x = r.range(-20000, 20000), z = r.range(-20000, 20000);
      const depth = world.depthAt(x, z);
      if (depth > 30 && pop.totalDensity(x, z, 12, 'trawl') > 1) spot = { x, z, depth };
    }
    expect(spot).not.toBeNull();
    const ctx = { ...spot!, speed: 3, hour: 12 };
    const stock0 = pop.stockAt(ctx.x, ctx.z);
    expect(f.toggleTrawl(ctx)).toMatch(/Paying out/);
    expect(f.trawl.state).toBe('shooting');
    for (let i = 0; i < 60 * 120; i++) f.update(1 / 60, 1 / 7200, 1, ctx);
    expect(f.trawl.state).toBe('towing');
    expect(f.netKg).toBeGreaterThan(200);
    expect(pop.stockAt(ctx.x, ctx.z)).toBeLessThan(stock0);
    expect(f.toggleTrawl(ctx)).toMatch(/Winching in/);
    expect(f.winchSpeed).toBeGreaterThan(0);
    const msgs: string[] = [];
    for (let i = 0; i < 60 * 40; i++) msgs.push(...f.update(1 / 60, 1 / 7200, 1, ctx));
    expect(msgs.join()).toMatch(/aboard/);
    expect(f.trawl.state).toBe('stowed');
    expect(p.fishKg()).toBeGreaterThan(200);
  });

  it('snags and tears in shallow water', () => {
    const pop = new FishPopulation(world);
    const p = new Player();
    p.boatId = 'cutter';
    const f = new Fishing(pop, p, rng(2).next);
    f.toggleTrawl({ x: 0, z: 0, speed: 3, hour: 12, depth: 50 });
    for (let i = 0; i < 60 * 7; i++) f.update(1 / 60, 0, 1, { x: 0, z: 0, speed: 3, hour: 12, depth: 50 });
    const msgs = f.update(1 / 60, 0, 1, { x: 0, z: 0, speed: 3, hour: 12, depth: 5 });
    expect(msgs.join()).toMatch(/snagged/);
    expect(p.damage).toBeGreaterThan(0);
  });
});
