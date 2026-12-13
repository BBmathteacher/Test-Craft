// 解析・生成エンジンの区別（画面表示と配信記録に使う）。
//  real       … SPECTRA 本体・QUANTUM 本体（実エンジン）
//  substitute … ブラウザ内の代替エンジン（quantum-lite）。検算は行うが QUANTUM 本体ではない
//  mock       … 合成データ用。画像を解析していない（動作確認専用）
//  manual     … 教員の入力
export const ENGINES = {
  'spectra-http': { kind: 'real', label: 'SPECTRA 本体' },
  'spectra-mock': { kind: 'mock', label: 'SPECTRA MOCK（合成データ）' },
  manual: { kind: 'manual', label: '手入力' },
  'bb-quantum': { kind: 'real', label: 'QUANTUM 本体' },
  quantum: { kind: 'real', label: 'QUANTUM 本体' },
  'quantum-lite': { kind: 'substitute', label: '代替エンジン（ブラウザ内）' },
  teacher: { kind: 'manual', label: '教員入力' },
};
const CLS = { real: 'ok', substitute: 'warn', mock: 'ng', manual: '' };

export function engineInfo(id) {
  return ENGINES[id] || { kind: 'unknown', label: id ? `不明（${id}）` : '—' };
}
export function engineBadge(id) {
  const e = engineInfo(id);
  return `<span class="badge ${CLS[e.kind] ?? ''}" title="${e.kind}">${e.label.replace(/[<>&"]/g, '')}</span>`;
}
// 問題ごとの出所（解析・模範解答）をまとめる。配信時に keys.sources に保存し、Dev Core の集計にも使う
export function provenance(problem) {
  const a = problem.artifacts || {};
  return {
    analysis: problem.analysis?.engine || 'manual',
    answer: a.answerSource === 'teacher' ? 'teacher' : (a.engine || null),
  };
}
// 配信前の注意：MOCK を含む、または代替エンジンの答えを含む
export function provenanceWarnings(problems) {
  const out = [];
  const p = problems.map(provenance);
  if (p.some((x) => engineInfo(x.analysis).kind === 'mock')) out.push('SPECTRA MOCK（合成データ）の解析結果を含みます。問題文と数式を原画像と照合済みか確認してください。');
  if (p.some((x) => engineInfo(x.answer).kind === 'substitute')) out.push('模範解答の一部はブラウザ内の代替エンジンで作成しています（QUANTUM 本体ではありません）。');
  return out;
}
