/** Saved state of free play: where you are, what you carry, what you have found. */
import type { Inventory, UpgradeId } from './data';

export type V3t = [number, number, number];

export interface ExploreState {
  v: 1;
  systemId: string;
  /** The world you are on or flying over (surface mode). */
  bodyId?: string;
  mode: 'surface' | 'space' | 'docked';
  docked?: 'asterion' | 'station';
  /** On the surface: walking (true) or in the Wren (false). */
  onFoot: boolean;
  player: { x: number; y: number; z: number; yaw: number; pitch: number };
  ship: { x: number; y: number; z: number; yaw: number; pitch: number; roll: number; speed: number; landed: boolean };
  space: { pos: V3t; quat: [number, number, number, number]; speed: number };
  suit: { o2: number; hazard: number; health: number; shield: number; jet: number };
  tool: { charge: number; heat: number };
  wren: { hull: number; fuel: number };
  inv: Inventory;
  credits: number;
  upgrades: Partial<Record<UpgradeId, number>>;
  known: { flora: string[]; fauna: string[]; minerals: string[]; worlds: string[]; systems: string[]; pois: string[]; seen: string[] };
  names: Record<string, string>;
  harvested: Record<string, string[]>;
  guide: number;
  time: number;
  /** System coordinates of the Asterion in the current system. */
  asterion: V3t;
  stats: { mined: number; walked: number; jumps: number; landings: number; flown: number };
  /** One-off milestones (field guide steps, lines already said). */
  flags: string[];
}

export function newExploreState(systemId: string): ExploreState {
  return {
    v: 1,
    systemId,
    mode: 'surface',
    onFoot: true,
    player: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 },
    ship: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, landed: true },
    space: { pos: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 },
    suit: { o2: 100, hazard: 100, health: 100, shield: 100, jet: 100 },
    tool: { charge: 100, heat: 0 },
    wren: { hull: 100, fuel: 100 },
    inv: { carbon: 30, oxygen: 20, hydrogen: 24, iron: 25, lithium: 10 },
    credits: 2500,
    upgrades: {},
    known: { flora: [], fauna: [], minerals: [], worlds: [], systems: [systemId], pois: [], seen: [] },
    names: {},
    harvested: {},
    guide: 0,
    time: 0,
    asterion: [0, 0, 0],
    stats: { mined: 0, walked: 0, jumps: 0, landings: 0, flown: 0 },
    flags: [],
  };
}

/** Fill in anything an older save lacks. */
export function migrateExplore(e: ExploreState): ExploreState {
  e.known.seen ??= [];
  e.names ??= {};
  e.harvested ??= {};
  e.stats ??= { mined: 0, walked: 0, jumps: 0, landings: 0, flown: 0 };
  e.stats.flown ??= 0;
  e.flags ??= [];
  return e;
}
