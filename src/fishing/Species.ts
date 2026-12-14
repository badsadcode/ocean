// Fish species & their habitats. Habitat is defined by water depth (from the
// seabed function), warmth (north = cold, south = warm), time of day and a
// species-specific "patchiness" noise field — which gives each species its
// own fishing grounds that players can discover with a sounder.

import type { GearId } from '../boat/BoatTypes';

export interface Species {
  id: string;
  name: string;
  /** Base market price per kg. */
  price: number;
  weight: [number, number]; // kg per fish
  depth: [number, number]; // preferred water depth, m
  warmth: [number, number]; // 0 = arctic north, 1 = balmy south
  gear: GearId[];
  /** Multiplier at night (squid love the dark). */
  night: number;
  /** Shoaling fish are caught in bulk by nets. */
  school: boolean;
  /** Overall abundance. */
  abundance: number;
  color: string;
}

export const SPECIES: Species[] = [
  { id: 'mackerel', name: 'Mackerel', price: 3.2, weight: [0.3, 1.1], depth: [8, 160], warmth: [0.3, 0.8], gear: ['rod', 'trawl'], night: 0.7, school: true, abundance: 1.0, color: '#4f7fa8' },
  { id: 'herring', name: 'Herring', price: 1.9, weight: [0.15, 0.45], depth: [20, 220], warmth: [0, 0.55], gear: ['trawl', 'rod'], night: 1.1, school: true, abundance: 1.3, color: '#9db4c4' },
  { id: 'sardine', name: 'Sardine', price: 2.2, weight: [0.05, 0.15], depth: [10, 120], warmth: [0.55, 1], gear: ['trawl'], night: 1.0, school: true, abundance: 1.3, color: '#b8c7cf' },
  { id: 'cod', name: 'Atlantic Cod', price: 5.6, weight: [2, 14], depth: [40, 450], warmth: [0, 0.45], gear: ['rod', 'trawl', 'longline'], night: 0.9, school: false, abundance: 0.8, color: '#8a7a55' },
  { id: 'haddock', name: 'Haddock', price: 4.9, weight: [1, 3.5], depth: [40, 300], warmth: [0, 0.5], gear: ['rod', 'trawl', 'longline'], night: 0.9, school: false, abundance: 0.8, color: '#7d7d72' },
  { id: 'pollock', name: 'Pollock', price: 3.6, weight: [1, 6], depth: [30, 300], warmth: [0.1, 0.6], gear: ['rod', 'trawl'], night: 1.0, school: true, abundance: 0.9, color: '#6a7360' },
  { id: 'halibut', name: 'Halibut', price: 12.5, weight: [5, 90], depth: [60, 900], warmth: [0, 0.45], gear: ['longline', 'rod'], night: 1.0, school: false, abundance: 0.3, color: '#5b5040' },
  { id: 'tuna', name: 'Bluefin Tuna', price: 19, weight: [30, 280], depth: [400, 5000], warmth: [0.45, 1], gear: ['longline', 'rod'], night: 0.8, school: true, abundance: 0.25, color: '#2c3d5c' },
  { id: 'swordfish', name: 'Swordfish', price: 15, weight: [40, 220], depth: [600, 5000], warmth: [0.5, 1], gear: ['longline'], night: 1.6, school: false, abundance: 0.2, color: '#4c5a6b' },
  { id: 'squid', name: 'Squid', price: 6.2, weight: [0.2, 1.6], depth: [80, 1200], warmth: [0.3, 1], gear: ['rod', 'trawl'], night: 3.0, school: true, abundance: 0.7, color: '#c97a7a' },
  { id: 'crab', name: 'Brown Crab', price: 8, weight: [0.5, 1.8], depth: [2, 70], warmth: [0, 0.75], gear: ['pots'], night: 1.0, school: false, abundance: 1.0, color: '#a0522d' },
  { id: 'lobster', name: 'Lobster', price: 23, weight: [0.5, 2.8], depth: [3, 55], warmth: [0.3, 1], gear: ['pots'], night: 1.2, school: false, abundance: 0.45, color: '#7a1f2a' },
];

export const speciesById = (id: string) => SPECIES.find((s) => s.id === id)!;
