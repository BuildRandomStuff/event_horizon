/**
 * EVENT HORIZON shared-universe server.
 *
 * - Serves the built game from dist/ over HTTP.
 * - WebSocket on the same port: presence, chat, organisations, and a shared
 *   science database holding first discoveries and a consensus per hypothesis.
 * - POST /api/elias: optional free-form conversation with ELIAS (see elias.ts).
 *
 * State persists to data/universe.json.
 *
 * Run: npm run server   (PORT=8787 by default)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { eliasEnabled, eliasReply } from './elias';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DIST = path.join(ROOT, 'dist');
const DATA_DIR = process.env.DATA_DIR ?? path.join(ROOT, 'data');
const DATA = path.join(DATA_DIR, 'universe.json');
const PORT = Number(process.env.PORT ?? 8787);
const SEED = Number(process.env.SEED ?? 2479);

// ---------------------------------------------------------------- state
interface Discovery { id: string; objectId: string; name: string; kind: string; t: number; by: string; note: string }
interface Universe {
  seed: number;
  discoveries: Record<string, Discovery>;
  verdicts: Record<string, { claim: string; by: Record<string, string> }>;
  orgs: Record<string, { members: string[]; created: number }>;
  chat: { t: number; from: string; text: string }[];
}

function load(): Universe {
  try {
    const u = JSON.parse(fs.readFileSync(DATA, 'utf8')) as Universe;
    return { seed: u.seed ?? SEED, discoveries: u.discoveries ?? {}, verdicts: u.verdicts ?? {}, orgs: u.orgs ?? {}, chat: u.chat ?? [] };
  } catch { return { seed: SEED, discoveries: {}, verdicts: {}, orgs: {}, chat: [] }; }
}
const uni = load();
let dirty = false;
function save() {
  if (!dirty) return;
  dirty = false;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(uni));
  fs.renameSync(tmp, DATA);
}
setInterval(save, 15000).unref();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { save(); process.exit(0); });

function consensus() {
  const out: Record<string, { confirmed: number; refuted: number; open: number; names: string[] }> = {};
  for (const [k, v] of Object.entries(uni.verdicts)) {
    const c = { confirmed: 0, refuted: 0, open: 0, names: Object.keys(v.by) };
    for (const s of Object.values(v.by)) { if (s === 'confirmed') c.confirmed++; else if (s === 'refuted') c.refuted++; else c.open++; }
    out[k] = c;
  }
  return out;
}

// ---------------------------------------------------------------- HTTP
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const eliasBuckets = new Map<string, { tokens: number; at: number }>();

function cors(res: http.ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  cors(res);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage, limit = 32_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); res.end(); return; }
  if (url.pathname === '/api/health') return json(res, 200, { ok: true, seed: uni.seed, players: clients.size, elias: eliasEnabled() });
  if (url.pathname === '/api/elias' && req.method === 'POST') {
    // Per-IP token bucket: 12 requests, refilling one every 20 s.
    const ip = req.socket.remoteAddress ?? '?';
    const now = Date.now();
    const b = eliasBuckets.get(ip) ?? { tokens: 12, at: now };
    b.tokens = Math.min(12, b.tokens + (now - b.at) / 20000);
    b.at = now;
    if (b.tokens < 1) return json(res, 429, { error: 'ELIAS needs a moment. Try again shortly.' });
    b.tokens -= 1;
    eliasBuckets.set(ip, b);
    let body: any;
    try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'Bad JSON.' }); }
    const r = await eliasReply({ context: body?.context ?? {}, history: Array.isArray(body?.history) ? body.history : [], say: String(body?.say ?? '') });
    if ('error' in r) return json(res, r.status, { error: r.error });
    return json(res, 200, r);
  }
  if (url.pathname === '/api/discoveries') return json(res, 200, Object.values(uni.discoveries));
  // Static files from dist/
  if (!fs.existsSync(DIST)) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('EVENT HORIZON server running. Build the client with `npm run build` to serve it from here, or use `npm run dev`.'); return; }
  let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  let file = path.join(DIST, p);
  if (!file.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable' });
  fs.createReadStream(file).pipe(res);
});

// ---------------------------------------------------------------- WebSocket
interface Client { id: string; ws: WebSocket; name: string; systemId: string; system: string; bodyId?: string; mode: string; pos?: [number, number, number]; org?: string; ship?: string; msgs: number; window: number }
const clients = new Map<WebSocket, Client>();
const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });
let nextId = 1;

const clean = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);
const peer = (c: Client) => ({ id: c.id, name: c.name, system: c.system, systemId: c.systemId, bodyId: c.bodyId, mode: c.mode, pos: c.pos, org: c.org, ship: c.ship });
const send = (ws: WebSocket, m: object) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
const broadcast = (m: object, except?: WebSocket, filter?: (c: Client) => boolean) => { const s = JSON.stringify(m); for (const [ws, c] of clients) if (ws !== except && ws.readyState === WebSocket.OPEN && (!filter || filter(c))) ws.send(s); };
const orgList = () => Object.entries(uni.orgs).map(([name, o]) => ({ name, members: o.members.length }));

wss.on('connection', (ws) => {
  let me: Client | undefined;
  ws.on('message', (raw) => {
    let m: any;
    try { m = JSON.parse(String(raw)); } catch { return; }
    // Basic flood control: at most 40 messages per 10 s.
    if (me) {
      const now = Date.now();
      if (now - me.window > 10000) { me.window = now; me.msgs = 0; }
      if (++me.msgs > 40) return;
    }
    if (m.type === 'hello' && !me) {
      let name = clean(m.name, 32) || 'Observer';
      if ([...clients.values()].some((c) => c.name === name)) name = `${name} ${nextId}`;
      me = { id: String(nextId++), ws, name, systemId: clean(m.systemId, 80), system: clean(m.system, 60), bodyId: clean(m.bodyId, 80), mode: clean(m.mode, 12), pos: validPos(m.pos), ship: clean(m.ship, 40), msgs: 0, window: Date.now() };
      me.org = Object.entries(uni.orgs).find(([, o]) => o.members.includes(name))?.[0];
      clients.set(ws, me);
      send(ws, { type: 'welcome', id: me.id, seed: uni.seed, peers: [...clients.values()].filter((c) => c !== me).map(peer), orgs: orgList(), org: me.org, chat: uni.chat.slice(-50), discoveries: Object.values(uni.discoveries), consensus: consensus() });
      broadcast({ type: 'presence', peer: peer(me) }, ws);
      console.log(`+ ${name} (${clients.size} online)`);
      return;
    }
    if (!me) return;
    switch (m.type) {
      case 'presence':
        me.systemId = clean(m.systemId, 80); me.system = clean(m.system, 60); me.bodyId = clean(m.bodyId, 80); me.mode = clean(m.mode, 12); me.pos = validPos(m.pos);
        broadcast({ type: 'presence', peer: peer(me) }, ws);
        break;
      case 'chat': {
        const text = clean(m.text, 500);
        if (!text) break;
        const entry = { t: Date.now(), from: me.name, text };
        if (m.scope === 'org') {
          if (!me.org) { send(ws, { type: 'error', text: 'Join an organisation first.' }); break; }
          const org = me.org;
          broadcast({ type: 'chat', ...entry, fromId: me.id, scope: 'org' }, undefined, (c) => c.org === org);
        } else {
          uni.chat.push(entry);
          if (uni.chat.length > 200) uni.chat.splice(0, uni.chat.length - 200);
          dirty = true;
          broadcast({ type: 'chat', ...entry, fromId: me.id });
        }
        break;
      }
      case 'org': {
        const name = clean(m.name, 48);
        if (!name) break;
        for (const o of Object.values(uni.orgs)) o.members = o.members.filter((x) => x !== me!.name);
        (uni.orgs[name] ??= { members: [], created: Date.now() }).members.push(me.name);
        for (const [k, o] of Object.entries(uni.orgs)) if (!o.members.length) delete uni.orgs[k];
        me.org = name;
        dirty = true;
        send(ws, { type: 'org', org: name, orgs: orgList() });
        broadcast({ type: 'orgs', orgs: orgList() }, ws);
        broadcast({ type: 'presence', peer: peer(me) }, ws);
        break;
      }
      case 'publish': {
        const fresh: Discovery[] = [];
        for (const d of (Array.isArray(m.discoveries) ? m.discoveries : []).slice(0, 200)) {
          const objectId = clean(d?.objectId, 120);
          if (!objectId || uni.discoveries[objectId]) continue;
          const disc: Discovery = { id: clean(d.id, 40), objectId, name: clean(d.name, 80), kind: clean(d.kind, 30), t: Number(d.t) || 0, by: me.name, note: clean(d.note, 300) };
          uni.discoveries[objectId] = disc;
          fresh.push(disc);
        }
        for (const v of (Array.isArray(m.verdicts) ? m.verdicts : []).slice(0, 500)) {
          const key = clean(v?.key, 160);
          if (!key) continue;
          const entry = (uni.verdicts[key] ??= { claim: clean(v.claim, 200), by: {} });
          entry.by[me.name] = ['confirmed', 'refuted', 'proposed', 'supported', 'contested'].includes(v.status) ? v.status : 'proposed';
        }
        dirty = true;
        broadcast({ type: 'shared', discoveries: fresh, consensus: consensus() });
        break;
      }
    }
  });
  ws.on('close', () => {
    if (!me) return;
    clients.delete(ws);
    broadcast({ type: 'leave', id: me.id });
    console.log(`- ${me.name} (${clients.size} online)`);
  });
});

function validPos(p: unknown): [number, number, number] | undefined {
  if (!Array.isArray(p) || p.length !== 3) return undefined;
  const v = p.map(Number);
  return v.every((x) => Number.isFinite(x) && Math.abs(x) < 1e16) ? (v as [number, number, number]) : undefined;
}

server.listen(PORT, () => {
  console.log(`EVENT HORIZON server on http://localhost:${PORT} (seed ${uni.seed})`);
  console.log(`  multiplayer: ws://localhost:${PORT}`);
  console.log(`  ELIAS language model: ${eliasEnabled() ? 'enabled' : 'off (set ANTHROPIC_API_KEY or run `ant auth login` and ELIAS_LLM=on)'}`);
  console.log(`  client: ${fs.existsSync(DIST) ? 'serving dist/' : 'not built — run npm run build'}`);
});
