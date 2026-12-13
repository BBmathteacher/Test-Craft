// コアロジックの単体テスト（合成データのみ）。実行：node --test tests/unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, digest } from '../../app/core/hash.js';
import { evaluate, sameValue, Surd, MathUnsupported, parse } from '../../app/core/math-expr.js';
import { buildTemplate, checkTemplate, publicTemplate, templateLabel, regroup } from '../../app/core/answer-format.js';
import { gradeQuestion, gradeAttempt, applyOverrides } from '../../app/core/grader.js';
import { newProblem, editProblem, newJob, acceptJobResult, JobQueue, approveProblem, approvalBlockers, isApproved } from '../../app/core/revision.js';
import { runJob, extractTask, verify } from '../../app/core/quantum-lite.js';
import { retestCandidates, pickRetestQuestion, retestPlan } from '../../app/core/retest.js';
import { examSummary } from '../../app/core/stats.js';
import { estimateExam } from '../../app/core/cost.js';

test('sha256 は既知の値と一致', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
  assert.equal(digest({ b: 1, a: 2 }), digest({ a: 2, b: 1 }));
});

test('厳密計算：分数・根号・有理化', () => {
  assert.equal(evaluate('1/2+1/4').toString(), '3/4');
  assert.equal(evaluate('√18-√2').toString(), '2√2');
  assert.equal(evaluate('1/(√3-1)').toString(), '(1+√3)/2');
  assert.equal(evaluate('(2+√3)(2-√3)').toString(), '1');
  assert.equal(evaluate('-3^2').toString(), '-9');
  assert.equal(evaluate('(-3)^2').toString(), '9');
  assert.equal(evaluate('2^-2').toString(), '1/4');
  assert.equal(evaluate('0.25*4').toString(), '1');
  assert.equal(evaluate('\\frac{1}{3}-\\frac{3}{4}').toString(), '-5/12');
  assert.equal(evaluate('１２÷（－３）').toString(), '-4');
  assert.ok(sameValue('√8', '2√2'));
  assert.ok(!sameValue('√8', '3'));
  assert.throws(() => evaluate('√(-1)'), MathUnsupported);
  assert.throws(() => evaluate('1/0'), MathUnsupported);
  assert.throws(() => parse('2+'), MathUnsupported);
  assert.throws(() => evaluate('\\int x'), MathUnsupported);
});

test('解答欄：模範解答から共通テスト型の空欄を生成', () => {
  const t1 = buildTemplate('-3/4', { points: 5 });
  assert.equal(templateLabel(t1.items[0].parts), '(アイ)/ウ');
  assert.deepEqual(t1.key, { ア: '-', イ: '3', ウ: '4' });
  assert.equal(t1.groups[0].points, 5);
  const t2 = buildTemplate('x=1-√2, 1+√2', { points: 10 });
  assert.equal(t2.items.length, 2);
  assert.deepEqual(t2.unordered, [{ groups: ['g1', 'g2'] }]);
  assert.equal(t2.groups.reduce((s, g) => s + g.points, 0), 10);
  const t3 = buildTemplate('2^10');
  assert.equal(templateLabel(t3.items[0].parts), 'ア^(イウ)');
  const t4 = buildTemplate('0.25');
  assert.equal(templateLabel(t4.items[0].parts), 'ア.イウ');
  const t5 = buildTemplate('(1+√5)/2');
  assert.deepEqual(checkTemplate(t5, '(1+√5)/2'), []);
  const bad = { ...t5, key: { ...t5.key, ア: '2' } };
  assert.equal(checkTemplate(bad, '(1+√5)/2').length, 1);
  const pub = publicTemplate(t5);
  assert.equal(JSON.stringify(pub).includes('key'), false);
  assert.ok(!('key' in pub));
});

test('採点：配点グループ単位の部分点・順不同・要確認', () => {
  const t = buildTemplate('x=2, 3', { points: 10 });
  assert.deepEqual(gradeQuestion(t, { ア: '2', イ: '3' }).earned, 10);
  assert.deepEqual(gradeQuestion(t, { ア: '3', イ: '2' }).earned, 10, '順不同');
  assert.deepEqual(gradeQuestion(t, { ア: '2', イ: '2' }).earned, 5, '片方のみ正解');
  assert.deepEqual(gradeQuestion(t, {}).earned, 0);
  const r = gradeQuestion(t, { ア: 'x' });
  assert.equal(r.status, 'review');
  assert.equal(r.earned, null, '採点不能は 0 点にしない');
  assert.equal(gradeQuestion(t, { ン: '1' }).status, 'review');
  // 教員による配点の分割（分子・分母で別配点）
  const f = buildTemplate('-3/4', { points: 6 });
  const g = regroup(f, { ア: 'num', イ: 'num', ウ: 'den' }, { num: 4, den: 2 });
  assert.equal(gradeQuestion(g, { ア: '-', イ: '3', ウ: '5' }).earned, 4);
  // 別解
  const alt = { ...f, alternatives: [{ group: 'g1', values: { ア: '-', イ: '6', ウ: '8' } }] };
  assert.equal(gradeQuestion(alt, { ア: '-', イ: '6', ウ: '8' }).earned, 6);
});

test('答案全体の採点と得点修正', () => {
  const exam = { id: 'e1', questions: [{ id: 'q1', points: 10 }, { id: 'q2', points: 10 }, { id: 'q3', points: 5 }] };
  const keys = { q1: buildTemplate('5', { points: 10 }), q2: buildTemplate('3/4', { points: 10 }) };
  const res = gradeAttempt(exam, keys, { answers: { q1: { ア: '5' }, q2: { ア: '3', イ: '5' } } });
  assert.equal(res.status, 'review', 'q3 の正答がないので要確認');
  assert.equal(res.total, 10);
  const again = gradeAttempt(exam, keys, { answers: { q1: { ア: '5' }, q2: { ア: '3', イ: '5' } } });
  assert.equal(res.inputDigest, again.inputDigest, '同じ入力は同じダイジェスト');
  const fixed = applyOverrides(res, [{ questionId: 'q3', earned: 5 }]);
  assert.equal(fixed.status, 'graded');
  assert.equal(fixed.total, 15);
});

test('リビジョン：問題文の修正で派生データと承認が無効になる', () => {
  let p = newProblem({ text: '次の計算をせよ。', math: '1/2+1/4' });
  const job = newJob(p, 'model-answer', 0);
  const result = runJob(job, p);
  assert.equal(acceptJobResult(p, job, result).accepted, true);
  p.artifacts = { revisionId: p.revisionId, modelAnswer: result.modelAnswer, verification: result.verification, template: buildTemplate(result.modelAnswer) };
  assert.deepEqual(approvalBlockers(p), []);
  p = approveProblem(p, 'teacher-1');
  assert.ok(isApproved(p));
  const same = editProblem(p, { text: '次の計算をせよ。' });
  assert.equal(same.changed, false);
  const { problem: p2, changed } = editProblem(p, { math: '1/2+1/3' });
  assert.ok(changed);
  assert.notEqual(p2.revisionId, p.revisionId);
  assert.equal(isApproved(p2), false);
  assert.equal(acceptJobResult(p2, job, result).accepted, false, '旧リビジョンの結果は破棄');
  assert.equal(acceptJobResult(p2, job, result).reason, 'stale-revision');
  assert.ok(approvalBlockers(p2).length > 0);
  // 未検証は明示確認なしに承認できない
  const p3 = { ...p2, artifacts: { revisionId: p2.revisionId, modelAnswer: '5/6', template: buildTemplate('5/6'), verification: { status: 'unsupported' } } };
  assert.throws(() => approveProblem(p3, 't'));
  p3.artifacts.teacherConfirmedUnverified = true;
  assert.ok(approveProblem(p3, 't').approval);
});

test('ジョブ待ち行列：優先度・重複統合・旧リビジョンの取消', () => {
  const q = new JobQueue();
  const p = newProblem({ math: '1+1' });
  const v = q.enqueue({ ...newJob(p, 'variants', 1), createdAt: 1 });
  const m = q.enqueue({ ...newJob(p, 'model-answer', 0), createdAt: 2 });
  assert.equal(q.next().jobId, m.jobId, '原題の模範解答が最優先');
  assert.equal(q.enqueue(newJob(p, 'model-answer', 0)).jobId, m.jobId, '重複は統合');
  const { problem: p2 } = editProblem(p, { math: '1+2' });
  q.enqueue(newJob(p2, 'model-answer', 0));
  assert.equal(v.status, 'cancelled');
  assert.equal(m.status, 'cancelled');
});

test('ローカル代替エンジン：模範解答・独立検算・類題2問', () => {
  const cases = [
    ['3^2-4', '5'], ['√18-√2', '2√2'], ['2x+3=11', 'x=4'], ['x^2-5x+6=0', 'x=2, 3'], ['x=2; x^2-3x+1', '-1'],
  ];
  for (const [math, ans] of cases) {
    const r = runJob({ jobId: 'job-' + math, problemId: 'p', revisionId: 'r', kind: 'variants' }, { text: '', math });
    assert.equal(r.modelAnswer, ans, math);
    assert.equal(r.verification.status, 'pass', math);
    assert.equal(r.variants.length, 2, math + ' の類題');
    for (const v of r.variants) {
      assert.equal(v.verification.status, 'pass');
      assert.notEqual(v.modelAnswer, ans);
      assert.deepEqual(checkTemplate(buildTemplate(v.modelAnswer), v.modelAnswer), []);
    }
    assert.equal(r.variants[0].role, 'retest');
    assert.equal(r.variants[1].role, 'spare');
  }
  // 同じジョブIDなら同じ類題（再現性）
  const a = runJob({ jobId: 'same', kind: 'variants' }, { math: '1/2+1/4' });
  const b = runJob({ jobId: 'same', kind: 'variants' }, { math: '1/2+1/4' });
  assert.deepEqual(a.variants.map((v) => v.math), b.variants.map((v) => v.math));
  // 誤った答は検算で不合格
  assert.equal(verify(extractTask({ math: 'x^2-5x+6=0' }), 'x=2').status, 'fail', '解の不足');
  assert.equal(verify(extractTask({ math: '1/2+1/4' }), '2/3').status, 'fail');
  // 未対応は教員入力へ
  const u = runJob({ jobId: 'u', kind: 'variants' }, { text: '次の図形の面積を求めよ。', math: '' });
  assert.equal(u.status, 'unsupported');
  assert.equal(runJob({ jobId: 'u2', kind: 'model-answer' }, { math: 'x^3=8' }).status, 'unsupported');
  assert.equal(runJob({ jobId: 'u3', kind: 'model-answer' }, { math: 'x^2+1=0' }).status, 'unsupported');
});

test('再テスト：未受験者の自動抽出と教員指定、予備類題の条件', () => {
  const roster = [{ uid: 'demo-s1' }, { uid: 'demo-s2' }, { uid: 'demo-s3' }];
  const attempts = [{ uid: 'demo-s1', status: 'submitted' }, { uid: 'demo-s2', status: 'in_progress' }];
  const c = retestCandidates(roster, attempts, [{ uid: 'demo-s1', note: '再確認' }]);
  assert.deepEqual(c.map((x) => [x.uid, x.reasons.join()]).sort(), [['demo-s1', 'teacher'], ['demo-s2', 'absent'], ['demo-s3', 'absent']]);
  const q = { id: 'q1', variants: [{ role: 'retest', approved: false }, { role: 'spare', approved: true }] };
  assert.equal(pickRetestQuestion(q, { rule: 'variant-unavailable' }).source, 'spare');
  assert.equal(pickRetestQuestion(q, { rule: 'never' }), null);
  const q2 = { id: 'q2', variants: [{ role: 'retest', approved: true }, { role: 'spare', approved: true }] };
  assert.equal(pickRetestQuestion(q2, { rule: 'second-retest', round: 2 }).source, 'spare');
  assert.equal(pickRetestQuestion(q2, { rule: 'second-retest', round: 1 }).source, 'retest');
  assert.equal(pickRetestQuestion(q2, { rule: 'absentees-original', reasons: ['absent'] }).source, 'original');
  assert.equal(retestPlan([q, q2], { uid: 'x', reasons: ['teacher'] }, { rule: 'never' }).ready, false);
});

test('集計：未受験・平均・問題別正答率', () => {
  const exam = { questions: [{ id: 'q1' }, { id: 'q2' }] };
  const roster = [{ uid: 'a' }, { uid: 'b' }, { uid: 'c' }];
  const attempts = [{ uid: 'a', status: 'submitted' }, { uid: 'b', status: 'submitted' }];
  const results = [
    { uid: 'a', status: 'graded', total: 20, max: 20, questions: [{ questionId: 'q1', status: 'graded', earned: 10, max: 10 }, { questionId: 'q2', status: 'graded', earned: 10, max: 10 }] },
    { uid: 'b', status: 'graded', total: 5, max: 20, questions: [{ questionId: 'q1', status: 'graded', earned: 5, max: 10 }, { questionId: 'q2', status: 'graded', earned: 0, max: 10 }] },
  ];
  const s = examSummary(exam, roster, attempts, results);
  assert.equal(s.counts.absent, 1);
  assert.equal(s.average, 12.5);
  assert.equal(s.perQuestion[0].fullRate, 0.5);
  assert.equal(s.perQuestion[1].scoreRate, 0.5);
});

test('費用推計：生徒100人・10問で無料枠の目標内', () => {
  const e = estimateExam({ students: 100, questions: 10, minutes: 15 });
  assert.ok(e.reads < 50000 * 0.2, `reads=${e.reads}`);
  assert.ok(e.writes < 20000 * 0.2, `writes=${e.writes}`);
});
