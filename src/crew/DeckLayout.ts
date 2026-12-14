// Deck layout: where the wheelhouse, machines and walkable deck are on each
// boat, in boat-local coordinates (+Z bow, +X port, y=0 at the centre of mass).
// BoatMesh builds geometry from this, and the walking controller collides
// against it, so the two can never drift apart.

import { KEEL_FRACTION } from '../boat/Boat';
import type { BoatType } from '../boat/BoatTypes';

export type StationId = 'helm' | 'winch' | 'hauler' | 'gutting' | 'pump' | 'light';

export interface Station {
  id: StationId;
  x: number;
  z: number;
  /** Interaction radius, m. */
  r: number;
  label: string;
  /** Yaw the character faces while operating it (boat-local, 0 = bow). */
  facing: number;
}

/** Axis-aligned obstacle on deck (local x/z extents + height above deck). */
export interface Box {
  x0: number; x1: number; z0: number; z1: number; h: number;
}

export interface DeckLayout {
  deckY: number;
  length: number;
  beam: number;
  /** Walkable half-width of the deck at local z (inside the rails). */
  halfWidthAt(z: number): number;
  zMin: number;
  zMax: number;
  boxes: Box[];
  stations: Station[];
  wheelhouse: { cx: number; cz: number; w: number; l: number; h: number } | null;
  /** Factory ship's processing hall (also in `boxes`). */
  hall?: Box;
  gantryZ: number;
  winch: { x: number; z: number; r: number; len: number } | null;
  hauler: { x: number; z: number; side: number };
  table: { x: number; z: number; w: number; l: number } | null;
  pump: { x: number; z: number };
  light: { x: number; y: number; z: number } | null;
  ladder: { x: number; z: number };
  /** Where you stand when you step away from the helm. */
  spawn: { x: number; z: number };
}

export function hullWidth(zn: number) {
  return zn > 0.15 ? 1 - Math.pow((zn - 0.15) / 0.85, 1.6) * 0.85 : 1 - Math.max(0, -zn - 0.7) * 0.4;
}

const cache = new Map<string, DeckLayout>();
export const WINCH_BASE = 0.7;

export function deckLayout(t: BoatType): DeckLayout {
  const hit = cache.get(t.id);
  if (hit) return hit;
  const L = t.length, B = t.beam, H = t.hullDepth;
  const deckY = -KEEL_FRACTION * H + H * 0.9;
  const halfWidthAt = (z: number) => {
    const zn = Math.max(-1, Math.min(1, z / (L / 2)));
    return Math.max(0, hullWidth(zn) * (B / 2) * 0.96 - 0.4);
  };
  const boxes: Box[] = [];
  const stations: Station[] = [];
  let layout: DeckLayout;

  if (t.id === 'dory') {
    // Open boat: a centre console, the outboard well and a thwart.
    boxes.push({ x0: -0.42, x1: 0.42, z0: -0.78, z1: -0.02, h: 0.95 });
    boxes.push({ x0: -0.3, x1: 0.3, z0: -L / 2, z1: -L / 2 + 0.45, h: 0.6 });
    stations.push({ id: 'helm', x: 0, z: -1.05, r: 0.9, label: 'Take the tiller', facing: 0 });
    stations.push({ id: 'hauler', x: -0.55, z: 1.0, r: 0.9, label: 'Pot hauler', facing: -Math.PI / 2 });
    stations.push({ id: 'pump', x: 0.55, z: -1.8, r: 0.8, label: 'Hand bilge pump', facing: Math.PI / 2 });
    layout = {
      deckY, length: L, beam: B, halfWidthAt, zMin: -L / 2 + 0.55, zMax: L / 2 * 0.72, boxes, stations,
      wheelhouse: null, gantryZ: -L / 2, winch: null, hauler: { x: -B / 2 * 0.85, z: 1.0, side: -1 }, table: null,
      pump: { x: 0.7, z: -1.8 }, light: null, ladder: { x: 0, z: -L / 2 }, spawn: { x: 0.6, z: -1.2 },
    };
  } else {
    // Wheelhouse: aft-ish on the cutter, forward on the big boats (working deck aft).
    const fwd = t.id === 'cutter' ? 0.05 : 0.22;
    const ww = Math.min(B * 0.62, 7.5);
    const wl = Math.min(Math.max(L * 0.2, 3.2), 9);
    const wh = Math.max(2.4, Math.min(H * 0.9, 3.4));
    const cz = fwd * L;
    const wall = 0.15;
    const door = Math.min(1.4, ww * 0.35); // open doorway in the aft wall
    // Walls as thin boxes; the aft wall has a doorway in the middle.
    boxes.push({ x0: -ww / 2, x1: ww / 2, z0: cz + wl / 2 - wall, z1: cz + wl / 2, h: wh }); // front
    boxes.push({ x0: ww / 2 - wall, x1: ww / 2, z0: cz - wl / 2, z1: cz + wl / 2, h: wh }); // port
    boxes.push({ x0: -ww / 2, x1: -ww / 2 + wall, z0: cz - wl / 2, z1: cz + wl / 2, h: wh }); // stbd
    boxes.push({ x0: door / 2, x1: ww / 2, z0: cz - wl / 2, z1: cz - wl / 2 + wall, h: wh }); // aft L
    boxes.push({ x0: -ww / 2, x1: -door / 2, z0: cz - wl / 2, z1: cz - wl / 2 + wall, h: wh }); // aft R
    // Console across the front of the wheelhouse.
    boxes.push({ x0: -ww / 2 + wall, x1: ww / 2 - wall, z0: cz + wl / 2 - 0.75, z1: cz + wl / 2 - wall, h: 1.0 });
    stations.push({ id: 'helm', x: 0, z: cz + wl / 2 - 1.15, r: 0.9, label: 'Take the helm', facing: 0 });
    stations.push({ id: 'light', x: ww / 2 - 0.75, z: cz + wl / 2 - 1.15, r: 0.7, label: 'Searchlight switch', facing: 0 });

    const gantryZ = -L / 2 + Math.max(1.2, L * 0.06);
    let winch: DeckLayout['winch'] = null;
    if (t.gear.includes('trawl')) {
      const wz = -L / 2 + L * 0.2;
      const len = Math.min(B * 0.5, 4);
      winch = { x: 0, z: wz, r: Math.max(0.45, H * 0.16), len };
      boxes.push({ x0: -len / 2 - 0.3, x1: len / 2 + 0.3, z0: wz - 0.6, z1: wz + 0.6, h: WINCH_BASE });
      stations.push({ id: 'winch', x: len / 2 + 0.9, z: wz, r: 1.0, label: 'Trawl winch', facing: Math.PI / 2 });
      // Gantry legs.
      for (const s of [-1, 1]) {
        const x = s * B * 0.4;
        boxes.push({ x0: x - 0.25, x1: x + 0.25, z0: gantryZ - 0.25, z1: gantryZ + 0.25, h: 6 });
      }
    }
    // Pot / line hauler davit on the starboard (−X) side, forward of the wheelhouse aft wall.
    const hz = Math.min(cz - wl / 2 - 1.6, -L / 2 + L * 0.42);
    const hx = -halfWidthAt(hz);
    stations.push({ id: 'hauler', x: hx + 0.7, z: hz, r: 1.0, label: 'Pot & line hauler', facing: -Math.PI / 2 });
    // Gutting table, port side of the working deck.
    const tz = -L / 2 + L * 0.32;
    const tw = Math.min(1.1, B * 0.2), tl = Math.min(2.6, L * 0.14);
    const tx = halfWidthAt(tz) - tw / 2 - 0.25;
    boxes.push({ x0: tx - tw / 2, x1: tx + tw / 2, z0: tz - tl / 2, z1: tz + tl / 2, h: 0.95 });
    stations.push({ id: 'gutting', x: tx - tw / 2 - 0.6, z: tz, r: 1.0, label: 'Gutting table', facing: Math.PI / 2 });
    // Engine-room bilge pump just aft of the wheelhouse, starboard.
    const pz = cz - wl / 2 - 0.9, px = -ww / 2 + 0.6;
    boxes.push({ x0: px - 0.35, x1: px + 0.35, z0: pz - 0.35, z1: pz + 0.35, h: 1.0 });
    stations.push({ id: 'pump', x: px + 0.85, z: pz, r: 0.9, label: 'Bilge pump', facing: Math.PI / 2 });

    let hall: Box | undefined;
    if (t.id === 'factory') {
      hall = { x0: -B * 0.275, x1: B * 0.275, z0: cz + wl / 2 + 1, z1: (L / 2) * 0.7, h: H * 0.55 };
      boxes.push(hall);
    }
    layout = {
      hall,
      deckY, length: L, beam: B, halfWidthAt, zMin: -L / 2 + 0.6, zMax: L / 2 * 0.86, boxes, stations,
      wheelhouse: { cx: 0, cz, w: ww, l: wl, h: wh }, gantryZ, winch,
      hauler: { x: hx, z: hz, side: -1 },
      table: { x: tx, z: tz, w: tw, l: tl },
      pump: { x: px, z: pz },
      light: { x: 0, y: deckY + wh + 0.45, z: cz + wl / 2 - 0.4 },
      ladder: { x: B * 0.25, z: -L / 2 },
      spawn: { x: 0, z: cz - wl / 2 - 1.2 },
    };
  }
  // Step-away spot: aft of the helm, clear of obstacles and of other machines'
  // reach (so standing up doesn't immediately offer the bilge pump).
  const z0 = layout.spawn.z;
  const spots: { x: number; z: number }[] = [];
  for (const dz of [0, 0.6, -0.6, 1.2, -1.2, 1.8, 2.4]) {
    for (const x of [0, 0.9, -0.9, 0.5, -0.5, 1.4, -1.4]) {
      if (deckFree(layout, x, z0 + dz, 0.3)) spots.push({ x, z: z0 + dz });
    }
  }
  // Small decks are crowded: settle for merely unobstructed if nothing better fits.
  const calm = spots.find((p) => layout.stations.every((s) => Math.hypot(s.x - p.x, s.z - p.z) > s.r + 0.1));
  const pick = calm ?? spots[0];
  if (pick) layout.spawn = pick;
  cache.set(t.id, layout);
  return layout;
}

/**
 * Push a walker (boat-local x/z, velocity vx/vz) out of every deck obstacle,
 * the bow/stern limits and the rails. Shared by the skipper and the ship's cat
 * so everything on deck agrees about where the walls are.
 * @returns which rail the walker is pinned against: +1 port, −1 starboard, 0 none.
 */
export function collideDeck(lay: DeckLayout, p: { x: number; z: number }, v: { x: number; y: number }, radius: number): number {
  for (const b of lay.boxes) {
    const x0 = b.x0 - radius, x1 = b.x1 + radius, z0 = b.z0 - radius, z1 = b.z1 + radius;
    if (p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1) {
      const pen = [p.x - x0, x1 - p.x, p.z - z0, z1 - p.z];
      const m = Math.min(...pen);
      if (m === pen[0]) { p.x = x0; v.x = Math.min(0, v.x); }
      else if (m === pen[1]) { p.x = x1; v.x = Math.max(0, v.x); }
      else if (m === pen[2]) { p.z = z0; v.y = Math.min(0, v.y); }
      else { p.z = z1; v.y = Math.max(0, v.y); }
    }
  }
  if (p.z < lay.zMin) { p.z = lay.zMin; v.y = Math.max(0, v.y); }
  if (p.z > lay.zMax) { p.z = lay.zMax; v.y = Math.min(0, v.y); }
  const hw = lay.halfWidthAt(p.z);
  if (p.x > hw) { p.x = hw; v.x = Math.min(0, v.x); return 1; }
  if (p.x < -hw) { p.x = -hw; v.x = Math.max(0, v.x); return -1; }
  return 0;
}

/** Is a deck point clear of obstacles (with a margin) and inside the rails? */
export function deckFree(lay: DeckLayout, x: number, z: number, margin: number) {
  if (z < lay.zMin || z > lay.zMax || Math.abs(x) > lay.halfWidthAt(z) - margin) return false;
  return !lay.boxes.some((b) => x > b.x0 - margin && x < b.x1 + margin && z > b.z0 - margin && z < b.z1 + margin);
}
