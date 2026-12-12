/**
 * The Free Play menu: everything in one place for trying the game out. Jump to
 * any story system instantly, orbit or land on any world here, top up the
 * ship, skip time, and open each of the ship's tools.
 */
import type { UI } from '../ui';
import { ANCHORS, type Anchor } from '../../astro/anchors';
import { allBodies, describeBody } from '../../astro/planets';
import { dist } from '../../core/vec';
import { DAY, HOUR } from '../../core/units';
import { esc } from '../dom';

const KIND: Record<NonNullable<Anchor['special']>, string> = {
  choir: 'the black-hole binary at the heart of the story',
  xrb: 'X-ray binary with a black hole',
  hvs: 'runaway star',
  magnetar: 'magnetar',
  pn: 'planetary nebula',
  rogue: 'rogue planet with no star',
  ob: 'young blue giant',
};

function describe(a: Anchor): string {
  if (a.station) return a.station.name;
  if (a.special) return KIND[a.special];
  if (a.pulsar) return a.pulsar.magnetar ? 'magnetar' : 'pulsar';
  return 'star system';
}

export function registerFreePlay(ui: UI) {
  const g = ui.game;

  ui.panel({
    id: 'free', title: 'Free play', icon: '★', key: 'h', dock: true, short: 'Free play', live: 1200, wide: true,
    visible: () => !g.campaign,
    render: () => {
      const here = g.s.loc.systemId;
      const pos = g.shipLy();
      const loc = g.s.loc;
      let h = `<p class="dim">Everything is unlocked and nothing is keeping score. Jump anywhere instantly, land on any world with a surface, and open any of the ship’s tools.</p>`;
      h += `<div class="row"><label class="chk"><input type="checkbox" data-change="free-infinite" ${g.s.free?.infinite ? 'checked' : ''}> Never run out of fuel, power, parts or credits</label><button data-act="free-refill">Refill and repair now</button></div>`;

      h += '<h3>Go anywhere</h3><div class="places">';
      const sorted = [...ANCHORS].sort((a, b) => dist(a.pos, pos) - dist(b.pos, pos));
      for (const a of sorted) {
        const id = `anchor:${a.id}`;
        const d = dist(a.pos, pos);
        h += `<button data-act="free-go" data-arg="${id}" class="place${id === here ? ' on' : ''}"><b>${esc(a.special === 'choir' ? 'The Choir' : a.name)}</b><span>${esc(describe(a))} · ${id === here ? 'you are here' : `${d.toFixed(0)} ly`}</span></button>`;
      }
      h += '</div>';

      const sys = g.system;
      h += `<h3>Here: ${esc(sys.special === 'choir' ? 'The Choir' : sys.name)}</h3><div class="row">`;
      if (loc.mode === 'landed') h += `<button data-act="free-launch" class="primary">Launch to orbit</button><button data-act="view" data-arg="surface">Walk outside</button>`;
      if (sys.station && loc.mode !== 'docked') h += `<button data-act="free-dock">Dock at ${esc(sys.station.name)}</button>`;
      if (loc.mode === 'docked') h += `<button data-act="panel" data-arg="station">Station services</button>`;
      h += `<button data-act="view" data-arg="interior">Go inside the ship</button><button data-act="view" data-arg="map">Galaxy map</button></div>`;
      const bodies = allBodies(sys.bodies).filter((b) => b.kind !== 'belt');
      if (bodies.length) {
        h += '<table class="tbl small"><tr><th>World</th><th>What it is</th><th></th></tr>';
        for (const b of bodies) {
          const at = loc.bodyId === b.id && (loc.mode === 'orbit' || loc.mode === 'landed' || loc.mode === 'docked');
          h += `<tr><td>${esc(b.name)}${at ? ' <span class="good">●</span>' : ''}</td><td>${esc(describeBody(b))}, ${Math.round(b.tSurface)} K</td><td class="nowrap">`;
          h += `<button data-act="free-orbit" data-arg="${b.id}" class="small">Orbit</button>`;
          if (b.landable) h += `<button data-act="free-land" data-arg="${b.id}" class="small primary">Land</button>`;
          h += '</td></tr>';
        }
        h += '</table>';
      } else h += '<p class="dim small">No planets here.</p>';

      h += `<h3>Time</h3><div class="row"><button data-act="free-skip" data-arg="${HOUR}">+1 hour</button><button data-act="free-skip" data-arg="${DAY}">+1 day</button><button data-act="free-skip" data-arg="${30 * DAY}">+30 days</button></div>`;

      h += '<h3>Tools</h3><div class="row wrap">';
      for (const [id, label] of [['nav', 'Navigation'], ['science', 'Science'], ['engineering', 'Ship and shipyard'], ['programs', 'Programs'], ['installations', 'Installations'], ['elias', 'Talk to ELIAS'], ['comms', 'Messages'], ['settings', 'Settings']]) {
        h += `<button data-act="panel" data-arg="${id}">${label}</button>`;
      }
      h += '</div>';
      return h;
    },
  });

  const after = () => ui.r.setFocus('ship');
  ui.action('free-go', (a) => { ui.result(g.teleport(a)); after(); });
  ui.action('free-dock', () => { ui.result(g.cinematicDock()); after(); });
  ui.action('free-orbit', (a) => { ui.result(g.orbitNow(a)); ui.r.setFocus(a); });
  ui.action('free-land', (a) => { const r = g.landNow(a); ui.result(r); if (r.ok) { ui.close(); ui.r.setView('surface'); } });
  ui.action('free-launch', () => { ui.result(g.launch()); after(); });
  ui.action('free-refill', () => { g.refillAll(); ui.toast('Tanks full, battery full, drive charged, every part repaired.', 'good'); });
  ui.action('free-infinite', (_a, t) => { g.s.free = { infinite: (t as HTMLInputElement).checked }; });
  ui.action('free-skip', (a) => { g.paused = false; g.waitTo(g.t + Number(a)); });
}
