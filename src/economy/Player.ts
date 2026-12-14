// Everything the player owns. Pure data + bookkeeping; no rendering.

import { boatType, type BoatType } from '../boat/BoatTypes';
import type { CommodityId } from '../world/WorldData';
import { commodityById } from './Market';

/** A batch of one species caught at one time. Freshness decays per lot. */
export interface FishLot {
  species: string;
  kg: number;
  count: number;
  /** 1 = just landed, 0 = rotten. */
  freshness: number;
}

export interface DeployedGear {
  kind: 'pots' | 'longline';
  x: number;
  z: number;
  /** Game hours soaked so far. */
  soak: number;
  /** Catch accumulated inside (kg by species). */
  catchKg: Record<string, number>;
  catchCount: Record<string, number>;
}

/** Prices the player saw on their last visit to a port (information is power). */
export interface PortIntel {
  hour: number; // absolute game hours when seen
  fish: Record<string, number>;
  goods: Record<string, { buy: number; sell: number }>;
}

export const FUEL_KG_PER_L = 0.84;
/** Hours for freshness to fall to ~37% without ice / with ice. */
const SPOIL_TAU = 16;
const SPOIL_TAU_ICED = 110;

export class Player {
  money = 1200;
  boatId = 'dory';
  fuel = 80;
  ice = 40; // kg
  /** 0 = pristine, 100 = sinking. */
  damage = 0;
  lots: FishLot[] = [];
  goods: Partial<Record<CommodityId, number>> = {};
  gear: DeployedGear[] = [];
  sonar = false;
  netLevel = 1;
  homePort = 'saltmarrow';
  intel: Record<string, PortIntel> = {};
  stats = { earned: 0, caughtKg: 0, tripCount: 0, biggest: { species: '', kg: 0 } };

  get boat(): BoatType {
    return boatType(this.boatId);
  }

  fishKg() {
    return this.lots.reduce((a, l) => a + l.kg, 0);
  }
  goodsKg() {
    let kg = 0;
    for (const [id, n] of Object.entries(this.goods)) kg += commodityById(id).crateKg * (n ?? 0);
    return kg;
  }
  /** Hold usage: fish + ice + goods. Fuel lives in its own tank. */
  holdUsed() {
    return this.fishKg() + this.goodsKg() + this.ice;
  }
  holdFree() {
    return Math.max(0, this.boat.hold - this.holdUsed());
  }
  /** Everything that adds mass to the boat (for buoyancy). */
  payloadKg() {
    return this.holdUsed() + this.fuel * FUEL_KG_PER_L;
  }

  /** Add fish to the hold. Returns kg actually stored (hold may be full). */
  addFish(species: string, kg: number, count: number): number {
    const fit = Math.min(kg, this.holdFree());
    if (fit <= 0.01) return 0;
    const n = Math.max(1, Math.round((count * fit) / kg));
    // Merge with a lot of the same species if it's still very fresh.
    const lot = this.lots.find((l) => l.species === species && l.freshness > 0.97);
    if (lot) {
      lot.freshness = (lot.freshness * lot.kg + fit) / (lot.kg + fit);
      lot.kg += fit;
      lot.count += n;
    } else {
      this.lots.push({ species, kg: fit, count: n, freshness: 1 });
    }
    this.stats.caughtKg += fit;
    return fit;
  }

  /** Spoilage + ice melt. */
  update(gameHours: number) {
    const fish = this.fishKg();
    const iced = this.ice > 0.5 && this.ice >= fish * 0.15;
    const tau = iced ? SPOIL_TAU_ICED : SPOIL_TAU;
    const k = Math.exp(-gameHours / tau);
    for (const l of this.lots) l.freshness *= k;
    // Ice melts slowly on its own and faster the more warm fish it's chilling.
    this.ice = Math.max(0, this.ice - gameHours * (0.4 + fish * 0.006));
    return { iced };
  }

  serialize() {
    const { money, boatId, fuel, ice, damage, lots, goods, gear, sonar, netLevel, homePort, stats, intel } = this;
    return { money, boatId, fuel, ice, damage, lots, goods, gear, sonar, netLevel, homePort, stats, intel };
  }

  restore(d: Partial<ReturnType<Player['serialize']>>) {
    Object.assign(this, d);
  }
}
