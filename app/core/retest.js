// 再テスト：対象者の抽出と出題する問題（類題・予備類題）の選択。
// 合否は判定せず、得点をそのまま記録する。本テストと再テストの得点は別に保存する。

export const SPARE_RULES = {
  never: '予備類題は使わない',
  'variant-unavailable': '再テスト用類題が承認されていない場合だけ予備類題を使う',
  'second-retest': '2回目以降の再テストでは予備類題を使う',
  'absentees-original': '未受験者は原題、その他は類題（予備は類題が使えない場合）',
};

// roster: [{uid, name?}] attempts: [{uid, status}] designated: [{uid, note}]
export function retestCandidates(roster, attempts, designated = []) {
  const submitted = new Set(attempts.filter((a) => a.status === 'submitted' || a.status === 'graded').map((a) => a.uid));
  const out = new Map();
  for (const s of roster) {
    if (!submitted.has(s.uid)) out.set(s.uid, { uid: s.uid, reasons: ['absent'], auto: true, selected: true });
  }
  for (const d of designated) {
    const cur = out.get(d.uid) || { uid: d.uid, reasons: [], auto: false, selected: true };
    if (!cur.reasons.includes('teacher')) cur.reasons.push('teacher');
    cur.note = d.note || cur.note;
    out.set(d.uid, cur);
  }
  return [...out.values()];
}

// question.variants: [{role:'retest'|'spare', approved:boolean, ...}]
export function pickRetestQuestion(question, { rule = 'variant-unavailable', round = 1, reasons = [] } = {}) {
  const variant = (question.variants || []).find((v) => v.role === 'retest' && v.approved);
  const spare = (question.variants || []).find((v) => v.role === 'spare' && v.approved);
  if (rule === 'absentees-original' && reasons.length === 1 && reasons[0] === 'absent') return { source: 'original', item: question };
  if (rule === 'second-retest' && round >= 2) return spare ? { source: 'spare', item: spare } : variant ? { source: 'retest', item: variant } : null;
  if (variant) return { source: 'retest', item: variant };
  if (rule !== 'never' && spare) return { source: 'spare', item: spare };
  return null;
}

export function retestPlan(questions, candidate, options) {
  const items = questions.map((q) => ({ questionId: q.id, pick: pickRetestQuestion(q, { ...options, reasons: candidate.reasons }) }));
  const missing = items.filter((i) => !i.pick).map((i) => i.questionId);
  return { uid: candidate.uid, items, ready: missing.length === 0, missing };
}
