/**
 * The campaign: five acts, each a set of chapters whose objectives are
 * checked against the actual state of the world and the scientific database.
 * Nothing advances because a dialogue box was clicked; it advances because
 * the player measured, analysed and argued their way there. Objectives that
 * are already satisfied (because the player was ahead of the story) complete
 * immediately when their chapter opens.
 */
import { DAY, YEAR } from '../core/units';
import type { Derived, Hypothesis, ScienceDB } from '../science/types';

export interface StoryView {
  t: number;
  systemId: string;
  location: 'docked' | 'orbit' | 'landed' | 'space' | 'transit';
  visited: string[];
  archives: string[]; // system ids whose station archives were downloaded
  db: ScienceDB;
  eliasAlive: boolean;
  eliasFaults: number;
  flags: Record<string, any>;
  installations: { kind: string; systemId: string }[];
  distanceToChoirLy: number;
  samples: number;
  landings: number;
  programsCompleted: number;
  mergerIn: number; // s until the merger reaches the ship (negative after)
}

export interface Objective {
  id: string;
  text: string;
  hint?: string;
  optional?: boolean;
  check: (v: StoryView) => boolean;
  progress?: (v: StoryView) => string;
}

export interface Chapter {
  id: string;
  act: number;
  title: string;
  location?: string; // system id the chapter centres on
  intro: { from: string; subject: string; body: string };
  objectives: Objective[];
  /** Story event fired when the chapter completes. */
  onComplete?: string;
  reward?: number;
}

export const ACTS = ['', 'I · Drift', 'II · Correlation', 'III · The Veil', 'IV · Inspiral', 'V · Ringdown'];

const der = (db: ScienceDB, a: string, pred: (d: Derived) => boolean = () => true) => db.derived.filter((d) => d.analysis === a && pred(d));
const flag = (d: Derived, f: string) => d.flags?.includes(f) ?? false;
const hyp = (db: ScienceDB, id: string): Hypothesis | undefined => db.hypotheses.find((h) => h.templateId === id);
const hypAtLeast = (db: ScienceDB, id: string, level: 'proposed' | 'supported' | 'confirmed' | 'refuted') => {
  const h = hyp(db, id);
  if (!h) return false;
  if (level === 'refuted') return h.status === 'refuted';
  if (level === 'proposed') return true;
  if (level === 'supported') return h.status === 'supported' || h.status === 'confirmed';
  return h.status === 'confirmed';
};
const anyHypRefuted = (db: ScienceDB, id: string) => db.hypotheses.some((h) => h.templateId === id && h.status === 'refuted');
const atObservers = (db: ScienceDB, a: string, f: string) => new Set(der(db, a, (d) => flag(d, f)).map((d) => d.data?.observerName)).size;

export const CHAPTERS: Chapter[] = [
  // ======================================================== ACT I — DRIFT
  {
    id: 'commission', act: 1, title: 'Commissioning', location: 'anchor:halcyon',
    intro: { from: 'Survey Director Mireille Abara, Halcyon Station', subject: 'Welcome aboard the Asterion', body: 'Dr. {player},\n\nThe Asterion is yours: survey hull, ten instruments, a metric drive, and ELIAS, who I am told is the best science officer the Authority has never used. Before we hand you anything serious, commission the ship. Calibrate the spectrometer, characterise Tamsin, and show us you can turn photons into numbers with honest error bars.\n\n— M. Abara' },
    objectives: [
      { id: 'bridge', text: 'Take the command chair on the bridge (or open the navigation console).', check: (v) => !!v.flags.satBridge },
      { id: 'cal', text: 'Calibrate the spectrometer.', hint: 'Science console → Instruments → Calibrate.', check: (v) => (v.db.calibration['spectrometer']?.lastCal ?? 0) > 0 },
      { id: 'spec', text: 'Take a spectrum of Tamsin.', hint: 'Target the star and observe with the spectrometer.', check: (v) => v.db.measurements.some((m) => m.quantity === 'effective temperature' && m.targetId.startsWith('anchor:halcyon')) },
      { id: 'phot', text: 'Measure Tamsin’s brightness with the photometer.', check: (v) => v.db.measurements.some((m) => m.quantity === 'apparent magnitude' && m.targetId.startsWith('anchor:halcyon')) },
      { id: 'radius', text: 'Derive Tamsin’s radius from luminosity and temperature.', hint: 'Analysis → Stellar radius.', check: (v) => der(v.db, 'stellar-radius').length > 0 },
      { id: 'survey', text: 'Image one of Tamsin’s planets.', optional: true, check: (v) => v.db.measurements.some((m) => m.instrument === 'imaging') },
    ],
    reward: 200,
  },
  {
    id: 'nonsense', act: 1, title: 'Nonsense from Halcyon', location: 'anchor:halcyon',
    intro: { from: 'Survey Director Mireille Abara', subject: 'A small favour', body: 'Halcyon’s navigation timing programme has been flagging glitches in PSR K0731 for about a year. Our timing people say neutron stars glitch and to stop bothering them. I would like a second opinion from someone who is not bored of the question.\n\nThe archive is yours while you are docked.' },
    objectives: [
      { id: 'dock', text: 'Dock at Halcyon Station.', check: (v) => v.archives.includes('anchor:halcyon') || (v.systemId === 'anchor:halcyon' && v.location === 'docked') },
      { id: 'archive', text: 'Download the Halcyon timing archive.', hint: 'Station services → Archive.', check: (v) => v.archives.includes('anchor:halcyon') },
      { id: 'timing', text: 'Run a timing analysis on PSR K0731.', hint: 'Analysis → Pulsar timing events, choose K0731 as seen from Halcyon.', check: (v) => der(v.db, 'timing', (d) => d.data?.psrId === 'anchor:psr-k0731' && flag(d, 'events')).length > 0 },
      { id: 'hyp', text: 'Propose an explanation for the events.', hint: 'Hypotheses → propose. Any honest guess is fine; the data will judge it.', check: (v) => v.db.hypotheses.some((h) => ['intrinsic', 'clock', 'plasma', 'gw'].includes(h.templateId)) },
    ],
    reward: 250,
  },
  {
    id: 'second-opinion', act: 1, title: 'A Second Opinion', location: 'anchor:ilmari',
    intro: { from: 'Dr. Aino Varga, Varga Deep Field Observatory', subject: 'Re: K0731', body: 'Mireille says you are looking at K0731. So are we. We also see K1104 doing the same thing — and my students insist the events line up in time, which they cannot possibly do, because those pulsars are a hundred light-years apart.\n\nCome to Ilmari. Bring your scepticism. You will need it for my students.\n\n— Aino' },
    objectives: [
      { id: 'travel', text: 'Travel to Ilmari (23 ly).', hint: 'Navigation → plot a route; the metric drive needs to charge between jumps.', check: (v) => v.visited.includes('anchor:ilmari') },
      { id: 'archive', text: 'Download the Varga Observatory archive.', check: (v) => v.archives.includes('anchor:ilmari') },
      { id: 'timing2', text: 'Run timing analyses on both pulsars seen from Ilmari.', check: (v) => new Set(der(v.db, 'timing', (d) => /Varga/.test(d.data?.observerName ?? '')).map((d) => d.data?.psrId)).size >= 2 },
      { id: 'coinc', text: 'Test whether the events coincide across pulsars.', hint: 'Analysis → Cross-pulsar coincidence.', check: (v) => der(v.db, 'coincidence', (d) => flag(d, 'simultaneous')).length > 0 },
      { id: 'refute', text: 'Refute the intrinsic-glitch hypothesis for a pulsar.', hint: 'Propose “Intrinsic glitches” for K0731 or K1104; the coincidence analysis is evidence against it.', check: (v) => anyHypRefuted(v.db, 'intrinsic') },
    ],
    onComplete: 'act1-end',
    reward: 400,
  },
  // ======================================================== ACT II — CORRELATION
  {
    id: 'shape', act: 2, title: 'The Shape of Coincidence', location: 'anchor:pells-rest',
    intro: { from: 'Chidi Okonkwo, Okonkwo Radio Array', subject: 'We watch four', body: 'Aino forwarded your coincidence result. We time four pulsars from Pell’s Rest, one of them a magnetar that glitches whenever it pleases, and we observe at two radio frequencies. If your events are plasma, the low band will show it. If they are something stranger, the signs will.\n\nThe array has a bad maser, by the way. Do not let it fool you.\n\n— Chidi' },
    objectives: [
      { id: 'travel', text: 'Travel to Pell’s Rest.', check: (v) => v.visited.includes('anchor:pells-rest') },
      { id: 'archive', text: 'Download the Okonkwo Array archive.', check: (v) => v.archives.includes('anchor:pells-rest') },
      { id: 'quad', text: 'Find coincident events with opposite signs in different pulsars.', hint: 'Time all four pulsars, then run the coincidence analysis on them together.', check: (v) => der(v.db, 'coincidence', (d) => flag(d, 'quadrupolar')).length > 0 },
      { id: 'chroma', text: 'Test whether the events depend on radio frequency.', hint: 'Analysis → Chromaticity test, needs 400 MHz and 1.4 GHz data of one pulsar.', check: (v) => der(v.db, 'chromatic', (d) => flag(d, 'achromatic')).length > 0 },
      { id: 'plasma', text: 'Refute the plasma hypothesis.', check: (v) => anyHypRefuted(v.db, 'plasma') },
      { id: 'magnetar', text: 'Show that SGR K1’s glitches are its own.', optional: true, check: (v) => v.db.hypotheses.some((h) => h.templateId === 'intrinsic' && h.subjectId === 'anchor:sgr-k1' && (h.status === 'supported' || h.status === 'confirmed')) },
    ],
    reward: 500,
  },
  {
    id: 'meridian', act: 2, title: 'Meridian', location: 'anchor:ostrava',
    intro: { from: 'Dr. Tomasz Weller, Meridian Pulsar Timing Facility', subject: 'Clocks', body: 'I have read your preprint. Every one of your “events” can be explained by a reference clock stepping. I know this because one of mine did, eighteen months ago, and I have the logs to prove it.\n\nCome and look at the best clocks in human space before you tell me spacetime is misbehaving.\n\n— T. Weller' },
    objectives: [
      { id: 'travel', text: 'Travel to Ostrava Reach.', check: (v) => v.visited.includes('anchor:ostrava') },
      { id: 'archive', text: 'Download the Meridian archive.', check: (v) => v.archives.includes('anchor:ostrava') },
      { id: 'clockjump', text: 'Separate Meridian’s real clock fault from the recurring events.', hint: 'Analysis → Clock comparison applies the station’s maser log as clock corrections. A clock fault moves every pulsar the same way at once.', check: (v) => der(v.db, 'clockcheck', (d) => flag(d, 'clock-jump')).length > 0 || der(v.db, 'coincidence', (d) => flag(d, 'clock-jump')).length > 0 },
      { id: 'refute', text: 'Refute the clock-error hypothesis for an observatory.', check: (v) => anyHypRefuted(v.db, 'clock') },
      { id: 'gw', text: 'Establish that the events are gravitational-wave bursts.', hint: 'Propose “Gravitational-wave bursts”. It needs simultaneity, the quadrupole pattern and achromaticity.', check: (v) => hypAtLeast(v.db, 'gw', 'supported') },
    ],
    reward: 600,
  },
  {
    id: 'rising', act: 2, title: 'A Rising Tone',
    intro: { from: 'Dr. Aino Varga', subject: 'The intervals', body: 'My students have stopped arguing, which frightens me more than the arguing did. They made a plot of the times between your events, observatory by observatory. The intervals are getting shorter. Everywhere. Faster in some places than others.\n\nYou know what that means. I would like you to say it first.\n\n— Aino' },
    objectives: [
      { id: 'chirp', text: 'Fit the burst chirp from three different observatories.', hint: 'Analysis → Burst chirp fit, on a coincidence analysis with many common events.', progress: (v) => `${atObservers(v.db, 'chirp', 'chirping')}/3`, check: (v) => atObservers(v.db, 'chirp', 'chirping') >= 3 },
      { id: 'elias', text: 'Look into ELIAS’ lattice faults.', hint: 'Observe target “ELIAS diagnostics”, then run the event periodogram on the fault log.', check: (v) => der(v.db, 'periodogram', (d) => d.data?.source === 'elias-sync').length > 0 },
      { id: 'detector', text: 'Test whether ELIAS’ faults are caused by the bursts.', optional: true, check: (v) => hypAtLeast(v.db, 'elias-detector', 'supported') },
    ],
    onComplete: 'act2-end',
    reward: 600,
  },
  // ======================================================== ACT III — THE VEIL
  {
    id: 'triangulation', act: 3, title: 'Triangulation',
    intro: { from: 'Dr. Inês Saldanha, Saldanha Observatory', subject: 'Our archive', body: 'Everyone is talking about Corwin X-1 as your source. It is bright and frightening and it is not where your clocks say. If time-to-merger differs between observatories, the differences are distances. You need lever arm: more places, further apart. Our archive goes back to 2402. Brightwater and Thorne have been logging pulsars for years without anyone reading them.\n\n— Inês' },
    objectives: [
      { id: 'chirps', text: 'Collect chirp fits from at least four observatories.', progress: (v) => `${atObservers(v.db, 'chirp', 'chirping')}/4`, check: (v) => atObservers(v.db, 'chirp', 'chirping') >= 4 },
      { id: 'localize', text: 'Localise the source by time-difference of arrival.', hint: 'Analysis → TDOA localisation, select ≥ 4 chirp fits.', check: (v) => der(v.db, 'localize', (d) => flag(d, 'localized')).length > 0 },
      { id: 'corwin', text: 'Rule out Corwin X-1 as the source.', check: (v) => hypAtLeast(v.db, 'source-corwin', 'refuted') },
      { id: 'veil', text: 'Establish that the source lies inside the Veil.', check: (v) => hypAtLeast(v.db, 'source-veil', 'supported') },
      { id: 'xrb', text: 'Weigh Corwin X-1’s black hole directly.', optional: true, check: (v) => v.db.measurements.some((m) => m.quantity === 'donor RV semi-amplitude') },
    ],
    reward: 800,
  },
  {
    id: 'dark', act: 3, title: 'The Dark Cloud', location: 'anchor:ashfall',
    intro: { from: 'Thorne Waystation (automated)', subject: 'TIMING PROGRAMME STATUS', body: 'THORNE WAYSTATION — AUTOMATED TIMING PROGRAMME v1.0 (AUTHOR: ELIAS)\nUPTIME: 39 Y 2 D\nPULSARS MONITORED: 2\nANOMALIES FLAGGED: 31 (UNREVIEWED)\n\nTHIS MESSAGE IS SENT TO ANY SURVEY VESSEL IN RANGE.' },
    objectives: [
      { id: 'travel', text: 'Travel to Ashfall, the last outpost before the Veil.', check: (v) => v.visited.includes('anchor:ashfall') },
      { id: 'archive', text: 'Download the Thorne Waystation archive.', check: (v) => v.archives.includes('anchor:ashfall') },
      { id: 'rv', text: 'Measure radial velocities of stars around the Veil.', hint: 'Spectrometer on stars within 40 ly of the localised position, plus a few further away as controls.', progress: (v) => `${new Set(v.db.measurements.filter((m) => m.quantity === 'radial velocity').map((m) => m.targetId)).size}`, check: (v) => der(v.db, 'kinematic').length > 0 },
      { id: 'smbh', text: 'Weigh what the stars are orbiting.', check: (v) => hypAtLeast(v.db, 'smbh', 'supported') },
    ],
    reward: 900,
  },
  {
    id: 'kestrel', act: 3, title: 'The Runaway', location: 'anchor:kestrel',
    intro: { from: 'Dr. Aino Varga', subject: 'Kestrel', body: 'A footnote in a 2390 catalogue: a hypervelocity star, “Kestrel”, moving at nearly nine thousand kilometres per second. No one ever asked where it came from. If you have a supermassive black hole in the Veil, I think you should ask.\n\n— Aino' },
    objectives: [
      { id: 'rv', text: 'Measure Kestrel’s radial velocity.', check: (v) => v.db.measurements.some((m) => m.targetId === 'anchor:kestrel' && m.quantity === 'radial velocity') },
      { id: 'trace', text: 'Trace Kestrel’s path back in time.', check: (v) => der(v.db, 'traceback', (d) => flag(d, 'ejected')).length > 0 },
      { id: 'third', text: 'Explain how it was ejected.', hint: 'Propose “Third-body encounter”.', check: (v) => hypAtLeast(v.db, 'third-body', 'supported') },
    ],
    onComplete: 'act3-end',
    reward: 700,
  },
  // ======================================================== ACT IV — INSPIRAL
  {
    id: 'two-voices', act: 4, title: 'Two Voices', location: 'anchor:veil-core',
    intro: { from: 'ELIAS', subject: '(personal log, shared)', body: 'I have stopped thinking of it as a signal. It is a conversation between two very old things, and it is nearly over. I would like us to be there when it ends.' },
    objectives: [
      { id: 'enter', text: 'Enter the Veil and reach the Choir.', hint: 'Plot a route through the cloud. Stars inside are heavily reddened.', check: (v) => v.visited.includes('anchor:veil-core') },
      { id: 'flares', text: 'Record the periapsis X-ray flares.', hint: 'X-ray telescope on the Choir.', check: (v) => v.db.measurements.some((m) => m.tags?.includes('xray-flares')) },
      { id: 'binary', text: 'Establish that the source is an inspiralling binary.', check: (v) => hypAtLeast(v.db, 'binary', 'supported') },
      { id: 'radio', text: 'Image the compact radio core.', optional: true, check: (v) => v.db.measurements.some((m) => m.quantity === 'compact radio core flux') },
    ],
    reward: 1000,
  },
  {
    id: 'instrument', act: 4, title: 'I Was the Instrument', location: 'anchor:veil-core',
    intro: { from: 'ELIAS', subject: 'Preparations', body: 'Every observatory in the Reach will see this merger, eventually. Halcyon in two hundred and eighty years. We are the only ones who will see it now. I want the strain record. My lattice is the most sensitive strain meter aboard; it is also the only one. We should prepare.' },
    objectives: [
      { id: 'detector', text: 'Confirm that ELIAS’ lattice responds to the bursts.', check: (v) => hypAtLeast(v.db, 'elias-detector', 'supported') },
      { id: 'station', text: 'Build a monitoring installation in the Choir system.', hint: 'Installations → deploy a timing array or strain monitor.', optional: true, check: (v) => v.installations.some((i) => i.systemId === 'anchor:veil-core') },
      // Complete only once the merger scene is over (ELIAS has made his choice), so the next chapter can quote his final message.
      { id: 'wait', text: 'Hold station outside the jump threshold for the merger.', progress: (v) => v.mergerIn > 0 ? `${(v.mergerIn / DAY).toFixed(1)} days` : 'now', check: (v) => !!v.flags.mergerSeen && !v.eliasAlive },
    ],
    onComplete: 'merger',
    reward: 0,
  },
  // ======================================================== ACT V — RINGDOWN
  {
    id: 'ringdown', act: 5, title: 'Ringdown',
    intro: { from: 'ELIAS (archived message)', subject: 'For you', body: '{finalMessage}' },
    objectives: [
      { id: 'archive', text: 'Open ELIAS’ archive.', check: (v) => !!v.flags.readEliasArchive },
      { id: 'ringdown', text: 'Fit the ringdown of the merger.', hint: 'Analysis → Ringdown spectroscopy on the strain record.', check: (v) => der(v.db, 'ringdown').length > 0 },
      { id: 'home', text: 'Return to Halcyon and file the report.', check: (v) => !!v.flags.reportFiled },
    ],
    onComplete: 'ending',
    reward: 2000,
  },
];

export const CHAPTER_BY_ID = new Map(CHAPTERS.map((c) => [c.id, c]));

export interface StoryState {
  chapter: string;
  done: Record<string, string[]>; // chapter -> objective ids done
  completed: string[];
  flags: Record<string, any>;
  ended: boolean;
  events: string[]; // story events already fired
  contracts: Contract[];
}

export function newStory(): StoryState {
  return { chapter: CHAPTERS[0].id, done: {}, completed: [], flags: {}, ended: false, events: [], contracts: [] };
}

export interface StoryUpdate {
  objectivesDone: { chapter: Chapter; objective: Objective }[];
  chapterCompleted?: Chapter;
  chapterStarted?: Chapter;
  event?: string;
}

/** Re-check objectives; complete the chapter when all required ones are done. */
export function updateStory(st: StoryState, v: StoryView): StoryUpdate {
  const out: StoryUpdate = { objectivesDone: [] };
  const ch = CHAPTER_BY_ID.get(st.chapter);
  if (!ch || st.ended) return out;
  const done = (st.done[ch.id] ??= []);
  for (const o of ch.objectives) {
    if (done.includes(o.id)) continue;
    let ok = false;
    try { ok = o.check(v); } catch { ok = false; }
    if (ok) { done.push(o.id); out.objectivesDone.push({ chapter: ch, objective: o }); }
  }
  if (ch.objectives.filter((o) => !o.optional).every((o) => done.includes(o.id))) {
    st.completed.push(ch.id);
    out.chapterCompleted = ch;
    if (ch.onComplete) { out.event = ch.onComplete; st.events.push(ch.onComplete); }
    const idx = CHAPTERS.indexOf(ch);
    const next = CHAPTERS[idx + 1];
    if (next) { st.chapter = next.id; out.chapterStarted = next; }
    else st.ended = true;
  }
  return out;
}

export function currentChapter(st: StoryState): Chapter | undefined {
  return CHAPTER_BY_ID.get(st.chapter);
}

export function nextObjective(st: StoryState): Objective | undefined {
  const ch = currentChapter(st);
  if (!ch) return undefined;
  const done = st.done[ch.id] ?? [];
  return ch.objectives.find((o) => !o.optional && !done.includes(o.id));
}

// ---------------------------------------------------------------- side contracts
export interface Contract {
  id: string;
  templateId: string;
  subjectId: string;
  subjectName: string;
  systemId: string;
  reward: number;
  issued: number;
  status: 'open' | 'done';
  text: string;
}

export const CONTRACT_KINDS: Record<string, { reward: number; text: (n: string) => string }> = {
  'molten-core': { reward: 180, text: (n) => `Determine whether ${n} has a molten metallic core.` },
  active: { reward: 160, text: (n) => `Assess whether ${n} is geologically active.` },
  'liquid-water': { reward: 260, text: (n) => `Test for surface liquid water on ${n}.` },
  disequilibrium: { reward: 320, text: (n) => `Investigate the atmosphere of ${n} for chemical disequilibrium.` },
  'tidally-locked': { reward: 120, text: (n) => `Determine whether ${n} is tidally locked.` },
  'white-dwarf': { reward: 200, text: (n) => `Confirm the nature of the compact star ${n}.` },
};

export function contractDone(c: Contract, db: ScienceDB): boolean {
  return db.hypotheses.some((h) => h.templateId === c.templateId && h.subjectId === c.subjectId && (h.status === 'confirmed' || h.status === 'refuted'));
}

/** Pacing guard for the merger clock. See docs/DESIGN.md (“Scientific liberties”). */
export function mergerPacing(mergerYear: number, tYears: number, reachedChoir: boolean, firstArrival: boolean): number {
  if (firstArrival) return Math.min(Math.max(mergerYear, tYears + 30 / 365.25), tYears + 120 / 365.25);
  if (!reachedChoir && tYears > mergerYear - 40 / 365.25) return mergerYear + 0.5;
  return mergerYear;
}

export const YEAR_S = YEAR;
