/**
 * ASTRA — the Asterion's scientific procedure language.
 *
 * A small, forgiving, dynamically typed language for automating instruments,
 * probes and installations. Programs run cooperatively inside game time:
 * device actions (slewing, integrating, travelling) suspend the program until
 * the simulated time has elapsed, so a script can run for weeks while the
 * player does other things.
 *
 *   # Watch every pulsar within 60 ly, report timing anomalies
 *   let targets = catalog.find("pulsar", 60)
 *   for p in targets {
 *     telescope.point(p)
 *     let toa = telescope.observe("radio", 3600)
 *     if abs(toa.residual) > 5 * toa.sigma {
 *       report("Anomalous residual at " + p.name, toa)
 *     }
 *   }
 */

// ---------------------------------------------------------------- Lexer
export type TokType = 'num' | 'str' | 'id' | 'kw' | 'op' | 'nl' | 'eof';
export interface Token { type: TokType; value: string; line: number; col: number }

const KEYWORDS = new Set(['let', 'fn', 'if', 'else', 'while', 'for', 'in', 'return', 'break', 'continue', 'true', 'false', 'nil', 'and', 'or', 'not']);
const OPS = ['==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '+', '-', '*', '/', '%', '^', '<', '>', '=', '(', ')', '[', ']', '{', '}', ',', '.', ':', ';'];

export class AstraError extends Error {
  constructor(message: string, public line: number) {
    super(`line ${line}: ${message}`);
  }
}

export function lex(src: string): Token[] {
  const toks: Token[] = [];
  let i = 0, line = 1, col = 1;
  const push = (type: TokType, value: string) => toks.push({ type, value, line, col });
  while (i < src.length) {
    const c = src[i];
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '\n') { push('nl', '\n'); i++; line++; col = 1; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; col++; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i))!;
      push('num', m[0]); i += m[0].length; col += m[0].length; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) { const n = src[j + 1]; s += n === 'n' ? '\n' : n === 't' ? '\t' : n; j += 2; }
        else { if (src[j] === '\n') throw new AstraError('unterminated string', line); s += src[j++]; }
      }
      if (j >= src.length) throw new AstraError('unterminated string', line);
      push('str', s); col += j + 1 - i; i = j + 1; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      push(KEYWORDS.has(m[0]) ? 'kw' : 'id', m[0]); i += m[0].length; col += m[0].length; continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) { push('op', op); i += op.length; col += op.length; continue; }
    throw new AstraError(`unexpected character '${c}'`, line);
  }
  push('eof', '');
  return toks;
}

// ---------------------------------------------------------------- AST
export type Node =
  | { k: 'num'; v: number; line: number }
  | { k: 'str'; v: string; line: number }
  | { k: 'bool'; v: boolean; line: number }
  | { k: 'nil'; line: number }
  | { k: 'var'; name: string; line: number }
  | { k: 'list'; items: Node[]; line: number }
  | { k: 'map'; entries: [string, Node][]; line: number }
  | { k: 'unary'; op: string; e: Node; line: number }
  | { k: 'bin'; op: string; a: Node; b: Node; line: number }
  | { k: 'call'; f: Node; args: Node[]; line: number }
  | { k: 'member'; o: Node; name: string; line: number }
  | { k: 'index'; o: Node; i: Node; line: number }
  | { k: 'fnexpr'; params: string[]; body: Node[]; name?: string; line: number }
  | { k: 'let'; name: string; e: Node; line: number }
  | { k: 'assign'; target: Node; op: string; e: Node; line: number }
  | { k: 'expr'; e: Node; line: number }
  | { k: 'if'; c: Node; then: Node[]; else?: Node[]; line: number }
  | { k: 'while'; c: Node; body: Node[]; line: number }
  | { k: 'for'; name: string; iter: Node; body: Node[]; line: number }
  | { k: 'return'; e?: Node; line: number }
  | { k: 'break'; line: number }
  | { k: 'continue'; line: number };

// ---------------------------------------------------------------- Parser
export function parse(src: string): Node[] {
  const t = lex(src);
  let p = 0;
  const peek = () => t[p];
  const at = (type: TokType, value?: string) => t[p].type === type && (value === undefined || t[p].value === value);
  const eat = (type: TokType, value?: string) => {
    if (!at(type, value)) throw new AstraError(`expected ${value ?? type} but found '${t[p].value || t[p].type}'`, t[p].line);
    return t[p++];
  };
  const skipNl = () => { while (at('nl') || at('op', ';')) p++; };

  function block(): Node[] {
    eat('op', '{');
    const body: Node[] = [];
    skipNl();
    while (!at('op', '}')) {
      if (at('eof')) throw new AstraError('missing }', peek().line);
      body.push(statement());
      skipNl();
    }
    eat('op', '}');
    return body;
  }

  function statement(): Node {
    const tok = peek();
    const line = tok.line;
    if (at('kw', 'let')) {
      p++;
      const name = eat('id').value;
      eat('op', '=');
      return { k: 'let', name, e: expr(), line };
    }
    if (at('kw', 'fn') && t[p + 1]?.type === 'id') {
      p++;
      const name = eat('id').value;
      const params = paramList();
      return { k: 'let', name, e: { k: 'fnexpr', params, body: block(), name, line }, line };
    }
    if (at('kw', 'if')) return ifStmt();
    if (at('kw', 'while')) { p++; const c = expr(); return { k: 'while', c, body: block(), line }; }
    if (at('kw', 'for')) {
      p++;
      const name = eat('id').value;
      eat('kw', 'in');
      const iter = expr();
      return { k: 'for', name, iter, body: block(), line };
    }
    if (at('kw', 'return')) {
      p++;
      if (at('nl') || at('op', '}') || at('op', ';') || at('eof')) return { k: 'return', line };
      return { k: 'return', e: expr(), line };
    }
    if (at('kw', 'break')) { p++; return { k: 'break', line }; }
    if (at('kw', 'continue')) { p++; return { k: 'continue', line }; }
    const e = expr();
    if (at('op', '=') || at('op', '+=') || at('op', '-=') || at('op', '*=') || at('op', '/=')) {
      const op = t[p++].value;
      if (e.k !== 'var' && e.k !== 'member' && e.k !== 'index') throw new AstraError('cannot assign to this expression', line);
      return { k: 'assign', target: e, op, e: expr(), line };
    }
    return { k: 'expr', e, line };
  }

  function ifStmt(): Node {
    const line = peek().line;
    eat('kw', 'if');
    const c = expr();
    const then = block();
    let els: Node[] | undefined;
    const save = p;
    skipNl();
    if (at('kw', 'else')) {
      p++;
      if (at('kw', 'if')) els = [ifStmt()];
      else els = block();
    } else p = save;
    return { k: 'if', c, then, else: els, line };
  }

  function paramList(): string[] {
    eat('op', '(');
    const ps: string[] = [];
    while (!at('op', ')')) {
      ps.push(eat('id').value);
      if (!at('op', ')')) eat('op', ',');
    }
    eat('op', ')');
    return ps;
  }

  const PREC: Record<string, number> = { or: 1, and: 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '^': 8 };

  function expr(minPrec = 0): Node {
    let left = unary();
    for (;;) {
      const tok = peek();
      const op = tok.type === 'op' || (tok.type === 'kw' && (tok.value === 'and' || tok.value === 'or')) ? tok.value : '';
      const prec = PREC[op];
      if (prec === undefined || prec < minPrec) break;
      p++;
      const right = expr(op === '^' ? prec : prec + 1);
      left = { k: 'bin', op, a: left, b: right, line: tok.line };
    }
    return left;
  }

  function unary(): Node {
    const line = peek().line;
    if (at('op', '-')) { p++; return { k: 'unary', op: '-', e: expr(8), line }; } // -a^b == -(a^b)
    if (at('kw', 'not')) { p++; return { k: 'unary', op: 'not', e: unary(), line }; }
    return postfix(primary());
  }

  function postfix(e: Node): Node {
    for (;;) {
      const line = peek().line;
      if (at('op', '(')) {
        p++;
        const args: Node[] = [];
        skipNl();
        while (!at('op', ')')) { args.push(expr()); skipNl(); if (!at('op', ')')) { eat('op', ','); skipNl(); } }
        eat('op', ')');
        e = { k: 'call', f: e, args, line };
      } else if (at('op', '.')) { p++; e = { k: 'member', o: e, name: eat('id').value, line }; }
      else if (at('op', '[')) { p++; const i = expr(); eat('op', ']'); e = { k: 'index', o: e, i, line }; }
      else return e;
    }
  }

  function primary(): Node {
    const tok = peek();
    const line = tok.line;
    if (tok.type === 'num') { p++; return { k: 'num', v: parseFloat(tok.value), line }; }
    if (tok.type === 'str') { p++; return { k: 'str', v: tok.value, line }; }
    if (at('kw', 'true') || at('kw', 'false')) { p++; return { k: 'bool', v: tok.value === 'true', line }; }
    if (at('kw', 'nil')) { p++; return { k: 'nil', line }; }
    if (tok.type === 'id') { p++; return { k: 'var', name: tok.value, line }; }
    if (at('kw', 'fn')) { p++; const params = paramList(); return { k: 'fnexpr', params, body: block(), line }; }
    if (at('op', '(')) { p++; const e = expr(); eat('op', ')'); return e; }
    if (at('op', '[')) {
      p++;
      const items: Node[] = [];
      skipNl();
      while (!at('op', ']')) { items.push(expr()); skipNl(); if (!at('op', ']')) { eat('op', ','); skipNl(); } }
      eat('op', ']');
      return { k: 'list', items, line };
    }
    if (at('op', '{')) {
      p++;
      const entries: [string, Node][] = [];
      skipNl();
      while (!at('op', '}')) {
        const key = at('str') ? t[p++].value : eat('id').value;
        eat('op', ':');
        entries.push([key, expr()]);
        skipNl();
        if (!at('op', '}')) { eat('op', ','); skipNl(); }
      }
      eat('op', '}');
      return { k: 'map', entries, line };
    }
    throw new AstraError(`unexpected '${tok.value || tok.type}'`, line);
  }

  const prog: Node[] = [];
  skipNl();
  while (!at('eof')) { prog.push(statement()); skipNl(); }
  return prog;
}

// ---------------------------------------------------------------- Runtime values
export interface Closure { __closure: true; params: string[]; body: Node[]; env: Env; name?: string }
export interface Native { __native: true; name: string; fn: (args: any[], line: number) => any }
/** A device action that takes simulated time. */
export interface Pending { __pending: true; duration: number; resolve: () => any; label?: string }

export const native = (name: string, fn: (args: any[], line: number) => any): Native => ({ __native: true, name, fn });
export const pending = (duration: number, resolve: () => any, label?: string): Pending => ({ __pending: true, duration, resolve, label });
const isPending = (v: any): v is Pending => v && v.__pending === true;

export class Env {
  vars = new Map<string, any>();
  constructor(public parent?: Env) {}
  get(name: string, line: number): any {
    if (this.vars.has(name)) return this.vars.get(name);
    if (this.parent) return this.parent.get(name, line);
    throw new AstraError(`'${name}' is not defined`, line);
  }
  set(name: string, v: any, line: number): void {
    if (this.vars.has(name)) { this.vars.set(name, v); return; }
    if (this.parent) return this.parent.set(name, v, line);
    throw new AstraError(`'${name}' is not defined (use let)`, line);
  }
  define(name: string, v: any) { this.vars.set(name, v); }
}

class BreakSignal { }
class ContinueSignal { }
class ReturnSignal { constructor(public value: any) {} }

export type Yielded = { wait: number; label?: string } | { tick: true };

export function show(v: any): string {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(4) : String(Number(v.toPrecision(6)));
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return `[${v.map(show).join(', ')}]`;
  if (v.__closure) return `<fn ${v.name ?? 'anonymous'}>`;
  if (v.__native) return `<builtin ${v.name}>`;
  if (v.__target) return `<${v.kind} ${v.name}>`;
  if (typeof v === 'object') return `{${Object.entries(v).filter(([k]) => !k.startsWith('__')).map(([k, x]) => `${k}: ${show(x)}`).join(', ')}}`;
  return String(v);
}

const truthy = (v: any) => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';

export class Interpreter {
  ops = 0;
  constructor(public globals: Env, public opsPerTick = 500) {}

  *run(prog: Node[]): Generator<Yielded, any, void> {
    try {
      for (const s of prog) yield* this.exec(s, this.globals);
    } catch (e) {
      if (e instanceof ReturnSignal) return e.value;
      if (e instanceof BreakSignal || e instanceof ContinueSignal) throw new AstraError('break/continue outside a loop', 0);
      throw e;
    }
  }

  private *count(): Generator<Yielded, void, void> {
    if (++this.ops % this.opsPerTick === 0) yield { tick: true };
  }

  *exec(n: Node, env: Env): Generator<Yielded, void, void> {
    yield* this.count();
    switch (n.k) {
      case 'let': env.define(n.name, yield* this.eval(n.e, env)); return;
      case 'expr': yield* this.eval(n.e, env); return;
      case 'assign': {
        let v = yield* this.eval(n.e, env);
        if (n.op !== '=') {
          const cur = yield* this.eval(n.target, env);
          v = binop(n.op[0], cur, v, n.line);
        }
        if (n.target.k === 'var') env.set(n.target.name, v, n.line);
        else if (n.target.k === 'member') { const o = yield* this.eval(n.target.o, env); if (o === null || typeof o !== 'object') throw new AstraError('cannot set a field on this value', n.line); o[n.target.name] = v; }
        else if (n.target.k === 'index') { const o = yield* this.eval(n.target.o, env); const i = yield* this.eval(n.target.i, env); o[i] = v; }
        return;
      }
      case 'if': {
        const c = yield* this.eval(n.c, env);
        const body = truthy(c) ? n.then : n.else;
        if (body) { const e2 = new Env(env); for (const s of body) yield* this.exec(s, e2); }
        return;
      }
      case 'while': {
        while (truthy(yield* this.eval(n.c, env))) {
          try { const e2 = new Env(env); for (const s of n.body) yield* this.exec(s, e2); }
          catch (e) { if (e instanceof BreakSignal) break; if (e instanceof ContinueSignal) continue; throw e; }
          yield* this.count();
        }
        return;
      }
      case 'for': {
        const it = yield* this.eval(n.iter, env);
        const items = Array.isArray(it) ? it : typeof it === 'string' ? it.split('') : it && typeof it === 'object' ? Object.keys(it).filter((k) => !k.startsWith('__')) : null;
        if (!items) throw new AstraError('for … in needs a list, string or map', n.line);
        for (const x of items) {
          const e2 = new Env(env);
          e2.define(n.name, x);
          try { for (const s of n.body) yield* this.exec(s, e2); }
          catch (e) { if (e instanceof BreakSignal) break; if (e instanceof ContinueSignal) continue; throw e; }
        }
        return;
      }
      case 'return': throw new ReturnSignal(n.e ? yield* this.eval(n.e, env) : null);
      case 'break': throw new BreakSignal();
      case 'continue': throw new ContinueSignal();
    }
  }

  *eval(n: Node, env: Env): Generator<Yielded, any, void> {
    switch (n.k) {
      case 'num': case 'str': case 'bool': return n.v;
      case 'nil': return null;
      case 'var': return env.get(n.name, n.line);
      case 'list': { const out: any[] = []; for (const i of n.items) out.push(yield* this.eval(i, env)); return out; }
      case 'map': { const o: Record<string, any> = {}; for (const [k, e] of n.entries) o[k] = yield* this.eval(e, env); return o; }
      case 'unary': {
        const v = yield* this.eval(n.e, env);
        if (n.op === '-') { if (typeof v !== 'number') throw new AstraError('cannot negate a non-number', n.line); return -v; }
        return !truthy(v);
      }
      case 'bin': {
        if (n.op === 'and') { const a = yield* this.eval(n.a, env); return truthy(a) ? yield* this.eval(n.b, env) : a; }
        if (n.op === 'or') { const a = yield* this.eval(n.a, env); return truthy(a) ? a : yield* this.eval(n.b, env); }
        const a = yield* this.eval(n.a, env);
        const b = yield* this.eval(n.b, env);
        return binop(n.op, a, b, n.line);
      }
      case 'member': {
        const o = yield* this.eval(n.o, env);
        if (o === null || o === undefined) throw new AstraError(`cannot read '${n.name}' of nil`, n.line);
        if (Array.isArray(o) && n.name === 'length') return o.length;
        const v = o[n.name];
        if (v === undefined) throw new AstraError(`no field '${n.name}'`, n.line);
        return v;
      }
      case 'index': {
        const o = yield* this.eval(n.o, env);
        const i = yield* this.eval(n.i, env);
        if (o === null || o === undefined) throw new AstraError('cannot index nil', n.line);
        const v = Array.isArray(o) && typeof i === 'number' && i < 0 ? o[o.length + i] : o[i];
        return v === undefined ? null : v;
      }
      case 'fnexpr': return { __closure: true, params: n.params, body: n.body, env, name: n.name } as Closure;
      case 'call': {
        const f = yield* this.eval(n.f, env);
        const args: any[] = [];
        for (const a of n.args) args.push(yield* this.eval(a, env));
        return yield* this.call(f, args, n.line);
      }
    }
    throw new AstraError(`cannot evaluate ${(n as Node).k}`, (n as Node).line);
  }

  *call(f: any, args: any[], line: number): Generator<Yielded, any, void> {
    if (f && f.__native) {
      let r: any;
      try { r = (f as Native).fn(args, line); }
      catch (e) { if (e instanceof AstraError) throw e; throw new AstraError(String((e as Error).message ?? e), line); }
      if (isPending(r)) {
        if (r.duration > 0) yield { wait: r.duration, label: r.label };
        return r.resolve();
      }
      return r;
    }
    if (f && f.__closure) {
      const c = f as Closure;
      const e2 = new Env(c.env);
      c.params.forEach((p, i) => e2.define(p, args[i] ?? null));
      try { for (const s of c.body) yield* this.exec(s, e2); }
      catch (e) { if (e instanceof ReturnSignal) return e.value; throw e; }
      return null;
    }
    throw new AstraError(`${show(f)} is not a function`, line);
  }
}

function binop(op: string, a: any, b: any, line: number): any {
  switch (op) {
    case '+':
      if (typeof a === 'string' || typeof b === 'string') return show(a) + show(b);
      if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
      num(a, b, line); return a + b;
    case '-': num(a, b, line); return a - b;
    case '*': num(a, b, line); return a * b;
    case '/': num(a, b, line); if (b === 0) throw new AstraError('division by zero', line); return a / b;
    case '%': num(a, b, line); return ((a % b) + b) % b;
    case '^': num(a, b, line); return Math.pow(a, b);
    case '==': return eq(a, b);
    case '!=': return !eq(a, b);
    case '<': num(a, b, line); return a < b;
    case '<=': num(a, b, line); return a <= b;
    case '>': num(a, b, line); return a > b;
    case '>=': num(a, b, line); return a >= b;
  }
  throw new AstraError(`unknown operator ${op}`, line);
}

function num(a: any, b: any, line: number) {
  if (typeof a !== 'number' || typeof b !== 'number') throw new AstraError(`arithmetic needs numbers (got ${show(a)} and ${show(b)})`, line);
}

function eq(a: any, b: any): boolean {
  if (a && b && a.__target && b.__target) return a.id === b.id;
  return a === b;
}

/** Language built-ins that do not depend on the game. */
export function standardLibrary(env: Env, out: (s: string) => void) {
  const def = (n: string, f: (a: any[], l: number) => any) => env.define(n, native(n, f));
  def('print', (a) => { out(a.map(show).join(' ')); return null; });
  def('len', (a) => (Array.isArray(a[0]) || typeof a[0] === 'string' ? a[0].length : a[0] && typeof a[0] === 'object' ? Object.keys(a[0]).length : 0));
  def('range', (a) => { const [s, e, st] = a.length === 1 ? [0, a[0], 1] : [a[0], a[1], a[2] ?? 1]; const r: number[] = []; for (let i = s; st > 0 ? i < e : i > e; i += st) { r.push(i); if (r.length > 1e5) break; } return r; });
  for (const fn of ['abs', 'sqrt', 'floor', 'ceil', 'round', 'sin', 'cos', 'tan', 'atan', 'exp', 'log10'] as const) def(fn, (a) => (Math as any)[fn](a[0]));
  def('ln', (a) => Math.log(a[0]));
  def('atan2', (a) => Math.atan2(a[0], a[1]));
  def('min', (a) => Math.min(...(Array.isArray(a[0]) ? a[0] : a)));
  def('max', (a) => Math.max(...(Array.isArray(a[0]) ? a[0] : a)));
  def('sum', (a) => (a[0] as number[]).reduce((x, y) => x + y, 0));
  def('mean', (a) => (a[0] as number[]).reduce((x, y) => x + y, 0) / Math.max(1, a[0].length));
  def('str', (a) => show(a[0]));
  def('num', (a) => Number(a[0]));
  def('push', (a) => { a[0].push(a[1]); return a[0]; });
  def('keys', (a) => Object.keys(a[0] ?? {}).filter((k) => !k.startsWith('__')));
  def('contains', (a) => (Array.isArray(a[0]) ? a[0].some((x: any) => eq(x, a[1])) : typeof a[0] === 'string' ? a[0].includes(a[1]) : a[1] in (a[0] ?? {})));
  def('format', (a) => (typeof a[0] === 'number' ? a[0].toPrecision(a[1] ?? 4) : show(a[0])));
  def('sort', (a) => [...a[0]].sort((x: any, y: any) => (a[1] ? (x[a[1]] > y[a[1]] ? 1 : -1) : x > y ? 1 : -1)));
  env.define('pi', Math.PI);
  env.define('c', 299792458);
  env.define('G', 6.674e-11);
}
