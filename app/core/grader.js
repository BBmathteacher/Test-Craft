// 自動採点：共通テスト型の配点グループ単位で採点し、部分点を合計する。
// 採点できない答案は 0 点にせず status:'review'（要確認）とする。
import { CELL_CHARS } from './answer-format.js';
import { digest } from './hash.js';

export const GRADER_VERSION = 'tc-grader-1';

function tupleOf(cells, values) { return cells.map((c) => values[c] ?? '').join('|'); }

function keyTuples(group, template) {
  const list = [tupleOf(group.cells, template.key)];
  for (const alt of template.alternatives || []) {
    if (alt.group === group.id && alt.values) list.push(tupleOf(group.cells, alt.values));
  }
  return list;
}

// 1問の採点
export function gradeQuestion(template, answer) {
  const reasons = [];
  if (!template || !template.key || !Array.isArray(template.groups)) {
    return { status: 'review', earned: null, max: null, groups: [], reasons: ['解答欄・正答が設定されていません'] };
  }
  const values = answer && typeof answer === 'object' ? answer : {};
  const max = template.groups.reduce((s, g) => s + Number(g.points || 0), 0);
  // 不正な文字・未知の空欄は採点不能（要確認）
  for (const [cell, v] of Object.entries(values)) {
    if (!template.cells.includes(cell)) reasons.push(`未知の空欄 ${cell}`);
    else if (v !== '' && v != null && !CELL_CHARS.includes(v)) reasons.push(`空欄${cell}に採点できない入力`);
  }
  if (reasons.length) return { status: 'review', earned: null, max, groups: [], reasons };

  const unorderedOf = new Map();
  for (const u of template.unordered || []) { const set = Array.isArray(u) ? u : u.groups; for (const gid of set) unorderedOf.set(gid, set); }
  const results = new Map();
  const handled = new Set();
  for (const g of template.groups) {
    if (handled.has(g.id)) continue;
    const set = unorderedOf.get(g.id);
    if (set) {
      // 順不同：生徒の各組を、未使用の正答の組と照合する
      const groups = set.map((id) => template.groups.find((x) => x.id === id)).filter(Boolean);
      const pool = groups.map((x) => keyTuples(x, template));
      const used = new Set();
      for (const x of groups) {
        const t = tupleOf(x.cells, values);
        const blank = x.cells.some((c) => !values[c]);
        let hit = -1;
        if (!blank) hit = pool.findIndex((cands, i) => !used.has(i) && cands.includes(t));
        if (hit >= 0) used.add(hit);
        results.set(x.id, { id: x.id, correct: hit >= 0, blank, earned: hit >= 0 ? Number(x.points || 0) : 0, points: Number(x.points || 0) });
        handled.add(x.id);
      }
    } else {
      const blank = g.cells.some((c) => !values[c]);
      const ok = !blank && keyTuples(g, template).includes(tupleOf(g.cells, values));
      results.set(g.id, { id: g.id, correct: ok, blank, earned: ok ? Number(g.points || 0) : 0, points: Number(g.points || 0) });
      handled.add(g.id);
    }
  }
  const groups = template.groups.map((g) => results.get(g.id));
  return { status: 'graded', earned: groups.reduce((s, r) => s + r.earned, 0), max, groups, reasons: [] };
}

// 答案全体の採点。keys: {questionId: template}, attempt.answers: {questionId: {cell: value}}
export function gradeAttempt(exam, keys, attempt) {
  const questions = [];
  let total = 0, max = 0, review = false;
  for (const q of exam.questions) {
    const tpl = keys[q.id];
    const ans = attempt?.answers?.[q.id] ?? {};
    let r;
    if (!tpl) r = { status: 'review', earned: null, max: Number(q.points ?? 0), groups: [], reasons: ['正答データがありません'] };
    else r = gradeQuestion(tpl, ans);
    if (r.status === 'review') review = true; else total += r.earned;
    max += r.max ?? 0;
    questions.push({ questionId: q.id, ...r });
  }
  if (attempt?.flags?.length) review = review || attempt.flags.some((f) => f.severity === 'review');
  const result = {
    graderVersion: GRADER_VERSION,
    total, max,
    status: review ? 'review' : 'graded',
    questions,
  };
  // 同じ答案・同じ正答なら同じ値（重複実行の検出用）
  result.inputDigest = digest({ exam: exam.id, keys: Object.keys(keys).sort().map((k) => [k, keys[k]?.key, keys[k]?.groups]), answers: attempt?.answers ?? {} });
  return result;
}

// 教員による得点修正を反映（履歴は別に保存）
export function applyOverrides(result, overrides = []) {
  const out = structuredClone(result);
  for (const o of overrides) {
    const q = out.questions.find((x) => x.questionId === o.questionId);
    if (!q) continue;
    q.earned = Number(o.earned);
    q.status = 'graded';
    q.overridden = true;
  }
  out.total = out.questions.reduce((s, q) => s + (q.earned ?? 0), 0);
  out.status = out.questions.some((q) => q.status === 'review') ? 'review' : 'graded';
  return out;
}
