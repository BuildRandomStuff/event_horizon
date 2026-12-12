/**
 * Multiplayer client for the shared universe.
 *
 * Every client generates the same galaxy from the server's seed, so only
 * small things travel over the wire:
 * - presence: which system you are in and where your ship is;
 * - chat;
 * - organisation membership;
 * - published science: discoveries, plus the verdicts on hypotheses.
 *
 * The server keeps the first discoverer of every object. For each hypothesis
 * it also keeps a network consensus: how many players confirmed it, refuted
 * it, or are still testing it.
 */
import type { Game } from '../game/game';
import type { Discovery } from '../science/types';
import { EV } from '../core/events';

export interface Peer { id: string; name: string; system: string; systemId: string; bodyId?: string; mode: string; pos?: [number, number, number]; org?: string; ship?: string }
export interface Consensus { confirmed: number; refuted: number; open: number; names: string[] }

export const PROTOCOL = 1;

export class NetClient {
  ws?: WebSocket;
  connected = false;
  status = 'offline';
  peers: Peer[] = [];
  org?: string;
  orgs: { name: string; members: number }[] = [];
  log: { t: number; from: string; text: string }[] = [];
  consensus = new Map<string, Consensus>();
  firsts = new Map<string, string>();
  id = '';
  private name = '';
  private lastPresence = 0;
  private retry = 0;
  private wantUrl = '';
  private shared = new Set<string>();
  /** Called after a successful connection with the server URL. */
  onConnect?: (url: string) => void;

  constructor(private game: Game) {
    game.bus.on(EV.DISCOVERY, () => this.shareDiscoveries(true));
    game.bus.on(EV.HYPOTHESIS_CHANGED, () => this.shareDiscoveries(true));
    game.bus.on(EV.ARRIVED_SYSTEM, () => { this.lastPresence = 0; });
  }

  connect(url: string, name: string) {
    this.disconnect();
    this.wantUrl = url;
    this.name = name;
    this.status = 'connecting…';
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch (e) { this.status = 'bad address'; return; }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.retry = 0;
      this.status = `connected to ${url}`;
      this.onConnect?.(url);
      this.send({ type: 'hello', protocol: PROTOCOL, name, seed: this.game.s.seed, ship: this.game.s.ship.design.name, ...this.presence() });
      this.shareDiscoveries(true);
    };
    ws.onmessage = (ev) => { try { this.handle(JSON.parse(String(ev.data))); } catch (e) { console.warn('net', e); } };
    ws.onclose = () => {
      const was = this.connected;
      this.connected = false;
      this.peers = [];
      if (this.ws !== ws) return;
      this.status = was ? 'disconnected — retrying' : 'could not connect';
      if (this.wantUrl && this.retry < 6) { const d = 1000 * 2 ** this.retry++; setTimeout(() => { if (this.ws === ws && this.wantUrl) this.connect(this.wantUrl, this.name); }, d); }
    };
    ws.onerror = () => { this.status = 'connection error'; };
  }

  disconnect() {
    this.wantUrl = '';
    const ws = this.ws;
    this.ws = undefined;
    ws?.close();
    this.connected = false;
    this.peers = [];
    this.status = 'offline';
  }

  private send(msg: object) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg)); }

  private presence() {
    const g = this.game, s = g.s;
    const p = g.shipPos();
    return { systemId: s.loc.systemId, system: g.system.special === 'choir' ? 'the Choir' : g.system.name, bodyId: s.loc.bodyId, mode: s.loc.mode, pos: [p[0], p[1], p[2]] as [number, number, number] };
  }

  /** Called every frame; sends presence about once a second. */
  update() {
    if (!this.connected) return;
    const now = performance.now();
    if (now - this.lastPresence > 1000) { this.lastPresence = now; this.send({ type: 'presence', ...this.presence() }); }
  }

  chat(text: string) {
    if (text.startsWith('/org ')) this.send({ type: 'chat', text: text.slice(5), scope: 'org' });
    else this.send({ type: 'chat', text });
  }

  joinOrg(name: string) { this.send({ type: 'org', name }); }

  /** Publish discoveries and the current verdict on every hypothesis. */
  shareDiscoveries(onlyNew = false) {
    if (!this.connected) return;
    const db = this.game.s.db;
    const discoveries = db.discoveries.filter((d) => d.by === this.game.s.playerName && (!onlyNew || !this.shared.has(d.id)));
    const verdicts = db.hypotheses.map((h) => ({ key: `${h.templateId}:${h.subjectId}`, claim: h.claim, status: h.status, confidence: h.confidence }));
    for (const d of discoveries) this.shared.add(d.id);
    this.send({ type: 'publish', discoveries, verdicts });
  }

  private handle(m: any) {
    const g = this.game;
    switch (m.type) {
      case 'welcome':
        this.id = m.id;
        this.peers = m.peers ?? [];
        this.orgs = m.orgs ?? [];
        this.org = m.org;
        for (const l of m.chat ?? []) this.log.push(l);
        if (m.seed !== g.s.seed) g.notify(`This server's universe uses seed ${m.seed}; yours is ${g.s.seed}. You'll see players, but not the same stars.`, 'warn');
        this.ingestShared(m.discoveries ?? [], m.consensus ?? {});
        g.notify(`Connected to the network: ${this.peers.length} other observer${this.peers.length === 1 ? '' : 's'} online.`, 'good');
        break;
      case 'presence': {
        const i = this.peers.findIndex((p) => p.id === m.peer.id);
        if (i >= 0) this.peers[i] = m.peer; else { this.peers.push(m.peer); g.notify(`${m.peer.name} joined the network.`, 'info'); }
        break;
      }
      case 'leave': this.peers = this.peers.filter((p) => p.id !== m.id); break;
      case 'chat':
        this.log.push({ t: m.t, from: m.from + (m.scope === 'org' ? ' (org)' : ''), text: m.text });
        if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
        if (m.fromId !== this.id) g.notify(`${m.from}: ${m.text}`, 'info');
        break;
      case 'org': this.org = m.org; this.orgs = m.orgs ?? this.orgs; if (m.org) g.notify(`You are now a member of ${m.org}.`, 'good'); break;
      case 'orgs': this.orgs = m.orgs; break;
      case 'shared': this.ingestShared(m.discoveries ?? [], m.consensus ?? {}); break;
      case 'error': g.notify(`Network: ${m.text}`, 'warn'); break;
    }
  }

  /** Merge other players' discoveries into the local database, crediting the first discoverer. */
  private ingestShared(ds: Discovery[], consensus: Record<string, Consensus>) {
    const db = this.game.s.db;
    for (const d of ds) {
      this.firsts.set(d.objectId, d.by);
      if (d.by === this.game.s.playerName) continue;
      if (db.discoveries.some((x) => x.objectId === d.objectId)) continue;
      db.discoveries.push({ ...d, note: `${d.note} (shared over the network)` });
    }
    for (const [k, v] of Object.entries(consensus)) this.consensus.set(k, v);
  }

  /** Ships of other players in the system you're in, for the renderer. */
  peersHere(): Peer[] { return this.peers.filter((p) => p.systemId === this.game.s.loc.systemId && p.id !== this.id); }
}
