/** Serializable game state and persistence. */
import { AnomalyClock, defaultAnomalyClock } from '../astro/anomaly';
import { EliasState, newElias } from '../elias/elias';
import { ProgramRecord } from '../programming/api';
import { ScienceDB, newScienceDB } from '../science/types';
import type { Material } from '../ship/components';
import { ShipState, newShipState } from '../ship/sim';
import { StoryState, newStory } from '../story/campaign';

export type LocMode = 'docked' | 'orbit' | 'landed' | 'space' | 'transit' | 'jump';

export interface Location {
  systemId: string;
  mode: LocMode;
  bodyId?: string;
  orbitAlt?: number; // m above surface in orbit
  r?: number; // m from the primary when in free space (e.g. at the jump point)
  site?: [number, number]; // lat, lon (deg) when landed
  transfer?: { fromPos: [number, number, number]; toBody?: string; toR?: number; depart: number; arrive: number; kind: string };
  jump?: { from: string; to: string; depart: number; arrive: number; distanceLy: number };
}

export interface Message {
  id: string;
  t: number;
  from: string;
  subject: string;
  body: string;
  read: boolean;
  kind: 'story' | 'station' | 'network' | 'system' | 'program';
}

export type InstallationKind = 'probe' | 'rover' | 'timing-array' | 'strain-monitor' | 'weather-station' | 'seismic-net' | 'relay' | 'surface-lab';

export interface Installation {
  id: string;
  kind: InstallationKind;
  name: string;
  systemId: string;
  bodyId?: string;
  site?: [number, number];
  orbitAlt?: number;
  built: number;
  health: number;
  owner: string;
  buffer: number; // measurements waiting for a relay or a visit
  lastSync: number;
}

export interface GameState {
  version: 1;
  seed: number;
  playerName: string;
  created: number; // real ms
  t: number; // game seconds since 2479-01-01
  clock: AnomalyClock;
  ship: ShipState;
  loc: Location;
  db: ScienceDB;
  elias: EliasState;
  story: StoryState;
  installations: Installation[];
  programs: ProgramRecord[];
  visited: string[];
  archives: string[];
  materials: Record<Material, number>;
  messages: Message[];
  stats: { jumps: number; distanceLy: number; landings: number; samples: number; programsCompleted: number; playtime: number };
  pendingObs?: { until: number; label: string; result: any };
  route?: { hops: { id: string; name: string; distance: number }[]; target: string };
  pacing: { reachedChoir: boolean; shifted: number };
}

export const SAVE_KEY = 'event-horizon-save';

export function newGameState(playerName = 'Hollis', seed = 2479): GameState {
  return {
    version: 1,
    seed,
    playerName,
    created: Date.now(),
    t: 6 * 3600,
    clock: defaultAnomalyClock(),
    ship: newShipState(),
    loc: { systemId: 'anchor:halcyon', mode: 'docked', bodyId: undefined, orbitAlt: 600e3 },
    db: newScienceDB(),
    elias: newElias(6 * 3600),
    story: newStory(),
    installations: [],
    programs: [],
    visited: ['anchor:halcyon'],
    archives: [],
    materials: { alloy: 120, polymer: 60, electronics: 80, ceramics: 40, spares: 0, regolith: 0, ice: 0, 'rare-earths': 20 },
    messages: [],
    stats: { jumps: 0, distanceLy: 0, landings: 0, samples: 0, programsCompleted: 0, playtime: 0 },
    pacing: { reachedChoir: false, shifted: 0 },
  };
}

export function serialize(s: GameState): string {
  return JSON.stringify(s);
}

export function deserialize(json: string): GameState {
  const s = JSON.parse(json) as GameState;
  if (s.version !== 1) throw new Error(`Unsupported save version ${s.version}`);
  // Forward-compatible defaults
  s.pacing ??= { reachedChoir: false, shifted: 0 };
  s.stats.playtime ??= 0;
  s.elias.restoreAttempts ??= 0;
  s.story.contracts ??= [];
  return s;
}

export function hasSave(storage: Storage | undefined = globalThis.localStorage): boolean {
  try { return !!storage?.getItem(SAVE_KEY); } catch { return false; }
}
