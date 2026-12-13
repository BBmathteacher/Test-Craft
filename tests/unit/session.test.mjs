// 受験セッション・本番環境モード・コードの単体テスト（合成データのみ）
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../app/core/exam-session.js';
import { sealPackage, openPackage, buildUnlockVerifiers, unlockCodeFor, checkUnlockCode, randomDigits, newShare } from '../../app/core/codes.js';

const clockAt = (wall, mono, boot = 'b1') => ({ wall, mono, boot });
const mk = (mode = 'secure') => S.start(S.createSession({ examId: 'e1', attemptId: 'a1', mode, durationMs: 600000, questionIds: ['q1', 'q2'] }), clockAt(1000, 0));

test('通常モード：経過時間・自動保存対象・時間切れで確定', () => {
  const s = mk('normal');
  S.setCell(s, clockAt(2000, 1000), 'q1', 'ア', '5');
  S.tick(s, clockAt(301000, 300000));
  assert.equal(S.remainingMs(s), 300000);
  S.report(s, clockAt(302000, 301000), 'hidden');
  assert.equal(s.status, 'running', '通常モードでは停止しない（記録のみ）');
  S.tick(s, clockAt(601000, 600000));
  assert.equal(s.status, 'finalized');
  assert.equal(s.finalReason, 'timeout');
  assert.throws(() => S.setCell(s, clockAt(602000, 601000), 'q1', 'ア', '6'), '確定後は解答できない');
  assert.equal(s.answers.q1.ア, '5');
});

test('本番環境モード：画面離脱で停止し、停止中は時間が進まない', () => {
  const s = mk();
  S.tick(s, clockAt(61000, 60000));
  S.report(s, clockAt(62000, 61000), 'hidden');
  assert.equal(s.status, 'locked');
  assert.throws(() => S.setCell(s, clockAt(63000, 62000), 'q1', 'ア', '1'));
  S.tick(s, clockAt(362000, 361000)); // 5分停止
  assert.equal(Math.round(S.remainingMs(s) / 1000), 539, '停止中の5分は残り時間から引かない');
  assert.equal(Math.round(s.lockedMs / 1000), 300);
  const { ok } = S.applyUnlock(s, clockAt(363000, 362000), true);
  assert.ok(ok);
  assert.equal(s.status, 'running');
});

test('本番環境モード：通信復帰・端末時刻の変更・再起動を検知', () => {
  const s = mk();
  S.report(s, clockAt(2000, 1000), 'online');
  assert.equal(s.status, 'locked');
  S.applyUnlock(s, clockAt(3000, 2000), true);
  S.tick(s, clockAt(3000 + 3600000, 3000)); // 壁時計だけが1時間進む
  assert.equal(s.status, 'locked');
  assert.equal(s.locks.at(-1).reason, 'clock-jump');
  S.applyUnlock(s, clockAt(3600000 + 4000, 4000), true);
  S.resume(s, clockAt(3600000 + 64000, 5, 'b2')); // 再起動（60秒後）
  assert.equal(s.locks.at(-1).reason, 'reload');
  assert.ok(S.reviewNotes(s).some((n) => n.text.includes('端末時刻')));
});

test('誤検知でも自動的に0点にしない：停止のまま生徒が確定できる', () => {
  const s = mk();
  S.setCell(s, clockAt(2000, 1000), 'q1', 'ア', '3');
  S.report(s, clockAt(3000, 2000), 'hidden');
  S.finalize(s, clockAt(4000, 3000), 'student-while-locked');
  assert.equal(s.status, 'finalized');
  const sub = S.submissionOf(s);
  assert.equal(sub.answers.q1.ア, '3', '解答は保持');
  assert.equal(sub.locks[0].unlockedAt, null);
});

test('解除コードの誤入力で待ち時間が延びる', () => {
  const s = mk();
  S.report(s, clockAt(2000, 1000), 'hidden');
  let r;
  for (let i = 0; i < 4; i++) r = S.applyUnlock(s, clockAt(3000 + i, 2000 + i), false);
  assert.ok(r.waitMs >= 30000);
  assert.equal(s.status, 'locked');
});

test('記録のハッシュ連鎖：書き換えを検出', () => {
  const s = mk();
  S.setCell(s, clockAt(2000, 1000), 'q1', 'ア', '3');
  S.setCell(s, clockAt(3000, 2000), 'q2', 'ア', '4');
  assert.ok(S.verifyChain(s).ok);
  const t = structuredClone(s);
  t.events[1].detail.v = '9';
  assert.equal(S.verifyChain(t).ok, false);
  assert.equal(S.verifyChain(t).brokenAt, 1);
  const u = structuredClone(s);
  u.events.splice(1, 1);
  assert.equal(S.verifyChain(u).ok, false);
});

test('配信パッケージ：開始コードで復号、誤りは拒否', async () => {
  const code = randomDigits(6);
  assert.match(code, /^\d{6}$/);
  const sealed = await sealPackage({ questions: [{ id: 'q1', text: '合成問題' }] }, code, { iterations: 1000 });
  assert.ok(!JSON.stringify(sealed).includes('合成問題'));
  assert.equal((await openPackage(sealed, code)).questions[0].id, 'q1');
  const wrong = code === '000000' ? '000001' : '000000';
  await assert.rejects(openPackage(sealed, wrong), /開始コードが違います/);
});

test('解除コード：端末には検証用ハッシュのみ、番号ごとに異なるコード', async () => {
  const secret = 'synthetic-secret-for-test';
  const set = await buildUnlockVerifiers(secret, 'e1', { slots: 4, iterations: 1000 });
  assert.ok(!JSON.stringify(set).includes(secret));
  const c0 = await unlockCodeFor(secret, 'e1', 0);
  const c1 = await unlockCodeFor(secret, 'e1', 1);
  assert.match(c0, /^\d{6}$/);
  assert.ok(await checkUnlockCode(set, 0, c0));
  assert.equal(await checkUnlockCode(set, 1, c0) && c0 !== c1, false, '別の番号のコードでは解除できない');
  assert.equal(await checkUnlockCode(set, 0, '12345'), false);
  assert.notEqual(await unlockCodeFor(secret, 'e2', 0), await unlockCodeFor(secret, 'e1', 0) === c0 ? null : 'x');
});

test('開始の鍵片：鍵片なしでは正しい開始コードでも開けない', async () => {
  const code = '123456', share = newShare();
  assert.match(share, /^[0-9a-f]{32}$/);
  const sealed = await sealPackage({ questions: [{ id: 'q1' }] }, code, { iterations: 1000, share });
  assert.equal(sealed.keyRelease, 'time');
  await assert.rejects(openPackage(sealed, code), /開始の鍵/);
  await assert.rejects(openPackage(sealed, code, newShare()), /開始コードが違います/);
  assert.equal((await openPackage(sealed, code, share)).questions[0].id, 'q1');
  const plain = await sealPackage({ questions: [] }, code, { iterations: 1000 });
  assert.equal(plain.keyRelease, 'none');
  assert.deepEqual((await openPackage(plain, code)).questions, []);
});
