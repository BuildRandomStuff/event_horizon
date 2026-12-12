/** Shared data model of the persistent scientific database. */

export interface Measurement {
  id: string;
  t: number; // game time
  targetId: string;
  targetName: string;
  targetKind: string;
  quantity: string;
  value: number;
  sigma: number;
  unit: string;
  instrument: string;
  systemId: string;
  observerPos: [number, number, number]; // ly
  source: 'player' | 'program' | 'elias' | 'archive' | 'network';
  /** Optional time series (e.g. timing residuals, burst epochs). */
  series?: { t: number[]; v: number[]; label?: string };
  /** Text-valued result (e.g. composition, classification). */
  text?: string;
  /** Hidden systematic error from miscalibration, revealed only by re-measurement. */
  bias?: number;
  tags?: string[];
  freqMHz?: number;
  /** Extra numeric context (e.g. radial distance of a field measurement). */
  extra?: Record<string, number>;
  /** Archived series regenerated deterministically on demand instead of being stored. */
  archive?: { psrId: string; observerSystemId: string; segments: { t0: number; t1: number; cadenceDays: number }[]; freqMHz: number; precisionNs: number };
}

export interface DerivedValue {
  value: number;
  sigma: number;
  unit: string;
}

export interface Derived {
  id: string;
  t: number;
  analysis: string;
  title: string;
  targetId?: string;
  inputs: string[];
  results: Record<string, DerivedValue>;
  text: string;
  flags?: string[]; // e.g. 'simultaneous', 'achromatic', 'localized'
  data?: any;
}

export type HypStatus = 'proposed' | 'supported' | 'confirmed' | 'refuted' | 'contested';

export interface Hypothesis {
  id: string;
  templateId: string;
  subjectId: string;
  subjectName: string;
  claim: string;
  status: HypStatus;
  confidence: number;
  evidence: { id: string; weight: number; note: string }[];
  created: number;
  updated: number;
  history: { t: number; status: HypStatus; confidence: number }[];
}

export interface Note {
  id: string;
  t: number;
  text: string;
  links: string[];
  author: string;
}

export interface Photo {
  id: string;
  t: number;
  dataUrl: string;
  caption: string;
  targetId?: string;
}

export interface Discovery {
  id: string;
  objectId: string;
  name: string;
  kind: string;
  t: number;
  by: string;
  note: string;
}

export interface Sample {
  id: string;
  t: number;
  bodyId: string;
  bodyName: string;
  site: [number, number];
  composition: Record<string, number>;
  analyzed: boolean;
  kind: 'rock' | 'regolith' | 'ice' | 'atmosphere';
}

export interface ScienceDB {
  measurements: Measurement[];
  derived: Derived[];
  hypotheses: Hypothesis[];
  notes: Note[];
  photos: Photo[];
  discoveries: Discovery[];
  samples: Sample[];
  /** Instrument calibration state (0 = perfect, larger = drift). */
  calibration: Record<string, { drift: number; lastCal: number }>;
  credits: number;
}

export function newScienceDB(): ScienceDB {
  return { measurements: [], derived: [], hypotheses: [], notes: [], photos: [], discoveries: [], samples: [], calibration: {}, credits: 120 };
}
