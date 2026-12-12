/**
 * Free-form conversation with ELIAS through the server's optional language-model endpoint.
 * The built-in topic dialogue always works; this adds a text box when a server offers it.
 */
import type { Game } from '../game/game';

export class EliasRemote {
  available = false;
  busy = false;
  private base = '';

  constructor(private game: Game) {}

  /** Look for a server that offers /api/elias: the page's own origin first, then the multiplayer server. */
  async probe(netUrl?: string) {
    if (this.available) return;
    const candidates = netUrl ? [netUrl.replace(/^ws/, 'http').replace(/\/+$/, '')] : [location.origin];
    for (const base of candidates) {
      try {
        const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2500) });
        if (!(r.headers.get('content-type') ?? '').includes('json')) continue;
        const j = await r.json();
        if (j?.elias) { this.base = base; this.available = true; return; }
      } catch { /* not this one */ }
    }
    this.available = false;
  }

  async ask(say: string): Promise<string> {
    const g = this.game;
    const e = g.s.elias;
    const context = {
      ...g.eliasContext(),
      mood: e.mood,
      rapport: Math.round(e.rapport * 100) / 100,
      memories: [...e.memories].sort((a, b) => b.weight - a.weight).slice(0, 8).map((m) => m.text),
      syncFaultsLogged: e.syncLog.length,
    };
    const history = g.speech.slice(-8).map((s) => ({ who: s.who, text: s.text }));
    this.busy = true;
    try {
      const r = await fetch(`${this.base}/api/elias`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ context, history, say }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      return String(j.text ?? '');
    } finally { this.busy = false; }
  }
}
