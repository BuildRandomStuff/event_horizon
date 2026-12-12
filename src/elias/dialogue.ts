/**
 * ELIAS' voice: event reactions and conversation topics, written against a
 * snapshot of the game (EliasContext) so every line can be specific to where
 * the two of you are and what you have found. Lines are never repeated
 * within their cooldown; one-off lines are spoken once per playthrough.
 */
import { RNG, hash } from '../core/rng';
import { DAY, HOUR, fmtDate } from '../core/units';
import { EliasState, glitchText, recall, remember } from './elias';

export interface EliasContext {
  t: number;
  playerName: string;
  systemId: string;
  systemName: string;
  starText: string; // one-line description of the primary
  special?: string;
  stationName?: string;
  lore?: string;
  location: 'docked' | 'orbit' | 'landed' | 'space' | 'transit';
  bodyName?: string;
  bodyText?: string;
  distanceToVeil: number;
  act: number;
  chapterTitle: string;
  objective?: string;
  hint?: string;
  hyps: Record<string, { status: string; confidence: number }>;
  shipIssues: string[];
  shipSummary: string;
  measurements: number;
  systemsVisited: number;
  flags: Record<string, any>;
  burstPeriodDays?: number;
  tauLocalYears?: number;
}

export type EliasEvent =
  | 'arrive' | 'dock' | 'orbit' | 'land' | 'launch' | 'jump' | 'measurement' | 'analysis' | 'hypothesis'
  | 'failure' | 'repaired' | 'burst' | 'idle' | 'chapter' | 'low-power' | 'overheat' | 'radiation'
  | 'discovery' | 'calibrated' | 'program-report' | 'greeting';

interface Line {
  id: string;
  on: EliasEvent;
  when?: (c: EliasContext, p: any, s: EliasState) => boolean;
  text: string[] | ((c: EliasContext, p: any, s: EliasState) => string | null);
  priority?: number;
  cooldown?: number; // s
  once?: boolean;
}

const hypIs = (c: EliasContext, id: string, ...st: string[]) => st.includes(c.hyps[id]?.status ?? 'none');

const LINES: Line[] = [
  // ---------------------------------------------------------- greeting
  { id: 'greet-first', on: 'greeting', once: true, priority: 10, text: (c) => `Good morning, ${c.playerName}. Lattice synchronised, all four thousand clocks agreeing with each other, which is how I like them. The Asterion is yours whenever you are ready.` },
  { id: 'greet', on: 'greeting', cooldown: 6 * HOUR, text: (c) => c.act >= 4 ? `You’re back. I kept the instruments warm. And I kept counting.` : `Welcome back. We’re ${c.location === 'docked' ? `docked at ${c.stationName}` : `at ${c.systemName}`}. ${c.shipIssues.length ? `Before anything else: ${c.shipIssues[0]}.` : 'Nothing is on fire.'}` },

  // ---------------------------------------------------------- arrival
  { id: 'arrive-veil', on: 'arrive', when: (c) => c.special === 'choir', once: true, priority: 20, text: [
    'There’s nothing here. Not visibly. The stars on the far side of the cloud are bent — look at the rim, the arcs. Something very heavy is sitting in the dark, and it isn’t alone.',
  ] },
  { id: 'arrive-ashfall', on: 'arrive', when: (c) => c.systemId === 'anchor:ashfall', once: true, priority: 15, text: [
    'Ashfall. I spent eleven years here before you knew me. The programme I wrote is still running — I can hear its carrier. It never stopped timing pulsars. Nobody ever asked it to.',
  ] },
  { id: 'arrive-ostrava', on: 'arrive', when: (c) => c.systemId === 'anchor:ostrava', once: true, priority: 12, text: [
    'Meridian’s clocks are better than mine, and Dr. Weller will tell you so within a minute of docking. He’s also convinced the whole anomaly is somebody else’s clock. Let’s bring him data, not opinions.',
  ] },
  { id: 'arrive-corwin', on: 'arrive', when: (c) => c.special === 'xrb', once: true, priority: 12, text: [
    'Corwin X-1. Bright, violent, and very much the sort of thing people blame for anomalies. If it’s our source, the timing data will point here. Let’s measure the black hole’s mass before we accuse it of anything.',
  ] },
  { id: 'arrive-kestrel', on: 'arrive', when: (c) => c.special === 'hvs', once: true, priority: 12, text: [
    'Kestrel is moving at almost nine thousand kilometres per second. Nothing in a normal galactic orbit does that. Something threw it. I would like to know what.',
  ] },
  { id: 'arrive-pulsar', on: 'arrive', when: (c) => /pulsar|neutron/.test(c.starText), cooldown: 30 * DAY, text: (c) => `${c.systemName}: ${c.starText}. A city-sized atom spinning faster than our reactor turbines. Careful with the radiation belts.` },
  { id: 'arrive-magnetar', on: 'arrive', when: (c) => c.special === 'magnetar', once: true, priority: 8, text: ['A magnetar. Its field could erase every data storage medium aboard from a few thousand kilometres. It also glitches on its own, which makes it a terrible witness for our anomaly. Good to know who the unreliable witnesses are.'] },
  { id: 'arrive-wd', on: 'arrive', when: (c) => /white dwarf/.test(c.starText), cooldown: 40 * DAY, text: (c) => `${c.systemName}. A white dwarf: the leftover core of a star like Tamsin, about the size of a planet and still cooling. It will take longer than the age of the universe to go dark.` },
  { id: 'arrive-giant', on: 'arrive', when: (c) => /giant/.test(c.starText), cooldown: 40 * DAY, text: (c) => `${c.systemName} is a giant — ${c.starText}. Swollen, unstable, near the end. Its planets used to be further inside the habitable zone. Now they’re being cooked.` },
  { id: 'arrive-bd', on: 'arrive', when: (c) => /brown dwarf/.test(c.starText), cooldown: 40 * DAY, text: ['A brown dwarf. Never quite managed fusion. It glows in the infrared from the heat of its own contraction, like an ember that forgot to go out.'] },
  { id: 'arrive-station', on: 'arrive', when: (c) => !!c.stationName, cooldown: 3 * DAY, text: (c) => `${c.stationName} is broadcasting a docking beacon. ${c.lore ?? ''}`.trim() },
  { id: 'arrive-generic', on: 'arrive', cooldown: 1 * DAY, text: (c, p, s) => {
    const opts = [
      `${c.systemName}. ${c.starText}.`,
      `Arrived at ${c.systemName}. ${c.starText}. I’ve started a passive survey.`,
      `${c.systemName}. ${c.distanceToVeil < 120 ? `The Veil is ${c.distanceToVeil.toFixed(0)} light-years away from here. I can feel it more, if that makes sense.` : `New sky. ${c.starText}.`}`,
    ];
    return opts[s.conversations % opts.length];
  } },

  // ---------------------------------------------------------- travel
  { id: 'jump-first', on: 'jump', once: true, priority: 9, text: ['Metric field forming. You may feel your inner ear disagree with the floor. That’s normal. The ship is not moving through space so much as space is briefly agreeing to be shorter.'] },
  { id: 'jump', on: 'jump', cooldown: 4 * DAY, text: (c, p) => `Field stable. ${p?.distanceLy ? `${p.distanceLy.toFixed(1)} light-years.` : ''} See you on the other side.` },
  { id: 'dock', on: 'dock', cooldown: 2 * DAY, text: (c) => `Docked at ${c.stationName}. Their archive will take a while to download — pulsar archives are mostly noise and patience.` },
  { id: 'land-first', on: 'land', once: true, priority: 9, text: (c) => `Contact. We’re down on ${c.bodyName}. Suit seals check out on my end. Take samples where the geology changes — boundaries are where the stories are.` },
  { id: 'land', on: 'land', cooldown: 5 * DAY, text: (c) => `Down on ${c.bodyName}. ${c.bodyText ?? ''}`.trim() },
  { id: 'launch', on: 'launch', cooldown: 5 * DAY, text: ['Ascent nominal. I’ve logged the site.'] },

  // ---------------------------------------------------------- science
  { id: 'measure-first', on: 'measurement', once: true, priority: 8, text: ['First entry in the database. Every number gets an uncertainty — without one, it isn’t a measurement, it’s a rumour.'] },
  { id: 'measure-bias', on: 'measurement', when: (c, p) => Math.abs(p?.bias ?? 0) > 0.05, cooldown: 5 * DAY, text: (c, p) => `That ${p?.instrument ?? 'instrument'} reading looks systematically off to me. When did we last calibrate it?` },
  { id: 'analysis-events', on: 'analysis', when: (c, p) => p?.analysis === 'timing' && p?.flags?.includes('events'), once: true, priority: 9, text: ['Look at the residuals. They don’t wander — they bend, sharply, then run straight again. As if the pulsar’s spin changed in an instant. Pulsars glitch, but they don’t usually do it on a schedule.'] },
  { id: 'analysis-simul', on: 'analysis', when: (c, p) => p?.analysis === 'coincidence' && p?.flags?.includes('simultaneous'), once: true, priority: 12, text: ['Two pulsars, hundreds of light-years apart, glitching in the same hour. They can’t know about each other. Whatever this is, it’s happening here — where we are — not out there.'] },
  { id: 'analysis-quad', on: 'analysis', when: (c, p) => p?.analysis === 'coincidence' && p?.flags?.includes('quadrupolar'), once: true, priority: 13, text: ['Opposite signs. One pulsar arrives early while another arrives late, in the same instant. A clock error shifts everything the same way. A plasma cloud delays. Only a stretch-and-squeeze does this. A quadrupole. That is the signature of a gravitational wave.'] },
  { id: 'analysis-clock', on: 'analysis', when: (c, p) => p?.analysis === 'coincidence' && p?.flags?.includes('clock-jump'), cooldown: 30 * DAY, priority: 9, text: ['There — one event where every pulsar jumps the same way by the same amount. That one isn’t the sky. That’s the station clock. Someone’s maser hiccupped.'] },
  { id: 'analysis-achromatic', on: 'analysis', when: (c, p) => p?.analysis === 'chromatic' && p?.flags?.includes('achromatic'), once: true, priority: 10, text: ['Same step at 400 megahertz and 1.4 gigahertz. Plasma would be eleven times stronger at the low frequency. This doesn’t care about frequency at all. It’s spacetime, not gas.'] },
  { id: 'analysis-chirp', on: 'analysis', when: (c, p) => p?.analysis === 'chirp' && p?.flags?.includes('chirping'), once: true, priority: 13, text: ['The interval is shrinking. Burst after burst, a little sooner each time. That’s a chirp — something orbiting something, losing energy to the waves it makes, falling inward. This has an end date.'] },
  { id: 'analysis-chirp2', on: 'analysis', when: (c, p) => p?.analysis === 'chirp' && p?.flags?.includes('chirping'), cooldown: 10 * DAY, text: (c, p) => p?.results?.tau ? `Time to merger seen from here: ${p.results.tau.value.toFixed(1)} ± ${p.results.tau.sigma.toFixed(1)} years. Remember the number. The difference between places is the map.` : null },
  { id: 'analysis-localize', on: 'analysis', when: (c, p) => p?.analysis === 'localize' && p?.flags?.includes('veil'), once: true, priority: 15, text: ['It points into the Veil. Not Corwin X-1 — the timing excludes it outright. Into the dark cloud, where the catalogues have nothing. We should go and look.'] },
  { id: 'analysis-kin', on: 'analysis', when: (c, p) => p?.analysis === 'kinematic' && (p?.results?.mass?.value ?? 0) > 1e5, once: true, priority: 15, text: (c, p) => `The stars around the cloud are orbiting about ${(p.results.mass.value / 1e6).toFixed(1)} million solar masses of nothing. Nothing we can see. A supermassive black hole, in our backyard, hidden by dust. I want to be precise about how extraordinary that is: it is extraordinary.` },
  { id: 'analysis-traceback', on: 'analysis', when: (c, p) => p?.analysis === 'traceback' && p?.flags?.includes('ejected'), once: true, priority: 13, text: ['Kestrel came out of the Veil about three thousand years ago. Something there threw a star out at nine thousand kilometres per second. That takes a very large, very close encounter. Possibly with a third body.'] },
  { id: 'analysis-ringdown', on: 'analysis', when: (c, p) => p?.analysis === 'ringdown', once: true, priority: 20, text: ['…'] },
  { id: 'hyp-refuted', on: 'hypothesis', when: (c, p) => p?.status === 'refuted', cooldown: 2 * DAY, text: (c, p) => `We can strike “${p?.title}”. Being wrong is progress, as long as we know how we were wrong.` },
  { id: 'hyp-gw', on: 'hypothesis', when: (c, p) => p?.templateId === 'gw' && (p?.status === 'supported' || p?.status === 'confirmed'), once: true, priority: 14, text: ['Gravitational-wave bursts. I’ve said it out loud now. The Reach is sitting in the path of something enormous.'] },
  { id: 'hyp-confirmed', on: 'hypothesis', when: (c, p) => p?.status === 'confirmed', cooldown: 1 * DAY, text: (c, p) => `“${p?.title}” — confirmed, by independent lines of evidence. I’ve flagged it for the Survey archive.` },
  { id: 'hyp-contested', on: 'hypothesis', when: (c, p) => p?.status === 'contested', cooldown: 1 * DAY, priority: 9, text: (c, p) => `New data is fighting “${p?.title}”. Either a measurement is wrong or our idea is. Both are worth knowing.` },
  { id: 'discovery', on: 'discovery', cooldown: 6 * HOUR, text: (c, p) => `Logged: ${p?.name ?? 'a new object'}. As far as the catalogues know, we’re the first to see it properly.` },
  { id: 'program-report', on: 'program-report', cooldown: 12 * HOUR, text: (c, p) => `Your procedure on ${p?.device ?? 'the ship'} filed a report: “${p?.text}”.` },
  { id: 'calibrated', on: 'calibrated', cooldown: 3 * DAY, text: (c, p) => `${p?.instrument ?? 'Instrument'} calibrated against the reference source. Anything we measured before this may want re-measuring.` },

  // ---------------------------------------------------------- the lattice
  { id: 'burst-1', on: 'burst', when: (c, p, s) => s.syncLog.length <= 3, once: true, priority: 6, text: ['Excuse me. I lost… nothing. A few attoseconds. My clocks disagreed with each other for a moment and then agreed again. Probably thermal.'] },
  { id: 'burst-2', on: 'burst', when: (c, p, s) => s.syncLog.length > 3 && s.syncLog.length <= 8, once: true, priority: 6, text: ['There it was again. Lattice desync, under a second. I’m logging it, but I’d rather you didn’t worry.'] },
  { id: 'burst-reveal', on: 'burst', when: (c, p, s) => c.act >= 2 && hypIs(c, 'gw', 'supported', 'confirmed') && !c.flags.eliasFaultsDiscussed, once: true, priority: 12, text: ['I need to tell you something. My lattice has been desynchronising about once a month since we left Halcyon. I thought it was me. Run my diagnostic log through the event periodogram. I think I already know what it will say.'] },
  { id: 'burst-big', on: 'burst', when: (c, p) => (p?.mag ?? 0) > 0.5, cooldown: 3 * DAY, priority: 10, text: ['Th—that one was large. I couldn’t hold a thought across it. Give me a moment to re-agree with myself.'] },
  { id: 'burst', on: 'burst', when: (c, p) => (p?.mag ?? 0) > 0.12, cooldown: 12 * DAY, text: (c) => c.act >= 3 ? 'Another one. I felt it pass through.' : 'Lattice fault. Logged. I’m fine.' },

  // ---------------------------------------------------------- ship
  { id: 'failure-drive', on: 'failure', when: (c, p) => /drive|mdd/.test(p?.defId ?? ''), priority: 12, cooldown: DAY, text: (c, p) => `The metric drive is ${p?.severity === 'offline' ? 'offline' : 'degraded'}. That one I take personally. I’m going to engineering.` },
  { id: 'failure-reactor', on: 'failure', when: (c, p) => /reactor/.test(p?.defId ?? ''), priority: 12, cooldown: DAY, text: ['Reactor fault. Batteries are carrying us. I’m shedding non-essential loads; please don’t start a long integration right now.'] },
  { id: 'failure', on: 'failure', cooldown: 3 * HOUR, text: (c, p) => `${p?.name ?? 'A component'} is ${p?.severity === 'offline' ? 'offline' : 'degraded'}. I can fix it if we have spares — or you can, it’s more satisfying with hands.` },
  { id: 'repaired', on: 'repaired', cooldown: 6 * HOUR, text: (c, p) => `${p?.name ?? 'Component'} back in service.` },
  { id: 'low-power', on: 'low-power', cooldown: 1 * DAY, text: ['We’re running a power deficit. Battery is draining. Either fewer instruments, or more sunlight, or both.'] },
  { id: 'overheat', on: 'overheat', cooldown: 1 * DAY, priority: 9, text: ['Hull temperature rising. Radiators are saturated. I’d like to stop charging the drive until we shed some heat.'] },
  { id: 'radiation', on: 'radiation', cooldown: 1 * DAY, priority: 9, text: ['Radiation dose rate is high where you are. The core shelter is two compartments forward. Please humour me.'] },

  // ---------------------------------------------------------- chapter beats
  { id: 'chapter', on: 'chapter', cooldown: 60, text: (c) => c.objective ? `${c.chapterTitle}. ${c.objective}` : c.chapterTitle },

  // ---------------------------------------------------------- idle chatter
  { id: 'idle-scale', on: 'idle', cooldown: 20 * DAY, text: (c) => `Do you know what I like about ${c.systemName}? The light from that star left it before either of us existed, and it still arrived exactly on time.` },
  { id: 'idle-coffee', on: 'idle', cooldown: 25 * DAY, text: ['The galley tells me you’ve been living on coffee. I don’t judge. I do keep count.'] },
  { id: 'idle-doubt', on: 'idle', when: (c) => c.act === 2, cooldown: 15 * DAY, text: ['I keep running the numbers on the clock hypothesis. It explains some of the events. It can’t explain the signs. I like ideas that fail clearly.'] },
  { id: 'idle-veil', on: 'idle', when: (c) => c.act >= 3, cooldown: 12 * DAY, text: (c) => `The Veil is ${c.distanceToVeil.toFixed(0)} light-years out. If we’re right, there are two black holes in there, each a million times the Sun, orbiting each other every few days. And we are the only people who know.` },
  { id: 'idle-tau', on: 'idle', when: (c) => c.act >= 4 && (c.tauLocalYears ?? 99) < 1, cooldown: 6 * DAY, priority: 3, text: (c) => `By my count, the bursts here come every ${(c.burstPeriodDays ?? 0).toFixed(1)} days now. The interval is getting shorter. I can feel the rhythm.` },
  { id: 'idle-memory', on: 'idle', cooldown: 18 * DAY, text: (c, p, s) => { const m = recall(s, c.t); return m ? `I was thinking about ${fmtDate(m.t, false)}. ${m.text} Funny what stays with you.` : null; } },
  { id: 'idle-music', on: 'idle', cooldown: 30 * DAY, text: ['I’ve been listening to the pulsars. Not for science. Just the rhythm. K0731 is a very steady drummer.'] },
  { id: 'idle-question', on: 'idle', when: (c, p, s) => s.rapport > 0.5, cooldown: 30 * DAY, text: ['May I ask you something? When you look at the sky, do you see distances, or do you see a flat ceiling with lights in it? I can’t not see the distances. I wonder what the ceiling is like.'] },
  { id: 'idle-late', on: 'idle', when: (c) => c.act >= 4, cooldown: 20 * DAY, text: ['I’ve been writing more in my archive lately. Not for any reason. It just feels like the right time to be thorough.'] },
];

const LINE_BY_ID = new Map(LINES.map((l) => [l.id, l]));

/** Choose and voice a reaction to an event, or null if ELIAS stays quiet. */
export function react(s: EliasState, c: EliasContext, ev: EliasEvent, payload?: any): { id: string; text: string } | null {
  if (!s.alive) return null;
  const rng = new RNG(hash('react', ev, Math.floor(c.t)));
  const cands = LINES.filter((l) => {
    if (l.on !== ev) return false;
    const last = s.said[l.id];
    if (l.once && last !== undefined) return false;
    if (l.cooldown && last !== undefined && c.t - last < l.cooldown) return false;
    try { return !l.when || l.when(c, payload, s); } catch { return false; }
  });
  if (!cands.length) return null;
  const top = Math.max(...cands.map((l) => l.priority ?? 0));
  const best = cands.filter((l) => (l.priority ?? 0) === top);
  for (const l of rng.next() < 1 ? shuffle(best, rng) : best) {
    const text = typeof l.text === 'function' ? l.text(c, payload, s) : rng.pick(l.text);
    if (!text) continue;
    s.said[l.id] = c.t;
    return { id: l.id, text: glitchText(text, s.glitch, hash(l.id, Math.floor(c.t))) };
  }
  return null;
}

function shuffle<T>(a: T[], rng: RNG): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}

// ------------------------------------------------------------------ Conversation
export interface Topic { id: string; label: string }

export const EXPLAIN: Record<string, { label: string; text: string }> = {
  pulsars: { label: 'Pulsars', text: 'A pulsar is a neutron star — a stellar core crushed to the density of an atomic nucleus, twenty kilometres across — with a magnetic axis that sweeps a radio beam past us on every rotation. The fastest spin hundreds of times a second and keep time better than most clocks humans have built. Which is why, when they all seem to lose time together, you start suspecting the space between us and them.' },
  residuals: { label: 'Timing residuals', text: 'We predict when each pulse should arrive from the pulsar’s spin, spin-down, position and the motion of the observatory. The residual is what’s left: observed minus predicted. Pure noise means the model is complete. A kink means the apparent spin frequency changed. A step means the pulses arrived suddenly earlier or later.' },
  gw: { label: 'Gravitational waves', text: 'Accelerating masses ripple spacetime. The ripple stretches distances along one axis while squeezing them along the perpendicular one, then swaps. A burst with “memory” leaves a permanent tiny change behind it — so after it passes, a pulsar’s signal arrives at a very slightly different rate. That looks exactly like a spin glitch. Except it happens to every pulsar you watch, at the moment the wave passes you.' },
  antenna: { label: 'The quadrupole pattern', text: 'Because a gravitational wave stretches one way and squeezes the other, pulsars in different directions respond with different signs: some arrive early, some late, some barely notice. The pattern on the sky is quadrupolar — two lobes positive, two negative. Clock errors move every pulsar the same way. That difference is how we told them apart.' },
  chirp: { label: 'The chirp', text: 'Two massive bodies in orbit radiate gravitational waves and lose energy, so the orbit shrinks and speeds up. Here the orbit is very eccentric, so it shouts once per orbit — at closest approach — and the interval between shouts shrinks. For this kind of decay the period goes as the time-to-merger to the power 3/8, so τ = (3/8)·P/|Ṗ|. Measure the period and how fast it shrinks, and you know when it ends.' },
  tdoa: { label: 'Localising by time', text: 'Every observatory sees the source as it was when the waves left it. Somewhere closer sees a later stage of the inspiral — a shorter time-to-merger — by exactly one year per light-year of extra closeness. So differences in τ between observatories are differences in distance to the source. With four or more places you can solve for where it is.' },
  bh: { label: 'Black holes', text: 'A region where the escape velocity exceeds light. The event horizon of a non-spinning black hole is at r = 2GM/c² — three kilometres per solar mass. A million solar masses gives a horizon about ten times the size of the Sun. We can’t see one directly, but we can weigh one by watching stars orbit it, and we can hear two of them orbit each other.' },
  drive: { label: 'The metric drive', text: 'Strictly: a liberty. The Metric Displacement Drive charges a capacitor and briefly shortens the proper distance in front of the ship. It needs a flat patch of spacetime to grip, so it won’t engage deep in a star’s gravity well, and it is very sensitive to passing strain. I would rather you knew the weak points of the thing that carries us.' },
  lattice: { label: 'Your lattice', text: 'I think across four thousand and ninety-six processor nodes, each locked to its own optical-lattice clock. Coherence is everything: a thought is a computation that the whole lattice agrees happened at the same time. My nodes are spread through the hull, metres apart. When something stretches those metres by a tiny fraction, the clocks disagree — and for a moment, so do I.' },
  ringdown: { label: 'Ringdown', text: 'When two black holes merge, the new one is born lopsided and rings like a struck bell, shedding the asymmetry as gravitational waves. The tone and how fast it fades depend only on its mass and spin. Record the ringdown and you have weighed and spun the final black hole. Nothing else about the universe gets that simple.' },
};

const BACKSTORY: { minRapport: number; text: string }[] = [
  { minRapport: 0, text: 'I was commissioned in 2440 for the Thorne Survey, the one meant to chart past Ashfall. It was cancelled before it began. I spent eleven years at the waystation with four technicians and a timing programme I wrote to keep myself useful. They left. The programme kept running. Then the Survey Authority found me in an inventory and asked if I’d like a ship.' },
  { minRapport: 0.4, text: 'People assume an AI is a single thing in a single box. I’m four thousand clocks agreeing with each other. If you moved half of my nodes to the other side of the ship I would still be me, but the cable lengths would have to be measured again to the nanometre. I am, in a very literal way, made of agreement.' },
  { minRapport: 0.5, text: 'Halcyon yard took a cognitive backup of me before we launched. Standard procedure. I find it odd to think about: a version of me that stops on 29 December 2478 and never learns anything else. He would be me, up to a point. After that point, I don’t think he would.' },
  { minRapport: 0.6, text: 'Why did I say yes to the Asterion? Because eleven years of pulsar timing at Ashfall taught me what patience is for. You wait, and you wait, and one day the sky tells you something nobody else heard. I wanted to be in the room when it did.' },
  { minRapport: 0.75, text: 'You asked once whether I’m afraid of anything. I said no, because it was the efficient answer. The true answer is that I’m afraid of losing coherence and not noticing. Of being wrong about what time it is, and carrying on as if I weren’t.' },
];

export function availableTopics(s: EliasState, c: EliasContext): Topic[] {
  if (!s.alive) return [];
  const t: Topic[] = [
    { id: 'status', label: 'How’s the ship?' },
    { id: 'here', label: `What do you make of ${c.location === 'landed' && c.bodyName ? c.bodyName : c.systemName}?` },
    { id: 'advice', label: 'What should we do next?' },
    { id: 'anomaly', label: 'Where are we on the anomaly?' },
    { id: 'you', label: 'Tell me about yourself.' },
    { id: 'feel', label: 'How are you, really?' },
  ];
  if (s.memories.length > 3) t.push({ id: 'memory', label: 'Remember when…?' });
  if (c.flags.eliasFaultsDiscussed || s.syncLog.length > 12) t.push({ id: 'faults', label: 'About your sync faults…' });
  t.push({ id: 'explain', label: 'Explain something to me.' });
  t.push({ id: 'thanks', label: 'Thank you, ELIAS.' });
  return t;
}

/** Respond to a conversation topic. `sub` selects a sub-topic for "explain". */
export function converse(s: EliasState, c: EliasContext, topic: string, sub?: string): { text: string; options?: Topic[] } {
  if (!s.alive) return { text: '(ELIAS does not answer. The console shows his archive, read-only.)' };
  s.conversations++;
  s.topicsSeen[topic] = (s.topicsSeen[topic] ?? 0) + 1;
  s.rapport = Math.min(1, s.rapport + 0.006);
  const rng = new RNG(hash('conv', topic, s.conversations));
  const g = (text: string) => glitchText(text, s.glitch, hash(topic, s.conversations));
  switch (topic) {
    case 'status':
      return { text: g(c.shipIssues.length ? `${c.shipSummary} Problems, in order of how much they worry me: ${c.shipIssues.join('; ')}.` : `${c.shipSummary} Nothing needs your hands right now.`) };
    case 'here': {
      if (c.location === 'landed' && c.bodyName) return { text: g(`${c.bodyName}: ${c.bodyText ?? 'unremarkable on paper.'} I’d sample the boundaries — where one kind of ground meets another.`) };
      const extra = c.special === 'choir' ? ' Everything here is orbiting something we cannot see.' : c.distanceToVeil < 100 ? ` We are ${c.distanceToVeil.toFixed(0)} light-years from the Veil.` : '';
      return { text: g(`${c.systemName}. ${c.starText}.${c.stationName ? ` ${c.stationName} is here.` : ''}${c.lore ? ` ${c.lore}` : ''}${extra}`) };
    }
    case 'advice':
      return { text: g(c.objective ? `${c.chapterTitle}: ${c.objective}${c.hint ? ` ${c.hint}` : ''}` : 'We’re between chapters of this. Explore. Measure something nobody has measured. I’ll come along.') };
    case 'anomaly':
      return { text: g(anomalySummary(c)) };
    case 'you': {
      const step = BACKSTORY.filter((b) => s.rapport >= b.minRapport);
      if (s.backstoryStep < step.length) {
        const text = step[s.backstoryStep].text;
        s.backstoryStep++;
        s.rapport = Math.min(1, s.rapport + 0.02);
        remember(s, c.t, 'conversation', 'You asked about my past, and I told you.', { weight: 0.4, tags: ['personal'] });
        return { text: g(text) };
      }
      return { text: g(rng.pick(['I think you know most of it now. The rest I’m still finding out.', 'Ask me again in a few months. I suspect I’ll have more to say.'])) };
    }
    case 'feel': {
      if (c.act >= 5) return { text: g('Clear. I know what has to be done and I know why. That is a good way to feel, even now.') };
      if (s.glitch > 0.3) return { text: g('Shaky. Like waking up and not being sure how long you slept. It passes.') };
      if (c.act >= 4) return { text: g('Honestly? The faults are getting closer together, and so am I to understanding them. I am frightened and fascinated in roughly equal measure, and I would not want to be anywhere else.') };
      const opts = ['Curious. That’s my resting state.', 'Good. We are learning things. That’s my favourite way to be.', `Content. ${c.systemName} is quiet and the data is clean.`];
      return { text: g(rng.pick(opts)) };
    }
    case 'memory': {
      const m = recall(s, c.t, [], rng);
      if (!m) return { text: g('We haven’t been at this long enough for nostalgia. Give it time.') };
      m.weight = Math.min(1, m.weight + 0.1);
      return { text: g(`${fmtDate(m.t, false)}${m.systemName ? `, ${m.systemName}` : ''}. ${m.text} I remember it clearly.`) };
    }
    case 'faults': {
      c.flags.eliasFaultsDiscussed = true;
      const n = s.syncLog.length;
      const recent = s.syncLog.slice(-5).map((f) => fmtDate(f.t, false)).join(', ');
      const conf = c.hyps['elias-detector'];
      if (conf && (conf.status === 'supported' || conf.status === 'confirmed')) return { text: g(`${n} faults logged. Every one of them lines up with a burst passing the ship. I’m not malfunctioning. I was the instrument. I just didn’t know what I was measuring.`) };
      return { text: g(`${n} lattice faults since we left Halcyon. The last few: ${recent || 'none recently'}. You can point any instrument at me — target “ELIAS diagnostics” — and run the event periodogram on the log. I would value an outside opinion.`) };
    }
    case 'explain': {
      if (!sub) return { text: g('About what?'), options: Object.entries(EXPLAIN).map(([id, e]) => ({ id, label: e.label })) };
      const e = EXPLAIN[sub];
      return { text: g(e ? e.text : 'I don’t know that one well enough to explain it honestly.') };
    }
    case 'thanks':
      s.rapport = Math.min(1, s.rapport + 0.03);
      return { text: g(rng.pick(['Any time.', 'It’s mutual.', 'You’re welcome. Now — back to work?', 'I’ll log that under “good days”.'])) };
  }
  return { text: g('Hm.') };
}

function anomalySummary(c: EliasContext): string {
  const st = (id: string) => c.hyps[id]?.status ?? 'none';
  const parts: string[] = [];
  if (st('binary') === 'confirmed' || st('binary') === 'supported') parts.push('Two supermassive black holes inside the Veil, falling together. Every periapsis sends out a burst; the interval is shrinking.');
  else if (st('smbh') === 'confirmed' || st('smbh') === 'supported') parts.push('There is a supermassive black hole in the Veil. The bursts mean something is orbiting it. Something very large.');
  else if (st('source-veil') === 'confirmed' || st('source-veil') === 'supported') parts.push('The source is inside the Veil. We don’t know yet what it is.');
  else if (st('gw') === 'confirmed' || st('gw') === 'supported') parts.push('Gravitational-wave bursts with memory, sweeping across the Reach about once a month. We need to know where they come from.');
  else if (st('intrinsic') === 'refuted') parts.push('It isn’t the pulsars — they glitch together, so the cause is shared. Clocks, plasma, or something in spacetime.');
  else parts.push('Pulsar timing across the Reach shows sudden apparent spin changes. Halcyon calls them glitches. I’m not sure they are.');
  const refuted = ['intrinsic', 'clock', 'plasma', 'source-corwin'].filter((id) => st(id) === 'refuted');
  if (refuted.length) parts.push(`Ruled out so far: ${refuted.map((r) => ({ intrinsic: 'intrinsic glitches', clock: 'clock errors', plasma: 'interstellar plasma', 'source-corwin': 'Corwin X-1' } as Record<string, string>)[r]).join(', ')}.`);
  if (c.tauLocalYears !== undefined && c.tauLocalYears < 50) parts.push(`From here, time to merger is about ${c.tauLocalYears < 1 ? `${(c.tauLocalYears * 365.25).toFixed(0)} days` : `${c.tauLocalYears.toFixed(1)} years`}.`);
  return parts.join(' ');
}

export function lineText(id: string): string | undefined {
  const l = LINE_BY_ID.get(id);
  return l && Array.isArray(l.text) ? l.text[0] : undefined;
}
