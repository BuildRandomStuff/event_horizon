/** Station services, research installations and the surface operations console. */
import type { UI } from '../ui';
import { btn, esc, kv, tabs, si } from '../dom';
import { fmtDate, fmtDuration } from '../../core/units';
import { INSTALLATIONS, INSTALLATION_BY_KIND } from '../../game/installations';
import type { InstallationKind } from '../../game/state';
import type { Material } from '../../ship/components';

const MATERIALS: Material[] = ['alloy', 'polymer', 'electronics', 'ceramics', 'rare-earths'];

export function registerStation(ui: UI) {
  const g = ui.game;
  ui.v.stTab ??= 'services';

  ui.panel({
    id: 'station', title: () => g.station()?.name ?? 'Station', icon: '⌂', dock: true, short: 'Station', live: 1500,
    visible: () => g.s.loc.mode === 'docked',
    render: () => {
      const st = g.station();
      if (!st) return '<p class="dim">Not docked. Station services are available while docked.</p>';
      const tab = ui.v.stTab;
      let h = `<p class="small">${esc(st.description)}</p>`;
      h += tabs(tab, [['services', 'Services'], ['market', 'Market'], ['contracts', 'Contracts']], 'st-tab');
      if (tab === 'services') {
        const has = (s: string) => st.services.includes(s as any);
        h += '<div class="grid2">';
        if (has('archive')) {
          const got = g.s.archives.includes(g.system.id);
          h += `<div class="card"><b>Timing archive</b><p class="small">${st.monitors?.length ?? 0} pulsar${(st.monitors?.length ?? 0) === 1 ? '' : 's'} in this station’s monitoring programme.</p>${got ? '<span class="good small">Downloaded</span>' : btn('Download archive', 'st-archive', '', 'primary')}</div>`;
        }
        if (has('refuel')) h += `<div class="card"><b>Refuel & life support</b><p class="small">Fill every tank and the oxygen reserve.</p>${btn('Refuel', 'st-refuel')}</div>`;
        if (has('repair')) h += `<div class="card"><b>Repair yard</b><p class="small">Restore every part to full health and clear wear (12 h).</p>${btn('Yard repair', 'st-repair')}</div>`;
        if (has('shipyard')) h += `<div class="card"><b>Shipyard</b><p class="small">Refit the Asterion: add, move or remove modules.</p>${btn('Open shipyard', 'panel', 'shipyard', 'primary')}</div>`;
        if (g.s.loc.systemId === 'anchor:halcyon') {
          const filed = g.s.story.flags.reportFiled;
          h += `<div class="card"><b>Survey Authority</b><p class="small">File your findings with the Authority.</p>${filed ? '<span class="good small">Report filed</span>' : btn('File report', 'st-report')}</div>`;
        }
        h += '</div>';
      }
      if (tab === 'market') {
        h += kv([['Credits', `${Math.floor(g.s.db.credits)} cr`], ['Spares', String(g.s.ship.spares)]]);
        h += `<table class="tbl"><tr><th>Material</th><th>Hold</th><th></th></tr>${MATERIALS.map((m) => `<tr><td>${m}</td><td>${Math.floor(g.s.materials[m])}</td><td>${btn('+10', 'st-buy', `${m}:10`, 'small')}${btn('+50', 'st-buy', `${m}:50`, 'small')}</td></tr>`).join('')}<tr><td>spare parts</td><td>${g.s.ship.spares}</td><td>${btn('+5', 'st-spares', '5', 'small')}${btn('+20', 'st-spares', '20', 'small')}</td></tr></table>`;
        h += `<p class="small dim">Regolith and ice from the surface go into the fabricator.</p>`;
      }
      if (tab === 'contracts') {
        const open = g.s.story.contracts.filter((c) => c.status === 'open');
        h += open.length ? open.map((c) => `<div class="card"><b>${esc(c.subjectName)}</b> · ${c.reward} cr<p class="small">${esc(c.text)}</p></div>`).join('') : '<p class="dim">No open contracts. New ones are posted monthly.</p>';
      }
      return h;
    },
  });

  ui.action('st-tab', (a) => { ui.v.stTab = a; });
  ui.action('st-archive', () => { const r = g.downloadArchive(); ui.result(r, r.ok ? `Archive downloaded: ${r.count} series.` : undefined); });
  ui.action('st-refuel', () => { const r = g.refuel(); ui.result(r, r.ok ? `Refuelled for ${r.cost} cr.` : undefined); });
  ui.action('st-repair', () => { const r = g.repairAllAtStation(); ui.result(r, r.ok ? `Yard repairs complete (${r.cost} cr).` : undefined); });
  ui.action('st-buy', (a) => { const [m, n] = a.split(':'); ui.result(g.buyMaterial(m as Material, Number(n))); });
  ui.action('st-spares', (a) => ui.result(g.buySpares(Number(a))));
  ui.action('st-report', () => ui.result(g.fileReport(), 'Report filed with the Survey Authority.'));

  // ---------------------------------------------------------------- installations
  ui.panel({
    id: 'installations', title: 'Installations', icon: '⛯', dock: true, short: 'Builds', live: 2000, wide: true,
    render: () => {
      const s = g.s;
      const here = s.installations.filter((i) => i.systemId === s.loc.systemId);
      const away = s.installations.filter((i) => i.systemId !== s.loc.systemId);
      let h = `<p class="small">Probes left: <b>${g.probesLeft()}</b> · Materials: ${MATERIALS.map((m) => `${m} ${Math.floor(s.materials[m])}`).join(' · ')} · ${Math.floor(s.db.credits)} cr</p>`;
      h += '<h3>Deploy here</h3><div class="grid2">';
      for (const d of INSTALLATIONS) {
        const cost = Object.entries(d.cost).map(([k, v]) => `${v} ${k}`).join(', ');
        h += `<div class="card"><b>${esc(d.name)}</b> <span class="tag">${d.placement}</span><p class="small">${esc(d.description)}</p><p class="small dim">${d.instruments.length ? 'Instruments: ' + d.instruments.join(', ') : 'No instruments'} · ${cost || (d.usesProbe ? 'one probe' : 'free')}${d.credits ? ` + ${d.credits} cr` : ''}</p>${btn('Deploy', 'inst-deploy', d.kind)}</div>`;
      }
      h += '</div>';
      const row = (i: (typeof s.installations)[number]) => {
        const d = INSTALLATION_BY_KIND.get(i.kind)!;
        const sys = g.galaxy.summaryById(i.systemId)?.name ?? i.systemId;
        return `<tr><td>${esc(i.name)}</td><td>${esc(sys)}</td><td>${(i.health * 100).toFixed(0)} %</td><td>${g.linked(i) ? '<span class="good">linked</span>' : '<span class="dim">out of contact</span>'}</td><td>${(i as any).pending?.length ?? 0}</td><td class="small dim">${d.instruments.join(', ')}</td><td class="small">${fmtDate(i.built, false)}</td></tr>`;
      };
      const head = '<tr><th>Name</th><th>System</th><th>Health</th><th>Link</th><th>Buffered</th><th>Instruments</th><th>Built</th></tr>';
      h += `<h3>In this system</h3>${here.length ? `<table class="tbl">${head}${here.map(row).join('')}</table>` : '<p class="dim small">None.</p>'}`;
      if (away.length) h += `<h3>Elsewhere</h3><table class="tbl">${head}${away.map(row).join('')}</table>`;
      h += `<div class="row">${btn('Sync buffered data', 'inst-sync')}${btn('Program a device', 'panel', 'programs')}</div>`;
      h += '<p class="small dim">Installations are programmable devices: open Programs and pick one as the target device. Data reaches your database while you are in the same system, or always through a relay.</p>';
      return h;
    },
  });
  ui.action('inst-deploy', (a) => ui.result(g.deploy(a as InstallationKind)));
  ui.action('inst-sync', () => { g.syncInstallations(); ui.toast('Installation buffers synchronised.', 'good'); });

  // ---------------------------------------------------------------- surface
  ui.panel({
    id: 'surface', title: 'Surface operations', icon: '⛰', live: 1500,
    render: () => {
      const s = g.s;
      const b = g.currentBody();
      if (s.loc.mode !== 'landed' || !b) {
        const canLand = s.loc.mode === 'orbit' && b;
        return `<p class="dim">${canLand ? `In orbit of ${esc(b!.name)}.` : 'Enter orbit of a body to land.'}</p>${canLand ? `<p class="small">${esc(b!.landingNote)}</p>${btn('Land', 'land', '', 'primary')}` : ''}`;
      }
      const site = s.loc.site ?? [0, 0];
      let h = kv([
        ['Body', esc(b.name)],
        ['Site', `${site[0].toFixed(1)}°, ${site[1].toFixed(1)}°`],
        ['Gravity', `${b.gravity.toFixed(2)} m/s²`],
        ['Surface temperature', `${Math.round(b.tSurface)} K`],
        ['Atmosphere', b.atmosphere ? `${si(b.atmosphere.pressure, 'bar')}, ${Object.entries(b.atmosphere.composition).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(', ')}` : 'none'],
        ['Samples aboard', String(s.db.samples.filter((x) => x.bodyId === b.id).length)],
      ]);
      h += `<div class="row">${btn('Collect rock', 'collect', 'rock')}${btn('Regolith', 'collect', 'regolith')}${b.tSurface < 273 ? btn('Ice core', 'collect', 'ice') : ''}${b.atmosphere ? btn('Air sample', 'collect', 'atmosphere') : ''}</div>`;
      h += `<div class="row">${btn('Installations', 'panel', 'installations')}${btn('Launch to orbit', 'launch', '', 'primary')}</div>`;
      h += `<p class="small dim">Walk with WASD, look with the mouse. Press E near a highlighted rock to sample it. Lander ascent takes about ${fmtDuration(3600)}.</p>`;
      return h;
    },
  });
}
