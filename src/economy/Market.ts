// Port markets with supply & demand.
//
// Every port keeps a stock level for each fish species and each commodity.
// Price falls as stock piles up and recovers as the town eats/uses it, so
// dumping 5 tonnes of herring in one place tanks the price — spread your
// catch around, or follow the shortages. NPC boats trade here too.

import { clamp, rng, type Rng } from '../core/math';
import type { CommodityId, PortDef } from '../world/WorldData';
import { SPECIES, speciesById } from '../fishing/Species';

export interface Commodity {
  id: CommodityId;
  name: string;
  price: number; // per crate
  crateKg: number;
}

export const COMMODITIES: Commodity[] = [
  { id: 'salt', name: 'Salt', price: 45, crateKg: 50 },
  { id: 'timber', name: 'Timber', price: 95, crateKg: 120 },
  { id: 'canned', name: 'Canned fish', price: 125, crateKg: 40 },
  { id: 'spices', name: 'Spices', price: 390, crateKg: 20 },
  { id: 'rum', name: 'Rum', price: 215, crateKg: 30 },
  { id: 'tools', name: 'Tools', price: 270, crateKg: 35 },
  { id: 'wool', name: 'Wool', price: 145, crateKg: 30 },
  { id: 'oil', name: 'Fish oil', price: 165, crateKg: 45 },
];
export const commodityById = (id: string) => COMMODITIES.find((c) => c.id === id)!;

const SIZE_FISH_CAP = { outpost: 350, village: 700, town: 1800, city: 4500 } as const;
const SIZE_GOODS_CAP = { outpost: 20, village: 45, town: 90, city: 180 } as const;
/** Price multiplier for gutted & cleaned fish (more than makes up the 12% weight loss). */
export const GUTTED_BONUS = 1.3;
/** Bid/ask spread on commodities. */
const SPREAD = 0.07;

export interface MarketEvent {
  portId: string;
  key: string; // species or commodity id
  mult: number;
  hoursLeft: number;
  text: string;
}

export class PortMarket {
  /** kg of each species sitting in the market. */
  fishStock: Record<string, number> = {};
  /** crates of each commodity. */
  goodsStock: Partial<Record<CommodityId, number>> = {};
  readonly fishCap: number;
  readonly goodsCap: number;

  constructor(readonly port: PortDef, r: Rng) {
    this.fishCap = SIZE_FISH_CAP[port.size];
    this.goodsCap = SIZE_GOODS_CAP[port.size];
    for (const sp of SPECIES) this.fishStock[sp.id] = this.fishCap * r.range(0.12, 0.45);
    for (const c of COMMODITIES) this.goodsStock[c.id] = this.goodsEquilibrium(c.id) * r.range(0.7, 1.3);
  }

  /** Where commodity stock drifts to: high if produced here, low if consumed. */
  goodsEquilibrium(id: CommodityId) {
    if (this.port.produces.includes(id)) return this.goodsCap * 1.6;
    if (this.port.consumes.includes(id)) return this.goodsCap * 0.15;
    return this.goodsCap * 0.6;
  }
}

export class Economy {
  readonly markets = new Map<string, PortMarket>();
  events: MarketEvent[] = [];
  private r: Rng;
  private eventTimer = 6;

  constructor(ports: PortDef[], seed = 4711) {
    this.r = rng(seed);
    for (const p of ports) this.markets.set(p.id, new PortMarket(p, this.r));
  }

  private eventMult(portId: string, key: string) {
    let m = 1;
    for (const e of this.events) if (e.portId === portId && e.key === key) m *= e.mult;
    return m;
  }

  /** Price per kg the port pays for the *next* kg of this fish (fresh). */
  fishPrice(portId: string, speciesId: string, extraKg = 0): number {
    const m = this.markets.get(portId)!;
    const sp = speciesById(speciesId);
    const demand = m.port.fishDemand[speciesId] ?? 1;
    const sat = (m.fishStock[speciesId] + extraKg) / m.fishCap;
    // Equilibrium stock (25% of capacity) → exactly the base price.
    const supply = clamp(1.2 - 0.8 * sat, 0.25, 1.45);
    return sp.price * demand * supply * this.eventMult(portId, speciesId);
  }

  /** Revenue for selling `kg` (price slides as the market fills). Doesn't mutate. */
  quoteFishSale(portId: string, speciesId: string, kg: number, freshness = 1, gutted = false): number {
    const steps = Math.max(1, Math.ceil(kg / 25));
    const chunk = kg / steps;
    let total = 0;
    for (let i = 0; i < steps; i++) total += this.fishPrice(portId, speciesId, chunk * (i + 0.5)) * chunk;
    return total * freshnessValue(freshness) * (gutted ? GUTTED_BONUS : 1);
  }

  sellFish(portId: string, speciesId: string, kg: number, freshness = 1, gutted = false): number {
    const revenue = this.quoteFishSale(portId, speciesId, kg, freshness, gutted);
    this.markets.get(portId)!.fishStock[speciesId] += kg;
    return revenue;
  }

  /** Mid price per crate. */
  goodsMid(portId: string, id: CommodityId, extra = 0): number {
    const m = this.markets.get(portId)!;
    const c = commodityById(id);
    const stock = (m.goodsStock[id] ?? 0) + extra;
    // Price elasticity: half the price at 2× the "normal" stock level of a typical port.
    const ratio = stock / (m.goodsCap * 0.6);
    const f = clamp(Math.pow(ratio + 0.15, -0.55), 0.4, 2.6);
    return c.price * f * this.eventMult(portId, id);
  }

  buyPrice(portId: string, id: CommodityId) {
    return this.goodsMid(portId, id, -0.5) * (1 + SPREAD);
  }
  sellPrice(portId: string, id: CommodityId) {
    return this.goodsMid(portId, id, 0.5) * (1 - SPREAD);
  }
  goodsAvailable(portId: string, id: CommodityId) {
    return Math.floor(this.markets.get(portId)!.goodsStock[id] ?? 0);
  }

  /** Buy one crate. Returns its price, or null if sold out. */
  buyGoods(portId: string, id: CommodityId): number | null {
    const m = this.markets.get(portId)!;
    if ((m.goodsStock[id] ?? 0) < 1) return null;
    const p = this.buyPrice(portId, id);
    m.goodsStock[id]! -= 1;
    return p;
  }

  sellGoods(portId: string, id: CommodityId): number {
    const m = this.markets.get(portId)!;
    const p = this.sellPrice(portId, id);
    m.goodsStock[id] = (m.goodsStock[id] ?? 0) + 1;
    return p;
  }

  /** Advance the economy. Returns news headlines for any new events. */
  update(gameHours: number): string[] {
    const news: string[] = [];
    for (const m of this.markets.values()) {
      // Towns eat fish: ~8% of capacity per hour, plus a little restocking
      // from local fishers so stock never sits at exactly zero.
      for (const id in m.fishStock) {
        const s = m.fishStock[id];
        const target = m.fishCap * 0.25;
        m.fishStock[id] = s + (target - s) * (1 - Math.exp(-0.08 * gameHours));
      }
      // Commodities drift towards equilibrium (production / consumption).
      for (const c of COMMODITIES) {
        const s = m.goodsStock[c.id] ?? 0;
        const eq = m.goodsEquilibrium(c.id);
        m.goodsStock[c.id] = s + (eq - s) * (1 - Math.exp(-0.04 * gameHours));
      }
    }
    for (const e of this.events) e.hoursLeft -= gameHours;
    this.events = this.events.filter((e) => e.hoursLeft > 0);

    this.eventTimer -= gameHours;
    if (this.eventTimer <= 0) {
      this.eventTimer = this.r.range(5, 14);
      const ev = this.randomEvent();
      if (ev) { this.events.push(ev); news.push(ev.text); }
    }
    return news;
  }

  private randomEvent(): MarketEvent | null {
    const ports = [...this.markets.values()].map((m) => m.port);
    const port = this.r.pick(ports);
    const roll = this.r.next();
    if (roll < 0.55) {
      const sp = this.r.pick(SPECIES);
      const templates: [number, string][] = [
        [1.9, `Festival in ${port.name}! Everyone wants ${sp.name.toLowerCase()}.`],
        [1.6, `A famous chef opened in ${port.name}. ${sp.name} prices are up.`],
        [0.55, `${port.name} is drowning in ${sp.name.toLowerCase()} — prices crashed.`],
      ];
      const [mult, text] = this.r.pick(templates);
      return { portId: port.id, key: sp.id, mult, hoursLeft: this.r.range(10, 30), text };
    }
    const c = this.r.pick(COMMODITIES);
    const templates: [number, string][] = [
      [2.0, `Shortage! ${port.name} will pay double for ${c.name.toLowerCase()}.`],
      [1.5, `${port.name} merchants are hoarding ${c.name.toLowerCase()}.`],
      [0.6, `A ${c.name.toLowerCase()} glut in ${port.name}: bargains for buyers.`],
    ];
    const [mult, text] = this.r.pick(templates);
    return { portId: port.id, key: c.id, mult, hoursLeft: this.r.range(12, 36), text };
  }

  serialize() {
    const markets: Record<string, { f: Record<string, number>; g: Partial<Record<CommodityId, number>> }> = {};
    for (const [id, m] of this.markets) markets[id] = { f: m.fishStock, g: m.goodsStock };
    return { markets, events: this.events, eventTimer: this.eventTimer };
  }

  restore(d: ReturnType<Economy['serialize']>) {
    for (const [id, v] of Object.entries(d.markets)) {
      const m = this.markets.get(id);
      if (!m) continue;
      Object.assign(m.fishStock, v.f);
      Object.assign(m.goodsStock, v.g);
    }
    this.events = d.events ?? [];
    this.eventTimer = d.eventTimer ?? 6;
  }
}

/** Price multiplier for a given freshness (1 = just caught, 0 = rotten). */
export function freshnessValue(f: number) {
  if (f < 0.2) return 0;
  return 0.25 + 0.75 * clamp((f - 0.2) / 0.8, 0, 1);
}
