/** Serializable game state and persistence. */
import { AnomalyClock, defaultAnomalyClock } from '../astro/anomaly';
import { EliasState, newElias } from '../elias/elias';
import { ProgramRecord } from '../programming/api';
import { ScienceDB, newScienceDB } from '../science/types';
import type { Material } from '../ship/components';
import { ShipState, newShipState } from '../ship/sim';
import { StoryState, newStory } from '../story/campaign';
import type { ExploreState } from '../explore/state';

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

export type GameMode = 'campaign' | 'freeplay';
export type SaveSlot = 'campaign' | 'free';

export interface GameState {
  version: 1;
  seed: number;
  playerName: string;
  /** 'campaign' runs the guided story; 'freeplay' has everything unlocked and no objectives. A finished campaign turns into free play. */
  mode: GameMode;
  /** Which save slot the game lives in. It never changes, even when a finished campaign becomes free play. */
  slot: SaveSlot;
  /** Free-play options. */
  free?: { infinite: boolean };
  /** Free play: the survival-exploration game (on foot, in the Wren, aboard the Asterion). */
  ex?: ExploreState;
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

export function saveKey(slot: SaveSlot): string {
  return slot === 'free' ? `${SAVE_KEY}-free` : SAVE_KEY;
}

export function newGameState(playerName = 'Hollis', seed = 2479, mode: GameMode = 'campaign'): GameState {
  return {
    version: 1,
    seed,
    playerName,
    mode,
    slot: mode === 'freeplay' ? 'free' : 'campaign',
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
  s.mode ??= s.story.ended ? 'freeplay' : 'campaign';
  s.slot ??= 'campaign';
  return s;
}

export function hasSave(slot: SaveSlot = 'campaign', storage: Storage | undefined = globalThis.localStorage): boolean {
  try { return !!storage?.getItem(saveKey(slot)); } catch { return false; }
}

export function loadSave(slot: SaveSlot, storage: Storage | undefined = globalThis.localStorage): GameState | null {
  try {
    const json = storage?.getItem(saveKey(slot));
    return json ? deserialize(json) : null;
  } catch { return null; }
}
