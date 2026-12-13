// 集計：提出状況・平均点・問題別正答率・採点確認待ち

export function examSummary(exam, roster, attempts, results) {
  const byUid = new Map(attempts.map((a) => [a.uid, a]));
  const resByUid = new Map(results.map((r) => [r.uid, r]));
  const rows = roster.map((s) => {
    const a = byUid.get(s.uid);
    const r = resByUid.get(s.uid);
    return {
      uid: s.uid, label: s.label ?? s.uid,
      status: r ? (r.status === 'review' ? 'review' : r.released ? 'released' : 'graded') : a ? a.status : 'absent',
      total: r?.status === 'graded' || r?.overridden ? r.total : null,
      max: r?.max ?? null,
      released: !!r?.released,
      flags: a?.reviewNotes?.length ?? 0,
    };
  });
  // 名簿外の答案も落とさずに表示する
  for (const a of attempts) if (!roster.some((s) => s.uid === a.uid)) rows.push({ uid: a.uid, label: a.uid, status: a.status, total: resByUid.get(a.uid)?.total ?? null, max: null, released: false, flags: 0, outsideRoster: true });
  const graded = results.filter((r) => r.status === 'graded');
  const average = graded.length ? graded.reduce((s, r) => s + r.total, 0) / graded.length : null;
  const perQuestion = exam.questions.map((q) => {
    const qs = graded.map((r) => r.questions.find((x) => x.questionId === q.id)).filter((x) => x && x.status === 'graded');
    const full = qs.filter((x) => x.earned === x.max).length;
    const ratio = qs.length ? qs.reduce((s, x) => s + (x.max ? x.earned / x.max : 0), 0) / qs.length : null;
    return { questionId: q.id, n: qs.length, fullRate: qs.length ? full / qs.length : null, scoreRate: ratio };
  });
  return {
    rows,
    counts: {
      roster: roster.length,
      submitted: attempts.filter((a) => a.status === 'submitted').length,
      inProgress: attempts.filter((a) => a.status === 'in_progress').length,
      absent: rows.filter((r) => r.status === 'absent').length,
      review: results.filter((r) => r.status === 'review').length,
      released: results.filter((r) => r.released).length,
    },
    average, perQuestion,
  };
}
