/**
 * Live console screens inside the ship. Each draws real game data: the
 * latest timing residuals, the power and heat budget, drive charge, the
 * hypothesis board, ELIAS's sync-fault log, the current objective.
 */
import type { Game } from '../game/game';
import { expandTiming } from '../science/instruments';
import { fmtDate } from '../core/units';
import { temperature } from '../ship/sim';
import { def } from '../ship/components';

const BG = '#06101a';
const FG = '#9fd6ff';
const DIM = '#3d6a8a';
const WARN = '#ffb347';
const BAD = '#ff6a5a';
const GOOD = '#7dffb0';

function header(g: CanvasRenderingContext2D, w: number, title: string, sub = '') {
  g.fillStyle = BG;
  g.fillRect(0, 0, w, 9999);
  g.fillStyle = '#0e2234';
  g.fillRect(0, 0, w, 34);
  g.fillStyle = FG;
  g.font = 'bold 18px ui-monospace, monospace';
  g.fillText(title, 12, 23);
  if (sub) {
    g.fillStyle = DIM;
    g.font = '14px ui-monospace, monospace';
    g.textAlign = 'right';
    g.fillText(sub, w - 12, 23);
    g.textAlign = 'left';
  }
}

function lines(g: CanvasRenderingContext2D, rows: [string, string?][], x: number, y: number, lh = 22) {
  g.font = '15px ui-monospace, monospace';
  for (const [t, c] of rows) {
    g.fillStyle = c ?? FG;
    g.fillText(t, x, y);
    y += lh;
  }
}

function bar(g: CanvasRenderingContext2D, x: number, y: number, w: number, f: number, c: string) {
  g.fillStyle = '#12273a';
  g.fillRect(x, y, w, 10);
  g.fillStyle = c;
  g.fillRect(x, y, w * Math.max(0, Math.min(1, f)), 10);
}

function wrap(g: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, lh = 19, maxLines = 12): number {
  const words = text.split(/\s+/);
  let line = '';
  let n = 0;
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (g.measureText(test).width > maxW && line) {
      g.fillText(line, x, y);
      y += lh;
      line = w;
      if (++n >= maxLines) return y;
    } else line = test;
  }
  if (line) { g.fillText(line, x, y); y += lh; }
  return y;
}

export function makePainter(game: Game) {
  return (kind: string, g: CanvasRenderingContext2D, w: number, h: number, time: number) => {
    const s = game.s;
    const ship = s.ship;
    switch (kind) {
      case 'power':
      case 'drive': {
        const st = game.stats;
        const p = ship.lastPower, ht = ship.lastHeat;
        header(g, w, kind === 'drive' ? 'METRIC DISPLACEMENT DRIVE' : 'POWER & THERMAL', fmtDate(s.t));
        if (kind === 'drive') {
          const need = st.drive ? st.drive.chargeEnergy : 1;
          const f = ship.driveCharge / need;
          lines(g, [[`Charge   ${(f * 100).toFixed(1)} %`, f >= 1 ? GOOD : FG], [`Charging ${ship.charging ? 'YES' : 'no'}`], [`Primary  ${(game.primaryDistance() / 1.496e11).toFixed(2)} AU`], [game.canJumpFromHere().ok ? 'Clear of the gravity well' : 'Inside jump threshold', game.canJumpFromHere().ok ? GOOD : WARN]], 16, 64);
          bar(g, 16, 160, w - 32, f, f >= 1 ? GOOD : FG);
          // Field lines
          g.strokeStyle = DIM;
          for (let i = 0; i < 6; i++) {
            g.beginPath();
            for (let x = 0; x < w - 32; x += 4) g.lineTo(16 + x, 220 + 20 * Math.sin(x * 0.03 + time * (1 + f * 5) + i) * (0.3 + f) + i * 12);
            g.stroke();
          }
        } else {
          lines(g, [
            [`Generation ${(p.gen / 1e6).toFixed(2)} MW  solar ${(p.solar / 1e3).toFixed(0)} kW`],
            [`Load       ${(p.load / 1e6).toFixed(2)} MW`, p.net < 0 ? WARN : FG],
            [`Battery    ${(ship.battery / Math.max(st.batteryCapacity, 1) * 100).toFixed(0)} %`],
            [`Heat in    ${(ht.produced / 1e6).toFixed(2)} MW`],
            [`Rejected   ${(ht.rejected / 1e6).toFixed(2)} MW`],
            [`Coolant    ${temperature(ship, st).toFixed(0)} K`, temperature(ship, st) > 420 ? BAD : FG],
            [`Dose rate  ${(ship.doseRate * 1e6).toFixed(2)} µSv/h`],
          ], 16, 62);
          bar(g, 16, h - 40, w - 32, ship.battery / Math.max(st.batteryCapacity, 1), GOOD);
        }
        break;
      }
      case 'nav': {
        header(g, w, 'NAVIGATION', game.system.name);
        const cx = w / 2, cy = h / 2 + 16;
        const sys = game.system;
        const maxA = Math.max(...sys.bodies.map((b) => b.orbit.a), 1);
        g.strokeStyle = DIM;
        for (const b of sys.bodies) {
          const r = (Math.sqrt(b.orbit.a / maxA)) * (h / 2 - 30);
          g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
        }
        g.fillStyle = WARN;
        g.beginPath(); g.arc(cx, cy, 5, 0, Math.PI * 2); g.fill();
        const sp = game.shipPos();
        const sr = Math.sqrt(Math.hypot(sp[0], sp[2]) / maxA) * (h / 2 - 30);
        const sa = Math.atan2(sp[2], sp[0]);
        g.fillStyle = GOOD;
        g.fillRect(cx + Math.cos(sa) * Math.min(sr, h / 2 - 20) - 3, cy + Math.sin(sa) * Math.min(sr, h / 2 - 20) - 3, 6, 6);
        g.font = '14px ui-monospace, monospace';
        g.fillStyle = FG;
        g.fillText(`${s.loc.mode.toUpperCase()} ${game.currentBody()?.name ?? ''}`, 12, h - 12);
        break;
      }
      case 'comms':
      case 'messages': {
        header(g, w, kind === 'comms' ? 'COMMUNICATIONS' : 'PERSONAL', `${s.messages.filter((m) => !m.read).length} unread`);
        const ms = s.messages.slice(-7).reverse();
        lines(g, ms.map((m) => [`${m.read ? ' ' : '•'} ${m.from.slice(0, 16).padEnd(16)} ${m.subject.slice(0, 32)}`, m.read ? DIM : FG] as [string, string]), 12, 60);
        break;
      }
      case 'mission': {
        const ch = game.chapter();
        header(g, w, 'MISSION LOG', ch ? `ACT ${ch.act}` : '');
        g.fillStyle = FG;
        g.font = 'bold 17px system-ui, sans-serif';
        g.fillText(ch?.title ?? 'Open universe', 14, 62);
        g.font = '15px system-ui, sans-serif';
        const v = game.storyView();
        let y = 88;
        for (const o of ch?.objectives ?? []) {
          const done = (s.story.done[ch!.id] ?? []).includes(o.id) || o.check(v);
          g.fillStyle = done ? DIM : FG;
          y = wrap(g, `${done ? '✓' : '○'} ${o.text}`, 14, y, w - 28, 19, 3) + 4;
          if (y > h - 10) break;
        }
        break;
      }
      case 'sky': {
        header(g, w, 'TELESCOPE', s.pendingObs ? 'INTEGRATING' : 'IDLE');
        g.fillStyle = '#000';
        g.fillRect(12, 44, w - 24, h - 56);
        for (let i = 0; i < 160; i++) {
          const x = 12 + ((i * 97.13) % (w - 24)), y = 44 + ((i * 53.71) % (h - 56));
          const b = 0.3 + ((i * 13) % 7) / 10;
          g.fillStyle = `rgba(255,255,255,${b})`;
          g.fillRect(x, y, 1.5, 1.5);
        }
        g.strokeStyle = GOOD;
        g.strokeRect(w / 2 - 20, h / 2 - 10, 40, 40);
        g.fillStyle = FG;
        g.font = '14px ui-monospace, monospace';
        g.fillText(s.pendingObs ? s.pendingObs.label.slice(0, 48) : 'Ready', 18, h - 18);
        break;
      }
      case 'residuals': {
        const m = [...s.db.measurements].reverse().find((x) => x.quantity === 'timing residuals' || x.archive || x.series);
        header(g, w, 'ANALYSIS', m ? m.targetName : 'no data');
        if (!m) { lines(g, [['Record pulsar timing to see residuals.', DIM]], 14, 70); break; }
        let t: number[] = [], v: number[] = [];
        try {
          if (m.archive) { const e = expandTiming(game.galaxy, s.clock, m); t = e.t; v = e.v; }
          else if (m.series) { t = m.series.t; v = m.series.v; }
        } catch { /* ignore */ }
        if (!t.length) { lines(g, [[`${m.quantity}: ${m.value.toPrecision(4)} ${m.unit}`]], 14, 70); break; }
        const t0 = Math.min(...t), t1 = Math.max(...t);
        const vmax = Math.max(...v.map(Math.abs), 1e-30);
        g.strokeStyle = DIM;
        g.beginPath(); g.moveTo(14, h / 2 + 14); g.lineTo(w - 14, h / 2 + 14); g.stroke();
        g.fillStyle = FG;
        const step = Math.max(1, Math.floor(t.length / 900));
        for (let i = 0; i < t.length; i += step) {
          const x = 14 + ((t[i] - t0) / Math.max(t1 - t0, 1)) * (w - 28);
          const y = h / 2 + 14 - (v[i] / vmax) * (h / 2 - 40);
          g.fillRect(x - 1, y - 1, 2, 2);
        }
        g.font = '13px ui-monospace, monospace';
        g.fillStyle = DIM;
        g.fillText(`±${(vmax * 1e9).toFixed(0)} ns  ${t.length} TOAs`, 16, h - 10);
        break;
      }
      case 'spectrum': {
        header(g, w, 'SAMPLE ANALYZER', `${s.db.samples.length} samples`);
        const smp = s.db.samples[s.db.samples.length - 1];
        if (!smp) { lines(g, [['No samples aboard.', DIM]], 14, 70); break; }
        const comp = Object.entries(smp.composition).sort((a, b) => b[1] - a[1]).slice(0, 8);
        g.font = '14px ui-monospace, monospace';
        comp.forEach(([k, f], i) => {
          g.fillStyle = FG;
          g.fillText(k.slice(0, 14), 14, 66 + i * 24);
          bar(g, 150, 56 + i * 24, w - 170, smp.analyzed ? f : 0.05, smp.analyzed ? GOOD : DIM);
        });
        break;
      }
      case 'code': {
        header(g, w, 'ASTRA', `${s.programs.length} programs`);
        const p = s.programs[s.programs.length - 1];
        g.font = '14px ui-monospace, monospace';
        g.fillStyle = FG;
        const src = (p?.source ?? '# no programs yet\nlet psr = catalog.find("pulsar")\n').split('\n').slice(0, 11);
        src.forEach((l, i) => { g.fillStyle = l.trim().startsWith('#') ? DIM : FG; g.fillText(l.slice(0, 56), 14, 60 + i * 21); });
        const run = [...game.runner.runs.values()].find((r) => r.status === 'running');
        if (run) { g.fillStyle = GOOD; g.fillText('▶ running', w - 110, h - 12); }
        break;
      }
      case 'hypotheses': {
        header(g, w, 'HYPOTHESES', `${s.db.hypotheses.length}`);
        const col: Record<string, string> = { proposed: FG, supported: GOOD, confirmed: GOOD, refuted: BAD, contested: WARN };
        let y = 62;
        g.font = '14px system-ui, sans-serif';
        for (const hy of s.db.hypotheses.slice(-8)) {
          g.fillStyle = col[hy.status] ?? FG;
          g.fillText(`${hy.status.toUpperCase().padEnd(10)} ${(hy.confidence * 100).toFixed(0)}%`, 14, y);
          g.fillStyle = FG;
          g.fillText(hy.claim.slice(0, 52), 150, y);
          y += 24;
        }
        if (!s.db.hypotheses.length) lines(g, [['Nothing proposed yet.', DIM]], 14, 70);
        break;
      }
      case 'elias': {
        const e = s.elias;
        header(g, w, 'ELIAS', e.alive ? e.mood.toUpperCase() : 'OFFLINE');
        if (!e.alive) {
          g.fillStyle = DIM;
          g.font = '15px system-ui, sans-serif';
          wrap(g, 'No process running. Archive intact. Final message stored.', 14, 70, w - 28);
          break;
        }
        lines(g, [[`Rapport ${(e.rapport * 100).toFixed(0)}%   Trust ${(e.trust * 100).toFixed(0)}%`], [`Task    ${e.task?.label ?? 'idle'}`], [`Sync faults logged: ${e.syncLog.length}`, e.syncLog.length ? WARN : FG]], 14, 62);
        // Sync fault log as a strip chart
        const log = e.syncLog.slice(-60);
        g.strokeStyle = WARN;
        log.forEach((f, i) => {
          const x = 14 + (i / 60) * (w - 28);
          g.beginPath(); g.moveTo(x, h - 16); g.lineTo(x, h - 16 - Math.min(1, f.mag) * 90); g.stroke();
        });
        break;
      }
      case 'fab': {
        header(g, w, 'FABRICATION', '');
        lines(g, Object.entries(s.materials).map(([k, v]) => [`${k.padEnd(12)} ${String(Math.round(v)).padStart(6)}`] as [string]), 14, 60, 21);
        lines(g, [[`Spares       ${String(ship.spares).padStart(6)}`, GOOD]], 14, 60 + 21 * 8);
        break;
      }
      case 'surface': {
        const b = game.currentBody();
        header(g, w, 'EVA & LANDING', b?.name ?? '—');
        if (b) lines(g, [[`Gravity   ${b.gravity.toFixed(2)} m/s²`], [`Surface   ${b.tSurface.toFixed(0)} K`], [`Pressure  ${b.atmosphere ? b.atmosphere.pressure.toPrecision(3) + ' bar' : 'vacuum'}`], [`Radiation ${b.radiation.toFixed(0)} mSv/yr`, b.radiation > 500 ? WARN : FG], [b.landable ? 'Landing possible' : b.landingNote.slice(0, 40), b.landable ? GOOD : WARN]], 14, 62);
        else lines(g, [['Not in orbit of a body.', DIM]], 14, 70);
        break;
      }
      case 'installs': {
        header(g, w, 'INSTALLATIONS', `${s.installations.length}`);
        lines(g, s.installations.slice(-9).map((i) => [`${i.name.slice(0, 26).padEnd(26)} ${game.linked(i) ? 'linked' : 'buffer ' + i.buffer}`, game.linked(i) ? GOOD : WARN] as [string, string]), 14, 60);
        if (!s.installations.length) lines(g, [['Nothing deployed.', DIM]], 14, 70);
        break;
      }
      case 'design': {
        header(g, w, 'REFIT PLANNER', ship.design.name);
        const cw = (w - 24) / 20, ch2 = (h - 60) / 7;
        for (const p of ship.design.parts) {
          const d = def(p.defId);
          const failed = ship.parts[p.uid]?.failure;
          g.fillStyle = failed === 'offline' ? BAD : failed ? WARN : '#1f4a6a';
          const wd = d?.w ?? 1, hd = d?.h ?? 1;
          g.fillRect(12 + p.x * cw + 1, 44 + (3 - p.y - hd + 1) * ch2 + 1, wd * cw - 2, hd * ch2 - 2);
        }
        break;
      }
      default:
        header(g, w, kind.toUpperCase());
    }
  };
}
