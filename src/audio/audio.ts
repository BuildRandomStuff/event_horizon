/**
 * Procedural audio with WebAudio: no sample files are used.
 *
 * Space is silent, so the exterior view is quiet except for sonified data.
 * Inside the ship there is the hum of pumps and fans. On a surface the wind
 * scales with atmospheric pressure. The drive whines as it charges and the
 * engines rumble through the hull.
 *
 * Music is selective. Nothing loops in the background; short generative
 * cues play on arrivals, chapter starts, discoveries, the merger, ELIAS'
 * death and the ending.
 *
 * ELIAS can optionally speak through the browser's speech synthesiser. His
 * voice stutters when his lattice glitches.
 */
import type { Game } from '../game/game';
import type { Renderer } from '../render/renderer';
import { EV } from '../core/events';

type Cue = 'arrival' | 'chapter' | 'discovery' | 'death' | 'ending' | 'merger';

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

export class Audio {
  ctx?: AudioContext;
  private master?: GainNode;
  private sfx?: GainNode;
  private musicBus?: GainNode;
  private ambience?: GainNode;
  private hum?: GainNode;
  private air?: GainNode;
  private wind?: GainNode;
  private windFilter?: BiquadFilterNode;
  private whine?: OscillatorNode;
  private whineGain?: GainNode;
  private rumble?: GainNode;
  private noiseBuf?: AudioBuffer;
  private musicUntil = 0;
  private cued = new Set<string>();
  volume = 0.7;
  musicOn = true;
  voice = false;
  private voiceObj?: SpeechSynthesisVoice;

  constructor(private game: Game, private r: Renderer) {
    const bus = game.bus;
    bus.on(EV.JUMP_START, () => this.whoosh());
    bus.on(EV.ARRIVED_SYSTEM, (p) => {
      const id = String(p.systemId ?? '');
      if (id.startsWith('anchor:') && !this.cued.has(id)) { this.cued.add(id); this.cue('arrival'); }
    });
    bus.on(EV.CHAPTER_START, () => this.cue('chapter'));
    bus.on(EV.DISCOVERY, () => this.cue('discovery'));
    bus.on(EV.PART_FAILED, (p) => this.alarm(p.severity === 'critical' ? 3 : 2));
    bus.on(EV.BURST, () => this.chirp());
    bus.on(EV.LANDED, () => this.thump());
    bus.on(EV.STORY_EVENT, (e) => {
      if (e.id === 'elias-death') this.cue('death');
      if (e.id === 'credits') this.cue('ending');
    });
    bus.on(EV.ELIAS_SAY, (s) => { if (s.glitch > 0.2 && s.who === 'ELIAS') this.glitch(s.glitch); });
    if (typeof window !== 'undefined') {
      const unlock = () => this.resume();
      window.addEventListener('pointerdown', unlock);
      window.addEventListener('keydown', unlock);
    }
  }

  /** Create or resume the context: browsers only allow this after a user gesture. */
  resume() {
    if (typeof AudioContext === 'undefined') return;
    if (!this.ctx) this.init();
    if (this.ctx?.state === 'suspended') void this.ctx.resume();
  }

  private init() {
    const ctx = (this.ctx = new AudioContext());
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = this.gain(this.volume, comp);
    this.sfx = this.gain(0.8, this.master);
    this.musicBus = this.gain(0.5, this.master);
    this.ambience = this.gain(1, this.master);
    // White noise buffer shared by noise sources.
    const len = ctx.sampleRate * 3;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) { b = 0.97 * b + 0.03 * (Math.random() * 2 - 1); d[i] = b * 6 + (Math.random() * 2 - 1) * 0.15; }
    // Ship hum: mains-like 50/100 Hz with detuned harmonics through a lowpass, slowly breathing.
    this.hum = this.gain(0, this.ambience);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 280; lp.connect(this.hum);
    for (const [f, a] of [[48, 0.5], [96.3, 0.3], [144.5, 0.12], [61, 0.2]] as const) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
      const gg = this.gain(a * 0.08, lp); o.connect(gg); o.start();
    }
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07; const lg = ctx.createGain(); lg.gain.value = 60; lg.connect(lp.frequency); lfo.connect(lg); lfo.start();
    // Air handling: filtered noise.
    this.air = this.gain(0, this.ambience);
    this.noise(this.air, 'bandpass', 900, 0.6);
    // Surface wind.
    this.wind = this.gain(0, this.ambience);
    this.windFilter = this.noise(this.wind, 'lowpass', 500, 1);
    // Drive whine.
    this.whineGain = this.gain(0, this.ambience);
    this.whine = ctx.createOscillator(); this.whine.type = 'triangle'; this.whine.frequency.value = 200;
    this.whine.connect(this.whineGain); this.whine.start();
    // Engine rumble.
    this.rumble = this.gain(0, this.ambience);
    this.noise(this.rumble, 'lowpass', 90, 1.4);
  }

  private gain(v: number, to: AudioNode): GainNode {
    const g = this.ctx!.createGain(); g.gain.value = v; g.connect(to); return g;
  }

  private noise(to: AudioNode, type: BiquadFilterType, freq: number, q: number): BiquadFilterNode {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf!; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    src.connect(f); f.connect(to); src.start(0, Math.random() * 2);
    return f;
  }

  setVolume(v: number) { this.volume = v; if (this.master && this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1); }
  setMusic(on: boolean) { this.musicOn = on; if (!on && this.musicBus && this.ctx) { this.musicBus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.5); } else if (on && this.musicBus && this.ctx) this.musicBus.gain.setTargetAtTime(0.5, this.ctx.currentTime, 0.5); }

  /** Per-frame: drive the ambient layers from what the player is experiencing. */
  update() {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const g = this.game, s = g.s, now = ctx.currentTime;
    const view = this.r.view;
    const inside = view === 'interior';
    const surface = view === 'surface';
    const set = (n: GainNode | undefined, v: number, tc = 0.4) => n?.gain.setTargetAtTime(v, now, tc);
    const power = s.ship.lastPower?.gen > 0 ? 1 : 0.3;
    set(this.hum, inside ? 0.55 * power : surface ? 0.0 : 0.04);
    set(this.air, inside ? 0.05 : 0);
    const body = g.currentBody();
    const p = s.loc.mode === 'landed' && body?.atmosphere ? body.atmosphere.pressure : 0;
    set(this.wind, surface ? Math.min(0.5, 0.08 * Math.sqrt(p) * (0.6 + 0.4 * Math.sin(now * 0.13) * Math.sin(now * 0.31))) : 0, 1.2);
    this.windFilter?.frequency.setTargetAtTime(300 + 500 * Math.min(1, p) + 200 * Math.sin(now * 0.2), now, 1);
    const charging = s.ship.charging;
    const frac = g.stats.drive ? Math.min(1, s.ship.driveCharge / Math.max(1, g.stats.drive.chargeEnergy)) : 0;
    set(this.whineGain, charging || s.loc.mode === 'jump' ? (inside ? 0.05 : 0.015) : 0);
    this.whine?.frequency.setTargetAtTime(180 + 900 * frac + (s.loc.mode === 'jump' ? 400 : 0), now, 0.3);
    let burn = 0;
    if (s.loc.mode === 'transit' && s.loc.transfer) {
      const tr = s.loc.transfer, f = (s.t - tr.depart) / Math.max(1, tr.arrive - tr.depart);
      burn = tr.kind === 'brachistochrone' ? 1 : f < 0.08 || f > 0.92 ? 1 : 0;
    }
    set(this.rumble, burn * (inside ? 0.5 : 0.12), 0.8);
  }

  // ---------------------------------------------------------------- effects
  private env(dest: AudioNode, t0: number, a: number, peak: number, d: number) {
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + a);
    g.gain.exponentialRampToValueAtTime(1e-4, t0 + a + d);
    g.connect(dest);
    return g;
  }

  private tone(freq: number, t0: number, dur: number, peak = 0.2, type: OscillatorType = 'sine', dest = this.sfx!) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = this.env(dest, t0, 0.005, peak, dur);
    o.connect(g); o.start(t0); o.stop(t0 + dur + 0.1);
    return o;
  }

  click() { if (!this.ctx) return; this.tone(1800, this.ctx.currentTime, 0.03, 0.04, 'square'); }

  chime(kind: string) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (kind === 'good') { this.tone(midi(76), t, 0.4, 0.08); this.tone(midi(83), t + 0.09, 0.6, 0.07); }
    else if (kind === 'warn') { this.tone(midi(74), t, 0.25, 0.08, 'triangle'); this.tone(midi(69), t + 0.14, 0.4, 0.08, 'triangle'); }
    else if (kind === 'bad') this.alarm(2);
    else if (kind === 'story') this.bell(midi(64), t, 3, 0.12);
    else this.tone(midi(81), t, 0.25, 0.04);
  }

  private bell(f: number, t0: number, dur: number, peak: number, dest = this.sfx!) {
    for (const [m, a] of [[1, 1], [2.76, 0.4], [5.4, 0.18], [8.93, 0.08]] as const) this.tone(f * m, t0, dur / m ** 0.5, peak * a, 'sine', dest);
  }

  alarm(n: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < n; i++) { this.tone(880, t + i * 0.32, 0.14, 0.09, 'square'); this.tone(660, t + i * 0.32 + 0.15, 0.14, 0.09, 'square'); }
  }

  private whoosh() {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf!;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(80, t); f.frequency.exponentialRampToValueAtTime(3000, t + 1.6); f.frequency.exponentialRampToValueAtTime(60, t + 4);
    const g = this.env(this.sfx!, t, 1.2, 0.5, 3);
    src.connect(f); f.connect(g); src.start(t); src.stop(t + 4.5);
    const o = this.tone(40, t, 4, 0.25, 'sine');
    o.frequency.exponentialRampToValueAtTime(25, t + 4);
  }

  private thump() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.tone(70, t, 0.9, 0.4, 'sine'); o.frequency.exponentialRampToValueAtTime(30, t + 0.8);
  }

  /** A gravitational-wave burst, sonified: a rising sine chirp, f ∝ (t_c − t)^(−3/8). */
  chirp() {
    if (!this.ctx) return;
    const ctx = this.ctx, t0 = ctx.currentTime, T = 2.4;
    const o = ctx.createOscillator(); o.type = 'sine';
    const g = ctx.createGain(); g.gain.value = 0; g.connect(this.sfx!);
    o.connect(g);
    for (let i = 0; i <= 40; i++) {
      const tt = (i / 40) * T * 0.985;
      const f = 60 * Math.pow(1 - tt / T, -3 / 8);
      o.frequency.setValueAtTime(Math.min(f, 900), t0 + tt);
      g.gain.setValueAtTime(0.06 * Math.pow(1 - tt / T, -1 / 4) * (i === 40 ? 0 : 1), t0 + tt);
    }
    o.start(t0); o.stop(t0 + T + 0.1);
  }

  /** ELIAS' lattice faults: short, quiet digital stutter. */
  glitch(amount: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const n = 3 + Math.floor(amount * 8);
    for (let i = 0; i < n; i++) this.tone(200 + Math.random() * 2400, t + i * 0.035 + Math.random() * 0.02, 0.025, 0.03 * amount, 'square');
  }

  // ---------------------------------------------------------------- music
  cue(kind: Cue | string) {
    if (!this.ctx || !this.musicOn) return;
    const ctx = this.ctx, t = ctx.currentTime;
    if (t < this.musicUntil && kind !== 'death' && kind !== 'ending' && kind !== 'merger') return;
    const plans: Record<string, { root: number; chords: number[][]; bpm: number; bells: number[]; len: number }> = {
      arrival: { root: 50, chords: [[0, 7, 14, 16], [-3, 4, 11, 16], [-5, 2, 9, 14], [0, 7, 12, 19]], bpm: 40, bells: [26, 24, 19, 21, 19], len: 4 },
      chapter: { root: 48, chords: [[0, 7, 14, 15], [-4, 3, 10, 14]], bpm: 36, bells: [24, 22, 19], len: 2 },
      discovery: { root: 53, chords: [[0, 4, 11, 14], [2, 9, 12, 16]], bpm: 50, bells: [23, 28, 26], len: 2 },
      merger: { root: 38, chords: [[0, 7, 13], [0, 6, 13], [-1, 6, 12]], bpm: 30, bells: [], len: 3 },
      death: { root: 45, chords: [[0, 7, 15, 19], [-4, 3, 12, 15], [-7, 0, 8, 12], [-5, 2, 10, 14], [0, 7, 15, 22]], bpm: 28, bells: [27, 26, 22, 19, 22, 15], len: 5 },
      ending: { root: 50, chords: [[0, 7, 16, 19], [-5, 2, 11, 14], [-3, 4, 12, 16], [-7, 0, 9, 16], [0, 7, 14, 19, 23]], bpm: 32, bells: [28, 26, 23, 19, 21, 19, 16], len: 5 },
    };
    const p = plans[kind];
    if (!p) return;
    const beat = 60 / p.bpm;
    const chordDur = beat * 4;
    this.musicUntil = t + p.len * chordDur + 6;
    const bus = this.musicBus!;
    p.chords.slice(0, p.len).forEach((ch, i) => {
      const t0 = t + 0.2 + i * chordDur;
      for (const n of ch) this.pad(midi(p.root + n), t0, chordDur * 1.25, 0.05);
    });
    p.bells.forEach((n, i) => this.bell(midi(p.root + n), t + 1 + i * chordDur * (p.len / Math.max(1, p.bells.length)) + beat * (i % 2), 5, 0.05, bus));
  }

  private pad(f: number, t0: number, dur: number, peak: number) {
    const ctx = this.ctx!;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; lp.Q.value = 0.3;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + dur * 0.35);
    g.gain.linearRampToValueAtTime(peak * 0.8, t0 + dur * 0.7);
    g.gain.linearRampToValueAtTime(0, t0 + dur);
    lp.connect(g); g.connect(this.musicBus!);
    for (const det of [-6, 0, 7]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      o.connect(lp); o.start(t0); o.stop(t0 + dur + 0.1);
    }
  }

  // ---------------------------------------------------------------- voice
  /** Read a line of dialogue aloud when voices are on. Each speaker keeps one voice and pitch. */
  say(who: string, text: string, glitch = 0) {
    if (!this.voice || typeof speechSynthesis === 'undefined') return;
    const elias = who.startsWith('ELIAS');
    const vs = speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang));
    if (!this.voiceObj) this.voiceObj = vs.find((v) => /en-GB/i.test(v.lang) && /male|daniel|arthur|george/i.test(v.name)) ?? vs[0];
    let h = 0;
    for (const c of who) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    let say = text.replace(/[“”]/g, '"');
    if (elias && glitch > 0.3) say = say.replace(/\b(\w{3,})\b/, (w) => `${w.slice(0, 2)}— ${w.slice(0, 2)}— ${w}`);
    const u = new SpeechSynthesisUtterance(say);
    const voice = elias ? this.voiceObj : vs.length ? vs[h % vs.length] : undefined;
    if (voice) u.voice = voice;
    u.rate = elias ? 0.98 : 1.02;
    u.pitch = elias ? 0.85 - glitch * 0.2 : 0.9 + (h % 5) * 0.08;
    u.volume = this.volume;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  }
}
