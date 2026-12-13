// 受験セッションの状態機械（通常モード／本番環境モード共通）。
// DOM や保存先に依存しない。時刻は clock = {wall: Date.now(), mono: performance.now(), boot: 起動ID} で渡す。
// 記録はハッシュ連鎖にして、後からの書き換え・削除を検出できるようにする（鍵は端末内にあるため、
// 完全な改ざん防止ではなく「整合性の確認」）。誤検知で自動的に 0 点にすることはしない。
import { sha256Hex, stableJson } from './hash.js';

export const MODES = { NORMAL: 'normal', SECURE: 'secure' };
export const CLOCK_JUMP_MS = 5000;

// 本番環境モードで受験を停止する出来事（通常モードでは記録のみ）
export const LOCK_TRIGGERS = new Set(['hidden', 'pagehide', 'online', 'reload', 'offline-restart', 'clock-jump']);
// 記録のみの出来事
export const RECORD_ONLY = new Set(['visible', 'blur', 'focus', 'offline', 'resize', 'fullscreen-exit', 'copy', 'paste', 'contextmenu', 'online-at-start']);

export const EVENT_LABELS = {
  start: '受験開始', answer: '解答', flag: '見直し', hidden: '画面から離れた', visible: '画面に戻った', pagehide: 'アプリを閉じた',
  online: '通信が復帰した', offline: '通信が切れた', reload: '再読み込み・再起動', 'clock-jump': '端末時刻の変更', blur: 'フォーカスを失った',
  focus: 'フォーカスを得た', resize: '画面サイズ変更', 'fullscreen-exit': '全画面を終了', lock: '受験停止', unlock: '教員が解除',
  'unlock-fail': '解除コード誤り', finalize: '解答確定', submit: '提出完了', copy: 'コピー操作', paste: '貼り付け操作', contextmenu: '長押しメニュー',
  'online-at-start': '通信がある状態で開始', 'offline-restart': '通信のない状態でアプリを再起動',
};

function pushEvent(state, clock, type, detail) {
  const prev = state.events.length ? state.events[state.events.length - 1].h : state.genesis;
  const e = { seq: state.events.length, type, wall: clock.wall, active: Math.round(state.activeMs), detail: detail ?? null, prev };
  e.h = sha256Hex(prev + stableJson({ ...e, prev: undefined }));
  state.events.push(e);
  return e;
}

export function verifyChain(state) {
  let prev = state.genesis;
  for (let i = 0; i < state.events.length; i++) {
    const e = state.events[i];
    const { h, ...rest } = e;
    if (e.seq !== i || e.prev !== prev) return { ok: false, brokenAt: i };
    if (sha256Hex(prev + stableJson({ ...rest, prev: undefined })) !== h) return { ok: false, brokenAt: i };
    prev = h;
  }
  return { ok: true, brokenAt: null };
}

// 停止中の制限時間の扱い（本番環境モード）
//  pause … 停止中は時間を止める（既定。誤検知で生徒が不利にならない）
//  run   … 停止中も時間を進める（停止を繰り返して時間を延ばすことができない）
//  cap   … 停止の合計が capMs までは止め、それを超えた分は進める（両者の折衷）
// 通常モードは受付終了（deadlineWall）で必ず終わる。本番環境モードはサーバー側の提出期限（uploadUntil）を過ぎた答案を Rules が拒否する。
export const PAUSE_POLICIES = {
  pause: '停止中は時間を止める（推奨）',
  run: '停止中も時間を進める',
  cap: '停止の合計が上限までは止め、超えた分は進める',
};
export function normalizePause(p) {
  const policy = p && PAUSE_POLICIES[p.policy] ? p.policy : 'pause';
  const capMs = policy === 'cap' ? Math.max(0, Math.min(30 * 60000, Number(p.capMs) || 180000)) : null;
  return { policy, capMs };
}

export function createSession({ examId, attemptId, mode = MODES.NORMAL, durationMs, questionIds, deadlineWall = null, pause = null }) {
  if (!(durationMs > 0)) throw new Error('制限時間が不正です');
  return {
    v: 1, examId, attemptId, mode, durationMs, deadlineWall, pause: normalizePause(pause),
    status: 'ready', activeMs: 0, lockedMs: 0,
    lastWall: null, lastMono: null, boot: null,
    answers: Object.fromEntries(questionIds.map((id) => [id, {}])),
    flags: {}, locks: [], usedSlots: [],
    genesis: sha256Hex(`${examId}:${attemptId}`), events: [],
    finalizedAt: null, finalReason: null, submittedAt: null,
  };
}

export function start(state, clock) {
  if (state.status !== 'ready') return state;
  state.status = 'running';
  state.lastWall = clock.wall; state.lastMono = clock.mono; state.boot = clock.boot;
  pushEvent(state, clock, 'start', { mode: state.mode });
  return state;
}

export function remainingMs(state, clock) {
  let r = state.durationMs - state.activeMs;
  if (state.deadlineWall != null && clock) r = Math.min(r, state.deadlineWall - clock.wall);
  return Math.max(0, r);
}

// 停止中の経過時間を計上する（方式に応じて、制限時間からも差し引く）
function addLocked(state, dm) {
  const p = state.pause || { policy: 'pause' };
  const before = state.lockedMs;
  state.lockedMs += dm;
  if (p.policy === 'run') state.activeMs += dm;
  else if (p.policy === 'cap') state.activeMs += Math.max(0, state.lockedMs - p.capMs) - Math.max(0, before - p.capMs);
}
function checkTimeout(state, clock) {
  if ((state.status === 'running' || state.status === 'locked') && remainingMs(state, clock) <= 0) finalize(state, clock, 'timeout');
}

// 経過時間の更新。停止中の扱いは state.pause による
export function tick(state, clock) {
  if (state.status !== 'running' && state.status !== 'locked') return state;
  if (clock.boot !== state.boot) return resume(state, clock);
  const dm = clock.mono - state.lastMono;
  const dw = clock.wall - state.lastWall;
  state.lastWall = clock.wall; state.lastMono = clock.mono;
  if (state.status === 'running') state.activeMs += Math.max(0, dm);
  else addLocked(state, Math.max(0, dm));
  if (Math.abs(dw - dm) > CLOCK_JUMP_MS) report(state, clock, 'clock-jump', { wallDelta: Math.round(dw), monoDelta: Math.round(dm) });
  checkTimeout(state, clock);
  return state;
}

// 再読み込み・再起動後の再開。不在の時間は壁時計で計上し、本番環境モードでは停止する
// 再読み込み・アプリの再起動（Safari の終了を含む）からの再開。
// 閉じていた間も時刻（端末時刻の差）は経過として数える（停止中なら停止時間）。
// info.offline … 通信のない状態での再起動（本番環境モードでは停止し、教員の確認を必要とする）
// 端末時刻が前回の保存より戻っていたら、時刻の変更として記録する（閉じていた間の時間は数えない）
export function resume(state, clock, info = {}) {
  if (state.status !== 'running' && state.status !== 'locked') { state.boot = clock.boot; return state; }
  const last = state.lastWall ?? clock.wall;
  const gap = Math.max(0, clock.wall - last);
  if (state.status === 'running') state.activeMs += gap; else addLocked(state, gap);
  state.boot = clock.boot; state.lastWall = clock.wall; state.lastMono = clock.mono;
  if (last - clock.wall > CLOCK_JUMP_MS) report(state, clock, 'clock-jump', { onRestart: true, wallDelta: Math.round(clock.wall - last) });
  const detail = { gapMs: Math.round(gap) };
  if (info.appVersion) detail.appVersion = String(info.appVersion).slice(0, 40);
  report(state, clock, info.offline ? 'offline-restart' : 'reload', detail);
  checkTimeout(state, clock);
  return state;
}

// 同じ起動内なら、出来事の時点までの経過時間を計上する
function accrue(state, clock) {
  if (clock.boot !== state.boot || state.lastMono == null) return;
  const dm = Math.max(0, clock.mono - state.lastMono);
  if (state.status === 'running') state.activeMs += dm; else if (state.status === 'locked') addLocked(state, dm);
  state.lastWall = clock.wall; state.lastMono = clock.mono;
}

export function report(state, clock, type, detail) {
  if (state.status === 'finalized' || state.status === 'submitted' || state.status === 'ready') return state;
  accrue(state, clock);
  pushEvent(state, clock, type, detail);
  if (state.mode === MODES.SECURE && LOCK_TRIGGERS.has(type) && state.status === 'running') lock(state, clock, type);
  return state;
}

function pickSlot(state, slots) {
  const free = Array.from({ length: slots }, (_, i) => i).filter((i) => !state.usedSlots.includes(i));
  const pool = free.length ? free : Array.from({ length: slots }, (_, i) => i);
  const r = new Uint32Array(1); globalThis.crypto.getRandomValues(r);
  return pool[r[0] % pool.length];
}

export function lock(state, clock, reason, slots = 48) {
  if (state.status !== 'running') return state;
  const slot = pickSlot(state, slots);
  state.usedSlots.push(slot);
  state.status = 'locked';
  state.locks.push({ seq: state.locks.length + 1, reason, at: clock.wall, slot, unlockedAt: null, fails: 0 });
  pushEvent(state, clock, 'lock', { reason, slot });
  return state;
}

export function currentLock(state) { return state.status === 'locked' ? state.locks[state.locks.length - 1] : null; }

// 解除コードの照合結果を反映（照合は codes.checkUnlockCode で行う）
export function applyUnlock(state, clock, ok) {
  const l = currentLock(state);
  if (!l) return { state, ok: false, waitMs: 0 };
  if (!ok) {
    l.fails += 1;
    pushEvent(state, clock, 'unlock-fail', { slot: l.slot, fails: l.fails });
    return { state, ok: false, waitMs: unlockWaitMs(l.fails) };
  }
  l.unlockedAt = clock.wall;
  state.status = 'running';
  state.lastWall = clock.wall; state.lastMono = clock.mono; state.boot = clock.boot;
  pushEvent(state, clock, 'unlock', { slot: l.slot });
  return { state, ok: true, waitMs: 0 };
}

// 誤入力が続くと待ち時間を延ばす（総当たり対策）
export function unlockWaitMs(fails) { return fails < 3 ? 0 : Math.min(300000, 15000 * 2 ** (fails - 3)); }

export function setCell(state, clock, questionId, cell, value) {
  if (state.status !== 'running') throw new Error('現在は解答できません');
  if (!(questionId in state.answers)) throw new Error('問題がありません');
  if (value !== '' && !/^[0-9-]$/.test(value)) throw new Error('入力できない文字です');
  const a = state.answers[questionId];
  if (value === '') delete a[cell]; else a[cell] = value;
  pushEvent(state, clock, 'answer', { q: questionId, c: cell, v: value });
  return state;
}

export function toggleFlag(state, clock, questionId) {
  if (state.status !== 'running') return state;
  state.flags[questionId] = !state.flags[questionId];
  pushEvent(state, clock, 'flag', { q: questionId, on: state.flags[questionId] });
  return state;
}

// 解答確定（提出ボタン・時間切れ・停止中の生徒による確定）
export function finalize(state, clock, reason = 'submit') {
  if (state.status === 'finalized' || state.status === 'submitted' || state.status === 'ready') return state;
  pushEvent(state, clock, 'finalize', { reason, locked: state.status === 'locked' });
  state.status = 'finalized';
  state.finalizedAt = clock.wall; state.finalReason = reason;
  return state;
}

export function markSubmitted(state, clock, receipt) {
  if (state.status !== 'finalized') return state;
  state.status = 'submitted'; state.submittedAt = clock.wall;
  state.receipt = receipt ?? null;
  return state;
}

// 提出データ（サーバーへ送る形）。答案・記録・連鎖ハッシュを含む
export function submissionOf(state) {
  const counts = {};
  for (const e of state.events) counts[e.type] = (counts[e.type] || 0) + 1;
  return {
    examId: state.examId, attemptId: state.attemptId, mode: state.mode,
    answers: state.answers, flags: state.flags,
    activeMs: Math.round(state.activeMs), lockedMs: Math.round(state.lockedMs),
    finalizedAt: state.finalizedAt, finalReason: state.finalReason,
    locks: state.locks.map(({ seq, reason, at, slot, unlockedAt, fails }) => ({ seq, reason, at, slot, unlockedAt, fails })),
    eventCounts: counts,
    chainHead: state.events.length ? state.events[state.events.length - 1].h : state.genesis,
    eventCount: state.events.length,
  };
}

// 解答の記録（answer の出来事）を順に適用した結果が、保存された答案と一致するか
export function answersFromChain(state) {
  const out = {};
  for (const id of Object.keys(state.answers || {})) out[id] = {};
  for (const e of state.events) {
    if (e.type !== 'answer' || !e.detail) continue;
    const a = (out[e.detail.q] ||= {});
    if (e.detail.v === '') delete a[e.detail.c]; else a[e.detail.c] = e.detail.v;
  }
  return out;
}
export function answersMatchChain(state) { return stableJson(answersFromChain(state)) === stableJson(state.answers || {}); }

// 端末に残す必要がなくなった情報を消す（保存のたびに呼ぶ）
//  確定後：解除コードの検証値（総当たりの材料になるため）
//  提出後：問題（復号済みの本文・図）
export function dropSecrets(state) {
  if (!state || state.mode !== MODES.SECURE) return state;
  if (state.status === 'finalized' || state.status === 'submitted') delete state.unlock;
  if (state.status === 'submitted') delete state.questions;
  return state;
}

// 教員向けの注意事項（自動で減点しない。確認の材料として表示）
export function reviewNotes(state) {
  const notes = [];
  const chain = verifyChain(state);
  if (!chain.ok) notes.push({ severity: 'review', text: `記録の連鎖が ${chain.brokenAt} 番目で一致しません（端末内データの変更の可能性）` });
  for (const l of state.locks) notes.push({ severity: 'info', text: `${EVENT_LABELS[l.reason] || l.reason}で停止（${l.unlockedAt ? '教員が解除' : '解除されないまま確定'}）` });
  const jumps = state.events.filter((e) => e.type === 'clock-jump').length;
  if (jumps) notes.push({ severity: 'review', text: `端末時刻の変更を ${jumps} 回検知` });
  if (state.events.some((e) => e.type === 'online-at-start')) notes.push({ severity: 'info', text: '通信がある状態で開始（機内モード未設定の可能性）' });
  const reloads = state.events.filter((e) => e.type === 'reload').length;
  if (reloads) notes.push({ severity: 'info', text: `再読み込み・再起動 ${reloads} 回` });
  const offlineRestarts = state.events.filter((e) => e.type === 'offline-restart').length;
  if (offlineRestarts) notes.push({ severity: 'review', text: `通信のない状態での再起動 ${offlineRestarts} 回（教員の解除で再開）` });
  if (state.mode === MODES.SECURE && !answersMatchChain(state)) notes.push({ severity: 'review', text: '答案が解答の記録と一致しません（端末内データの変更の可能性）' });
  return notes;
}
