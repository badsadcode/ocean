// Boat catalogue. Hull dimensions feed directly into buoyancy, so a boat that
// is "too heavy" really will sit low and wallow — that's the point.

export type GearId = 'rod' | 'pots' | 'trawl' | 'longline';

export interface BoatType {
  id: string;
  name: string;
  blurb: string;
  price: number;
  length: number; // m
  beam: number; // m
  hullDepth: number; // keel to deck, m
  /** Empty mass, kg. */
  mass: number;
  /** Cargo hold capacity, kg. */
  hold: number;
  fuelTank: number; // litres
  /** Max engine thrust, N. */
  thrust: number;
  /** Design top speed in calm water, m/s (sets hull drag). */
  topSpeed: number;
  /** Fuel burn at full throttle, litres per hour. */
  burn: number;
  gear: GearId[];
  maxPots: number;
  hullColor: string;
  cabinColor: string;
}

export const BOATS: BoatType[] = [
  {
    id: 'dory', name: 'Dory "Second Thoughts"', blurb: 'A plucky open skiff. Handline and a few crab pots.',
    price: 0, length: 6.5, beam: 2.3, hullDepth: 1.1, mass: 950, hold: 450, fuelTank: 80,
    thrust: 5200, topSpeed: 9, burn: 14, gear: ['rod', 'pots'], maxPots: 4, hullColor: '#c8442f', cabinColor: '#efe7d6',
  },
  {
    id: 'cutter', name: 'Coastal Cutter', blurb: 'Wheelhouse, small trawl winch, room for proper hauls.',
    price: 28000, length: 11, beam: 3.8, hullDepth: 1.8, mass: 12000, hold: 3200, fuelTank: 450,
    thrust: 42000, topSpeed: 10.5, burn: 38, gear: ['rod', 'pots', 'trawl'], maxPots: 10, hullColor: '#2f5d8a', cabinColor: '#f1efe8',
  },
  {
    id: 'trawler', name: 'Side Trawler', blurb: 'A serious working boat. Big net, big hold, big fuel bills.',
    price: 115000, length: 19, beam: 6, hullDepth: 3, mass: 70000, hold: 14000, fuelTank: 2200,
    thrust: 190000, topSpeed: 11.5, burn: 120, gear: ['rod', 'pots', 'trawl', 'longline'], maxPots: 20, hullColor: '#2c3a2e', cabinColor: '#e9e4d4',
  },
  {
    id: 'longliner', name: 'Deep-Sea Longliner', blurb: 'Ocean-going. Weathers gales, chases tuna to the edge of the map.',
    price: 390000, length: 28, beam: 8, hullDepth: 4.2, mass: 210000, hold: 45000, fuelTank: 8000,
    thrust: 520000, topSpeed: 13, burn: 300, gear: ['rod', 'pots', 'trawl', 'longline'], maxPots: 30, hullColor: '#7a1f24', cabinColor: '#f4f4f0',
  },
];

export const boatType = (id: string) => BOATS.find((b) => b.id === id) ?? BOATS[0];
