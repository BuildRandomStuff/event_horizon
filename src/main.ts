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
import { registerFreePlay } from './ui/panels/freeplay';
import { Audio } from './audio/audio';
import { XR } from './xr/xr';
import { NetClient } from './net/client';
import { EliasRemote } from './net/eliasRemote';
import { EV } from './core/events';
import { type SaveSlot, loadSave, newGameState, saveKey, serialize } from './game/state';
import { Explorer } from './explore/sim';
import { ExploreView } from './explore/render/view';

// What the title screen asked for before reloading: "new:<slot>:<name>" or "continue:<slot>".
const boot = sessionStorage.getItem('eh-boot') ?? '';
sessionStorage.removeItem('eh-boot');

function loadGame(): Game {
  const [kind, slotArg, ...rest] = boot.split(':');
  const slot: SaveSlot = slotArg === 'free' ? 'free' : 'campaign';
  if (kind === 'new') return new Game(newGameState(rest.join(':') || 'Hollis', 2479, slot === 'free' ? 'freeplay' : 'campaign'), true);
  const saved = kind === 'continue' ? loadSave(slot) : loadSave('campaign') ?? loadSave('free');
  return saved ? new Game(saved) : new Game();
}

const game = loadGame();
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

registerFreePlay(ui);
registerNav(ui);
registerScience(ui);
registerEngineering(ui);
registerPrograms(ui);
registerCrew(ui);
registerStation(ui);
registerSettings(ui, settings);
applySettings(ui, settings);

// Consoles, rocks, ELIAS: what clicking, pressing E or pulling the trigger does.
r.onInteract = (h) => {
  audio.click();
  if (h.panel === 'sample') {
    const res = game.collectSample('rock');
    if (game.campaign && res.ok) game.speak('ELIAS', 'Sample bagged. I’ll log it with the others.');
    ui.result(res, 'Sample bagged.');
    return;
  }
  // The campaign has no consoles to open: talking to ELIAS talks, and any console does the next thing.
  if (game.campaign) { if (h.panel === 'elias') game.talk('here'); else ui.next(); return; }
  if (h.panel === 'drive') { ui.show('nav', { navTab: 'jump' }); return; }
  if (h.panel === 'elias' && game.s.elias.alive && !ui.open) game.talk('here');
  ui.show(h.panel);
};
r.mapSelect = (id) => { if (id) ui.mapClick(id); };
r.onViewChange = (v) => { if (v === 'map') updateRouteLine(ui); };

// Lines are spoken (if voices are on) and captioned in VR when they appear in the dialogue box, not when they're queued.
ui.dialogue.onShow = (l) => audio.say(l.who, l.text, game.s.elias.glitch);
xr.caption = () => {
  const l = ui.dialogue.current;
  const step = game.campaign && !game.prompt && ui.director.idle() ? ui.director.next() : null;
  const choices = game.prompt ? game.prompt.options.map((o, i) => `[${i + 1}] ${o.label}`).join('   ') : '';
  return [l ? `${l.who}: ${l.text}` : '', choices || (step ? `Grip: ${step.label}` : '')].filter(Boolean).join('\n');
};

// Free play is the exploration game: walk, mine, catalogue, fly to space, jump between stars.
// It starts with a free-play save, and when the campaign ends.
let explore: ExploreView | null = null;
function startExplore() {
  if (explore || game.campaign) return;
  explore = new ExploreView(r, new Explorer(game), ui, audio);
}
startExplore();
game.bus.on(EV.MODE, () => setTimeout(startExplore, 0));

// Title screen, unless we've just come from "New game", "Continue" or an import.
if (boot.startsWith('new:')) {
  ui.save(false);
  game.paused = false;
} else if (!boot.startsWith('continue')) titleScreen(ui);
else game.paused = false;

window.addEventListener('beforeunload', () => {
  // A fresh game that was never started from the title isn't worth saving over nothing.
  if (ui.v.titleShown && !localStorage.getItem(saveKey(game.s.slot))) return;
  try { localStorage.setItem(saveKey(game.s.slot), serialize(game.s)); } catch { /* quota */ }
});

// Debug handle for the console (and headless tests).
(window as unknown as { eh: unknown }).eh = { game, r, ui, audio, net, xr, get explore() { return explore; } };

let last = performance.now();
r.gl.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (explore) explore.frame(dt);
  else {
    if (!ui.menuOpen || !game.paused) game.update(dt);
    net.update();
    r.peers = net.peersHere();
    r.frame();
  }
  audio.update();
  ui.update();
});
