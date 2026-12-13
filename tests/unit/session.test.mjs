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

test('停止中の制限時間：止める・進める・上限まで止める（3方式）', () => {
  const run = (pause) => {
    const c = { wall: 0, mono: 0, boot: 'b1' };
    const at = (ms) => ({ wall: ms, mono: ms, boot: 'b1' });
    const st = S.start(S.createSession({ examId: 'e', attemptId: 'a', mode: 'secure', durationMs: 10 * 60000, questionIds: ['q1'], pause }), c);
    S.tick(st, at(60000));                      // 1分解答
    S.report(st, at(60000), 'hidden');          // 画面離脱で停止
    assert.equal(st.status, 'locked');
    S.tick(st, at(60000 + 5 * 60000));          // 5分停止
    return st;
  };
  const p = run({ policy: 'pause' });
  assert.equal(S.remainingMs(p), 9 * 60000, '止める：停止中は減らない');
  const r = run({ policy: 'run' });
  assert.equal(S.remainingMs(r), 4 * 60000, '進める：停止中も減る');
  const k = run({ policy: 'cap', capMs: 3 * 60000 });
  assert.equal(S.remainingMs(k), 7 * 60000, '上限3分：超えた2分だけ減る');
  // 進める方式では、停止中に時間切れになると停止のまま確定（自動で0点にはしない。記録は残る）
  const c0 = { wall: 0, mono: 0, boot: 'b' };
  const st = S.start(S.createSession({ examId: 'e', attemptId: 'a', mode: 'secure', durationMs: 60000, questionIds: ['q1'], pause: { policy: 'run' } }), c0);
  S.report(st, { wall: 1000, mono: 1000, boot: 'b' }, 'hidden');
  S.tick(st, { wall: 120000, mono: 120000, boot: 'b' });
  assert.equal(st.status, 'finalized'); assert.equal(st.finalReason, 'timeout');
  assert.equal(st.events.find((e) => e.type === 'finalize').detail?.locked ?? true, true);
  // 不正な指定は既定（止める）に戻す
  assert.deepEqual(S.normalizePause({ policy: 'x' }), { policy: 'pause', capMs: null });
  assert.equal(S.normalizePause({ policy: 'cap', capMs: 999 * 60000 }).capMs, 30 * 60000);
});

test('再起動・時刻変更：本番環境モードは停止し、解答は消えない。確定後は変更できない', () => {
  const st = S.start(S.createSession({ examId: 'e', attemptId: 'a', mode: 'secure', durationMs: 600000, questionIds: ['q1'] }), { wall: 0, mono: 0, boot: 'b1' });
  S.setCell(st, { wall: 1000, mono: 1000, boot: 'b1' }, 'q1', 'ア', '5');
  // 端末の時計を1時間進める（単調時計は1秒）
  S.tick(st, { wall: 3600000 + 2000, mono: 2000, boot: 'b1' });
  assert.equal(st.status, 'locked'); assert.equal(st.locks.at(-1).reason, 'clock-jump');
  // ブラウザの再起動（boot が変わる）
  const st2 = JSON.parse(JSON.stringify(st));
  S.tick(st2, { wall: 3600000 + 5000, mono: 10, boot: 'b2' });
  assert.equal(st2.answers.q1['ア'], '5', '再起動後も解答が残る');
  assert.ok(st2.events.some((e) => e.type === 'reload'));
  st2.status = 'running';
  S.finalize(st2, { wall: 3600000 + 6000, mono: 20, boot: 'b2' });
  assert.throws(() => S.setCell(st2, { wall: 3600000 + 7000, mono: 30, boot: 'b2' }, 'q1', 'ア', '9'), /解答できません/);
  assert.equal(st2.answers.q1['ア'], '5', '確定後は変更できない');
  assert.equal(S.verifyChain(st2).ok, true);
});

test('rc.4 オフライン再起動：停止・教員の確認事項、閉じていた間の時間、端末時刻の巻き戻し', () => {
  const s = mk();
  S.setCell(s, clockAt(2000, 1000), 'q1', 'ア', '5');
  // 60 秒閉じていて、通信のない状態で再起動
  S.resume(s, clockAt(62000, 10, 'b2'), { offline: true, appVersion: '1.0.0-rc.4' });
  assert.equal(s.status, 'locked');
  assert.equal(S.currentLock(s).reason, 'offline-restart');
  const ev = s.events.find((e) => e.type === 'offline-restart');
  assert.equal(ev.detail.gapMs, 61000); // 最後に時刻を記録した開始時点（1000）から
  assert.equal(ev.detail.appVersion, '1.0.0-rc.4');
  assert.ok(S.reviewNotes(s).some((n) => n.severity === 'review' && /通信のない状態での再起動/.test(n.text)));
  // 通信がある状態の再起動は従来どおり reload
  const t = mk();
  S.resume(t, clockAt(5000, 10, 'b2'));
  assert.equal(S.currentLock(t).reason, 'reload');
  // 端末時刻を戻して再起動：時刻の変更として記録し、閉じていた間を数えない
  const u = mk();
  S.tick(u, clockAt(61000, 60000));
  const active = u.activeMs;
  S.resume(u, clockAt(1000, 5, 'b3'), { offline: true });
  assert.ok(u.events.some((e) => e.type === 'clock-jump' && e.detail.onRestart));
  assert.equal(u.activeMs, active);
});

test('rc.4 確定後・提出後に端末から消す情報、答案と記録の照合', () => {
  const s = mk();
  s.questions = [{ id: 'q1' }]; s.unlock = { slots: [] };
  S.setCell(s, clockAt(2000, 1000), 'q1', 'ア', '5');
  S.dropSecrets(s);
  assert.ok(s.unlock && s.questions, '受験中は残す（再起動後の解除・表示に必要）');
  assert.equal(S.answersMatchChain(s), true);
  S.finalize(s, clockAt(3000, 2000));
  S.dropSecrets(s);
  assert.equal(s.unlock, undefined, '確定後は解除の検証値を消す');
  assert.ok(s.questions);
  // 確定後に端末内の答案を書き換えると、記録と一致しない（教員の確認事項になる。自動で減点しない）
  const tampered = structuredClone(s);
  tampered.answers.q1.ア = '9';
  assert.equal(S.answersMatchChain(tampered), false);
  assert.ok(S.reviewNotes(tampered).some((n) => /一致しません/.test(n.text)));
  assert.throws(() => S.setCell(s, clockAt(4000, 3000), 'q1', 'ア', '9'));
  S.markSubmitted(s, clockAt(5000, 4000), null);
  S.dropSecrets(s);
  assert.equal(s.questions, undefined, '提出後は問題を消す');
  const n = S.start(S.createSession({ examId: 'e2', attemptId: 'a2', mode: 'normal', durationMs: 60000, questionIds: ['q1'] }), clockAt(0, 0));
  n.questions = [1];
  S.finalize(n, clockAt(1, 1)); S.markSubmitted(n, clockAt(2, 2)); S.dropSecrets(n);
  assert.deepEqual(n.questions, [1], '通常モードには影響しない');
});
