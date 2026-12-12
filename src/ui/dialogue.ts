/**
 * The dialogue box: the one place where text appears in the campaign. Every
 * character's line (ELIAS, station directors, observatory staff, automated
 * beacons) is queued and shown one at a time with the speaker's name, typed
 * out and then held long enough to read. Space shows the next line at once.
 * Reactions that ELIAS has to routine events are dropped when the queue is
 * already busy, so story lines never wait behind small talk.
 */
import { esc } from './dom';

export interface Line { who: string; text: string; droppable: boolean }

interface Shown extends Line { start: number; typeMs: number; holdMs: number }

const TYPE_RATE = 55; // characters per second

export class Dialogue {
  private queue: Line[] = [];
  private cur: Shown | null = null;
  private html = '';
  private pausedAt: number | null = null;
  /** Called when a line appears on screen (voice, VR caption). */
  onShow?: (l: Line) => void;

  constructor(private el: HTMLElement) {}

  push(l: Line) {
    if (this.cur?.text === l.text || this.queue.some((q) => q.text === l.text)) return;
    if (l.droppable && this.queue.length >= 1) return;
    this.queue.push(l);
  }

  clear() { this.queue = []; this.cur = null; }

  /** Lines still waiting after the one on screen. */
  get pending(): number { return this.queue.length; }
  get current(): Line | null { return this.cur; }

  /**
   * The continue key. If more lines are waiting, finish typing this one or show the next one and
   * return true. Returns false when there is nothing queued, so the key can do something else.
   */
  advance(now = performance.now()): boolean {
    if (!this.queue.length) return false;
    if (this.cur && now - this.cur.start < this.cur.typeMs) { this.cur.start = now - this.cur.typeMs; return true; }
    this.showNext(now);
    return true;
  }

  /** Freeze timers while a menu is open. */
  pause(on: boolean, now = performance.now()) {
    if (on && this.pausedAt === null) this.pausedAt = now;
    if (!on && this.pausedAt !== null) { if (this.cur) this.cur.start += now - this.pausedAt; this.pausedAt = null; }
  }

  private showNext(now: number) {
    const l = this.queue.shift();
    if (!l) { this.cur = null; return; }
    const typeMs = (l.text.length / TYPE_RATE) * 1000;
    this.cur = { ...l, start: now, typeMs, holdMs: Math.min(9000, 1800 + l.text.length * 38) };
    this.onShow?.(l);
  }

  update(now = performance.now()) {
    if (this.pausedAt !== null) return;
    if (this.cur && now - this.cur.start > this.cur.typeMs + this.cur.holdMs) this.cur = null;
    if (!this.cur && this.queue.length) this.showNext(now);
    let html = '';
    if (this.cur) {
      const c = this.cur;
      const n = Math.min(c.text.length, Math.floor(((now - c.start) / 1000) * TYPE_RATE));
      const who = c.who.startsWith('ELIAS') ? 'elias' : c.who.includes('Station') || c.who.includes('Service') || c.who.includes('Waystation') ? 'system' : 'person';
      html = `<div class="dlg-box"><div class="dlg-who ${who}">${esc(c.who)}</div><div class="dlg-text">${esc(c.text.slice(0, n))}<span class="dlg-rest">${esc(c.text.slice(n))}</span></div>${this.queue.length ? `<div class="dlg-more">${this.queue.length} more ▸</div>` : ''}</div>`;
    }
    if (html !== this.html) { this.el.innerHTML = html; this.html = html; }
  }
}
