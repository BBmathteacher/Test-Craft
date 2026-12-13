// Firestore Rules テスト（エミュレータ・合成データのみ）
// 実行：npx firebase emulators:exec --project demo-testcraft --only firestore "node tests/rules/rules.test.mjs"
import { readFileSync } from 'node:fs';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp, Timestamp, runTransaction } from 'firebase/firestore';

let env;
const PROJECT = 'demo-testcraft';
const google = { firebase: { sign_in_provider: 'google.com' } };
const as = (uid) => env.authenticatedContext(uid, google).firestore();
const anon = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const past = () => Timestamp.fromMillis(Date.now() - 3600_000);
const future = (min = 60) => Timestamp.fromMillis(Date.now() + min * 60_000);

const questions = [{ id: 'q1', no: 1, points: 10, text: '合成問題', template: { cells: ['ア'] } }];
function publishedExam(over = {}) {
  return { ownerUid: 't1', classId: 'c1', title: '合成テスト', kind: 'main', mode: 'normal', status: 'published', minutes: 10,
    opensAt: past(), closesAt: future(), questions, contentDigest: 'x', createdAt: past(), ...over };
}

async function seed(fn) { await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore())); }

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180').split(':');
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') } });
});
after(async () => { await env?.cleanup(); });

async function base() {
  await env.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'admins/admin1'), { note: 'synthetic' });
    await setDoc(doc(db, 'users/t1'), { role: 'teacher', status: 'approved', displayName: '教員A', createdAt: past() });
    await setDoc(doc(db, 'users/t2'), { role: 'teacher', status: 'approved', displayName: '教員B', createdAt: past() });
    await setDoc(doc(db, 'users/tp'), { role: 'teacher', status: 'pending', displayName: '申請中', createdAt: past() });
    await setDoc(doc(db, 'classes/c1'), { ownerUid: 't1', name: '1年A組', joinCode: 'ABCD1234', createdAt: past() });
    for (const s of ['s1', 's2', 's3']) {
      await setDoc(doc(db, `users/${s}`), { role: 'student', status: 'pending', displayName: 'demo-' + s, createdAt: past() });
      await setDoc(doc(db, `classes/c1/members/${s}`), { status: 'approved', displayName: 'demo-' + s, joinCode: 'ABCD1234', joinedAt: past() });
    }
    await setDoc(doc(db, 'exams/e1'), publishedExam());
    await setDoc(doc(db, 'exams/e1/keys/main'), { keys: { q1: { key: { ア: '5' } } } });
    await setDoc(doc(db, 'exams/draft1'), { ...publishedExam(), status: 'draft' });
  });
}

test('利用者：本人は申請のみ、承認は管理者', async () => {
  await base();
  const u = as('n1');
  await assertSucceeds(setDoc(doc(u, 'users/n1'), { role: 'teacher', status: 'pending', displayName: '新任', createdAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(u, 'users/n1'), { status: 'approved' }));
  await assertFails(setDoc(doc(as('n2'), 'users/n2'), { role: 'teacher', status: 'approved', displayName: 'x', createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(anon('n3'), 'users/n3'), { role: 'student', status: 'pending', displayName: 'x', createdAt: serverTimestamp() }), 'Google 以外は不可');
  await assertSucceeds(updateDoc(doc(as('admin1'), 'users/n1'), { status: 'approved', approvedBy: 'admin1' }));
  await assertFails(getDoc(doc(as('s1'), 'users/t1')), '他人の利用者情報は読めない');
});

test('クラス：参加コードで申請、承認は担当教員', async () => {
  await base();
  await assertFails(setDoc(doc(as('tp'), 'classes/cx'), { ownerUid: 'tp', name: 'x', joinCode: 'ZZZZ9999', createdAt: serverTimestamp() }), '未承認教員は作成不可');
  await assertSucceeds(setDoc(doc(as('t1'), 'classes/c2'), { ownerUid: 't1', name: '2年B組', joinCode: 'QWER5678', createdAt: serverTimestamp() }));
  const s = as('s9');
  await assertFails(setDoc(doc(s, 'classes/c2/members/s9'), { status: 'pending', displayName: 'demo', joinCode: 'WRONG000', joinedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(s, 'classes/c2/members/s9'), { status: 'pending', displayName: 'demo', joinCode: 'QWER5678', joinedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(s, 'classes/c2/members/s9'), { status: 'approved' }), '自分で承認できない');
  await assertFails(updateDoc(doc(as('t2'), 'classes/c2/members/s9'), { status: 'approved' }), '他の教員は承認できない');
  await assertSucceeds(updateDoc(doc(as('t1'), 'classes/c2/members/s9'), { status: 'approved', label: '1番' }));
  await assertFails(getDoc(doc(s, 'classes/c2')), '生徒は参加コードを読めない');
  await assertFails(getDocs(collection(s, 'classes/c2/members')), '生徒は名簿を読めない');
});

test('試験：下書きは非公開、配信後は問題・配点を変更できない', async () => {
  await base();
  await assertFails(getDoc(doc(as('s1'), 'exams/draft1')));
  await assertSucceeds(getDoc(doc(as('s1'), 'exams/e1')));
  await assertFails(getDoc(doc(as('s1'), 'exams/e1/keys/main')), '生徒は正答を読めない');
  await assertFails(getDoc(doc(as('t2'), 'exams/e1/keys/main')), '他の教員も読めない');
  await assertSucceeds(getDoc(doc(as('t1'), 'exams/e1/keys/main')));
  await assertFails(updateDoc(doc(as('t1'), 'exams/e1'), { questions: [] }), '配信後は問題を変更不可');
  await assertFails(updateDoc(doc(as('t1'), 'exams/e1/keys/main'), { keys: {} }), '配信後は正答を変更不可');
  await assertSucceeds(updateDoc(doc(as('t1'), 'exams/e1'), { status: 'closed' }));
  await assertFails(updateDoc(doc(as('t1'), 'exams/e1'), { status: 'published' }), '終了後は再開不可');
  // 公開前は読めない
  await seed((db) => setDoc(doc(db, 'exams/later'), publishedExam({ opensAt: future(10) })));
  await assertFails(getDoc(doc(as('s1'), 'exams/later')), '開始時刻前は読めない');
  // 不完全な配信は拒否
  await assertFails(updateDoc(doc(as('t1'), 'exams/draft1'), { status: 'published', minutes: 0 }));
  await assertSucceeds(updateDoc(doc(as('t1'), 'exams/draft1'), { status: 'published' }));
  // クラス外の生徒
  await seed((db) => setDoc(doc(db, 'users/out1'), { role: 'student', status: 'pending', displayName: 'x', createdAt: past() }));
  await assertFails(getDoc(doc(as('out1'), 'exams/e1')));
});

test('答案：本人のみ・重複提出不可・締切後と提出後は変更不可・得点は書けない', async () => {
  await base();
  const s1 = as('s1');
  const attempt = { uid: 's1', status: 'in_progress', mode: 'normal', minutes: 10, startedAt: serverTimestamp(), answers: {}, flags: {}, saveCount: 0 };
  await assertFails(setDoc(doc(s1, 'exams/e1/attempts/s1'), { ...attempt, minutes: 60 }), '制限時間を偽れない');
  await assertSucceeds(setDoc(doc(s1, 'exams/e1/attempts/s1'), attempt));
  await assertFails(setDoc(doc(s1, 'exams/e1/attempts/s1'), attempt), '二重作成不可');
  await assertFails(setDoc(doc(as('s2'), 'exams/e1/attempts/s1'), { ...attempt, uid: 's1' }), '他人の答案は作れない');
  await assertFails(getDoc(doc(as('s2'), 'exams/e1/attempts/s1')), '他人の答案は読めない');
  await assertSucceeds(updateDoc(doc(s1, 'exams/e1/attempts/s1'), { answers: { q1: { ア: '5' } }, savedAt: serverTimestamp(), saveCount: 1 }));
  await assertFails(updateDoc(doc(s1, 'exams/e1/attempts/s1'), { answers: {}, savedAt: serverTimestamp(), saveCount: 1 }), '保存回数は連番');
  await assertFails(updateDoc(doc(s1, 'exams/e1/attempts/s1'), { startedAt: Timestamp.now(), savedAt: serverTimestamp(), saveCount: 2 }), '開始時刻は変更不可');
  await assertFails(updateDoc(doc(s1, 'exams/e1/attempts/s1'), { score: 100, savedAt: serverTimestamp(), saveCount: 2 }), '得点は書けない');
  await assertSucceeds(updateDoc(doc(s1, 'exams/e1/attempts/s1'), { status: 'submitted', submittedAt: serverTimestamp(), savedAt: serverTimestamp(), saveCount: 2, submission: { chainHead: 'x' } }));
  await assertFails(updateDoc(doc(s1, 'exams/e1/attempts/s1'), { answers: { q1: { ア: '6' } }, savedAt: serverTimestamp(), saveCount: 3 }), '提出後は変更不可');
  await assertFails(setDoc(doc(s1, 'exams/e1/results/s1'), { uid: 's1', total: 100, released: false }), '生徒は結果を書けない');
  // 締切後
  await seed((db) => setDoc(doc(db, 'exams/e1/attempts/s2'), { ...attempt, uid: 's2', startedAt: Timestamp.fromMillis(Date.now() - 11 * 60_000) }));
  await assertFails(updateDoc(doc(as('s2'), 'exams/e1/attempts/s2'), { answers: { q1: { ア: '1' } }, savedAt: serverTimestamp(), saveCount: 1 }), '締切後は保存不可');
});

test('本番環境モード：確定済み答案を受付期限まで一度だけ提出', async () => {
  await base();
  await seed((db) => setDoc(doc(db, 'exams/sec'), publishedExam({ mode: 'secure', packageOpenAt: past(), uploadUntil: future(120), package: { cipher: 'x' } })));
  const sub = { uid: 's1', status: 'submitted', mode: 'secure', minutes: 10, submittedAt: serverTimestamp(), answers: { q1: { ア: '5' } }, flags: {}, submission: { chainHead: 'h' }, clientFinalizedAt: 1 };
  await assertFails(setDoc(doc(as('s1'), 'exams/sec/attempts/s1'), { ...sub, mode: 'normal' }));
  await assertSucceeds(setDoc(doc(as('s1'), 'exams/sec/attempts/s1'), sub));
  await assertFails(setDoc(doc(as('s1'), 'exams/sec/attempts/s1'), sub), '再提出不可');
  await seed((db) => setDoc(doc(db, 'exams/sec2'), publishedExam({ mode: 'secure', packageOpenAt: past(), uploadUntil: past(), package: { cipher: 'x' } })));
  await assertFails(setDoc(doc(as('s1'), 'exams/sec2/attempts/s1'), sub), '受付期限後は不可');
});

test('本番環境モード：開始の鍵片は開始時刻まで生徒に読めない・配信後は変更不可', async () => {
  await base();
  const share = 'a'.repeat(32);
  await seed(async (db) => {
    await setDoc(doc(db, 'exams/kr1'), publishedExam({ mode: 'secure', packageOpenAt: past(), uploadUntil: future(120), package: { cipher: 'x' }, keyReleaseAt: future(10) }));
    await setDoc(doc(db, 'exams/kr1/release/key'), { share });
    await setDoc(doc(db, 'exams/kr2'), publishedExam({ mode: 'secure', packageOpenAt: past(), uploadUntil: future(120), package: { cipher: 'x' }, keyReleaseAt: past() }));
    await setDoc(doc(db, 'exams/kr2/release/key'), { share });
    await setDoc(doc(db, 'users/s9'), { role: 'student', status: 'approved', displayName: 'demo-s9', createdAt: past() });
    // 失効：受付終了後・終了（closed）にしたテスト
    await setDoc(doc(db, 'exams/kr3'), publishedExam({ mode: 'secure', packageOpenAt: past(), uploadUntil: future(120), package: { cipher: 'x' }, keyReleaseAt: past(), closesAt: past() }));
    await setDoc(doc(db, 'exams/kr3/release/key'), { share });
    await setDoc(doc(db, 'exams/kr4'), publishedExam({ mode: 'secure', status: 'closed', packageOpenAt: past(), uploadUntil: future(120), package: { cipher: 'x' }, keyReleaseAt: past() }));
    await setDoc(doc(db, 'exams/kr4/release/key'), { share });
  });
  await assertFails(getDoc(doc(as('s1'), 'exams/kr3/release/key')), '受付終了後は鍵片を読めない（失効）');
  await assertFails(getDoc(doc(as('s1'), 'exams/kr4/release/key')), '終了したテストの鍵片は読めない（失効）');
  await assertSucceeds(getDoc(doc(as('s1'), 'exams/kr1')), '暗号化パッケージは事前取得できる');
  await assertFails(getDoc(doc(as('s1'), 'exams/kr1/release/key')), '開始前は鍵片を読めない');
  await assertSucceeds(getDoc(doc(as('s1'), 'exams/kr2/release/key')), '開始後は読める');
  await assertFails(getDoc(doc(as('s9'), 'exams/kr2/release/key')), 'クラス外の生徒は読めない');
  await assertSucceeds(getDoc(doc(as('t1'), 'exams/kr1/release/key')), '担当教員は読める');
  await assertFails(setDoc(doc(as('t1'), 'exams/kr2/release/key'), { share: 'b'.repeat(32) }), '配信後は変更不可');
  await assertFails(setDoc(doc(as('t1'), 'exams/draft1/release/key'), { share: 'short' }), '形式不正');
  await assertSucceeds(setDoc(doc(as('t1'), 'exams/draft1/release/key'), { share }), '下書き中は作成できる');
});

test('結果：返却前は非公開、本人のみ。修正履歴は追記のみ', async () => {
  await base();
  const t = as('t1');
  await assertSucceeds(setDoc(doc(t, 'exams/e1/results/s1'), { uid: 's1', total: 8, max: 10, status: 'graded', released: false }));
  await assertFails(getDoc(doc(as('s1'), 'exams/e1/results/s1')), '返却前は読めない');
  await assertSucceeds(updateDoc(doc(t, 'exams/e1/results/s1'), { released: true }));
  await assertSucceeds(getDoc(doc(as('s1'), 'exams/e1/results/s1')));
  await assertFails(getDoc(doc(as('s2'), 'exams/e1/results/s1')), '他の生徒の成績は読めない');
  await assertFails(getDocs(collection(as('s1'), 'exams/e1/results')), '一覧は読めない');
  await assertSucceeds(setDoc(doc(t, 'exams/e1/results/s1/edits/x1'), { by: 't1', at: serverTimestamp(), reason: '部分点を追加', questionId: 'q1', from: 8, to: 9 }));
  await assertFails(updateDoc(doc(t, 'exams/e1/results/s1/edits/x1'), { to: 10 }));
  await assertFails(deleteDoc(doc(t, 'exams/e1/results/s1/edits/x1')));
  await assertFails(setDoc(doc(as('t2'), 'exams/e1/results/s2'), { uid: 's2', total: 1, released: false }), '他の教員は書けない');
});

test('採点ロック：期限内は他の実行を拒否', async () => {
  await base();
  const t = as('t1');
  await assertSucceeds(runTransaction(t, async (tx) => {
    const ref = doc(t, 'exams/e1/locks/grading');
    const cur = await tx.get(ref);
    assert.equal(cur.exists(), false);
    tx.set(ref, { holder: 't1', run: 'r1', expiresAt: future(2) });
  }));
  await assertFails(setDoc(doc(as('t2'), 'exams/e1/locks/grading'), { holder: 't2', expiresAt: future(2) }));
});

test('再テスト：対象者以外は読めない（対象者名簿も見えない）', async () => {
  await base();
  await seed(async (db) => {
    await setDoc(doc(db, 'exams/rt'), publishedExam({ kind: 'retest', parentExamId: 'e1' }));
    await setDoc(doc(db, 'exams/rt/targets/s2'), { reason: 'absent' });
  });
  await assertSucceeds(getDoc(doc(as('s2'), 'exams/rt')));
  await assertFails(getDoc(doc(as('s1'), 'exams/rt')));
  await assertFails(getDocs(collection(as('s2'), 'exams/rt/targets')));
});

test('操作履歴・集計', async () => {
  await base();
  await assertSucceeds(setDoc(doc(as('t1'), 'auditLogs/a1'), { actor: 't1', action: 'publish', target: 'exams/e1', detail: null, at: serverTimestamp() }));
  await assertFails(setDoc(doc(as('t1'), 'auditLogs/a2'), { actor: 't2', action: 'publish', target: 'x', detail: null, at: serverTimestamp() }), 'なりすまし不可');
  await assertFails(updateDoc(doc(as('t1'), 'auditLogs/a1'), { action: 'x' }));
  await assertFails(getDoc(doc(as('t1'), 'auditLogs/a1')), '閲覧は管理者のみ');
  await assertSucceeds(getDoc(doc(as('admin1'), 'auditLogs/a1')));
  await assertFails(setDoc(doc(as('s1'), 'auditLogs/a3'), { actor: 's1', action: 'x', target: 'x', detail: null, at: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(as('t1'), 'metrics/2026-12-13'), { analyses: 1, updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(as('t1'), 'metrics/2026-12-14'), { studentName: 'x' }), '個人情報の項目は不可');
});

test('生徒向け一覧（feed）とお知らせ', async () => {
  await base();
  await assertSucceeds(setDoc(doc(as('t1'), 'classes/c1/feed/e1'), { title: '合成テスト', kind: 'main', mode: 'normal', minutes: 10, opensAt: past(), closesAt: future(), status: 'published', updatedAt: serverTimestamp() }));
  await assertSucceeds(getDocs(collection(as('s1'), 'classes/c1/feed')));
  await seed((db) => setDoc(doc(db, 'users/out1'), { role: 'student', status: 'pending', displayName: 'x', createdAt: past() }));
  await assertFails(getDocs(collection(as('out1'), 'classes/c1/feed')));
  await assertSucceeds(setDoc(doc(as('t1'), 'users/s2/inbox/e1'), { title: '再テスト', classId: 'c1', kind: 'retest', at: serverTimestamp() }));
  await assertFails(getDoc(doc(as('s1'), 'users/s2/inbox/e1')));
  await assertSucceeds(getDoc(doc(as('s2'), 'users/s2/inbox/e1')));
});

test('緊急遮断ルール：すべて拒否', async () => {
  const lock = await initializeTestEnvironment({ projectId: PROJECT + '-lock', firestore: { host: env.emulators.firestore.host, port: env.emulators.firestore.port, rules: readFileSync('firestore.lockdown.rules', 'utf8') } });
  await assertFails(getDoc(doc(lock.authenticatedContext('t1', google).firestore(), 'exams/e1')));
  await assertFails(setDoc(doc(lock.authenticatedContext('admin1', google).firestore(), 'x/y'), { a: 1 }));
  await lock.cleanup();
});
