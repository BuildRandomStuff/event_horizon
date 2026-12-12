/**
 * Free-play sound: a few continuous layers (mining beam, jetpack, engines,
 * wind) and short synthesised cues. It borrows the game's AudioContext once
 * the player has clicked something, and stays silent until then.
 */
import type { Explorer, ExEvent } from './sim';

interface AudioHost { ctx?: AudioContext; volume: number }

export class ExploreSfx {
  private ctx?: AudioContext;
  private out?: GainNode;
  private noise?: AudioBuffer;
  private layers: Record<string, { gain: GainNode; filter?: BiquadFilterNode; osc?: OscillatorNode }> = {};
  private lastTick = 0;

  constructor(private host: AudioHost) {}

  private init(): boolean {
    if (this.ctx) return true;
    const ctx = this.host.ctx;
    if (!ctx) return false;
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0.8;
    this.out.connect(ctx.destination);
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noiseLayer = (name: string, type: BiquadFilterType, f: number, q: number) => {
      const src = ctx.createBufferSource(); src.buffer = this.noise!; src.loop = true;
      const filter = ctx.createBiquadFilter(); filter.type = type; filter.frequency.value = f; filter.Q.value = q;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(filter); filter.connect(gain); gain.connect(this.out!); src.start();
      this.layers[name] = { gain, filter };
    };
    noiseLayer('wind', 'bandpass', 420, 0.7);
    noiseLayer('engine', 'lowpass', 260, 1.2);
    noiseLayer('jet', 'bandpass', 1100, 1.4);
    // Mining beam: a buzzing saw through a resonant filter.
    const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 96;
    const filter = ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 900; filter.Q.value = 3;
    const gain = ctx.createGain(); gain.gain.value = 0;
    osc.connect(filter); filter.connect(gain); gain.connect(this.out); osc.start();
    this.layers.beam = { gain, filter, osc };
    return true;
  }

  update(x: Explorer, active: boolean) {
    if (!this.init()) return;
    const ctx = this.ctx!, now = ctx.currentTime, s = x.s;
    this.out!.gain.setTargetAtTime(active ? 0.8 * this.host.volume : 0, now, 0.2);
    const set = (k: string, v: number, tc = 0.15) => this.layers[k]?.gain.gain.setTargetAtTime(v, now, tc);
    const surface = s.mode === 'surface' && x.world;
    const p = surface ? x.world!.pressure : 0;
    set('wind', surface ? Math.min(0.35, 0.05 * Math.sqrt(p) + (x.storm.active ? 0.18 : 0)) * (s.onFoot ? 1 : 0.4) : 0, 1);
    this.layers.wind.filter!.frequency.setTargetAtTime(300 + 300 * Math.sin(now * 0.3) + (x.storm.active ? 400 : 0), now, 1);
    let eng = 0;
    if (s.mode === 'surface' && !s.onFoot && !s.ship.landed) eng = 0.08 + Math.min(0.18, s.ship.speed / 2500);
    else if (s.mode === 'space') eng = 0.05 + Math.min(0.15, s.space.speed / 6000) + (x.cruise ? 0.08 : 0);
    set('engine', eng, 0.3);
    this.layers.engine.filter!.frequency.setTargetAtTime(160 + (s.mode === 'space' ? Math.min(900, s.space.speed / 30) : s.ship.speed * 1.4), now, 0.3);
    set('jet', x.jetting ? 0.12 : 0, 0.08);
    set('beam', x.mining ? 0.07 : 0, 0.05);
    this.layers.beam.osc!.frequency.setTargetAtTime(90 + s.tool.heat * 0.8, now, 0.1);
  }

  private tone(f0: number, f1: number, dur: number, peak = 0.12, type: OscillatorType = 'sine', delay = 0) {
    const ctx = this.ctx!, t = ctx.currentTime + delay;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + Math.min(0.02, dur / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.out!);
    o.start(t); o.stop(t + dur + 0.05);
  }

  private burst(freq: number, dur: number, peak = 0.2) {
    const ctx = this.ctx!, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noise!;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(this.out!);
    src.start(t); src.stop(t + dur + 0.05);
  }

  event(e: ExEvent) {
    if (!this.init()) return;
    switch (e.type) {
      case 'scan': this.tone(240, 1500, 0.7, 0.08, 'sine'); this.tone(480, 3000, 0.7, 0.03, 'triangle'); break;
      case 'gain': {
        const now = performance.now();
        if (now - this.lastTick > 90) { this.lastTick = now; this.tone(1400, 1800, 0.05, 0.04, 'triangle'); }
        break;
      }
      case 'discover': [660, 880, 1320].forEach((f, i) => this.tone(f, f, 0.5, 0.07, 'sine', i * 0.09)); break;
      case 'hurt': this.burst(300, 0.25, 0.25); break;
      case 'died': this.tone(220, 40, 1.6, 0.2, 'sawtooth'); break;
      case 'warp': this.tone(80, 1600, 4.8, 0.08, 'sawtooth'); this.tone(120, 2400, 4.8, 0.05, 'sine'); break;
      case 'arrive': this.burst(2000, 1.2, 0.2); break;
      case 'dock': case 'land': this.burst(180, 0.4, 0.35); this.tone(140, 90, 0.3, 0.1, 'square'); break;
      case 'undock': case 'takeoff': this.burst(500, 0.8, 0.15); break;
      case 'enter': this.burst(900, 2.0, 0.22); break;
      case 'leave': this.tone(200, 60, 1.2, 0.08); break;
      case 'board': case 'exit': this.tone(500, 380, 0.12, 0.06, 'square'); break;
      case 'sfx':
        switch (e.name) {
          case 'pop': this.burst(1200, 0.18, 0.25); this.tone(300, 120, 0.15, 0.08); break;
          case 'coin': this.tone(1320, 1320, 0.15, 0.06, 'triangle'); this.tone(1760, 1760, 0.3, 0.06, 'triangle', 0.07); break;
          case 'recharge': [440, 554, 659].forEach((f, i) => this.tone(f, f * 1.02, 0.18, 0.05, 'sine', i * 0.06)); break;
          case 'craft': this.burst(600, 0.12, 0.2); this.tone(220, 440, 0.25, 0.05, 'square', 0.05); break;
          case 'use': this.tone(880, 1320, 0.2, 0.06); break;
          case 'cruise': this.tone(100, 900, 1.4, 0.08, 'sawtooth'); break;
          case 'drop': this.tone(900, 90, 0.9, 0.08, 'sawtooth'); break;
        }
        break;
      default: break;
    }
  }
}
