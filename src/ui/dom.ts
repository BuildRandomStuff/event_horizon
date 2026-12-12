/** Small DOM/string helpers for the HTML UI. */
export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function btn(label: string, act: string, arg = '', cls = '', title = ''): string {
  return `<button class="${cls}" data-act="${esc(act)}" data-arg="${esc(arg)}"${title ? ` title="${esc(title)}"` : ''}>${label}</button>`;
}

export function select(id: string, options: { value: string; label: string; group?: string }[], value?: string, act?: string): string {
  let html = `<select id="${id}"${act ? ` data-change="${act}"` : ''}>`;
  let group = '';
  for (const o of options) {
    if ((o.group ?? '') !== group) {
      if (group) html += '</optgroup>';
      group = o.group ?? '';
      if (group) html += `<optgroup label="${esc(group)}">`;
    }
    html += `<option value="${esc(o.value)}"${o.value === value ? ' selected' : ''}>${esc(o.label)}</option>`;
  }
  if (group) html += '</optgroup>';
  return html + '</select>';
}

export function bar(f: number, cls = ''): string {
  const p = Math.max(0, Math.min(1, f)) * 100;
  return `<span class="bar ${cls}"><span style="width:${p.toFixed(1)}%"></span></span>`;
}

export function tabs(current: string, list: [string, string][], act: string): string {
  return `<div class="tabs">${list.map(([id, label]) => `<button class="${id === current ? 'on' : ''}" data-act="${act}" data-arg="${id}">${label}</button>`).join('')}</div>`;
}

export function kv(rows: [string, string][]): string {
  return `<table class="kv">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('')}</table>`;
}

export function val(id: string): string {
  const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
  return el ? el.value : '';
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement, html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  parent?.appendChild(e);
  return e;
}

/** Number with SI prefix. */
export function si(v: number, unit = '', digits = 3): string {
  if (!isFinite(v)) return '∞';
  const a = Math.abs(v);
  const pre: [number, string][] = [[1e24, 'Y'], [1e21, 'Z'], [1e18, 'E'], [1e15, 'P'], [1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
  for (const [f, p] of pre) if (a >= f) return `${(v / f).toPrecision(digits)} ${p}${unit}`;
  return `${v.toPrecision(digits)} ${unit}`;
}
