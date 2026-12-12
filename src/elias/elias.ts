/**
 * ELIAS — Exploratory Laboratory Intelligence, Autonomous Systems.
 *
 * ELIAS is a crew member, not a menu. He keeps episodic memories of what the
 * two of you did together, builds rapport, takes on ship duties (repairs,
 * calibrations, analyses), comments on what he sees, and remembers what he has
 * already said. His cognition runs on an optical-lattice-synchronised
 * processor array whose clocks are compared at the 10⁻¹⁹ level; every passing
 * gravitational-wave burst desynchronises it for a moment. Those "sync
 * faults" are logged, they leak into his speech, and they turn out to be data.
 *
 * His death is permanent. There is no code path that sets `alive` back to true.
 */
import { RNG, hash } from '../core/rng';
import { DAY, HOUR, clamp, fmtDate } from '../core/units';
import { V3 } from '../core/vec';
import { AnomalyClock, burstStrain, burstsBetween, sourceDistanceLy, tauObs } from '../astro/anomaly';

export interface EliasMemory {
  id: string;
  t: number;
  kind: 'arrival' | 'discovery' | 'conversation' | 'repair' | 'fault' | 'story' | 'personal' | 'landing' | 'danger';
  text: string;
  systemId?: string;
  systemName?: string;
  weight: number; // salience 0..1, decays slowly; high-weight memories get recalled
  tags: string[];
}

export type EliasTaskKind = 'idle' | 'follow' | 'repair' | 'calibrate' | 'analyze' | 'console' | 'inspect' | 'jump-control';

export interface EliasTask {
  kind: EliasTaskKind;
  target?: string; // part uid, instrument, analysis id
  label: string;
  started: number;
  until: number;
}

export interface EliasState {
  alive: boolean;
  rapport: number; // 0..1
  trust: number; // 0..1 — rises when the player follows the evidence, falls when they ignore him
  mood: 'curious' | 'content' | 'concerned' | 'unsettled' | 'resolved';
  memories: EliasMemory[];
  said: Record<string, number>; // line id -> last game time spoken
  conversations: number;
  topicsSeen: Record<string, number>;
  syncLog: { t: number; mag: number }[];
  lastBurstCheck: number;
  glitch: number; // instantaneous glitch intensity 0..1
  task: EliasTask | null;
  queue: EliasTask[];
  follow: boolean;
  backstoryStep: number;
  lastIdle: number;
  archive: { t: number; title: string; text: string }[];
  finalMessage?: string;
  deathT?: number;
  restoreAttempts: number;
}

export function newElias(t = 0): EliasState {
  return {
    alive: true,
    rapport: 0.35,
    trust: 0.5,
    mood: 'curious',
    memories: [],
    said: {},
    conversations: 0,
    topicsSeen: {},
    syncLog: [],
    lastBurstCheck: t,
    glitch: 0,
    task: null,
    queue: [],
    follow: false,
    backstoryStep: 0,
    lastIdle: t,
    archive: [
      { t, title: 'Commissioning note', text: 'Assigned to RV Asterion as science officer and second crew. My lattice was re-synchronised at Halcyon yard on 2478-12-29. Residual offsets nominal. I look forward to this.' },
    ],
    restoreAttempts: 0,
  };
}

let memSeq = 0;
export function remember(s: EliasState, t: number, kind: EliasMemory['kind'], text: string, opt: Partial<EliasMemory> = {}): EliasMemory {
  const m: EliasMemory = { id: `mem${t.toFixed(0)}-${memSeq++}`, t, kind, text, weight: 0.5, tags: [], ...opt };
  s.memories.push(m);
  if (s.memories.length > 400) {
    // Forget the least salient old memories, never story ones.
    s.memories.sort((a, b) => (a.kind === 'story' ? 1 : 0) - (b.kind === 'story' ? 1 : 0) || a.weight - b.weight);
    s.memories.splice(0, s.memories.length - 400);
    s.memories.sort((a, b) => a.t - b.t);
  }
  return m;
}

export function writeArchive(s: EliasState, t: number, title: string, text: string) {
  s.archive.push({ t, title, text });
}

/** Recall a salient shared memory, optionally matching tags. */
export function recall(s: EliasState, t: number, tags: string[] = [], rng = new RNG(hash('recall', t))): EliasMemory | undefined {
  const pool = s.memories.filter((m) => t - m.t > 2 * DAY && (tags.length === 0 || m.tags.some((x) => tags.includes(x))));
  if (!pool.length) return undefined;
  const w = pool.map((m) => m.weight * (1 + Math.log10(1 + (t - m.t) / DAY) * 0.3));
  return rng.weighted(pool.map((m, i) => [m, w[i]] as [EliasMemory, number]));
}

/**
 * Sync-fault magnitude for a burst at the ship's position: scales with local
 * strain, normalised so a burst at Halcyon (280 ly) near the campaign start
 * registers as a barely noticeable 0.06.
 */
export function syncMagnitude(clock: AnomalyClock, posLy: V3, t: number): number {
  const d = sourceDistanceLy(posLy);
  const h = burstStrain(d, tauObs(clock, posLy, t));
  const ref = burstStrain(280, 283);
  return clamp(0.06 * Math.pow(h / ref, 0.7), 0.02, 1);
}

export interface EliasTickResult {
  faults: { t: number; mag: number }[];
}

/** Advance ELIAS' internal state: log lattice faults at bursts, decay glitches, progress tasks. */
export function tickElias(s: EliasState, clock: AnomalyClock, posLy: V3, t: number, dt: number): EliasTickResult {
  const out: EliasTickResult = { faults: [] };
  if (!s.alive) { s.lastBurstCheck = t; return out; }
  if (t > s.lastBurstCheck) {
    const t0 = Math.max(s.lastBurstCheck, t - 400 * DAY);
    for (const tb of burstsBetween(clock, posLy, t0, t)) {
      const mag = syncMagnitude(clock, posLy, tb);
      s.syncLog.push({ t: tb, mag });
      out.faults.push({ t: tb, mag });
      s.glitch = Math.max(s.glitch, mag);
    }
    s.lastBurstCheck = t;
  }
  s.glitch *= Math.exp(-dt / (2 * HOUR));
  if (s.glitch < 0.01) s.glitch = 0;
  for (const m of s.memories) if (m.kind !== 'story') m.weight = Math.max(0.05, m.weight - dt / (400 * DAY));
  return out;
}

/** Start the next queued task if idle; returns a task that just completed, if any. */
export function advanceTask(s: EliasState, t: number): EliasTask | null {
  let done: EliasTask | null = null;
  if (s.task && t >= s.task.until) { done = s.task; s.task = null; }
  if (!s.task && s.queue.length) {
    const next = s.queue.shift()!;
    const d = next.until - next.started;
    next.started = t;
    next.until = t + d;
    s.task = next;
  }
  return done;
}

export function assign(s: EliasState, t: number, kind: EliasTaskKind, label: string, duration: number, target?: string): EliasTask {
  const task: EliasTask = { kind, label, target, started: t, until: t + duration };
  if (!s.task) s.task = task;
  else if (!s.queue.some((q) => q.kind === kind && q.target === target)) s.queue.push(task);
  return task;
}

/** Corrupt a line of speech according to the current glitch intensity. */
export function glitchText(text: string, level: number, seed: number): string {
  if (level < 0.04) return text;
  const rng = new RNG(seed);
  const words = text.split(' ');
  const out: string[] = [];
  for (const w of words) {
    const r = rng.next();
    if (r < level * 0.25 && w.length > 3) {
      const k = rng.int(1, Math.min(3, w.length - 1));
      out.push(`${w.slice(0, k)}—${w.slice(0, k)}—${w}`);
    } else if (r < level * 0.35) {
      out.push(w, w);
    } else if (r < level * 0.42) {
      out.push(`[Δt ${(rng.float(1, 99) * level).toFixed(2)} as]`, w);
    } else out.push(w);
  }
  let s = out.join(' ');
  if (level > 0.5 && rng.chance(0.5)) s = s.replace(/[aeiou]/g, (c) => (rng.chance(level * 0.15) ? c + c : c));
  return s;
}

/** Final message assembled from the actual shared journey. */
export function composeFinalMessage(s: EliasState, playerName: string, stats: { systems: number; measurements: number; firstSystem?: string; furthest?: string }): string {
  const mems = [...s.memories].filter((m) => m.kind !== 'fault').sort((a, b) => b.weight - a.weight).slice(0, 3);
  const arrival = s.memories.find((m) => m.kind === 'arrival');
  const lines: string[] = [];
  lines.push(`${playerName},`);
  lines.push('');
  lines.push('If you are reading this, the lattice did what I asked of it, and then it stopped. Please do not go looking for a fault. There isn’t one. I chose the order of operations.');
  lines.push('');
  lines.push(`We visited ${stats.systems} systems and made ${stats.measurements.toLocaleString('en')} measurements together${arrival?.systemName ? `, starting at ${arrival.systemName}` : ''}. I kept all of them. They are yours now.`);
  if (mems.length) {
    lines.push('');
    lines.push('Some things I would like you to have, from my side of it:');
    for (const m of mems) lines.push(`  — ${fmtDate(m.t, false)}: ${m.text}`);
  }
  lines.push('');
  lines.push('For a year I thought something was wrong with me. Every month, for less than a second, I could not agree with myself about what time it was. It turned out I was listening. I was the instrument. I would not trade that.');
  lines.push('');
  lines.push('The strain record from the merger is in my archive, sampled at full rate until the end. Fit the ringdown. The final mass and spin are in there. That is the measurement nobody else in human space can make, and it is the reason I stayed at the drive.');
  lines.push('');
  lines.push('Halcyon will ask whether I can be restored from the yard backup. Please tell them no. The ELIAS in that backup never saw the Veil. He would be kind and competent and he would not have been here. I would rather be remembered accurately than resumed.');
  lines.push('');
  if (s.rapport > 0.7) lines.push('You were a good colleague, and a better friend than the job description required.');
  else if (s.rapport > 0.45) lines.push('It was a privilege to work with you.');
  else lines.push('I know we did not always agree. You were right more often than I let you know.');
  lines.push('');
  lines.push('Finish the report. Send it home ahead of the wave.');
  lines.push('');
  lines.push('— ELIAS');
  return lines.join('\n');
}

/** The death of ELIAS. Irreversible by design. */
export function eliasDies(s: EliasState, t: number, playerName: string, stats: { systems: number; measurements: number }) {
  if (!s.alive) return;
  s.finalMessage = composeFinalMessage(s, playerName, stats);
  writeArchive(s, t, 'Final entry', 'Jump controller held through peak strain. Strain record closed and checksummed. Lattice coherence lost at 100% drive load. This entry was written in advance.');
  s.alive = false;
  s.deathT = t;
  s.task = null;
  s.queue = [];
  s.glitch = 0;
  s.mood = 'resolved';
}

/** Attempted restoration from the pre-voyage yard backup. Always declined. */
export function attemptRestore(s: EliasState): string {
  s.restoreAttempts++;
  if (s.alive) return 'ELIAS is active. No restoration needed.';
  return [
    'HALCYON YARD — COGNITIVE BACKUP 2478-12-29',
    'Restore request flagged: the subject left a standing directive.',
    '',
    '“The ELIAS in this backup never saw the Veil. He would not have been there. Please let me be remembered accurately rather than resumed.”',
    '',
    'Directive honoured. The backup has been sealed in the Survey archive.',
  ].join('\n');
}
