/**
 * Boot: load or create the game, then build the renderer, audio, UI, VR and
 * network services, wire them together and start the frame loop.
 */
import { Game } from './game/game';
import { Renderer } from './render/renderer';
import { detectTier } from './render/gfx';
import { UI } from './ui/ui';
import { registerNav, updateRouteLine } from './ui/panels/nav';
import { registerScience } from './ui/panels/science';
import { registerEngineering } from './ui/panels/engineering';
import { registerPrograms } from './ui/panels/programs';
import { registerCrew } from './ui/panels/crew';
import { registerStation } from './ui/panels/station';
import { registerSettings, loadSettings, applySettings, titleScreen, STATIC_HOST } from './ui/panels/settings';
import { Audio } from './audio/audio';
import { XR } from './xr/xr';
import { NetClient } from './net/client';
import { EliasRemote } from './net/eliasRemote';
import { EV } from './core/events';
import { SAVE_KEY, deserialize, hasSave, newGameState, serialize } from './game/state';

const boot = sessionStorage.getItem('eh-boot') ?? '';
sessionStorage.removeItem('eh-boot');

function loadGame(): { game: Game; fromSave: boolean } {
  if (boot.startsWith('new:')) return { game: new Game(newGameState(boot.slice(4) || 'Hollis'), true), fromSave: false };
  if (hasSave()) {
    try { return { game: new Game(deserialize(localStorage.getItem(SAVE_KEY)!)), fromSave: true }; } catch (e) { console.error('Save could not be loaded', e); }
  }
  return { game: new Game(), fromSave: false };
}

const { game, fromSave } = loadGame();
const settings = loadSettings(detectTier());
const r = new Renderer(document.getElementById('view')!, game, settings.tier);
const audio = new Audio(game, r);
const net = new NetClient(game);
const ui = new UI(document.getElementById('ui')!, game, r, { audio, net });
const xr = new XR(r, ui);
ui.services.xr = xr;
const eliasRemote = new EliasRemote(game);
ui.services.elias = eliasRemote;
// On a static host there's no server beside the page to ask.
if (!STATIC_HOST) void eliasRemote.probe();
net.onConnect = (url) => void eliasRemote.probe(url);

registerNav(ui);
registerScience(ui);
registerEngineering(ui);
registerPrograms(ui);
registerCrew(ui);
registerStation(ui);
registerSettings(ui, settings);
applySettings(ui, settings);

// Consoles, rocks, ELIAS: what pressing E (or pulling the trigger) does.
r.onInteract = (h) => {
  audio.click();
  if (h.panel === 'sample') { const res = game.collectSample('rock'); ui.result(res, 'Sample bagged.'); return; }
  if (h.panel === 'drive') { ui.show('nav', { navTab: 'jump' }); return; }
  if (h.panel === 'elias' && game.s.elias.alive && !ui.open) game.talk('here');
  ui.show(h.panel);
};
r.mapSelect = (id) => { if (id) ui.mapClick(id); };
r.onViewChange = (v) => { if (v === 'map') updateRouteLine(ui); };

game.bus.on(EV.ELIAS_SAY, (s) => { xr.lastSubtitle = `${s.who}: ${s.text}`; setTimeout(() => { if (xr.lastSubtitle.endsWith(s.text)) xr.lastSubtitle = ''; }, 5000 + s.text.length * 50); });
game.bus.on(EV.STORY_EVENT, (e) => { if (e.id === 'elias-death') setTimeout(() => ui.show('archive'), 9000); });

// Title screen, unless we've just come from "New game" or an import.
if (boot.startsWith('new:')) {
  ui.save(false);
  game.paused = false;
  setTimeout(() => ui.show('comms', { commsTab: 'messages' }), 1200);
} else if (boot !== 'continue') titleScreen(ui, fromSave);

window.addEventListener('beforeunload', () => { try { localStorage.setItem(SAVE_KEY, serialize(game.s)); } catch { /* quota */ } });

// Debug handle for the console (and headless tests).
(window as unknown as { eh: unknown }).eh = { game, r, ui, audio, net, xr };

let last = performance.now();
r.gl.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (!ui.menuOpen || !game.paused) game.update(dt);
  net.update();
  r.peers = net.peersHere();
  r.frame();
  audio.update();
  ui.update();
});
