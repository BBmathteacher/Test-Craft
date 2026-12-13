// 業務処理（Repo）を Rules 付きエミュレータで通しで検証する（合成データのみ）
import { readFileSync } from 'node:fs';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { FirestoreBackend } from '../../app/data/backend-firestore.js';
import { Repo } from '../../app/data/repo.js';
import { buildTemplate, publicTemplate } from '../../app/core/answer-format.js';
import { digest } from '../../app/core/hash.js';

let env;
const google = { firebase: { sign_in_provider: 'google.com' } };
function repoFor(uid) {
  const b = new FirestoreBackend({ db: env.authenticatedContext(uid, google).firestore(), fs });
  b.user = { uid, displayName: uid };
  b.isAdmin = async () => uid === 'admin1';
  return new Repo(b);
}
async function seed(fn) { await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore())); }

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-testcraft-flow', firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') } });
});
after(async () => { await env?.cleanup(); });

const T = (q) => buildTemplate(q, { points: 10 });

test('作成→配信→受験→提出→採点→修正→返却→再テスト', async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await fs.setDoc(fs.doc(db, 'admins/admin1'), { note: 'synthetic' });
    await fs.setDoc(fs.doc(db, 'users/t1'), { role: 'teacher', status: 'approved', displayName: '合成教員', createdAt: fs.Timestamp.now() });
  });
  const teacher = repoFor('t1');
  const classId = await teacher.createClass('合成クラス');
  let joinCode;
  await env.withSecurityRulesDisabled(async (ctx) => { joinCode = (await fs.getDoc(fs.doc(ctx.firestore(), 'classes/' + classId))).data().joinCode; });
  const students = ['s1', 's2', 's3'].map((u) => repoFor(u));
  for (const s of students) {
    await s.requestRole('student', 'demo-' + s.uid);
    await s.joinClass(classId, joinCode, 'demo-' + s.uid);
    await teacher.setMember(classId, s.uid, { status: 'approved', label: s.uid });
  }
  assert.equal((await teacher.roster(classId)).length, 3);

  const keys = { q1: T('5'), q2: T('x=2, 3') };
  const questions = [
    { id: 'q1', no: 1, points: 10, text: '次の計算をせよ。', math: '3^2-4', figure: null, template: publicTemplate(keys.q1) },
    { id: 'q2', no: 2, points: 10, text: '次の方程式を解け。', math: 'x^2-5x+6=0', figure: null, template: publicTemplate(keys.q2) },
  ];
  const now = Date.now();
  const examId = await teacher.publishExam({
    exam: { title: '合成小テスト', kind: 'main', classId, mode: 'normal', minutes: 10, opensAt: now - 60000, closesAt: now + 3600000, questions, contentDigest: digest(questions) },
    keys: { keys },
  });

  // 生徒：一覧・受験・自動保存・提出
  const feed = await students[0].studentFeed();
  assert.equal(feed.length, 1);
  const exam = await students[0].getExam(examId);
  assert.equal(JSON.stringify(exam).includes('"key"'), false, '配信データに正答がない');
  assert.equal(await students[0].getKeys(examId), null, '生徒は正答を読めない');

  for (const [i, s] of students.slice(0, 2).entries()) {
    const a = await s.startAttempt(exam);
    assert.equal(a.status, 'in_progress');
    assert.ok(a.startedAt > 0);
    await s.saveAttempt(examId, a, { answers: { q1: { ア: '5' } }, flags: {} });
    await s.submitAttempt(examId, a, { answers: { q1: { ア: i === 0 ? '5' : '4' }, q2: { ア: '3', イ: '2' } }, flags: {}, submission: { eventCount: 3 } });
    await assert.rejects(s.saveAttempt(examId, a, { answers: {}, flags: {} }), '提出後は保存不可');
  }

  // 採点（重複実行防止）
  const [r1, r2] = await Promise.all([teacher.gradeExam(examId), teacher.gradeExam(examId)]);
  assert.ok(r1.graded === 2 || r2.graded === 2);
  const again = await teacher.gradeExam(examId);
  assert.equal(again.graded, 0, '同じ答案は再採点しない');
  let results = await teacher.listResults(examId);
  const byUid = Object.fromEntries(results.map((r) => [r.uid, r]));
  assert.equal(byUid.s1.total, 20);
  assert.equal(byUid.s2.total, 10);
  assert.equal(await students[0].getMyResult(examId), null, '返却前は見えない');

  // 得点修正（履歴付き）
  await teacher.editScore(examId, 's2', 'q1', 5, '途中まで正しいため部分点');
  assert.equal((await teacher.listEdits(examId, 's2')).length, 1);
  results = await teacher.listResults(examId);
  assert.equal(results.find((r) => r.uid === 's2').total, 15);
  await assert.rejects(teacher.editScore(examId, 's2', 'q1', 50, '範囲外'));

  // 返却
  assert.equal(await teacher.release(examId, ['s1', 's2']), 2);
  assert.equal((await students[0].getMyResult(examId)).total, 20);
  assert.equal((await students[1].getMyResult(examId)).total, 15);

  // 再テスト：未受験の s3 だけが対象
  const ws = { problems: [
    { id: 'q1', artifacts: { variants: [{ role: 'retest', approved: true, math: '2^2-5', template: T('-1') }, { role: 'spare', approved: true, math: '4^2-5', template: T('11') }] } },
    { id: 'q2', artifacts: { variants: [{ role: 'retest', approved: true, math: 'x^2-6x+8=0', template: T('x=2, 4') }] } },
  ] };
  const parent = await teacher.getExam(examId);
  const [retestId] = await teacher.publishRetest(parent, ws, [{ uid: 's3', reasons: ['absent'] }], { rule: 'variant-unavailable', opensAt: now - 1000, closesAt: now + 3600000 });
  assert.equal((await students[2].studentFeed()).filter((f) => f.kind === 'retest').length, 1);
  assert.equal(await students[0].getExam(retestId), null, '対象外の生徒は読めない');
  const rt = await students[2].getExam(retestId);
  const a3 = await students[2].startAttempt(rt);
  await students[2].submitAttempt(retestId, a3, { answers: { 'q1-retest': { ア: '-', イ: '1' } }, flags: {}, submission: {} });
  await teacher.gradeExam(retestId);
  const rr = await teacher.listResults(retestId);
  assert.equal(rr[0].total, 10);
  assert.equal(rr[0].uid, 's3');
  // 本テストと再テストの得点は別文書
  assert.equal((await teacher.listResults(examId)).some((r) => r.uid === 's3'), false);
});

test('本番環境モード：オフライン確定答案の提出は一度だけ', async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await fs.setDoc(fs.doc(db, 'users/t1'), { role: 'teacher', status: 'approved', displayName: '合成教員', createdAt: fs.Timestamp.now() });
  });
  const teacher = repoFor('t1');
  const classId = await teacher.createClass('合成クラス');
  await seed(async (db) => fs.setDoc(fs.doc(db, `classes/${classId}/members/s1`), { status: 'approved', displayName: 'demo', joinCode: 'X', joinedAt: fs.Timestamp.now() }));
  const now = Date.now();
  const keys = { q1: T('5') };
  const examId = await teacher.publishExam({ exam: { title: '本番合成', kind: 'main', classId, mode: 'secure', minutes: 10, opensAt: now - 1000, closesAt: now + 600000,
    packageOpenAt: now - 1000, uploadUntil: now + 3600000, package: { sealed: { cipher: 'x' } }, questions: [{ id: 'q1', no: 1, points: 10 }], contentDigest: 'd' }, keys: { keys } });
  const s1 = repoFor('s1');
  const exam = await s1.getExam(examId);
  const sub = { answers: { q1: { ア: '5' } }, flags: {}, finalizedAt: now, chainHead: 'h', notes: [{ severity: 'info', text: '画面から離れたで停止（教員が解除）' }] };
  assert.equal((await s1.uploadSecureAttempt(exam, sub)).duplicate, false);
  assert.equal((await s1.uploadSecureAttempt(exam, sub)).duplicate, true);
  await teacher.gradeExam(examId);
  const [r] = await teacher.listResults(examId);
  assert.equal(r.total, 10);
  assert.equal(r.attention.length, 1, '停止記録は確認用に残り、得点は変えない');
});
