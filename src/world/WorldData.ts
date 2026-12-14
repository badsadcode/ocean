// The world: a 48 × 48 km stretch of sea with a deterministic archipelago.
// Everything here is plain data + pure functions (no three.js), so physics,
// fishing and NPC routing can query terrain cheaply and tests can run in Node.

import { clamp, fbm, rng, smoothstep } from '../core/math';

export const WORLD_HALF = 24000; // metres from centre to edge
export const WORLD_SEED = 20261214;
export const PIER_LENGTH = 45;

export interface Island {
  id: number;
  name: string;
  x: number;
  z: number;
  radius: number;
  peak: number;
  seed: number;
}

export type CommodityId = 'salt' | 'timber' | 'canned' | 'spices' | 'rum' | 'tools' | 'wool' | 'oil';

export interface PortDef {
  id: string;
  name: string;
  islandId: number;
  /** Compass bearing (radians) from island centre towards the harbour. */
  bearing: number;
  blurb: string;
  size: 'village' | 'town' | 'city' | 'outpost';
  /** Price multipliers for fish categories; > 1 = this port pays well. */
  fishDemand: Partial<Record<string, number>>;
  produces: CommodityId[];
  consumes: CommodityId[];
  shipyard: boolean;
  fuelPrice: number; // per litre
  icePrice: number; // per kg
  // Filled in by the world generator:
  /** Where the pier meets the land. */
  shoreX: number;
  shoreZ: number;
  /** Seaward tip of the pier — where boats tie up. */
  dockX: number;
  dockZ: number;
  dockHeading: number; // direction the pier points (out to sea)
}

// Hand-authored settlements; positions are relative (island placement below).
const PORT_SPECS: Array<Omit<PortDef, 'islandId' | 'dockX' | 'dockZ' | 'dockHeading' | 'shoreX' | 'shoreZ'> & { at: [number, number]; r: number; peak: number }> = [
  {
    id: 'saltmarrow', name: 'Saltmarrow', at: [0, 0], r: 900, peak: 70, bearing: 0.4, size: 'village',
    blurb: 'Your home harbour. Small, damp and fond of you.',
    fishDemand: { mackerel: 1.05, herring: 1.0, crab: 1.1 }, produces: ['salt', 'wool'], consumes: ['tools', 'rum'],
    shipyard: true, fuelPrice: 1.6, icePrice: 0.12,
  },
  {
    id: 'halloway', name: 'Port Halloway', at: [9500, -6500], r: 1800, peak: 160, bearing: 2.6, size: 'city',
    blurb: 'The big city. Restaurants pay silly money for premium fish.',
    fishDemand: { tuna: 1.45, swordfish: 1.4, lobster: 1.5, halibut: 1.25, cod: 0.95, herring: 0.7, sardine: 0.7 },
    produces: ['tools', 'canned'], consumes: ['timber', 'wool', 'salt', 'spices'],
    shipyard: true, fuelPrice: 1.45, icePrice: 0.1,
  },
  {
    id: 'grimsholm', name: 'Grimsholm', at: [-8000, -9500], r: 1200, peak: 90, bearing: 1.2, size: 'town',
    blurb: 'Cannery town. Smells of fish, pays for fish. Bulk buyers.',
    fishDemand: { herring: 1.45, sardine: 1.5, mackerel: 1.35, pollock: 1.3, tuna: 0.85, lobster: 0.7 },
    produces: ['canned', 'oil'], consumes: ['salt', 'timber', 'tools'],
    shipyard: false, fuelPrice: 1.5, icePrice: 0.09,
  },
  {
    id: 'kelpie', name: 'Kelpie Rock', at: [17000, 13000], r: 500, peak: 55, bearing: 3.8, size: 'outpost',
    blurb: 'A lonely rock at the edge of the blue. Close to the tuna.',
    fishDemand: { tuna: 1.1, swordfish: 1.1, squid: 1.2 }, produces: [], consumes: ['rum', 'canned', 'tools', 'oil'],
    shipyard: false, fuelPrice: 2.4, icePrice: 0.25,
  },
  {
    id: 'amberquay', name: 'Amberquay', at: [-15000, 9000], r: 1500, peak: 120, bearing: 5.6, size: 'city',
    blurb: 'Warm-water trading hub. Spices, rum and opinions.',
    fishDemand: { sardine: 1.2, squid: 1.5, swordfish: 1.3, tuna: 1.2, cod: 1.1, herring: 0.8 },
    produces: ['spices', 'rum'], consumes: ['wool', 'canned', 'oil', 'tools'],
    shipyard: true, fuelPrice: 1.5, icePrice: 0.14,
  },
  {
    id: 'northwatch', name: 'Northwatch', at: [3000, -18500], r: 1300, peak: 210, bearing: 1.9, size: 'town',
    blurb: 'Cold, windy, beautiful. Cod country.',
    fishDemand: { cod: 1.4, haddock: 1.4, halibut: 1.45, pollock: 1.2, sardine: 0.6, squid: 0.7 },
    produces: ['timber', 'oil'], consumes: ['spices', 'rum', 'salt', 'canned'],
    shipyard: false, fuelPrice: 1.7, icePrice: 0.05,
  },
  {
    id: 'brindle', name: 'Brindle Bay', at: [-4000, 15500], r: 1000, peak: 60, bearing: 4.9, size: 'village',
    blurb: 'Salt pans and lobster pots. Everyone here is somebody\'s cousin.',
    fishDemand: { lobster: 1.2, crab: 1.35, sardine: 1.1, mackerel: 1.1 },
    produces: ['salt', 'wool'], consumes: ['timber', 'tools', 'spices'],
    shipyard: false, fuelPrice: 1.55, icePrice: 0.11,
  },
];

const ISLAND_NAMES = [
  'Gannet Skerry', 'Holm of Teeth', 'Little Mither', 'Brack Isle', 'Cormorant Stack', 'Sheepless Island',
  'Witch\'s Knuckle', 'The Anvil', 'Tern Holm', 'Seal Haven', 'Pudding Rock', 'Lantern Isle',
  'Old Rib', 'Muckle Ness', 'Whalebone Key', 'Fogg\'s Folly', 'Shag Rock', 'Driftwood Cay',
  'Eider Holm', 'Grey Mare', 'Bishop\'s Hat', 'Kittiwake Isle', 'Lobsterpot Key', 'Saint Brine',
  'Gull\'s Regret', 'Stormcrown', 'Wrecker\'s Isle', 'Calm Hollow',
];

export class World {
  readonly islands: Island[] = [];
  readonly ports: PortDef[] = [];
  /** Spatial hash of islands for fast terrain queries. */
  private cells = new Map<string, Island[]>();
  private readonly cellSize = 4000;

  constructor(seed = WORLD_SEED) {
    const r = rng(seed);
    PORT_SPECS.forEach((p, i) => {
      this.islands.push({ id: i, name: p.name, x: p.at[0], z: p.at[1], radius: p.r, peak: p.peak, seed: r.int(1, 1e6) });
    });
    // Scatter wild islands, keeping clear of each other and of port approaches.
    let tries = 0;
    while (this.islands.length < PORT_SPECS.length + ISLAND_NAMES.length && tries++ < 5000) {
      const x = r.range(-WORLD_HALF + 2500, WORLD_HALF - 2500);
      const z = r.range(-WORLD_HALF + 2500, WORLD_HALF - 2500);
      const radius = r.next() < 0.2 ? r.range(700, 1400) : r.range(150, 600);
      const ok = this.islands.every((o) => Math.hypot(o.x - x, o.z - z) > (o.radius + radius) * 1.6 + 1200);
      if (!ok) continue;
      const idx = this.islands.length - PORT_SPECS.length;
      this.islands.push({ id: this.islands.length, name: ISLAND_NAMES[idx], x, z, radius, peak: radius * r.range(0.05, 0.16) + 15, seed: r.int(1, 1e6) });
    }
    for (const isl of this.islands) {
      const reach = isl.radius * 1.6;
      const c0x = Math.floor((isl.x - reach) / this.cellSize), c1x = Math.floor((isl.x + reach) / this.cellSize);
      const c0z = Math.floor((isl.z - reach) / this.cellSize), c1z = Math.floor((isl.z + reach) / this.cellSize);
      for (let cx = c0x; cx <= c1x; cx++)
        for (let cz = c0z; cz <= c1z; cz++) {
          const k = `${cx},${cz}`;
          if (!this.cells.has(k)) this.cells.set(k, []);
          this.cells.get(k)!.push(isl);
        }
    }
    // Place each harbour where the coastline actually is along its bearing.
    PORT_SPECS.forEach((spec, i) => {
      const isl = this.islands[i];
      const { at: _at, r: _r, peak: _peak, ...def } = spec;
      const dx = Math.cos(spec.bearing), dz = Math.sin(spec.bearing);
      let d = isl.radius * 0.3;
      while (d < isl.radius * 2 && this.islandHeight(isl, isl.x + dx * d, isl.z + dz * d) > 0.5) d += 5;
      const sx = isl.x + dx * d, sz = isl.z + dz * d;
      this.ports.push({ ...def, islandId: i, shoreX: sx, shoreZ: sz, dockX: sx + dx * PIER_LENGTH, dockZ: sz + dz * PIER_LENGTH, dockHeading: spec.bearing });
    });
  }

  /** Height of one island's terrain (m, sea level = 0) — may be very negative. */
  islandHeight(isl: Island, x: number, z: number): number {
    const dx = x - isl.x, dz = z - isl.z;
    const d = Math.hypot(dx, dz) / isl.radius;
    if (d > 1.7) return -1000;
    const f = 1.6 / isl.radius;
    const n = fbm(x * f, z * f, 5, isl.seed);
    const ridges = fbm(x * f * 3.1, z * f * 3.1, 3, isl.seed + 9);
    const s = 1 - d + 0.32 * n;
    if (s <= 0) {
      // Underwater slope down to the shelf.
      return -2.5 + s * isl.radius * 0.12;
    }
    const t = smoothstep(0, 0.9, s);
    let h = -2.5 + (isl.peak + 2.5) * Math.pow(t, 1.35);
    h += Math.abs(ridges) * isl.peak * 0.25 * t;
    // Flatten a sandy beach band near the waterline.
    if (h > -1 && h < 3) h = -1 + (h + 1) * 0.6;
    return h;
  }

  /** Large-scale seabed: shelves near land, abyss in the open ocean. */
  seabed(x: number, z: number): number {
    const region = fbm(x / 9000, z / 9000, 3, 77) * 0.5 + 0.5;
    const deep = smoothstep(0.35, 0.75, region);
    return -(45 + 1600 * deep + 60 * fbm(x / 1500, z / 1500, 2, 5));
  }

  /** Terrain height (land or seafloor) at world (x, z). */
  heightAt(x: number, z: number): number {
    let h = this.seabed(x, z);
    const list = this.cells.get(`${Math.floor(x / this.cellSize)},${Math.floor(z / this.cellSize)}`);
    if (list) for (const isl of list) {
      const ih = this.islandHeight(isl, x, z);
      if (ih > h) h = ih;
    }
    // Dredged harbour basins: guaranteed deep water around every pier.
    if (h < 0.3) for (const p of this.ports) {
      const d = Math.hypot(x - p.dockX, z - p.dockZ);
      if (d < 140) h = Math.min(h, h + (-8 - h) * (1 - smoothstep(60, 140, d)));
    }
    // Rise out of the world boundary: a ring of reefs keeps players in.
    const edge = Math.max(Math.abs(x), Math.abs(z));
    if (edge > WORLD_HALF - 600) h = Math.max(h, -40 + (edge - (WORLD_HALF - 600)) * 0.12);
    return h;
  }

  /** Water depth (positive metres) at a point; 0 on land. */
  depthAt(x: number, z: number): number {
    return Math.max(0, -this.heightAt(x, z));
  }

  /** "Temperature" proxy: north (−z) is cold, south (+z) is warm. 0..1 */
  warmth(x: number, z: number): number {
    return clamp(0.5 + z / (WORLD_HALF * 2) + fbm(x / 12000, z / 12000, 2, 31) * 0.15, 0, 1);
  }

  nearestPort(x: number, z: number): { port: PortDef; dist: number } {
    let best = this.ports[0], bd = Infinity;
    for (const p of this.ports) {
      const d = Math.hypot(p.dockX - x, p.dockZ - z);
      if (d < bd) { bd = d; best = p; }
    }
    return { port: best, dist: bd };
  }

  port(id: string) {
    return this.ports.find((p) => p.id === id)!;
  }
}
