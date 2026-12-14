// Weather: a Markov chain of named patterns. The live values ease towards the
// active pattern so the sea builds up gradually before a storm. Ports can
// read `forecast` — knowing a gale is coming is valuable information.

import { clamp, lerp, rng, wrapAngle } from '../core/math';
import { PREVAILING_WIND, type SeaState } from '../ocean/WaveModel';

export type PatternId = 'calm' | 'fair' | 'breezy' | 'fresh' | 'gale' | 'storm';

export interface Pattern {
  id: PatternId;
  label: string;
  wind: [number, number]; // m/s range
  cloud: number;
  storm: number;
  swell: number;
  /** Typical duration in game hours. */
  hours: [number, number];
  next: Partial<Record<PatternId, number>>;
}

export const PATTERNS: Record<PatternId, Pattern> = {
  calm: { id: 'calm', label: 'Calm', wind: [1.5, 4], cloud: 0.1, storm: 0, swell: 0.4, hours: [4, 10], next: { fair: 3, breezy: 1 } },
  fair: { id: 'fair', label: 'Fair', wind: [4, 7], cloud: 0.3, storm: 0, swell: 0.6, hours: [5, 12], next: { calm: 1, breezy: 3, fresh: 1 } },
  breezy: { id: 'breezy', label: 'Breezy', wind: [7, 10], cloud: 0.45, storm: 0.05, swell: 0.9, hours: [4, 10], next: { fair: 2, fresh: 2, calm: 0.5 } },
  fresh: { id: 'fresh', label: 'Fresh breeze', wind: [10, 14], cloud: 0.6, storm: 0.2, swell: 1.3, hours: [3, 8], next: { breezy: 2, gale: 1.2, fair: 0.6 } },
  gale: { id: 'gale', label: 'Gale', wind: [15, 20], cloud: 0.85, storm: 0.65, swell: 2.2, hours: [2, 6], next: { fresh: 2, storm: 0.8 } },
  storm: { id: 'storm', label: 'Storm', wind: [21, 27], cloud: 1, storm: 1, swell: 3.2, hours: [2, 5], next: { gale: 2, fresh: 0.5 } },
};

export class Weather {
  current: PatternId = 'fair';
  forecast: PatternId = 'breezy';
  /** Game hours until `forecast` takes over. */
  hoursLeft = 6;

  // Live, smoothed values.
  windSpeed = 6;
  windDir = PREVAILING_WIND;
  cloud = 0.3;
  storm = 0;
  swell = 0.6;

  private targetWind = 6;
  private targetDir = PREVAILING_WIND;
  private r: ReturnType<typeof rng>;

  constructor(seed = 99) {
    this.r = rng(seed);
    this.forecast = this.rollNext(this.current);
  }

  private rollNext(from: PatternId): PatternId {
    const opts = Object.entries(PATTERNS[from].next) as [PatternId, number][];
    const total = opts.reduce((s, [, w]) => s + w, 0);
    let x = this.r.next() * total;
    for (const [id, w] of opts) if ((x -= w) <= 0) return id;
    return opts[0][0];
  }

  private enter(id: PatternId) {
    const p = PATTERNS[id];
    this.current = id;
    this.hoursLeft = this.r.range(p.hours[0], p.hours[1]);
    this.targetWind = this.r.range(p.wind[0], p.wind[1]);
    this.targetDir = PREVAILING_WIND + this.r.range(-0.9, 0.9);
    this.forecast = this.rollNext(id);
  }

  /** Advance by `gameHours`. Returns true if the pattern changed. */
  update(gameHours: number): boolean {
    this.hoursLeft -= gameHours;
    let changed = false;
    if (this.hoursLeft <= 0) {
      this.enter(this.forecast);
      changed = true;
    }
    const p = PATTERNS[this.current];
    // ~1.5 game hours time constant: weather builds, it doesn't teleport.
    const t = 1 - Math.exp(-gameHours / 1.5);
    this.windSpeed = lerp(this.windSpeed, this.targetWind, t);
    this.windDir += wrapAngle(this.targetDir - this.windDir) * t * 0.5;
    this.cloud = lerp(this.cloud, p.cloud, t);
    this.storm = lerp(this.storm, p.storm, t);
    this.swell = lerp(this.swell, p.swell, t * 0.5);
    return changed;
  }

  seaState(): SeaState {
    return { windSpeed: this.windSpeed, windDir: this.windDir, swell: this.swell };
  }

  /** Beaufort number from current wind speed. */
  beaufort(): number {
    const b = Math.round(Math.pow(this.windSpeed / 0.836, 2 / 3));
    return clamp(b, 0, 12);
  }

  serialize() {
    return { current: this.current, forecast: this.forecast, hoursLeft: this.hoursLeft, windSpeed: this.windSpeed, windDir: this.windDir, targetWind: this.targetWind, targetDir: this.targetDir };
  }
  restore(d: ReturnType<Weather['serialize']>) {
    Object.assign(this, d);
  }
}
