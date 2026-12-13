// 負荷試験（rc.3）：生徒 10・40・100・150 人で、工程ごとに読み取り・書き込み・通信量・処理時間を計測する。
// 工程：受験開始 → 鍵取得（本番環境モード）→ 提出 → 採点 → 返却 → 再テスト
// Firestore エミュレータ・Rules 有効・合成データ。
//  - 読み取り・書き込みは FirestoreBackend の計数（get=1、list=件数（0件でも1）、書き込み=1文書）。
//  - 通信量は文書の JSON の長さの合計による概算（Firestore の実際の通信量・課金単位とは異なる）。
//  - 処理時間はエミュレータ上の値で、本番の性能を表さない。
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

const SIZES = (process.env.LOAD_SIZES || '10,40,100,150').split(',').map(Number);
const SAVES = 5; // 10分のテストで自動保存（60秒・変更時のみ）が平均5回程度
const DAILY_READ_TARGET = 25000;
const KEY_WAIT_MS = 4000;
let env;
const google = { firebase: { sign_in_provider: 'google.com' } };
const size = (v) => (v == null ? 0 : Buffer.byteLength(JSON.stringify(v)));

// 文書の大きさを数える計器（アプリ側は変更しない）
function meter(b) {
  b.bytesIn = 0; b.bytesOut = 0;
  const wrap = (name, f) => { const orig = b[name].bind(b); b[name] = (...a) => f(orig, ...a); };
  wrap('get', async (o, p) => { const r = await o(p); b.bytesIn += size(r); return r; });
  wrap('list', async (o, p, f) => { const r = await o(p, f); b.bytesIn += size(r); return r; });
  wrap('set', async (o, p, d) => { b.bytesOut += size(d); return o(p, d); });
  wrap('create', async (o, p, d) => { b.bytesOut += size(d); return o(p, d); });
  wrap('update', async (o, p, d) => { b.bytesOut += size(d); return o(p, d); });
  wrap('batch', async (o, ops) => { b.bytesOut += ops.reduce((s, x) => s + size(x.data), 0); return o(ops); });
  return b;
}
function repoFor(uid) {
  const b = meter(new FirestoreBackend({ db: env.authenticatedContext(uid, google).firestore(), fs }));
  b.user = { uid, displayName: uid };
  b.isAdmin = async () => false;
  return new Repo(b);
}
const reset = (list) => list.forEach((r) => { r.b.reads = 0; r.b.writes = 0; r.b.bytesIn = 0; r.b.bytesOut = 0; });
const sum = (list) => list.reduce((s, r) => ({ reads: s.reads + r.b.reads, writes: s.writes + r.b.writes, kbIn: s.kbIn + r.b.bytesIn / 1024, kbOut: s.kbOut + r.b.bytesOut / 1024 }), { reads: 0, writes: 0, kbIn: 0, kbOut: 0 });
async function measure(list, fn) {
  reset(list);
  const t = Date.now();
  const value = await fn();
  const s = sum(list);
  return { value, stat: { reads: s.reads, writes: s.writes, kbIn: Math.round(s.kbIn * 10) / 10, kbOut: Math.round(s.kbOut * 10) / 10, ms: Date.now() - t } };
}
async function retry(fn, n = 4) {
  for (let r = 0; ; r++) {
    try { return await fn(); } catch (e) { if (r >= n - 1) throw e; await new Promise((res) => setTimeout(res, 50 * 2 ** r + Math.random() * 50)); }
  }
}

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-testcraft-stages', firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') } });
});
after(async () => { await env?.cleanup(); });

const reports = [];
for (const N of SIZES) {
  test(`工程別計測：生徒${N}人`, { timeout: 600000 }, async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      await fs.setDoc(fs.doc(ctx.firestore(), 'users/t1'), { role: 'teacher', status: 'approved', displayName: '合成教員', createdAt: fs.Timestamp.now() });
    });
    const teacher = repoFor('t1');
    const classId = await teacher.createClass('合成クラス');
    const students = Array.from({ length: N }, (_, i) => repoFor('s' + String(i + 1).padStart(3, '0')));
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (let i = 0; i < students.length; i += 200) {
        const b = fs.writeBatch(db);
        for (const s of students.slice(i, i + 200)) {
          b.set(fs.doc(db, `users/${s.uid}`), { role: 'student', status: 'approved', displayName: 'demo', classes: [classId], createdAt: fs.Timestamp.now() });
          b.set(fs.doc(db, `classes/${classId}/members/${s.uid}`), { status: 'approved', displayName: 'demo', label: s.uid, joinCode: 'X', joinedAt: fs.Timestamp.now() });
        }
        await b.commit();
      }
    });
    const answers = ['5', '3/4', '2√2', 'x=2, 3', '-1/2'];
    const keys = Object.fromEntries(answers.map((a, i) => ['q' + (i + 1), buildTemplate(a, { points: 10 })]));
    const questions = answers.map((a, i) => ({ id: 'q' + (i + 1), no: i + 1, points: 10, text: '合成問題', math: 'x', figure: null, template: publicTemplate(keys['q' + (i + 1)]) }));
    const fill = (k, ok) => Object.fromEntries(Object.entries(k.key).map(([c, v]) => [c, ok ? v : '0']));
    const ansFor = (i) => Object.fromEntries(questions.map((q, k) => [q.id, fill(keys[q.id], (i + k) % 4 !== 0)]));
    const now = Date.now();
    const st = {};

    // ---- 配信（通常モード）----
    const pub = await measure([teacher], () => teacher.publishExam({ exam: { title: '負荷（通常）', kind: 'main', classId, mode: 'normal', minutes: 10, opensAt: now - 60000, closesAt: now + 3600000, questions, contentDigest: digest(questions) }, keys: { keys } }));
    const examId = pub.value; st.publish = pub.stat;

    // ---- 受験開始：一覧 → 試験 → 開始（全員同時）----
    const start = await measure(students, () => Promise.all(students.map(async (s) => {
      const feed = await retry(() => s.studentFeed());
      const exam = await retry(() => s.getExam(feed[0].examId));
      return { exam, attempt: await retry(() => s.startAttempt(exam)) };
    })));
    st.start = start.stat;
    assert.ok(start.value.every((x) => x.exam && x.attempt));

    // ---- 自動保存（参考）と提出（全員同時、各自が同時に2回送る）----
    const saves = await measure(students, () => Promise.all(students.map(async (s, i) => {
      const ans = {};
      for (let k = 0; k < SAVES; k++) { const q = questions[k % questions.length].id; ans[q] = ansFor(i)[q]; await retry(() => s.saveAttempt(examId, start.value[i].attempt, { answers: ans, flags: {} })); }
    })));
    st.autosave = saves.stat;
    const submit = await measure(students, () => Promise.all(students.map(async (s, i) => {
      const send = () => retry(async () => {
        try { await s.submitAttempt(examId, start.value[i].attempt, { answers: ansFor(i), flags: {}, submission: { eventCount: SAVES } }); return 'new'; }
        catch (e) { const cur = await s.getAttempt(examId); if (cur?.status === 'submitted') return 'dup'; throw e; }
      });
      return Promise.all([send(), send()]);
    })));
    st.submit = submit.stat;
    assert.equal(submit.value.filter((r) => r.filter((x) => x === 'new').length === 1).length, N, '各生徒の提出はちょうど1件');

    // ---- 採点（同時に2回実行しても1回分）----
    const grade = await measure([teacher], () => Promise.all([teacher.gradeExam(examId), teacher.gradeExam(examId)]));
    st.grade = grade.stat;
    assert.equal(grade.value.reduce((s, g) => s + (g.graded || 0), 0), N);

    // ---- 返却と結果閲覧 ----
    const results = await teacher.listResults(examId);
    const rel = await measure([teacher], () => teacher.release(examId, results.map((r) => r.uid)));
    const view = await measure(students, () => Promise.all(students.map((s) => retry(() => s.getMyResult(examId)))));
    st.release = rel.stat; st.viewResult = view.stat;
    assert.ok(view.value.every((r, i) => r && r.uid === students[i].uid && r.released));

    // ---- 本番環境モード：事前取得と、開始時刻の鍵取得（全員同時）----
    const startCode = randomDigits(6);
    const share = newShare();
    const sealed = await sealPackage({ questions }, startCode, { iterations: 1000, share });
    const opensAt = Date.now() + KEY_WAIT_MS;
    const secureId = await teacher.publishExam({
      exam: { title: '負荷（本番環境モード）', kind: 'main', classId, mode: 'secure', minutes: 10, opensAt, closesAt: opensAt + 3600000, packageOpenAt: now - 60000, uploadUntil: opensAt + 7200000, keyReleaseAt: opensAt, package: sealed, questions: questions.map((q) => ({ id: q.id, no: q.no, points: q.points })), contentDigest: digest(questions) },
      keys: { keys }, release: { share },
    });
    const pre = await measure(students, () => Promise.all(students.map(async (s) => {
      const exam = await retry(() => s.getExam(secureId));
      return { exam, early: await s.getRelease({ ...exam, keyReleaseAt: 1 }) }; // 端末の時計を進めても Rules が拒否
    })));
    st.prefetch = pre.stat;
    assert.ok(pre.value.every((x) => x.exam?.package && x.early === null), '開始前は鍵を読めない');
    await assert.rejects(openPackage(pre.value[0].exam.package, startCode, null), /開始の鍵/);
    await new Promise((r) => setTimeout(r, Math.max(0, opensAt - Date.now()) + 500));
    const key = await measure(students, () => Promise.all(pre.value.map(async ({ exam }, i) => {
      const got = await retry(() => students[i].getRelease(exam));
      return openPackage(exam.package, startCode, got);
    })));
    st.keyFetch = key.stat;
    assert.ok(key.value.every((p) => p.questions.length === questions.length), '全員が開始時刻に開けた');
    const secSubmit = await measure(students, () => Promise.all(students.map(async (s, i) => {
      const sub = { answers: ansFor(i), flags: {}, chainHead: digest({ uid: s.uid, i }), events: [], finalizedAt: Date.now() };
      const send = () => retry(async () => {
        try { await s.uploadSecureAttempt(pre.value[i].exam, sub); return 'new'; }
        catch (e) { const cur = await s.getAttempt(secureId); if (cur?.status === 'submitted') return 'dup'; throw e; }
      });
      return Promise.all([send(), send()]);
    })));
    st.secureSubmit = secSubmit.stat;
    assert.equal(secSubmit.value.filter((r) => r.filter((x) => x === 'new').length === 1).length, N);

    // ---- 再テスト：本テストを誰も受けなかった想定で、未受験者全員へ配信し、全員が一覧を開く ----
    const absentId = await teacher.publishExam({ exam: { title: '負荷（未受験）', kind: 'main', classId, mode: 'normal', minutes: 10, opensAt: now - 60000, closesAt: now + 3600000, questions, contentDigest: digest(questions) }, keys: { keys } });
    const parent = await teacher.getExam(absentId);
    const candidates = retestCandidates(students.map((s) => ({ uid: s.uid })), await teacher.listAttempts(absentId));
    const workspace = { problems: questions.map((q, i) => ({ id: q.id, artifacts: { variants: [{ role: 'retest', approved: true, text: '合成類題', math: 'y', template: buildTemplate(answers[(i + 1) % answers.length], { points: 10 }) }] } })) };
    const rt = await measure([teacher], () => teacher.publishRetest(parent, workspace, candidates, { rule: 'variant-unavailable', opensAt: Date.now() - 1000, closesAt: Date.now() + 3600000 }));
    const rtFeed = await measure(students, () => Promise.all(students.map((s) => retry(() => s.studentFeed()))));
    st.retestPublish = rt.stat; st.retestFeed = rtFeed.stat;
    assert.ok(rtFeed.value.every((f) => f.some((x) => x.examId === rt.value[0] && x.kind === 'retest')));

    // 教員の採点画面（一覧・答案・結果・正答）を1回開く
    const tv = await measure([teacher], () => Promise.all([teacher.roster(classId), teacher.listAttempts(examId), teacher.listResults(examId), teacher.getKeys(examId)]));
    st.teacherView = tv.stat;

    // 1日の想定：通常モードのテスト1回（配信・開始・自動保存・提出・採点・教員画面5回・返却・閲覧）
    //            ＋ 生徒が1日に一覧を3回開く
    const day = ['publish', 'start', 'autosave', 'submit', 'grade', 'release', 'viewResult'].reduce((s, k) => s + st[k].reads, 0) + st.teacherView.reads * 5 + (st.retestFeed.reads * 3);
    const daySecure = day - st.start.reads - st.autosave.reads - st.submit.reads + st.prefetch.reads + st.keyFetch.reads + st.secureSubmit.reads;
    reports.push({ students: N, stages: st, dailyReadsNormalTest: day, dailyReadsSecureTest: daySecure, testsPerDayWithin25k: Math.floor(DAILY_READ_TARGET / Math.max(day, daySecure)) });
  });
}

after(() => {
  if (!reports.length) return;
  const out = { note: 'Firestore エミュレータ・合成データ。読み取り・書き込みはアプリの計数、通信量は文書 JSON の概算、時間はエミュレータ上の値。', dailyReadTarget: DAILY_READ_TARGET, reports };
  mkdirSync('tests/load/out', { recursive: true });
  writeFileSync('tests/load/out/stages-report.json', JSON.stringify(out, null, 2));
  const names = { start: '受験開始', keyFetch: '鍵取得（本番）', submit: '提出（二重送信つき）', secureSubmit: '提出（本番・二重送信つき）', grade: '採点（同時2回）', release: '返却', viewResult: '結果閲覧', retestPublish: '再テスト配信', retestFeed: '再テスト受信', prefetch: '事前取得（本番）', autosave: '自動保存5回', publish: '配信', teacherView: '教員画面1回' };
  const lines = ['| 人数 | 工程 | 読み取り | 書き込み | 受信KB | 送信KB | ms |', '|---|---|---:|---:|---:|---:|---:|'];
  for (const r of reports) for (const [k, s] of Object.entries(r.stages)) lines.push(`| ${r.students} | ${names[k] || k} | ${s.reads} | ${s.writes} | ${s.kbIn} | ${s.kbOut} | ${s.ms} |`);
  lines.push('', '| 人数 | 1日の読み取り（通常テスト1回） | 1日の読み取り（本番モード1回） | 25,000以内で1日に実施できる回数 |', '|---|---:|---:|---:|');
  for (const r of reports) lines.push(`| ${r.students} | ${r.dailyReadsNormalTest} | ${r.dailyReadsSecureTest} | ${r.testsPerDayWithin25k} |`);
  writeFileSync('tests/load/out/stages-report.md', lines.join('\n') + '\n');
  console.log(lines.join('\n'));
});
