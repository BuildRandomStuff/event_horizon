/** Comms (messages, mission log, contracts, journal) and the ELIAS console. */
import type { UI } from '../ui';
import { btn, bar, esc, kv, tabs } from '../dom';
import { fmtDate } from '../../core/units';
import { EXPLAIN } from '../../elias/dialogue';

export function registerCrew(ui: UI) {
  const g = ui.game;
  ui.v.commsTab ??= 'messages';

  ui.panel({
    id: 'comms', title: 'Comms & log', icon: '✉', key: 'j', dock: true, short: 'Messages', live: 1500, wide: true,
    render: () => {
      const tab = ui.v.commsTab;
      let h = tabs(tab, [['messages', 'Messages'], ['mission', 'Mission'], ['contracts', 'Contracts'], ['journal', 'Journal'], ['network', 'Network']], 'comms-tab');
      if (tab === 'messages') h += messages(ui);
      if (tab === 'mission') h += mission(ui);
      if (tab === 'contracts') h += contracts(ui);
      if (tab === 'journal') h += journal(ui);
      if (tab === 'network') h += network(ui);
      return h;
    },
  });
  ui.panel({ id: 'journal', title: 'Personal terminal', icon: '✉', render: () => messages(ui), live: 1500, wide: true });
  ui.panel({ id: 'story', title: 'Mission log', icon: '☰', render: () => mission(ui), live: 1500 });

  ui.action('comms-tab', (a) => { ui.v.commsTab = a; });
  ui.action('msg-open', (a) => { ui.v.msgId = a; const m = g.s.messages.find((x) => x.id === a); if (m) m.read = true; });
  ui.action('note-add', () => {
    const ta = document.getElementById('note-text') as HTMLTextAreaElement | null;
    const text = ta?.value.trim();
    if (!text) return;
    g.s.db.notes.push({ id: 'note' + Date.now(), t: g.s.t, text, links: [], author: g.s.playerName });
    if (ta) ta.value = '';
  });
  ui.action('chat', () => {
    const inp = document.getElementById('chat-text') as HTMLInputElement | null;
    if (inp?.value.trim()) { ui.services.net?.chat(inp.value.trim()); inp.value = ''; }
  });

  // ---------------------------------------------------------------- ELIAS
  ui.panel({
    id: 'elias', title: 'ELIAS', icon: '◐', dock: true, short: 'ELIAS', live: 1000, wide: true,
    render: () => {
      const e = g.s.elias;
      if (!e.alive) return archiveView(ui);
      const topics = g.topics();
      const conv = g.speech.slice(-14);
      let h = `<div class="split"><div>`;
      h += `<div class="chat scroll">${conv.map((s) => `<div class="line ${s.who === 'ELIAS' ? 'elias' : 'you'}"><b>${esc(s.who === 'ELIAS' ? 'ELIAS' : s.who)}</b> ${esc(s.text)}</div>`).join('') || '<p class="dim">ELIAS is listening.</p>'}</div>`;
      h += `<div class="topics">${topics.map((t) => btn(esc(t.label), 'talk', t.id, 'topic')).join('')}</div>`;
      const remote = ui.services.elias;
      if (remote?.available) h += `<div class="row"><input id="elias-say" placeholder="Say anything to ELIAS…" maxlength="600" style="flex:1" onkeydown="if(event.key==='Enter'){event.preventDefault();this.nextElementSibling.click()}">${btn(remote.busy ? '…' : 'Say', 'elias-say', '', 'primary')}</div>`;
      if (ui.v.explain) h += `<div class="topics">${Object.entries(EXPLAIN).map(([k, v]) => btn(esc(v.label), 'talk-explain', k, 'topic small')).join('')}</div>`;
      h += `</div><div>`;
      h += kv([
        ['Mood', `<span class="mood-${e.mood}">${e.mood}</span>`],
        ['Rapport', bar(e.rapport, 'good')],
        ['Trust', bar(e.trust)],
        ['Current task', esc(e.task?.label ?? (e.follow ? 'Following you' : 'Idle'))],
        ['Queued', String(e.queue.length)],
        ['Sync faults logged', String(e.syncLog.length)],
      ]);
      h += `<div class="row">${btn(e.follow ? 'Stop following me' : 'Follow me', 'elias-follow')}${btn('Calibrate instruments', 'elias-calibrate')}</div>`;
      const mem = [...e.memories].sort((a, b) => b.weight - a.weight).slice(0, 6);
      if (mem.length) h += `<h3>What he remembers</h3>${mem.map((m) => `<div class="small mem"><span class="dim">${fmtDate(m.t, false)}</span> ${esc(m.text)}</div>`).join('')}`;
      return h + '</div></div>';
    },
  });
  ui.panel({ id: 'archive', title: 'ELIAS — archive', icon: '◐', render: () => archiveView(ui), wide: true });

  ui.action('talk', (a) => {
    g.speech.push({ t: g.s.t, who: g.s.playerName, text: g.topics().find((t) => t.id === a)?.label ?? a });
    if (a === 'explain') { ui.v.explain = true; g.talk('explain'); return; }
    ui.v.explain = false;
    g.talk(a);
  });
  ui.action('talk-explain', (a) => { g.speech.push({ t: g.s.t, who: g.s.playerName, text: `Explain: ${EXPLAIN[a]?.label}` }); g.talk('explain', a); ui.v.explain = false; });
  ui.action('elias-say', () => {
    const inp = document.getElementById('elias-say') as HTMLInputElement | null;
    const text = inp?.value.trim();
    const remote = ui.services.elias;
    if (!text || !remote || remote.busy) return;
    if (inp) inp.value = '';
    g.speech.push({ t: g.s.t, who: g.s.playerName, text });
    remote.ask(text).then((reply) => { g.speak('ELIAS', reply); ui.refresh(true); }).catch((err) => { ui.toast(`ELIAS (remote): ${(err as Error).message}. Using the built-in topics.`, 'warn'); ui.refresh(true); });
  });
  ui.action('elias-follow', () => { g.s.elias.follow = !g.s.elias.follow; g.speak('ELIAS', g.s.elias.follow ? 'Right behind you.' : 'I’ll get back to my work, then.'); });
  ui.action('elias-restore', () => { g.speak('ELIAS (archive)', g.restoreElias()); });
}

function archiveView(ui: UI): string {
  const g = ui.game;
  const e = g.s.elias;
  const a = g.readEliasArchive();
  let h = '';
  if (!e.alive) h += `<p class="dim">ELIAS is gone. The cradle holds a body with a dark visor, and an archive he wrote for you.</p>`;
  if (a.finalMessage) h += `<h3>Final message</h3><pre class="report">${esc(a.finalMessage)}</pre>`;
  h += `<h3>Archive</h3>${a.archive.length ? a.archive.map((x) => `<details><summary>${esc(x.title)} <span class="dim small">${fmtDate(x.t, false)}</span></summary><p>${esc(x.text)}</p></details>`).join('') : '<p class="dim">Empty.</p>'}`;
  if (!e.alive) h += `<div class="row">${btn('Attempt restoration from the archive', 'elias-restore', '', 'ghost')}</div>`;
  return h;
}

function messages(ui: UI): string {
  const g = ui.game;
  const list = [...g.s.messages].reverse();
  const cur = list.find((m) => m.id === ui.v.msgId) ?? list[0];
  if (cur && !cur.read) cur.read = true;
  let h = `<div class="split"><div class="list msgs scroll">${list.map((m) => `<div class="item${m === cur ? ' sel' : ''}${m.read ? '' : ' unread'}" data-act="msg-open" data-arg="${m.id}"><b>${esc(m.subject)}</b><br><span class="small dim">${esc(m.from)} · ${fmtDate(m.t, false)}</span></div>`).join('') || '<p class="dim">No messages.</p>'}</div><div>`;
  if (cur) h += `<h3>${esc(cur.subject)}</h3><p class="small dim">From ${esc(cur.from)} · ${fmtDate(cur.t)}</p><div class="msg">${esc(cur.body).replace(/\n/g, '<br>')}</div>`;
  return h + '</div></div>';
}

function mission(ui: UI): string {
  const g = ui.game;
  const st = g.s.story;
  const v = g.storyView();
  let h = '';
  for (const ch of g.chapters()) {
    const done = st.completed.includes(ch.id);
    const cur = st.chapter === ch.id && !st.ended;
    if (!done && !cur) { h += `<div class="chapter locked"><span class="dim">Act ${ch.act} · ${'█'.repeat(Math.min(14, ch.title.length))}</span></div>`; continue; }
    h += `<div class="chapter${cur ? ' current' : ''}"><b>Act ${ch.act} · ${esc(ch.title)}</b>${done ? ' <span class="good small">complete</span>' : ''}`;
    if (cur) {
      h += '<ul class="objectives">';
      for (const o of ch.objectives) {
        const ok = (st.done[ch.id] ?? []).includes(o.id);
        h += `<li class="${ok ? 'done' : ''}">${ok ? '✓' : '○'} ${esc(o.text)}${o.optional ? ' <span class="dim small">(optional)</span>' : ''}${!ok && o.progress ? ` <span class="dim small">${esc(o.progress(v))}</span>` : ''}${!ok && o.hint ? `<div class="hint small">${esc(o.hint)}</div>` : ''}</li>`;
      }
      h += '</ul>';
    }
    h += '</div>';
  }
  if (st.ended) h += '<div class="card good">The main story is complete. The Reach is still open.</div>';
  return `<div class="scroll">${h}</div>`;
}

function contracts(ui: UI): string {
  const cs = ui.game.s.story.contracts;
  if (!cs.length) return '<p class="dim">No contracts. Station contract offices post survey work when you dock.</p>';
  return `<div class="scroll">${[...cs].reverse().map((c) => `<div class="card${c.status === 'done' ? ' dim' : ''}"><b>${esc(c.subjectName)}</b> <span class="small">${c.status === 'done' ? '<span class="good">fulfilled</span>' : `${c.reward} cr`}</span><p class="small">${esc(c.text)}</p><p class="small dim">Propose the matching hypothesis and confirm or refute it.</p></div>`).join('')}</div>`;
}

function journal(ui: UI): string {
  const g = ui.game;
  let h = `<textarea id="note-text" rows="3" placeholder="Write a note…"></textarea>${btn('Add note', 'note-add', '', 'primary')}`;
  h += `<div class="scroll">${[...g.s.db.notes].reverse().map((n) => `<div class="card small"><span class="dim">${fmtDate(n.t)} · ${esc(n.author)}</span><br>${esc(n.text).replace(/\n/g, '<br>')}</div>`).join('')}`;
  h += `<h3>Ship notices</h3>${[...g.notices].reverse().slice(0, 40).map((n) => `<div class="small ${n.kind}">${fmtDate(n.t)} — ${esc(n.text)}</div>`).join('')}</div>`;
  return h;
}

function network(ui: UI): string {
  const net = ui.services.net;
  if (!net) return '<p class="dim">Multiplayer is not available in this build.</p>';
  let h = kv([['Status', esc(net.status)], ['Organisation', esc(net.org ?? '—')], ['Online', net.peers.map((p) => `${esc(p.name)} <span class="dim small">${esc(p.system)}</span>`).join(', ') || '—']]);
  if (!net.connected) return h + '<p class="small dim">Connect in Settings → Multiplayer.</p>';
  h += `<div class="chat scroll">${net.log.slice(-40).map((l) => `<div class="line"><b>${esc(l.from)}</b> ${esc(l.text)}</div>`).join('')}</div><div class="row"><input id="chat-text" placeholder="Message everyone on the network" style="flex:1">${btn('Send', 'chat', '', 'primary')}</div>`;
  return h;
}
