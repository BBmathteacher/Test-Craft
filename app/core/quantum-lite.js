// QUANTUM 未接続時のローカル代替エンジン（ブラウザ内・外部送信なし）。
// 対応：数値計算・式の値・一次方程式・二次方程式（実数解）。範囲外は 'unsupported' を返し、教員が入力する。
// 検算は「厳密計算（有理数＋根号）」と「浮動小数点による代入・再計算」の別経路で行う。
import { parse, evalExact, evalFloat, mapNumbers, toSource, Surd, Poly, MathUnsupported } from './math-expr.js';
import { seededRandom } from './hash.js';

export const ENGINE = 'quantum-lite';
export const ENGINE_VERSION = '1.0.0';
const EPS = 1e-9;

const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= EPS * Math.max(1, Math.abs(a), Math.abs(b));

// 問題の数式部分を取り出す：math 欄を優先。「x=2; x^2+1」は式の値
export function extractTask(problem) {
  let src = String(problem.math || '').trim();
  if (!src) {
    const m = /[:：。]\s*([0-9a-zA-Z√^()+\-−*/×÷=.,²³ ]+)\s*$/.exec(String(problem.text || ''));
    if (m) src = m[1];
  }
  if (!src) return { kind: 'unsupported', reason: '数式が入力されていません' };
  const sub = /^\s*([a-z])\s*=\s*([^;；]+)[;；](.+)$/.exec(src);
  if (sub) return { kind: 'value', variable: sub[1], at: sub[2], expr: sub[3], source: src };
  if (src.includes('=')) {
    const [lhs, rhs, extra] = src.split('=');
    if (extra !== undefined) return { kind: 'unsupported', reason: '等号が複数あります' };
    return { kind: 'equation', lhs, rhs, source: src };
  }
  return { kind: 'compute', expr: src, source: src };
}

function ratPoly(p) {
  return p.c.map((s) => { if (!s.isRational()) throw new MathUnsupported('係数に根号を含む方程式'); return s.rational(); });
}

function solveEquation(lhs, rhs) {
  let f = evalExact(parse(lhs)); let g = evalExact(parse(rhs));
  if (!(f instanceof Poly)) f = Poly.const(f);
  if (!(g instanceof Poly)) g = Poly.const(g);
  const p = f.sub(g);
  const c = ratPoly(p);
  if (p.deg() === 1) {
    const root = Surd.rational(c[0].neg().div(c[1]));
    return { kind: 'linear', roots: [root] };
  }
  if (p.deg() === 2) {
    const [c0, c1, c2] = c;
    const D = c1.mul(c1).sub(c2.mul(c0).mul(Surd.int(4).rational()));
    if (D.sign() < 0) throw new MathUnsupported('実数解をもたない二次方程式');
    const sq = Surd.rational(D).sqrt();
    const den = Surd.rational(c2.mul(Surd.int(2).rational()));
    const mb = Surd.rational(c1.neg());
    const r1 = mb.sub(sq).div(den), r2 = mb.add(sq).div(den);
    const roots = D.isZero() ? [r1] : [r1, r2].sort((a, b) => a.toNumber() - b.toNumber());
    return { kind: 'quadratic', roots };
  }
  throw new MathUnsupported('一次・二次以外の方程式');
}

function answerString(task, value) {
  if (task.kind === 'linear' || task.kind === 'quadratic') return value.map((r) => 'x=' + r.toString()).join(', ').replace(/, x=/g, ', ');
  return value.toString();
}

// 原題・類題に共通の「解く」処理
export function solve(task) {
  if (task.kind === 'compute') {
    const v = evalExact(parse(task.expr));
    if (!(v instanceof Surd)) throw new MathUnsupported('文字を含む式の計算（展開・因数分解）は未対応');
    return { kind: 'compute', value: v, answer: v.toString(), steps: [`${task.expr} = ${v.toString()}`] };
  }
  if (task.kind === 'value') {
    const at = evalExact(parse(task.at));
    if (!(at instanceof Surd)) throw new MathUnsupported('代入する値を読み取れません');
    const v = evalExact(parse(task.expr), { [task.variable]: at });
    if (!(v instanceof Surd)) throw new MathUnsupported('式の値を計算できません');
    return { kind: 'value', value: v, answer: v.toString(), steps: [`${task.variable} = ${task.at} を代入`, `${task.expr} = ${v.toString()}`] };
  }
  if (task.kind === 'equation') {
    const r = solveEquation(task.lhs, task.rhs);
    const ans = answerString(r, r.roots);
    return { kind: r.kind, value: r.roots, answer: ans, steps: [r.kind === 'linear' ? '移項して x の係数で割る' : '解の公式を用いる', ans] };
  }
  throw new MathUnsupported(task.reason || '未対応の問題形式');
}

// 独立検算：答の文字列を読み直し、浮動小数点で代入・再計算して確認する
export function verify(task, answer) {
  try {
    if (task.kind === 'compute' || task.kind === 'value') {
      const env = task.kind === 'value' ? { [task.variable]: evalFloat(parse(task.at)) } : {};
      const expected = evalFloat(parse(task.expr), env);
      const got = evalFloat(parse(answer));
      return close(expected, got)
        ? { status: 'pass', method: 'float-recompute', detail: `再計算 ${expected} と一致` }
        : { status: 'fail', method: 'float-recompute', detail: `再計算 ${expected} と答 ${got} が不一致` };
    }
    if (task.kind === 'equation') {
      const roots = answer.replace(/x\s*=/g, '').split(',').map((s) => evalFloat(parse(s.trim())));
      const L = parse(task.lhs), R = parse(task.rhs);
      const f = (x) => evalFloat(L, { x }) - evalFloat(R, { x });
      for (const r of roots) if (!close(f(r) + 1, 1) && Math.abs(f(r)) > 1e-7) return { status: 'fail', method: 'substitution', detail: `x=${r} を代入すると成り立たない` };
      // 解の個数：3点の値から係数を復元して判別式で確認（厳密計算とは別経路）
      const f0 = f(0), f1 = f(1), fm = f(-1), f2 = f(2);
      const a = (f1 + fm) / 2 - f0, b = (f1 - fm) / 2;
      const cubicCheck = f2 - (4 * a + 2 * b + f0);
      if (Math.abs(cubicCheck) > 1e-6) return { status: 'fail', method: 'substitution', detail: '二次以下と確認できない' };
      let count;
      if (Math.abs(a) < 1e-12) count = Math.abs(b) < 1e-12 ? -1 : 1;
      else { const D = b * b - 4 * a * f0; count = Math.abs(D) < 1e-9 ? 1 : D > 0 ? 2 : 0; }
      if (count !== roots.length || new Set(roots.map((r) => r.toFixed(9))).size !== roots.length) return { status: 'fail', method: 'root-count', detail: `解の個数 ${count} と答の個数 ${roots.length} が不一致` };
      return { status: 'pass', method: 'substitution+root-count', detail: `${roots.length}個の解を代入して確認` };
    }
  } catch (e) {
    return { status: 'fail', method: 'error', detail: String(e.message || e) };
  }
  return { status: 'unsupported', method: 'none', detail: '検算の対象外' };
}

function shapeOf(kind, value) {
  const one = (v) => (v.isRational() ? (v.rational().isInt() ? 'int' : 'rat') : 'surd' + v.t.size + (v.terms().every(([, q]) => q.isInt()) ? 'i' : 'f'));
  return Array.isArray(value) ? kind + ':' + value.map(one).join(',') : kind + ':' + one(value);
}

function niceEnough(value) {
  const ok = (v) => [...v.t.values()].every((q) => q.d <= 60n && (q.n < 0n ? -q.n : q.n) <= 9999n);
  return Array.isArray(value) ? value.every(ok) : ok(value);
}

function perturbSource(src, rand) {
  const node = parse(src);
  return toSource(mapNumbers(node, (v) => {
    if (v.includes('.')) return v;
    const n = Number(v);
    if (n <= 1) return v; // 0 と 1 は構造を保つため据え置き
    const span = Math.max(2, Math.min(9, Math.round(n / 2)));
    let m = n;
    for (let k = 0; k < 5 && m === n; k++) m = Math.max(2, n + Math.round((rand() * 2 - 1) * span));
    return String(m);
  }));
}

// 類題として不自然な数値（√4 のような平方数の根号、約分できる分数）を除く
function awkward(src) {
  let bad = false;
  const walk = (n) => {
    if (!n || bad) return;
    if (n.k === 'sqrt' && n.a.k === 'num') { const v = Number(n.a.v); if (Number.isInteger(Math.sqrt(v))) bad = true; }
    if (n.k === '/' && n.a.k === 'num' && n.b.k === 'num') {
      const a = Number(n.a.v), b = Number(n.b.v);
      const g = (x, y) => (y ? g(y, x % y) : x);
      if (b <= 1 || g(a, b) !== 1) bad = true;
    }
    walk(n.a); walk(n.b);
  };
  const strip = (n) => (n && n.k === 'paren' ? strip(n.a) : n);
  const norm = (n) => { if (!n || typeof n !== 'object') return n; const o = { ...n }; if (o.a) o.a = norm(strip(o.a)); if (o.b) o.b = norm(strip(o.b)); return o; };
  for (const part of src.split(/[=;]/)) { try { walk(norm(parse(part))); } catch { return true; } }
  return bad;
}

function variantTask(task, rand) {
  if (task.kind === 'compute') return { ...task, expr: perturbSource(task.expr, rand) };
  if (task.kind === 'value') return { ...task, at: perturbSource(task.at, rand), expr: perturbSource(task.expr, rand) };
  if (task.kind === 'equation') return { ...task, lhs: perturbSource(task.lhs, rand), rhs: perturbSource(task.rhs, rand) };
  return null;
}

function taskSource(t) {
  if (t.kind === 'value') return `${t.variable}=${t.at}; ${t.expr}`;
  if (t.kind === 'equation') return `${t.lhs}=${t.rhs}`;
  return t.expr;
}

// 類題：原題と同じ構造・同じ答の型（整数／分数／根号）・異なる答
export function makeVariants(task, original, seed, count = 2) {
  const rand = seededRandom(seed);
  const out = [];
  const seen = new Set([original.answer, taskSource(task)]);
  const shape = shapeOf(original.kind, original.value);
  for (let tries = 0; tries < 400 && out.length < count; tries++) {
    const vt = variantTask(task, rand);
    if (!vt) break;
    const src = taskSource(vt);
    if (seen.has(src) || (awkward(src) && !awkward(taskSource(task)))) continue;
    let sol;
    try { sol = solve(vt); } catch { continue; }
    if (shapeOf(sol.kind, sol.value) !== shape || !niceEnough(sol.value) || seen.has(sol.answer)) continue;
    const verification = verify(vt, sol.answer);
    if (verification.status !== 'pass') continue;
    seen.add(src); seen.add(sol.answer);
    out.push({ role: out.length === 0 ? 'retest' : 'spare', math: src, modelAnswer: sol.answer, steps: sol.steps, verification });
  }
  return out;
}

// QUANTUM ジョブ契約（testcraft-v1）と同じ形の結果を返す
export function runJob(job, problem) {
  const base = { schema: 'testcraft-quantum-v1', jobId: job.jobId, problemId: job.problemId, revisionId: job.revisionId, engine: ENGINE, engineVersion: ENGINE_VERSION, finishedAt: Date.now() };
  const task = extractTask(problem);
  if (task.kind === 'unsupported') return { ...base, status: 'unsupported', reason: task.reason, verification: { status: 'unsupported', method: 'none', detail: task.reason }, variants: [] };
  let original;
  try { original = solve(task); } catch (e) {
    return { ...base, status: 'unsupported', reason: e.message, verification: { status: 'unsupported', method: 'none', detail: e.message }, variants: [] };
  }
  const verification = verify(task, original.answer);
  const result = { ...base, status: 'done', problemKind: original.kind, modelAnswer: original.answer, steps: original.steps, verification };
  if (job.kind === 'model-answer') return { ...result, variants: [] };
  const variants = makeVariants(task, original, job.jobId).map((v) => ({ ...v, text: problem.text }));
  return { ...result, variants };
}
