import { describe, it, expect } from 'vitest';
import { WaveModel, WAVE_COUNT, hsForWind } from '../src/ocean/WaveModel';

describe('WaveModel', () => {
  it('scales significant wave height with wind', () => {
    const w = new WaveModel(1);
    w.setSeaState({ windSpeed: 5, windDir: 0.6, swell: 0 });
    const calm = w.significantHeight;
    w.setSeaState({ windSpeed: 18, windDir: 0.6, swell: 0 });
    const storm = w.significantHeight;
    expect(storm).toBeGreaterThan(calm * 5);
    expect(storm).toBeCloseTo(hsForWind(18), 0);
  });

  it('never lets the surface self-intersect (Σ qa·k ≤ 1)', () => {
    const w = new WaveModel(2);
    w.setSeaState({ windSpeed: 30, windDir: 0.6, swell: 3 });
    let sum = 0;
    for (let i = 0; i < WAVE_COUNT; i++) sum += w.qa[i] * w.k[i];
    expect(sum).toBeLessThanOrEqual(1.0001);
  });

  it('CPU height inversion matches the forward Gerstner displacement', () => {
    const w = new WaveModel(3);
    w.setSeaState({ windSpeed: 14, windDir: 0.6, swell: 1.5 });
    w.setTime(123.4);
    // Forward-displace some grid points, then ask heightAt for the displaced xz.
    for (let n = 0; n < 50; n++) {
      const x0 = (n * 37.1) % 400 - 200, z0 = (n * 91.7) % 400 - 200;
      let x = x0, z = z0, y = 0;
      for (let i = 0; i < WAVE_COUNT; i++) {
        const th = w.k[i] * (w.dirX[i] * x0 + w.dirZ[i] * z0) + w.phase[i];
        x -= w.dirX[i] * w.qa[i] * Math.sin(th);
        z -= w.dirZ[i] * w.qa[i] * Math.sin(th);
        y += w.amp[i] * Math.cos(th);
      }
      expect(Math.abs(w.heightAt(x, z) - y)).toBeLessThan(0.02);
    }
  });

  it('normals point up and are unit length', () => {
    const w = new WaveModel(4);
    w.setSeaState({ windSpeed: 12, windDir: 1, swell: 1 });
    const s = { height: 0, nx: 0, ny: 0, nz: 0, vx: 0, vy: 0, vz: 0 };
    for (let n = 0; n < 30; n++) {
      w.sample(n * 13.3, n * -7.7, s);
      expect(s.ny).toBeGreaterThan(0.2);
      expect(Math.hypot(s.nx, s.ny, s.nz)).toBeCloseTo(1, 5);
    }
  });
});
