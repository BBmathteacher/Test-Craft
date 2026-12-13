// 攻撃・誤用のシナリオ集（rc.3）：不正アクセス・他人の答案閲覧・得点改変・未承認利用者のアクセス
// Firestore エミュレータ・本番と同じ firestore.rules・合成データのみ
import { readFileSync } from 'node:fs';
import test, { after, before } from 'node:test';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs, serverTimestamp, Timestamp } from 'firebase/firestore';

let env;
const provider = (p) => ({ firebase: { sign_in_provider: p } });
const as = (uid, p = 'google.com') => env.authenticatedContext(uid, provider(p)).firestore();
const nobody = () => env.unauthenticatedContext().firestore();
const past = () => Timestamp.fromMillis(Date.now() - 3600_000);
const future = (min = 60) => Timestamp.fromMillis(Date.now() + min * 60_000);
const exam = (over = {}) => ({ ownerUid: 't1', classId: 'c1', title: '合成', kind: 'main', mode: 'normal', status: 'published', minutes: 10,
  opensAt: past(), closesAt: future(), questions: [{ id: 'q1', no: 1, points: 10 }], contentDigest: 'x', createdAt: past(), ...over });
const seed = (fn) => env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore()));

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-testcraft-attacks', firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') } });
  await seed(async (db) => {
    await setDoc(doc(db, 'users/t1'), { role: 'teacher', status: 'approved', displayName: '教員A', createdAt: past() });
    await setDoc(doc(db, 'users/t2'), { role: 'teacher', status: 'approved', displayName: '教員B', createdAt: past() });
    await setDoc(doc(db, 'users/tp'), { role: 'teacher', status: 'pending', displayName: '申請中', createdAt: past() });
    await setDoc(doc(db, 'users/ts'), { role: 'teacher', status: 'suspended', displayName: '停止中', createdAt: past() });
    await setDoc(doc(db, 'classes/c1'), { ownerUid: 't1', name: 'A組', joinCode: 'ABCD1234', createdAt: past() });
    await setDoc(doc(db, 'classes/c2'), { ownerUid: 'ts', name: '停止中の教員のクラス', joinCode: 'ZZZZ9999', createdAt: past() });
    for (const [s, st] of [['s1', 'approved'], ['s2', 'approved'], ['sp', 'pending'], ['sr', 'removed']]) {
      await setDoc(doc(db, `users/${s}`), { role: 'student', status: 'pending', displayName: 'demo-' + s, createdAt: past() });
      await setDoc(doc(db, `classes/c1/members/${s}`), { status: st, displayName: 'demo-' + s, joinCode: 'ABCD1234', joinedAt: past() });
    }
    await setDoc(doc(db, 'exams/e1'), exam());
    await setDoc(doc(db, 'exams/e1/keys/main'), { keys: { q1: { key: { ア: '5' } } } });
    await setDoc(doc(db, 'exams/e1/attempts/s1'), { uid: 's1', status: 'submitted', mode: 'normal', minutes: 10, startedAt: past(), answers: { q1: { ア: '5' } }, flags: {}, saveCount: 2 });
    await setDoc(doc(db, 'exams/e1/results/s1'), { uid: 's1', total: 4, max: 10, status: 'graded', released: true });
    await setDoc(doc(db, 'exams/e1/results/s2'), { uid: 's2', total: 9, max: 10, status: 'graded', released: false });
    await setDoc(doc(db, 'exams/e2'), exam({ ownerUid: 'ts', classId: 'c2' }));
    await setDoc(doc(db, 'auditLogs/a1'), { actor: 't1', action: 'publish', target: 'exams/e1', at: past() });
  });
});
after(async () => { await env?.cleanup(); });

test('未ログイン：何も読めず、何も書けない', async () => {
  const db = nobody();
  for (const p of ['exams/e1', 'exams/e1/keys/main', 'exams/e1/attempts/s1', 'exams/e1/results/s1', 'users/s1', 'classes/c1', 'auditLogs/a1']) {
    await assertFails(getDoc(doc(db, p)), p);
  }
  await assertFails(setDoc(doc(db, 'users/x'), { role: 'teacher', status: 'approved', displayName: 'x', createdAt: serverTimestamp() }));
});

test('Google 以外のログイン（匿名・パスワード）：利用登録できず、承認済みと同じ uid でも教員の権限を持たない', async () => {
  for (const p of ['anonymous', 'password']) {
    await assertFails(setDoc(doc(as('n-' + p, p), 'users/n-' + p), { role: 'student', status: 'pending', displayName: 'x', createdAt: serverTimestamp() }), p);
    // 承認済み教員 t1 の uid を、Google 以外の方法で名乗った場合
    await assertFails(getDoc(doc(as('t1', p), 'exams/e1/keys/main')), p + ' で正答は読めない');
    await assertFails(setDoc(doc(as('t1', p), 'classes/cx'), { ownerUid: 't1', name: 'x', joinCode: 'ABCDEFGH', createdAt: serverTimestamp() }), p + ' でクラスを作れない');
  }
});

test('未承認・停止中の教員：クラス作成・試験作成・自分の過去データの閲覧ができない', async () => {
  for (const t of ['tp', 'ts']) {
    await assertFails(setDoc(doc(as(t), 'classes/c-' + t), { ownerUid: t, name: 'x', joinCode: 'ABCDEFGH', createdAt: serverTimestamp() }), t);
    await assertFails(setDoc(doc(as(t), 'exams/x-' + t), { ...exam({ ownerUid: t, classId: 'c2' }), status: 'draft' }), t);
  }
  await assertFails(getDoc(doc(as('ts'), 'exams/e2')), '停止中は自分の試験も読めない');
  await assertFails(getDocs(collection(as('ts'), 'classes/c2/members')), '停止中は名簿を読めない');
});

test('他人の答案・成績：生徒も他の教員も読めない', async () => {
  await assertFails(getDoc(doc(as('s2'), 'exams/e1/attempts/s1')), '他の生徒の答案');
  await assertFails(getDocs(collection(as('s2'), 'exams/e1/attempts')), '答案の一覧');
  await assertFails(getDoc(doc(as('s1'), 'exams/e1/results/s2')), '他の生徒の成績');
  await assertFails(getDoc(doc(as('t2'), 'exams/e1/attempts/s1')), '他の教員は答案を読めない');
  await assertFails(getDoc(doc(as('t2'), 'exams/e1/results/s1')), '他の教員は成績を読めない');
  await assertFails(getDoc(doc(as('t2'), 'exams/e1/keys/main')), '他の教員は正答を読めない');
  await assertFails(getDoc(doc(as('s1'), 'exams/e1/keys/main')), '生徒は正答を読めない');
});

test('得点の改変：生徒は返却済みの自分の成績も書き換えられない。他の教員も不可', async () => {
  await assertSucceeds(getDoc(doc(as('s1'), 'exams/e1/results/s1')), '返却済みの自分の成績は読める');
  await assertFails(updateDoc(doc(as('s1'), 'exams/e1/results/s1'), { total: 10 }));
  await assertFails(deleteDoc(doc(as('s1'), 'exams/e1/results/s1')));
  await assertFails(setDoc(doc(as('s1'), 'exams/e1/results/s1/edits/z'), { by: 's1', at: serverTimestamp(), reason: 'x', questionId: 'q1', from: 4, to: 10 }));
  await assertFails(updateDoc(doc(as('t2'), 'exams/e1/results/s1'), { total: 10 }), '他の教員');
  await assertFails(updateDoc(doc(as('s1'), 'exams/e1/attempts/s1'), { answers: { q1: { ア: '6' } }, saveCount: 3, savedAt: serverTimestamp() }), '提出済み答案の書き換え');
  await assertFails(deleteDoc(doc(as('s1'), 'exams/e1/attempts/s1')), '答案の削除');
});

test('クラスの承認：申請中・除外された生徒は試験を読めず、受験できない', async () => {
  for (const s of ['sp', 'sr']) {
    await assertFails(getDoc(doc(as(s), 'exams/e1')), s);
    await assertFails(getDocs(collection(as(s), 'classes/c1/feed')), s);
    await assertFails(setDoc(doc(as(s), 'exams/e1/attempts/' + s), { uid: s, status: 'in_progress', mode: 'normal', minutes: 10, startedAt: serverTimestamp(), answers: {}, flags: {}, saveCount: 0 }), s);
  }
  await assertFails(getDoc(doc(as('s1'), 'exams/e2')), '別のクラスの試験は読めない');
});

test('監査記録：教員・生徒は読めず、改ざん・削除もできない', async () => {
  await assertFails(getDoc(doc(as('t1'), 'auditLogs/a1')));
  await assertFails(getDoc(doc(as('s1'), 'auditLogs/a1')));
  await assertFails(updateDoc(doc(as('t1'), 'auditLogs/a1'), { action: 'x' }));
  await assertFails(deleteDoc(doc(as('t1'), 'auditLogs/a1')));
  await assertFails(setDoc(doc(as('t1'), 'auditLogs/a2'), { actor: 't2', action: 'x', target: 'y', at: serverTimestamp() }), '他人を名乗れない');
});
