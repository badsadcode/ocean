// =============================================================================
// WaveModel — the single source of truth for the sea surface.
//
// The ocean is a sum of WAVE_COUNT Gerstner (trochoidal) waves. The *same*
// maths runs in two places:
//   * the GPU vertex/fragment shader (ocean rendering), and
//   * this file on the CPU (buoyancy, camera clamping, floating debris…).
// If you change the formula here, change oceanShader.ts too, or boats will
// float on a sea that isn't there.
//
// Wave energy is distributed with a Pierson–Moskowitz spectrum driven by wind
// speed, so calm mornings and storms come from the same code path. Only wave
// *amplitudes* change with weather; wavelengths and directions are fixed, so
// changing sea state never makes the surface "pop".
// =============================================================================

import { TAU, clamp, rng } from '../core/math';

export const WAVE_COUNT = 16;
export const GRAVITY = 9.81;
/** Shortest/longest Gerstner wavelength in metres (geometric spacing). */
export const MIN_WAVELENGTH = 3;
export const MAX_WAVELENGTH = 320;
/** World's prevailing wind direction (radians, 0 = +X, PI/2 = +Z). */
export const PREVAILING_WIND = 0.6;
/** Waves longer than this carry swell energy as well as local wind sea. */
const SWELL_MIN_WAVELENGTH = 90;

export interface SeaState {
  /** Wind speed at 10 m, m/s. 3 = glassy, 10 = fresh breeze, 22+ = storm. */
  windSpeed: number;
  /** Direction the wind blows TOWARDS, radians. */
  windDir: number;
  /** Significant height of distant swell, metres. */
  swell: number;
}

export interface WaveSample {
  height: number;
  /** Surface normal (unit vector). */
  nx: number; ny: number; nz: number;
  /** Orbital velocity of water at the surface, m/s. */
  vx: number; vy: number; vz: number;
}

export class WaveModel {
  // Fixed per-wave properties.
  readonly dirX = new Float32Array(WAVE_COUNT);
  readonly dirZ = new Float32Array(WAVE_COUNT);
  readonly k = new Float32Array(WAVE_COUNT);
  readonly omega = new Float32Array(WAVE_COUNT);
  readonly phase0 = new Float32Array(WAVE_COUNT);
  readonly angle = new Float32Array(WAVE_COUNT);
  // Sea-state dependent.
  readonly amp = new Float32Array(WAVE_COUNT);
  /** Horizontal displacement amplitude (Gerstner "Q·A"). */
  readonly qa = new Float32Array(WAVE_COUNT);
  /** Current phase per wave: phase0 − ω·t wrapped to [0, 2π). */
  readonly phase = new Float32Array(WAVE_COUNT);

  time = 0;
  private swellWaves = 1;
  significantHeight = 0;
  state: SeaState = { windSpeed: 7, windDir: PREVAILING_WIND, swell: 0.6 };

  constructor(seed = 1337) {
    const r = rng(seed);
    const ratio = Math.pow(MAX_WAVELENGTH / MIN_WAVELENGTH, 1 / (WAVE_COUNT - 1));
    for (let i = 0; i < WAVE_COUNT; i++) {
      const lambda = MIN_WAVELENGTH * Math.pow(ratio, i) * r.range(0.93, 1.07);
      const k = TAU / lambda;
      this.k[i] = k;
      this.omega[i] = Math.sqrt(GRAVITY * k); // deep-water dispersion
      // Long waves stay close to the prevailing direction; short chop spreads.
      const spread = 0.35 + 0.95 * (1 - i / (WAVE_COUNT - 1));
      const a = PREVAILING_WIND + r.range(-spread, spread);
      this.angle[i] = a;
      this.dirX[i] = Math.cos(a);
      this.dirZ[i] = Math.sin(a);
      this.phase0[i] = r.range(0, TAU);
    }
    this.swellWaves = Math.max(1, Array.from(this.k).filter((k) => TAU / k > SWELL_MIN_WAVELENGTH).length);
    this.setSeaState(this.state);
    this.setTime(0);
  }

  /** Recompute amplitudes from wind. Cheap; call whenever weather changes. */
  setSeaState(s: SeaState) {
    this.state = { ...s };
    const U = Math.max(1.5, s.windSpeed);
    // Peak frequency: the sea is either fully developed (Pierson–Moskowitz)
    // or limited by the fetch across the archipelago (JONSWAP), whichever
    // gives the younger, shorter sea.
    const omegaP = Math.max((0.877 * GRAVITY) / U, peakOmegaFetch(U));
    let energy = 0;
    const raw = new Float32Array(WAVE_COUNT);
    for (let i = 0; i < WAVE_COUNT; i++) {
      const w = this.omega[i];
      // Pierson–Moskowitz spectral shape (unnormalised; we fix scale below).
      const S = Math.pow(w, -5) * Math.exp(-1.25 * Math.pow(omegaP / w, 4));
      // Bin width in ω-space for geometric spacing is proportional to ω.
      const dirW = Math.pow(Math.max(0, Math.cos(this.angle[i] - s.windDir)), 2);
      const a2 = S * w * (0.15 + 0.85 * dirW);
      raw[i] = a2;
      energy += a2;
    }
    // Scale so the wind sea has the expected significant height.
    const hsWind = Math.max(0.12, hsForWind(U));
    const targetVar = (hsWind / 4) ** 2; // Hs = 4·σ
    const scale = energy > 0 ? targetVar / (energy / 2) : 0;
    let variance = 0;
    for (let i = 0; i < WAVE_COUNT; i++) {
      let a2 = raw[i] * scale;
      // Swell: energy in long waves that arrived from elsewhere.
      const lambda = TAU / this.k[i];
      if (lambda > SWELL_MIN_WAVELENGTH) a2 += ((s.swell / 4) ** 2 * 2) / this.swellWaves;
      const a = Math.sqrt(a2);
      this.amp[i] = a;
      variance += (a * a) / 2;
      // Choppiness, capped so Σ qa·k ≤ 1 → surface never self-intersects.
      this.qa[i] = Math.min(a * 1.1, 1 / (this.k[i] * WAVE_COUNT));
    }
    this.significantHeight = 4 * Math.sqrt(variance);
  }

  setTime(t: number) {
    this.time = t;
    for (let i = 0; i < WAVE_COUNT; i++) {
      let p = (this.phase0[i] - this.omega[i] * t) % TAU;
      if (p < 0) p += TAU;
      this.phase[i] = p;
    }
  }

  /** Horizontal Gerstner displacement of the undisplaced point (x0, z0). */
  private displacementXZ(x0: number, z0: number, out: { x: number; z: number }) {
    let dx = 0, dz = 0;
    for (let i = 0; i < WAVE_COUNT; i++) {
      const th = this.k[i] * (this.dirX[i] * x0 + this.dirZ[i] * z0) + this.phase[i];
      const s = Math.sin(th) * this.qa[i];
      dx -= this.dirX[i] * s;
      dz -= this.dirZ[i] * s;
    }
    out.x = dx;
    out.z = dz;
  }

  private _tmp = { x: 0, z: 0 };

  /**
   * Find the undisplaced point whose displaced position lands on (x, z).
   * Gerstner waves move vertices sideways, so "height at x" needs a small
   * fixed-point inversion. 4 iterations is plenty given Σ qa·k ≤ 1.
   */
  private invert(x: number, z: number, out: { x: number; z: number }) {
    let x0 = x, z0 = z;
    const d = this._tmp;
    for (let it = 0; it < 4; it++) {
      this.displacementXZ(x0, z0, d);
      x0 = x - d.x;
      z0 = z - d.z;
    }
    out.x = x0;
    out.z = z0;
  }

  private _inv = { x: 0, z: 0 };

  /** Water surface height at world (x, z). */
  heightAt(x: number, z: number): number {
    this.invert(x, z, this._inv);
    const x0 = this._inv.x, z0 = this._inv.z;
    let y = 0;
    for (let i = 0; i < WAVE_COUNT; i++) {
      const th = this.k[i] * (this.dirX[i] * x0 + this.dirZ[i] * z0) + this.phase[i];
      y += this.amp[i] * Math.cos(th);
    }
    return y;
  }

  /** Full sample: height, normal and orbital velocity at world (x, z). */
  sample(x: number, z: number, out: WaveSample): WaveSample {
    this.invert(x, z, this._inv);
    const x0 = this._inv.x, z0 = this._inv.z;
    let y = 0;
    let sxx = 0, szz = 0, sxz = 0, sx = 0, sz = 0;
    let vx = 0, vy = 0, vz = 0;
    for (let i = 0; i < WAVE_COUNT; i++) {
      const k = this.k[i], a = this.amp[i], qa = this.qa[i];
      const Dx = this.dirX[i], Dz = this.dirZ[i], w = this.omega[i];
      const th = k * (Dx * x0 + Dz * z0) + this.phase[i];
      const c = Math.cos(th), s = Math.sin(th);
      y += a * c;
      const qkc = qa * k * c;
      sxx += Dx * Dx * qkc;
      szz += Dz * Dz * qkc;
      sxz += Dx * Dz * qkc;
      sx += Dx * a * k * s;
      sz += Dz * a * k * s;
      // θ decreases with time (θ = k·x − ωt + φ): ∂y/∂t = a·ω·sin θ.
      vy += a * w * s;
      vx += Dx * qa * w * c;
      vz += Dz * qa * w * c;
    }
    // Tangents of the displaced surface w.r.t. undisplaced x0, z0.
    const tx = [1 - sxx, -sx, -sxz];
    const tz = [-sxz, -sz, 1 - szz];
    // n = tz × tx (points up)
    let nx = tz[1] * tx[2] - tz[2] * tx[1];
    let ny = tz[2] * tx[0] - tz[0] * tx[2];
    let nz = tz[0] * tx[1] - tz[1] * tx[0];
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    out.height = y;
    out.nx = nx; out.ny = ny; out.nz = nz;
    out.vx = vx; out.vy = vy; out.vz = vz;
    return out;
  }

  /** Pack into the two vec4 uniform arrays the shader expects. */
  packUniforms(a: Float32Array, b: Float32Array) {
    for (let i = 0; i < WAVE_COUNT; i++) {
      a[i * 4 + 0] = this.dirX[i];
      a[i * 4 + 1] = this.dirZ[i];
      a[i * 4 + 2] = this.k[i];
      a[i * 4 + 3] = this.amp[i];
      b[i * 4 + 0] = this.qa[i];
      b[i * 4 + 1] = this.phase[i];
      b[i * 4 + 2] = this.omega[i];
      b[i * 4 + 3] = clamp(this.amp[i] * this.k[i] * 4, 0, 1); // steepness hint
    }
  }
}

/** Effective fetch of the archipelago, metres. */
export const FETCH = 120_000;

/** JONSWAP fetch-limited peak angular frequency. */
const peakOmegaFetch = (u: number) => 22 * Math.cbrt((GRAVITY * GRAVITY) / (u * FETCH));

/** Expected wind-sea Hs (m) for a wind speed: min(fully developed, fetch-limited). */
export const hsForWind = (u: number) =>
  Math.min((0.21 * u * u) / GRAVITY, 0.0016 * u * Math.sqrt(FETCH / GRAVITY));
