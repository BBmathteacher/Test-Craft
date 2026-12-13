// 数式の構文解析と厳密計算（有理数＋平方根の線形結合、x の多項式）。
// 対応範囲：整数・小数・分数・根号・指数（整数）・四則・1文字変数・等式。
// 範囲外は MathUnsupported を投げ、呼び出し側は「未対応（教員入力）」として扱う。

export class MathUnsupported extends Error {
  constructor(msg) { super(msg); this.name = 'MathUnsupported'; }
}

const LIMIT = 10n ** 30n;

// ---------- 有理数 ----------
const babs = (a) => (a < 0n ? -a : a);
function gcd(a, b) { a = babs(a); b = babs(b); while (b) [a, b] = [b, a % b]; return a; }

export class Q {
  constructor(n, d = 1n) {
    if (d === 0n) throw new MathUnsupported('0 による除算');
    if (d < 0n) { n = -n; d = -d; }
    const g = gcd(n, d) || 1n;
    this.n = n / g; this.d = d / g;
    if (babs(this.n) > LIMIT || this.d > LIMIT) throw new MathUnsupported('数値が大きすぎます');
  }
  static of(v) { return v instanceof Q ? v : new Q(BigInt(v)); }
  static parse(str) {
    const m = /^(\d+)(?:\.(\d+))?$/.exec(str);
    if (!m) throw new MathUnsupported('数値を読み取れません: ' + str);
    const frac = m[2] || '';
    return new Q(BigInt(m[1] + frac), 10n ** BigInt(frac.length));
  }
  add(o) { return new Q(this.n * o.d + o.n * this.d, this.d * o.d); }
  sub(o) { return new Q(this.n * o.d - o.n * this.d, this.d * o.d); }
  mul(o) { return new Q(this.n * o.n, this.d * o.d); }
  div(o) { return new Q(this.n * o.d, this.d * o.n); }
  neg() { return new Q(-this.n, this.d); }
  isZero() { return this.n === 0n; }
  eq(o) { return this.n === o.n && this.d === o.d; }
  sign() { return this.n > 0n ? 1 : this.n < 0n ? -1 : 0; }
  isInt() { return this.d === 1n; }
  toNumber() { return Number(this.n) / Number(this.d); }
  toString() { return this.d === 1n ? String(this.n) : `${this.n}/${this.d}`; }
}
const Q0 = new Q(0n), Q1 = new Q(1n);

// n = k^2 * r（r は平方因子なし）
export function squareFree(n) {
  if (n < 0n) throw new MathUnsupported('負の数の平方根');
  if (n > 10n ** 12n) throw new MathUnsupported('根号の中が大きすぎます');
  let k = 1n, r = n;
  for (let p = 2n; p * p <= r; p++) {
    while (r % (p * p) === 0n) { r /= p * p; k *= p; }
  }
  return [k, r];
}

// ---------- Σ c_r √r ----------
export class Surd {
  constructor(terms = new Map()) {
    this.t = new Map();
    for (const [r, c] of terms) if (!c.isZero()) this.t.set(r, c);
  }
  static rational(q) { return new Surd(new Map([[1n, q]])); }
  static int(v) { return Surd.rational(Q.of(v)); }
  terms() { return [...this.t.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)); }
  isRational() { return this.t.size === 0 || (this.t.size === 1 && this.t.has(1n)); }
  rational() { return this.t.get(1n) || Q0; }
  isZero() { return this.t.size === 0; }
  add(o) {
    const m = new Map(this.t);
    for (const [r, c] of o.t) m.set(r, (m.get(r) || Q0).add(c));
    return new Surd(m);
  }
  neg() { return new Surd(new Map([...this.t].map(([r, c]) => [r, c.neg()]))); }
  sub(o) { return this.add(o.neg()); }
  mul(o) {
    let out = new Surd();
    for (const [r1, c1] of this.t) for (const [r2, c2] of o.t) {
      const [k, r] = squareFree(r1 * r2);
      out = out.add(new Surd(new Map([[r, c1.mul(c2).mul(new Q(k))]])));
    }
    return out;
  }
  div(o) {
    if (o.isZero()) throw new MathUnsupported('0 による除算');
    const ts = o.terms();
    if (ts.length === 1) {
      const [r, c] = ts[0];
      // 1/(c√r) = √r/(c r)
      return this.mul(new Surd(new Map([[r, Q1.div(c.mul(new Q(r)))]])));
    }
    if (ts.length === 2 && ts[0][0] === 1n) {
      const [[, a], [r, b]] = ts;
      const conj = new Surd(new Map([[1n, a], [r, b.neg()]]));
      const den = a.mul(a).sub(b.mul(b).mul(new Q(r)));
      return this.mul(conj).mul(Surd.rational(Q1.div(den)));
    }
    throw new MathUnsupported('分母の有理化に未対応');
  }
  pow(n) {
    if (n < 0) return Surd.int(1).div(this.pow(-n));
    if (n > 64) throw new MathUnsupported('指数が大きすぎます');
    let out = Surd.int(1);
    for (let i = 0; i < n; i++) out = out.mul(this);
    return out;
  }
  sqrt() {
    if (!this.isRational()) throw new MathUnsupported('根号の中に根号');
    const q = this.rational();
    if (q.sign() < 0) throw new MathUnsupported('負の数の平方根');
    // √(n/d) = √(n d)/d
    const [k, r] = squareFree(q.n * q.d);
    return new Surd(new Map([[r, new Q(k, q.d)]]));
  }
  eq(o) { return this.sub(o).isZero(); }
  toNumber() { let s = 0; for (const [r, c] of this.t) s += c.toNumber() * Math.sqrt(Number(r)); return s; }
  // 標準表記： 3, -3/4, 2√3, -√2/3, (1+√5)/2
  toString() {
    if (this.isZero()) return '0';
    const ts = this.terms();
    let den = 1n;
    for (const [, c] of ts) den = (den * c.d) / gcd(den, c.d);
    const parts = ts.map(([r, c]) => {
      const k = (c.n * den) / c.d;
      const ak = babs(k);
      const body = r === 1n ? String(ak) : (ak === 1n ? '' : String(ak)) + '√' + r;
      return { neg: k < 0n, body };
    });
    let num = parts.map((p, i) => (p.neg ? '-' : i ? '+' : '') + p.body).join('');
    if (den === 1n) return num;
    if (parts.length > 1) num = '(' + num + ')';
    return num + '/' + den;
  }
}

// ---------- x の多項式（係数は Surd） ----------
export class Poly {
  constructor(c = []) { this.c = c.slice(); while (this.c.length && this.c[this.c.length - 1].isZero()) this.c.pop(); }
  static const(s) { return new Poly([s]); }
  static x() { return new Poly([Surd.int(0), Surd.int(1)]); }
  deg() { return this.c.length - 1; }
  at(i) { return this.c[i] || Surd.int(0); }
  add(o) { const n = Math.max(this.c.length, o.c.length); return new Poly(Array.from({ length: n }, (_, i) => this.at(i).add(o.at(i)))); }
  neg() { return new Poly(this.c.map((s) => s.neg())); }
  sub(o) { return this.add(o.neg()); }
  mul(o) {
    if (!this.c.length || !o.c.length) return new Poly();
    const out = Array.from({ length: this.c.length + o.c.length - 1 }, () => Surd.int(0));
    this.c.forEach((a, i) => o.c.forEach((b, j) => { out[i + j] = out[i + j].add(a.mul(b)); }));
    if (out.length > 9) throw new MathUnsupported('次数が高すぎます');
    return new Poly(out);
  }
  div(o) {
    if (o.deg() > 0) throw new MathUnsupported('多項式による除算');
    const d = o.at(0);
    return new Poly(this.c.map((s) => s.div(d)));
  }
  pow(n) { if (n < 0) throw new MathUnsupported('負の指数'); let r = Poly.const(Surd.int(1)); for (let i = 0; i < n; i++) r = r.mul(this); return r; }
  isConst() { return this.deg() <= 0; }
  value() { return this.at(0); }
  evalAt(s) { let r = Surd.int(0); for (let i = this.c.length - 1; i >= 0; i--) r = r.mul(s).add(this.c[i]); return r; }
}

// ---------- 字句・構文解析 ----------
export function normalizeInput(src) {
  let s = String(src ?? '');
  s = s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[＋]/g, '+').replace(/[−–―ー－]/g, '-').replace(/[×✕]/g, '*').replace(/[÷]/g, '/')
    .replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/[，、]/g, ',').replace(/[＝]/g, '=')
    .replace(/．/g, '.').replace(/[ｘ]/g, 'x').replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/\\left|\\right/g, '').replace(/\\times|\\cdot/g, '*').replace(/\\div/g, '/')
    .replace(/\$/g, '');
  // \frac{a}{b} → ((a)/(b)), \sqrt{a} → √(a)
  for (let guard = 0; guard < 50 && /\\(d?frac|sqrt)/.test(s); guard++) {
    s = s.replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '(($1)/($2))')
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)');
  }
  if (/\\/.test(s)) throw new MathUnsupported('未対応の LaTeX 命令');
  return s.replace(/[{]/g, '(').replace(/[}]/g, ')').replace(/\s+/g, '');
}

export function tokenize(src) {
  const s = normalizeInput(src);
  const out = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/[0-9.]/.test(ch)) {
      const m = /^\d+(\.\d+)?|^\.\d+/.exec(s.slice(i));
      if (!m) throw new MathUnsupported('数値の形式');
      out.push({ t: 'num', v: m[0].startsWith('.') ? '0' + m[0] : m[0] }); i += m[0].length; continue;
    }
    if (/[a-zA-Z]/.test(ch)) { out.push({ t: 'var', v: ch }); i++; continue; }
    if ('+-*/^()√=,±'.includes(ch)) { out.push({ t: 'op', v: ch }); i++; continue; }
    throw new MathUnsupported('未対応の文字: ' + ch);
  }
  return out;
}

// AST: {k:'num',v} {k:'var',v} {k:'neg',a} {k:'+'|'-'|'*'|'/'|'^',a,b} {k:'sqrt',a} {k:'paren',a}
export function parse(src) {
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i];
  const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
  function expr() {
    let node;
    if (isOp('-')) { i++; node = { k: 'neg', a: term() }; }
    else if (isOp('+')) { i++; node = term(); }
    else node = term();
    while (isOp('+') || isOp('-')) { const op = toks[i++].v; node = { k: op, a: node, b: term() }; }
    return node;
  }
  function startsAtom() {
    const p = peek();
    return p && (p.t === 'num' || p.t === 'var' || (p.t === 'op' && (p.v === '(' || p.v === '√')));
  }
  function term() {
    let node = power();
    for (;;) {
      if (isOp('*') || isOp('/')) { const op = toks[i++].v; node = { k: op, a: node, b: power() }; }
      else if (startsAtom()) node = { k: '*', a: node, b: power(), implicit: true };
      else return node;
    }
  }
  function power() {
    const base = atom();
    if (isOp('^')) {
      i++;
      let e;
      if (isOp('-')) { i++; e = { k: 'neg', a: atom() }; } else e = atom();
      return { k: '^', a: base, b: e };
    }
    return base;
  }
  function atom() {
    const p = toks[i++];
    if (!p) throw new MathUnsupported('式が途中で終わっています');
    if (p.t === 'num') return { k: 'num', v: p.v };
    if (p.t === 'var') return { k: 'var', v: p.v };
    if (p.v === '(') { const e = expr(); if (!isOp(')')) throw new MathUnsupported('括弧が閉じていません'); i++; return { k: 'paren', a: e }; }
    if (p.v === '√') { return { k: 'sqrt', a: atom() }; }
    if (p.v === '-') return { k: 'neg', a: power() };
    throw new MathUnsupported('式を読み取れません');
  }
  const node = expr();
  if (i !== toks.length) throw new MathUnsupported('式を読み取れません（余分な記号）');
  return node;
}

function intExponent(node) {
  const v = evalExact(node, {});
  if (!(v instanceof Surd) || !v.isRational() || !v.rational().isInt()) throw new MathUnsupported('指数は整数のみ');
  return Number(v.rational().n);
}

// 厳密計算：変数がなければ Surd、x があれば Poly を返す
export function evalExact(node, env = {}) {
  const lift = (v) => (v instanceof Poly ? v : Poly.const(v));
  const lower = (p) => (p.isConst() ? p.value() : p);
  const bin = (a, b, f, g) => (a instanceof Poly || b instanceof Poly ? lower(g(lift(a), lift(b))) : f(a, b));
  switch (node.k) {
    case 'num': return Surd.rational(Q.parse(node.v));
    case 'var':
      if (node.v in env) return env[node.v];
      if (node.v === 'x') return Poly.x();
      throw new MathUnsupported('未対応の文字: ' + node.v);
    case 'paren': return evalExact(node.a, env);
    case 'neg': { const a = evalExact(node.a, env); return a.neg(); }
    case '+': return bin(evalExact(node.a, env), evalExact(node.b, env), (a, b) => a.add(b), (a, b) => a.add(b));
    case '-': return bin(evalExact(node.a, env), evalExact(node.b, env), (a, b) => a.sub(b), (a, b) => a.sub(b));
    case '*': return bin(evalExact(node.a, env), evalExact(node.b, env), (a, b) => a.mul(b), (a, b) => a.mul(b));
    case '/': return bin(evalExact(node.a, env), evalExact(node.b, env), (a, b) => a.div(b), (a, b) => a.div(b));
    case '^': { const a = evalExact(node.a, env); return a.pow(intExponent(node.b)); }
    case 'sqrt': { const a = evalExact(node.a, env); if (a instanceof Poly) throw new MathUnsupported('根号の中に変数'); return a.sqrt(); }
    default: throw new MathUnsupported('未対応の構文');
  }
}

// 浮動小数点による別経路の計算（独立検算用。厳密計算のコードを共有しない）
export function evalFloat(node, env = {}) {
  const f = (n) => evalFloat(n, env);
  switch (node.k) {
    case 'num': return parseFloat(node.v);
    case 'var': if (node.v in env) return env[node.v]; throw new Error('未定義の変数 ' + node.v);
    case 'paren': return f(node.a);
    case 'neg': return -f(node.a);
    case '+': return f(node.a) + f(node.b);
    case '-': return f(node.a) - f(node.b);
    case '*': return f(node.a) * f(node.b);
    case '/': return f(node.a) / f(node.b);
    case '^': return Math.pow(f(node.a), f(node.b));
    case 'sqrt': return Math.sqrt(f(node.a));
    default: return NaN;
  }
}

export function toSource(node) {
  switch (node.k) {
    case 'num': case 'var': return node.v;
    case 'paren': return node.a.k === 'num' || node.a.k === 'var' ? toSource(node.a) : '(' + toSource(node.a) + ')';
    case 'neg': return '-' + toSource(node.a);
    case 'sqrt': return '√' + toSource(node.a);
    case '*': return node.implicit ? toSource(node.a) + toSource(node.b) : toSource(node.a) + '*' + toSource(node.b);
    default: return toSource(node.a) + node.k + toSource(node.b);
  }
}

// 数値リテラルを置換（類題生成用）
export function mapNumbers(node, fn) {
  if (node.k === 'num') return { ...node, v: fn(node.v) };
  const out = { ...node };
  if (node.a) out.a = mapNumbers(node.a, fn);
  if (node.b && node.k !== '^') out.b = mapNumbers(node.b, fn); // 指数は構造として据え置く
  return out;
}

export function evaluate(src) { return evalExact(parse(src)); }
export function sameValue(a, b) {
  try { const x = evaluate(a), y = evaluate(b); return x instanceof Surd && y instanceof Surd && x.eq(y); } catch { return false; }
}
