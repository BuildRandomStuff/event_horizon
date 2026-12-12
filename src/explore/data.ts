/**
 * Tables for free play: what you can gather, what it is worth, what it
 * recharges, what it refines into and what it builds.
 */

export type ResId =
  | 'carbon' | 'oxygen' | 'hydrogen' | 'water' | 'iron' | 'silicate' | 'copper' | 'titanium'
  | 'lithium' | 'sulfur' | 'helium3' | 'deuterium' | 'rare' | 'uranium' | 'shard' | 'jumpcell';

export interface Resource {
  id: ResId;
  name: string;
  symbol: string;
  color: string;
  /** Credits per unit when sold at a station. */
  price: number;
  note: string;
  /** Not sold or bought at stations. */
  noTrade?: boolean;
}

export const RESOURCES: Resource[] = [
  { id: 'carbon', name: 'Carbon', symbol: 'C', color: '#9a8f7a', price: 2, note: 'From plants and organic soil. Recharges the Prospector.' },
  { id: 'oxygen', name: 'Oxygen', symbol: 'O₂', color: '#7fd6ff', price: 8, note: 'From oxygen-bearing plants, or split from water. Refills life support.' },
  { id: 'hydrogen', name: 'Hydrogen', symbol: 'H₂', color: '#c4e6ff', price: 6, note: 'Split from water, or skimmed from a gas giant. Fuel for the Wren.' },
  { id: 'water', name: 'Water', symbol: 'H₂O', color: '#bfe9ff', price: 3, note: 'Ice crystals and hydrated minerals. Refines into oxygen and hydrogen.' },
  { id: 'iron', name: 'Iron', symbol: 'Fe', color: '#b46a4e', price: 3, note: 'Boulders and asteroids. Repairs the hull and builds frames.' },
  { id: 'silicate', name: 'Silicates', symbol: 'SiO₂', color: '#d9cfb8', price: 2, note: 'Common rock. Optics and panels.' },
  { id: 'copper', name: 'Copper', symbol: 'Cu', color: '#e08a4a', price: 18, note: 'Green-stained ore veins. Wiring for every upgrade.' },
  { id: 'titanium', name: 'Titanium', symbol: 'Ti', color: '#c8d2dc', price: 30, note: 'Pale ore in rocky ground and asteroids. Strong, light plating.' },
  { id: 'lithium', name: 'Lithium', symbol: 'Li', color: '#f2f2ff', price: 14, note: 'White salt crusts. Recharges hazard protection.' },
  { id: 'sulfur', name: 'Sulfur', symbol: 'S', color: '#f0d84a', price: 10, note: 'Yellow vents on volcanic worlds.' },
  { id: 'helium3', name: 'Helium-3', symbol: '³He', color: '#ffd9f2', price: 45, note: 'Trapped in airless regolith; skimmed from gas giants. Jump cells.' },
  { id: 'deuterium', name: 'Deuterium', symbol: 'D', color: '#8fb3ff', price: 40, note: 'Heavy ice on frozen worlds, or refined from a lot of water. Jump cells.' },
  { id: 'rare', name: 'Rare earths', symbol: 'Nd', color: '#b98cff', price: 120, note: 'Scarce violet ore, asteroid cores and salvage. Advanced upgrades.' },
  { id: 'uranium', name: 'Uranium', symbol: 'U', color: '#9cff6a', price: 60, note: 'Faintly glowing ore on irradiated worlds.' },
  { id: 'shard', name: 'Anomaly shard', symbol: '✦', color: '#ff9cf0', price: 500, note: 'Splinters from the resonance pillars. Nobody knows what they are.' },
  { id: 'jumpcell', name: 'Jump cell', symbol: '⬢', color: '#ffe08a', price: 900, note: 'One charge for the Asterion’s drive: one jump between stars.', noTrade: false },
];

export const RES = Object.fromEntries(RESOURCES.map((r) => [r.id, r])) as Record<ResId, Resource>;

export type Inventory = Partial<Record<ResId, number>>;

export interface Recipe {
  id: string;
  name: string;
  in: Inventory;
  out: Inventory;
  note: string;
}

export const RECIPES: Recipe[] = [
  { id: 'electrolysis', name: 'Split water', in: { water: 2 }, out: { oxygen: 1, hydrogen: 2 }, note: 'Electrolysis: 2 water → 1 oxygen + 2 hydrogen' },
  { id: 'heavy', name: 'Separate heavy water', in: { water: 12 }, out: { deuterium: 1 }, note: 'Slow, but works anywhere there is water' },
  { id: 'jumpcell', name: 'Jump cell', in: { helium3: 20, deuterium: 10 }, out: { jumpcell: 1 }, note: 'One jump of the Asterion' },
  { id: 'fuelrod', name: 'Burn carbon for oxygen', in: { carbon: 6 }, out: { oxygen: 1 }, note: 'Emergency life support: inefficient, but it keeps you breathing' },
];

/** What one unit of a resource restores, as a percentage of the meter. */
export const RECHARGE = {
  o2: { res: 'oxygen' as ResId, per: 6 },
  hazard: { res: 'lithium' as ResId, per: 6 },
  tool: { res: 'carbon' as ResId, per: 4 },
  fuel: { res: 'hydrogen' as ResId, per: 4 },
  hull: { res: 'iron' as ResId, per: 2 },
};

export type UpgradeId = 'o2' | 'shield' | 'jet' | 'pack' | 'beam' | 'scan' | 'cool' | 'hull' | 'tank' | 'cruise' | 'laser' | 'range';

export interface Upgrade {
  id: UpgradeId;
  name: string;
  group: 'Suit' | 'Prospector' | 'Wren' | 'Asterion';
  effect: string;
  levels: { cost: Inventory; credits: number }[];
}

export const UPGRADES: Upgrade[] = [
  { id: 'o2', name: 'Rebreather', group: 'Suit', effect: 'Life support lasts 50% longer per level', levels: [
    { cost: { iron: 40, silicate: 30 }, credits: 500 }, { cost: { copper: 30, oxygen: 40 }, credits: 2000 }, { cost: { titanium: 30, lithium: 30 }, credits: 6000 }] },
  { id: 'shield', name: 'Thermal lining', group: 'Suit', effect: 'Hazards drain protection 25% slower per level', levels: [
    { cost: { copper: 20, lithium: 20 }, credits: 800 }, { cost: { titanium: 25, lithium: 40 }, credits: 2500 }, { cost: { rare: 8, titanium: 40 }, credits: 8000 }] },
  { id: 'jet', name: 'Jetpack', group: 'Suit', effect: 'Longer, stronger jetpack bursts', levels: [
    { cost: { iron: 50, hydrogen: 20 }, credits: 600 }, { cost: { titanium: 20, hydrogen: 40 }, credits: 2400 }, { cost: { rare: 6, titanium: 30 }, credits: 7000 }] },
  { id: 'pack', name: 'Pack frame', group: 'Suit', effect: '+150 carrying space for every resource', levels: [
    { cost: { iron: 80 }, credits: 400 }, { cost: { titanium: 40, copper: 20 }, credits: 3000 }, { cost: { rare: 10, titanium: 60 }, credits: 9000 }] },
  { id: 'beam', name: 'Beam focus', group: 'Prospector', effect: 'Mine 40% faster per level', levels: [
    { cost: { copper: 20, silicate: 30 }, credits: 600 }, { cost: { titanium: 20, copper: 30 }, credits: 2500 }, { cost: { rare: 8, shard: 1 }, credits: 8000 }] },
  { id: 'scan', name: 'Scanner array', group: 'Prospector', effect: 'Pulse scans reach 60% further; analysis is faster', levels: [
    { cost: { silicate: 40, copper: 10 }, credits: 500 }, { cost: { copper: 40, lithium: 20 }, credits: 2000 }, { cost: { rare: 6, uranium: 10 }, credits: 7000 }] },
  { id: 'cool', name: 'Heat sink', group: 'Prospector', effect: 'The beam overheats much later', levels: [
    { cost: { iron: 40, copper: 10 }, credits: 400 }, { cost: { titanium: 15, water: 60 }, credits: 1800 }, { cost: { rare: 5, titanium: 30 }, credits: 6000 }] },
  { id: 'hull', name: 'Hull plating', group: 'Wren', effect: '+50% hull strength per level', levels: [
    { cost: { iron: 80, titanium: 10 }, credits: 1000 }, { cost: { titanium: 40 }, credits: 3500 }, { cost: { titanium: 60, rare: 10 }, credits: 9000 }] },
  { id: 'tank', name: 'Fuel tank', group: 'Wren', effect: '+50% fuel capacity per level', levels: [
    { cost: { iron: 60, hydrogen: 20 }, credits: 800 }, { cost: { titanium: 30, hydrogen: 40 }, credits: 3000 }, { cost: { titanium: 50, deuterium: 10 }, credits: 8000 }] },
  { id: 'cruise', name: 'Cruise drive', group: 'Wren', effect: 'Cruise 50% faster between worlds per level', levels: [
    { cost: { copper: 40, hydrogen: 30 }, credits: 1500 }, { cost: { titanium: 40, deuterium: 10 }, credits: 4000 }, { cost: { rare: 12, shard: 2 }, credits: 12000 }] },
  { id: 'laser', name: 'Mining laser', group: 'Wren', effect: 'Mine asteroids and skim gas giants faster', levels: [
    { cost: { copper: 30, silicate: 40 }, credits: 800 }, { cost: { titanium: 30, copper: 30 }, credits: 3000 }, { cost: { rare: 10, uranium: 15 }, credits: 9000 }] },
  { id: 'range', name: 'Drive lattice', group: 'Asterion', effect: '+8 light-years of jump range per level', levels: [
    { cost: { titanium: 40, rare: 5 }, credits: 3000 }, { cost: { rare: 15, uranium: 20 }, credits: 8000 }, { cost: { rare: 25, shard: 3 }, credits: 15000 }, { cost: { rare: 40, shard: 6 }, credits: 30000 }] },
];

export const UPGRADE = Object.fromEntries(UPGRADES.map((u) => [u.id, u])) as Record<UpgradeId, Upgrade>;

/** Base jump range of the Asterion in light-years. */
export const BASE_JUMP_LY = 16;
export const JUMP_LY_PER_LEVEL = 8;
/** Base carrying space per resource. */
export const BASE_STACK = 250;

/** Credits for cataloguing something for the first time. */
export const REWARD = { flora: 450, fauna: 900, mineral: 200, world: 1500, system: 800, complete: 5000, poi: 300 };
