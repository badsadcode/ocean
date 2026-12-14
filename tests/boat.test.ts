import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { Boat } from '../src/boat/Boat';
import { BOATS } from '../src/boat/BoatTypes';
import { WaveModel } from '../src/ocean/WaveModel';

const deepSea = { heightAt: () => -500 };
const DT = 1 / 60;

function calm() {
  // Perfectly flat water so draft measurements aren't wave noise.
  const w = new WaveModel(7);
  w.amp.fill(0);
  w.qa.fill(0);
  return w;
}

describe('Boat physics', () => {
  for (const type of BOATS) {
    it(`${type.id} floats level and stable in calm water`, () => {
      const waves = calm();
      const boat = new Boat(type);
      boat.placeAt(0, 0, 0, waves);
      for (let i = 0; i < 60 * 20; i++) { waves.setTime(i * DT); boat.step(DT, waves, deepSea); }
      const d = boat.draft(waves);
      expect(d).toBeGreaterThan(0.05);
      expect(d).toBeLessThan(type.hullDepth * 0.8);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(boat.body.quaternion);
      expect(up.y).toBeGreaterThan(0.99);
      expect(boat.body.velocity.length()).toBeLessThan(0.1);
    });

    it(`${type.id} sits deeper with a full hold`, () => {
      const waves = calm();
      const a = new Boat(type), b = new Boat(type);
      b.payload = type.hold; b.updateMass();
      a.placeAt(0, 0, 0, waves); b.placeAt(50, 0, 0, waves);
      for (let i = 0; i < 60 * 15; i++) { a.step(DT, waves, deepSea); b.step(DT, waves, deepSea); }
      expect(b.draft(waves)).toBeGreaterThan(a.draft(waves) + 0.02);
      expect(b.draft(waves)).toBeLessThan(type.hullDepth * 0.95);
    });

    it(`${type.id} reaches roughly its design speed and turns to starboard`, () => {
      const waves = calm();
      const boat = new Boat(type);
      boat.placeAt(0, 0, 0, waves);
      boat.throttle = 1;
      for (let i = 0; i < 60 * 60; i++) boat.step(DT, waves, deepSea);
      expect(boat.speed).toBeGreaterThan(type.topSpeed * 0.75);
      expect(boat.speed).toBeLessThan(type.topSpeed * 1.25);
      const h0 = boat.heading;
      boat.rudder = 1;
      let minUp = 1;
      const up = new THREE.Vector3();
      for (let i = 0; i < 60 * 4; i++) {
        boat.step(DT, waves, deepSea);
        minUp = Math.min(minUp, up.set(0, 1, 0).applyQuaternion(boat.body.quaternion).y);
      }
      // Starboard = towards −X when facing +Z, i.e. heading decreases.
      expect(boat.heading).toBeLessThan(h0 - 0.1);
      // …and a hard turn must not capsize her (heel < ~35°).
      expect(minUp).toBeGreaterThan(Math.cos(0.6));
    });
  }

  it('survives a storm without exploding', () => {
    const waves = new WaveModel(9);
    waves.setSeaState({ windSpeed: 24, windDir: 0.6, swell: 3 });
    const boat = new Boat(BOATS[1]);
    boat.placeAt(0, 0, 0, waves);
    boat.throttle = 0.7;
    for (let i = 0; i < 60 * 60; i++) { waves.setTime(i * DT); boat.step(DT, waves, deepSea); }
    const p = boat.body.position;
    expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
    expect(Math.abs(p.y)).toBeLessThan(15);
  });

  it('a hull embedded in land is eased out, not launched', () => {
    const waves = calm();
    const hill = { heightAt: (x: number) => 3 + x * 0.2 };
    const boat = new Boat(BOATS[1]);
    boat.placeAt(0, 0, 0, waves);
    let maxSpeed = 0;
    for (let i = 0; i < 60 * 5; i++) { boat.step(DT, waves, hill); maxSpeed = Math.max(maxSpeed, boat.body.velocity.length()); }
    expect(maxSpeed).toBeLessThan(8);
  });

  it('runs aground instead of driving through an island', () => {
    const waves = calm();
    const wall = { heightAt: (_x: number, z: number) => (z > 60 ? 5 : -50) };
    const boat = new Boat(BOATS[0]);
    boat.placeAt(0, 0, 0, waves);
    boat.throttle = 1;
    for (let i = 0; i < 60 * 30; i++) boat.step(DT, waves, wall);
    expect(boat.body.position.z).toBeLessThan(66);
  });
});
