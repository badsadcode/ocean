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
    id: 'cutter', name: 'Coastal Cutter', blurb: 'Walk-in wheelhouse, trawl winch, gutting table. Room to move.',
    price: 28000, length: 14, beam: 4.6, hullDepth: 2.3, mass: 24000, hold: 4500, fuelTank: 700,
    thrust: 70000, topSpeed: 10.5, burn: 48, gear: ['rod', 'pots', 'trawl'], maxPots: 10, hullColor: '#2f5d8a', cabinColor: '#f1efe8',
  },
  {
    id: 'trawler', name: 'Side Trawler', blurb: 'A serious working boat. Big net, big hold, big fuel bills.',
    price: 125000, length: 24, beam: 7, hullDepth: 3.6, mass: 150000, hold: 20000, fuelTank: 3500,
    thrust: 330000, topSpeed: 11.5, burn: 150, gear: ['rod', 'pots', 'trawl', 'longline'], maxPots: 20, hullColor: '#2c3a2e', cabinColor: '#e9e4d4',
  },
  {
    id: 'longliner', name: 'Deep-Sea Longliner', blurb: 'Ocean-going. Weathers gales, chases tuna to the edge of the map.',
    price: 420000, length: 34, beam: 9, hullDepth: 4.6, mass: 380000, hold: 60000, fuelTank: 10000,
    thrust: 750000, topSpeed: 13, burn: 340, gear: ['rod', 'pots', 'trawl', 'longline'], maxPots: 30, hullColor: '#7a1f24', cabinColor: '#f4f4f0',
  },
  {
    id: 'factory', name: 'Factory Trawler "Bad Idea"', blurb: 'A floating fish factory. Long deck, huge hold, crushes markets.',
    price: 1600000, length: 52, beam: 12.5, hullDepth: 6.5, mass: 1300000, hold: 180000, fuelTank: 40000,
    thrust: 2200000, topSpeed: 12.5, burn: 900, gear: ['rod', 'pots', 'trawl', 'longline'], maxPots: 40, hullColor: '#1d2a3a', cabinColor: '#f2f0e8',
  },
];

export const boatType = (id: string) => BOATS.find((b) => b.id === id) ?? BOATS[0];
