/** Settings, the title screen and the pause menu. */
import type { UI } from '../ui';
import { btn, esc, select, tabs } from '../dom';
import type { Tier } from '../../render/gfx';
import { SAVE_KEY, deserialize, hasSave, serialize } from '../../game/state';
import { fmtDate } from '../../core/units';

export interface Settings {
  tier: Tier;
  labels: boolean;
  orbits: boolean;
  volume: number;
  music: boolean;
  voice: boolean;
  mouseSens: number;
  invertY: boolean;
  netUrl: string;
  netName: string;
}

const SETTINGS_KEY = 'event-horizon-settings';

export function loadSettings(defaultTier: Tier): Settings {
  const base: Settings = { tier: defaultTier, labels: true, orbits: true, volume: 0.7, music: true, voice: false, mouseSens: 1, invertY: false, netUrl: defaultNetUrl(), netName: '' };
  try { return { ...base, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') }; } catch { return base; }
}

/** True when built for a static host such as GitHub Pages, where no game server runs beside the page. */
export const STATIC_HOST = !!import.meta.env.VITE_STATIC;

function defaultNetUrl(): string {
  if (typeof location === 'undefined' || STATIC_HOST) return 'ws://localhost:8787';
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  // In production the game server hosts the page and the WebSocket on one port; the dev server does not.
  if (!import.meta.env.DEV && location.host) return `${proto}://${location.host}`;
  return `${proto}://${location.hostname || 'localhost'}:8787`;
}

export function saveSettings(s: Settings) { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* private mode */ } }

export function applySettings(ui: UI, s: Settings) {
  const r = ui.r;
  if (r.gfx.tier !== s.tier) r.setTier(s.tier);
  r.showLabels = s.labels;
  r.showOrbits = s.orbits;
  r.mouseSens = s.mouseSens;
  r.invertY = s.invertY;
  const a = ui.services.audio;
  if (a) { a.setVolume(s.volume); a.setMusic(s.music); a.voice = s.voice; }
}

export function registerSettings(ui: UI, settings: Settings) {
  const g = ui.game;
  ui.v.setTab ??= 'graphics';
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => { settings[k] = v; saveSettings(settings); applySettings(ui, settings); };

  ui.panel({
    id: 'settings', title: 'Settings', icon: '⚙', key: 'o', dock: true,
    render: () => {
      const tab = ui.v.setTab;
      let h = tabs(tab, [['graphics', 'Graphics'], ['audio', 'Audio'], ['controls', 'Controls'], ['game', 'Game'], ['multiplayer', 'Multiplayer'], ['vr', 'VR']], 'set-tab');
      const chk = (k: keyof Settings, label: string) => `<label class="chk"><input type="checkbox" data-change="set-bool" data-key="${k}" ${settings[k] ? 'checked' : ''}> ${label}</label>`;
      if (tab === 'graphics') {
        h += `<label>Quality tier ${select('set-tier', [['low', 'Low — integrated GPUs, standalone VR'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra — large GPUs']].map(([value, label]) => ({ value, label })), settings.tier, 'set-tier')}</label>`;
        h += `<p class="small dim">Tiers scale resolution, bloom, nebula raymarch steps, scattering samples, planet and terrain detail and the number of catalogue stars on the sky. Gravitational lensing stays on in every tier: it is a clue.</p>`;
        h += chk('labels', 'Object labels') + chk('orbits', 'Orbit lines');
      }
      if (tab === 'audio') {
        h += `<label>Master volume <input type="range" min="0" max="1" step="0.05" value="${settings.volume}" data-change="set-volume"></label>`;
        h += chk('music', 'Music (only at moments that earn it)') + chk('voice', 'Speak ELIAS’ lines with the browser’s speech synthesiser');
      }
      if (tab === 'controls') {
        h += `<label>Mouse sensitivity <input type="range" min="0.3" max="2.5" step="0.1" value="${settings.mouseSens}" data-change="set-sens"></label>${chk('invertY', 'Invert vertical look')}`;
        h += `<table class="tbl small">${[
          ['1 / 2 / 3 / M', 'Exterior · interior · surface · galaxy map'],
          ['WASD, Shift, Space', 'Walk, run, jump (surface)'],
          ['Mouse drag / wheel', 'Orbit and zoom the exterior and map cameras'],
          ['E', 'Use the console or object under the crosshair'],
          ['T', 'Talk to ELIAS'],
          [', and .', 'Slower / faster time · / pauses'],
          ['N F G P J O', 'Navigation, science, engineering, programs, comms, settings'],
          ['F5', 'Save'],
          ['Esc', 'Close panel · menu'],
        ].map(([k, v]) => `<tr><td><kbd>${k}</kbd></td><td>${v}</td></tr>`).join('')}</table>`;
      }
      if (tab === 'game') {
        h += `<p>Commander <b>${esc(g.s.playerName)}</b> · ${fmtDate(g.s.t)} · ${Math.round(g.s.stats.playtime / 3600 * 10) / 10} h played</p>`;
        h += `<div class="row">${btn('Save now', 'save', '', 'primary')}${btn('Export save file', 'export')}${btn('Import save file', 'import')}</div><input type="file" id="import-file" accept=".json,application/json" class="hidden">`;
        h += `<div class="row">${btn('Return to title', 'title', '', 'ghost')}</div>`;
      }
      if (tab === 'multiplayer') {
        const net = ui.services.net;
        if (!net) h += '<p class="dim">Multiplayer is unavailable.</p>';
        else {
          if (STATIC_HOST) h += `<p class="small warn">This copy of the game is served as static files, with no multiplayer server. Someone has to run one (<code>npm run server</code> from the repository) and give you its address. From this HTTPS page, browsers only allow <code>wss://</code> addresses or <code>ws://localhost</code>.</p>`;
          h += `<p class="small">Run <code>npm run server</code> for a shared universe. Everyone on a server sees each other’s ships in the same systems, can share discoveries and hypotheses into a common database, join organisations and chat.</p>`;
          h += `<label>Server <input id="net-url" value="${esc(settings.netUrl)}"></label><label>Display name <input id="net-name" value="${esc(settings.netName || g.s.playerName)}"></label>`;
          h += `<p>Status: <b>${esc(net.status)}</b></p>`;
          h += net.connected ? `<div class="row">${btn('Disconnect', 'net-off')}${btn('Share my discoveries', 'net-share')}</div><label>Organisation <input id="net-org" value="${esc(net.org ?? '')}" placeholder="e.g. Reach Timing Consortium"></label>${btn('Join / create', 'net-org')}` : btn('Connect', 'net-on', '', 'primary');
        }
      }
      if (tab === 'vr') {
        const xr = ui.services.xr;
        h += `<p class="small">In VR you stand inside the Asterion at real scale. Point and pull the trigger to use consoles, point at the floor to teleport, use the left stick to walk and the right stick to snap-turn. Consoles open on a panel held in front of you.</p>`;
        h += xr?.supported ? btn('Enter VR', 'xr', '', 'primary') : '<p class="dim">No WebXR headset detected. Use a WebXR browser (Quest Browser, Chrome with a PC headset) over HTTPS.</p>';
      }
      return h;
    },
  });

  ui.action('set-tab', (a) => { ui.v.setTab = a; });
  ui.action('set-tier', (a) => set('tier', a as Tier));
  ui.action('set-bool', (_a, t) => set((t as HTMLInputElement).dataset.key as any, (t as HTMLInputElement).checked as any));
  ui.action('set-volume', (a) => set('volume', Number(a)));
  ui.action('set-sens', (a) => set('mouseSens', Number(a)));
  ui.action('save', () => ui.save(true));
  ui.action('export', () => {
    const blob = new Blob([serialize(g.s)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `event-horizon-${g.s.playerName.replace(/\W+/g, '_')}-${Math.floor(g.s.t / 86400)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  ui.action('import', () => {
    const inp = document.getElementById('import-file') as HTMLInputElement | null;
    if (!inp) return;
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        deserialize(text);
        localStorage.setItem(SAVE_KEY, text);
        sessionStorage.setItem('eh-boot', 'continue');
        location.reload();
      } catch (e) { ui.toast('Not a valid save: ' + (e as Error).message, 'bad'); }
    };
    inp.click();
  });
  ui.action('net-on', () => {
    const url = (document.getElementById('net-url') as HTMLInputElement).value.trim();
    const name = (document.getElementById('net-name') as HTMLInputElement).value.trim() || g.s.playerName;
    settings.netUrl = url; settings.netName = name; saveSettings(settings);
    ui.services.net?.connect(url, name);
  });
  ui.action('net-off', () => ui.services.net?.disconnect());
  ui.action('net-share', () => { ui.services.net?.shareDiscoveries(); ui.toast('Shared your discoveries and hypotheses with the network.', 'good'); });
  ui.action('net-org', () => { const n = (document.getElementById('net-org') as HTMLInputElement).value.trim(); if (n) ui.services.net?.joinOrg(n); });
  ui.action('xr', () => ui.services.xr?.enter());

  // ---------------------------------------------------------------- menus
  ui.action('menu', () => pauseMenu(ui));
  ui.action('menu-resume', () => { ui.menuOpen = false; g.paused = ui.v.wasPaused ?? false; ui.v.wasPaused = undefined; ui.hideModal(); });
  ui.action('title', () => { ui.save(false); sessionStorage.removeItem('eh-boot'); location.reload(); });
  ui.action('menu-continue', () => { ui.menuOpen = false; ui.v.titleShown = false; g.paused = false; ui.hideModal(); ui.services.audio?.resume(); ui.services.audio?.cue('arrival'); });
  ui.action('menu-new', () => {
    const name = (document.getElementById('new-name') as HTMLInputElement | null)?.value.trim() || 'Hollis';
    if (hasSave() && !ui.v.confirmNew) { ui.v.confirmNew = true; titleScreen(ui, true); return; }
    ui.save(false);
    if (hasSave()) localStorage.setItem(SAVE_KEY + '-backup', localStorage.getItem(SAVE_KEY)!);
    localStorage.removeItem(SAVE_KEY);
    sessionStorage.setItem('eh-boot', 'new:' + name.slice(0, 32));
    location.reload();
  });
  ui.action('menu-settings', (a) => {
    const fromTitle = !!ui.v.titleShown;
    ui.hideModal();
    ui.menuOpen = false;
    ui.show('settings', { setTab: a || 'graphics' });
    ui.onClose = () => (fromTitle ? titleScreen(ui, hasSave()) : pauseMenu(ui));
  });
}

/** The title screen, shown over the live scene at boot. `fresh` = no save yet loaded into the scene. */
export function titleScreen(ui: UI, saveExists: boolean) {
  ui.menuOpen = true;
  ui.v.titleShown = true;
  ui.game.paused = true;
  const s = ui.game.s;
  const cont = saveExists ? `<button data-act="menu-continue" class="primary block">Continue — ${esc(s.playerName)}, ${fmtDate(s.t, false)}</button>` : '';
  ui.modal(`
    <h1 class="title">EVENT HORIZON</h1>
    <p class="subtitle">THE LAST OBSERVATORY</p>
    <p class="tagline">Kepler Reach, 2479. The pulsars are keeping bad time.</p>
    ${cont}
    <div class="newgame">
      <input id="new-name" placeholder="Your name" maxlength="32" value="${saveExists ? '' : 'Hollis'}">
      <button data-act="menu-new" class="${saveExists ? '' : 'primary'}">${ui.v.confirmNew ? 'Overwrite and start new' : 'New game'}</button>
    </div>
    ${ui.v.confirmNew ? '<p class="small warn">This replaces your current save (a backup copy is kept in this browser).</p>' : ''}
    <div class="row center">
      <button data-act="menu-settings" data-arg="graphics">Settings</button>
      <button data-act="menu-settings" data-arg="multiplayer">Multiplayer</button>
      ${ui.services.xr?.supported ? '<button data-act="xr">Enter VR</button>' : ''}
    </div>
    <p class="small dim">A scientist, not a soldier. There are no weapons on the Asterion.</p>`, 'menu title-screen');
}

function pauseMenu(ui: UI) {
  if (ui.menuOpen && !ui.v.titleShown) { ui.act('menu-resume', ''); return; }
  ui.menuOpen = true;
  ui.v.wasPaused ??= ui.game.paused;
  ui.game.paused = true;
  ui.modal(`
    <h2>Paused</h2>
    <button data-act="menu-resume" class="primary block">Resume</button>
    <button data-act="save" class="block">Save</button>
    <button data-act="menu-settings" class="block">Settings</button>
    <button data-act="title" class="block ghost">Save and return to title</button>`, 'menu');
}
