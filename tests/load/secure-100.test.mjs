// 追加の負荷試験（rc.2）：本番環境モードで生徒100人が同時に
//   開始の鍵片を取得 → 暗号化パッケージを開く → 提出（同時の重複再送つき）
// → 採点 → 返却 → 結果閲覧、さらに未受験者100人への再テスト配信と受信。
// Firestore エミュレータ・Rules 有効・合成データ。計測するのは回数と失敗・重複の有無（性能ではない）。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { FirestoreBackend } from '../../app/data/backend-firestore.js';
import { Repo } from '../../app/data/repo.js';
import { buildTemplate, publicTemplate } from '../../app/core/answer-format.js';
import { digest } from '../../app/core/hash.js';
import { sealPackage, openPackage, newShare, randomDigits } from '../../app/core/codes.js';
import { retestCandidates } from '../../app/core/retest.js';

const N = Number(process.env.LOAD_STUDENTS || 100);
const KEY_WAIT_MS = 4000; // 開始時刻（鍵片の解放）までの待ち
let env;
const google = { firebase: { sign_in_provider: 'google.com' } };
function repoFor(uid) {
  const b = new FirestoreBackend({ db: env.authenticatedContext(uid, google).firestore(), fs });
  b.user = { uid, displayName: uid };
  b.isAdmin = async () => false;
  return new Repo(b);
}
const count = (list) => list.reduce((s, r) => ({ reads: s.reads + r.b.reads, writes: s.writes + r.b.writes }), { reads: 0, writes: 0 });
const reset = (list) => list.forEach((r) => { r.b.reads = 0; r.b.writes = 0; });

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-testcraft-secure-load', firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') } });
});
after(async () => { await env?.cleanup(); });

test(`本番環境モード：生徒${N}人の鍵片取得・提出（重複再送）・採点・返却、未受験${N}人への再テスト`, { timeout: 300000 }, async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await fs.setDoc(fs.doc(ctx.firestore(), 'users/t1'), { role: 'teacher', status: 'approved', displayName: '合成教員', createdAt: fs.Timestamp.now() });
  });
  const teacher = repoFor('t1');
  const classId = await teacher.createClass('合成クラス');
  const students = Array.from({ length: N }, (_, i) => repoFor('s' + String(i + 1).padStart(3, '0')));
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const b = fs.writeBatch(db);
    for (const s of students) {
      b.set(fs.doc(db, `users/${s.uid}`), { role: 'student', status: 'approved', displayName: 'demo', classes: [classId], createdAt: fs.Timestamp.now() });
      b.set(fs.doc(db, `classes/${classId}/members/${s.uid}`), { status: 'approved', displayName: 'demo', label: s.uid, joinCode: 'X', joinedAt: fs.Timestamp.now() });
    }
    await b.commit();
  });

  const answers = ['5', '3/4', '2√2', 'x=2, 3', '-1/2'];
  const keys = Object.fromEntries(answers.map((a, i) => ['q' + (i + 1), buildTemplate(a, { points: 10 })]));
  const questions = answers.map((a, i) => ({ id: 'q' + (i + 1), no: i + 1, points: 10, text: '合成問題', math: 'x', figure: null, template: publicTemplate(keys['q' + (i + 1)]) }));

  // ---- 配信：問題は暗号化パッケージ、開始の鍵片は開始時刻まで読めない ----
  const now = Date.now();
  const startCode = randomDigits(6);
  const share = newShare();
  const sealed = await sealPackage({ questions }, startCode, { iterations: 1000, share });
  const opensAt = now + KEY_WAIT_MS;
  reset([teacher]);
  const examId = await teacher.publishExam({
    exam: {
      title: '負荷試験（本番環境モード）', kind: 'main', classId, mode: 'secure', minutes: 10, opensAt, closesAt: now + 3600000,
      packageOpenAt: now - 60000, uploadUntil: now + 7200000, keyReleaseAt: opensAt, package: sealed,
      questions: questions.map((q) => ({ id: q.id, no: q.no, points: q.points })), contentDigest: digest(questions),
    },
    keys: { keys }, release: { share },
  });
  const publish = count([teacher]);

  // ---- 開始前：100人が同時に試験（暗号化パッケージ）を取得。鍵片は誰も読めない ----
  reset(students);
  const before = await Promise.all(students.map(async (s) => {
    const exam = await s.getExam(examId);
    return { exam, share: await s.getRelease({ ...exam, keyReleaseAt: 1 }) }; // 端末の時計を進めても Rules が拒否する
  }));
  assert.ok(before.every((x) => x.exam && x.exam.package), '全員がパッケージを事前取得');
  assert.ok(before.every((x) => x.share === null), '開始時刻前は鍵片を読めない');
  await assert.rejects(openPackage(before[0].exam.package, startCode, null), /開始の鍵/);
  const prefetch = count(students);

  // ---- 開始時刻後：100人が同時に鍵片を取得 → 開始コードで開く ----
  await new Promise((r) => setTimeout(r, Math.max(0, opensAt - Date.now()) + 500));
  reset(students);
  const t0 = Date.now();
  const opened = await Promise.all(before.map(async ({ exam }, i) => {
    const got = await students[i].getRelease(exam);
    const pkg = await openPackage(exam.package, startCode, got);
    return { got, pkg };
  }));
  const keyMs = Date.now() - t0;
  const keyFetch = count(students);
  assert.ok(opened.every((o) => o.got === share && o.pkg.questions.length === questions.length));

  // ---- 提出：全員同時、さらに各生徒が同じ答案を同時に2回送る（通信復帰時の再送を想定） ----
  reset(students);
  const t1 = Date.now();
  const fill = (k, ok) => Object.fromEntries(Object.entries(k.key).map(([c, v]) => [c, ok ? v : '0']));
  const outcomes = await Promise.all(students.map(async (s, i) => {
    const ans = Object.fromEntries(questions.map((q, k) => [q.id, fill(keys[q.id], (i + k) % 4 !== 0)]));
    const sub = { answers: ans, flags: {}, chainHead: digest({ uid: s.uid, ans }), events: [], finalizedAt: Date.now() };
    const exam = before[i].exam;
    const send = async () => {
      for (let r = 0; r < 4; r++) {
        try { return await s.uploadSecureAttempt(exam, sub); }
        catch (e) {
          // 同時の2回目は「既に存在する」で Rules に拒否される。再送時に提出済みを確認できれば重複として扱う
          const cur = await s.getAttempt(examId);
          if (cur?.status === 'submitted') return { duplicate: true };
          if (r === 3) throw e;
          await new Promise((res) => setTimeout(res, 50 * 2 ** r + Math.random() * 50));
        }
      }
    };
    const rs = await Promise.allSettled([send(), send()]);
    return rs.map((x) => (x.status === 'fulfilled' ? (x.value.duplicate ? 'dup' : 'new') : 'fail:' + (x.reason?.code || x.reason?.message)));
  }));
  const submitMs = Date.now() - t1;
  const submit = count(students);
  const fails = outcomes.flat().filter((o) => o.startsWith('fail'));
  assert.deepEqual(fails, []);
  assert.equal(outcomes.filter((o) => o.filter((x) => x === 'new').length === 1).length, N, '各生徒の答案はちょうど1件');
  const attempts = await teacher.listAttempts(examId);
  assert.equal(attempts.length, N);

  // ---- 採点・返却・閲覧 ----
  reset([teacher]);
  const g = await teacher.gradeExam(examId);
  assert.equal(g.graded, N);
  const grading = count([teacher]);
  const results = await teacher.listResults(examId);
  reset([teacher]);
  const released = await teacher.release(examId, results.map((r) => r.uid));
  const release = count([teacher]);
  assert.equal(released, N);
  reset(students);
  const mine = await Promise.all(students.map((s) => s.getMyResult(examId)));
  const viewResult = count(students);
  assert.ok(mine.every((r, i) => r && r.uid === students[i].uid && r.released));
  // 他の生徒の結果は読めない
  assert.equal(await students[0].b.get(`exams/${examId}/results/${students[1].uid}`), null);

  // ---- 未受験者100人への再テスト（通常モードの本テストを誰も受けなかった想定） ----
  const examId2 = await teacher.publishExam({ exam: { title: '負荷試験（未受験）', kind: 'main', classId, mode: 'normal', minutes: 10, opensAt: now - 60000, closesAt: now + 3600000, questions, contentDigest: digest(questions) }, keys: { keys } });
  const parent = await teacher.getExam(examId2);
  const candidates = retestCandidates(students.map((s) => ({ uid: s.uid })), await teacher.listAttempts(examId2));
  assert.equal(candidates.length, N);
  const workspace = { problems: questions.map((q, i) => ({ id: q.id, artifacts: { variants: [{ role: 'retest', approved: true, text: '合成類題', math: 'y', template: buildTemplate(answers[(i + 1) % answers.length], { points: 10 }) }] } })) };
  reset([teacher]);
  const t2 = Date.now();
  const retestIds = await teacher.publishRetest(parent, workspace, candidates, { rule: 'variant-unavailable', opensAt: now - 1000, closesAt: now + 3600000 });
  const retestMs = Date.now() - t2;
  const retest = count([teacher]);
  assert.equal(retestIds.length, 1, '全員が同じ構成なので1つの再テストにまとまる');
  reset(students);
  const feeds = await Promise.all(students.map((s) => s.studentFeed()));
  const retestFeed = count(students);
  assert.ok(feeds.every((f) => f.some((x) => x.examId === retestIds[0] && x.kind === 'retest')), '全員に再テストのお知らせが届く');
  const rexam = await students[5].getExam(retestIds[0]);
  assert.ok(rexam && rexam.questions.every((q) => q.id.endsWith('-retest')));

  const report = {
    students: N, questions: questions.length,
    publish, prefetchBeforeStart: prefetch, keyFetchAfterStart: keyFetch, submitWithDuplicateResend: submit,
    grading, release, studentsViewResult: viewResult, retestPublishTo100: retest, retestFeed,
    duplicatesDetected: outcomes.flat().filter((o) => o === 'dup').length,
    emulatorMs: { keyFetchAllAtOnce: keyMs, submitAllAtOnce: submitMs, retestPublish: retestMs },
  };
  console.log(JSON.stringify(report, null, 2));
  mkdirSync('tests/load/out', { recursive: true });
  writeFileSync('tests/load/out/secure-report.json', JSON.stringify(report, null, 2));
});
