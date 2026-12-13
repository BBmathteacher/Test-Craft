// 生徒画面：テストを受ける・再テストを受ける・テスト結果と履歴、受験画面（通常／本番環境モード）
import { esc, toast, confirmDialog, fmtTime, fmtClock } from './dom.js';
import { richText, mathHtml, templateHtml } from './math-view.js';
import { KV } from '../data/idb.js';
import * as S from '../core/exam-session.js';
import { openPackage, checkUnlockCode } from '../core/codes.js';
import { randomId } from '../core/hash.js';

const local = new KV('testcraft-offline');
// 受験セッションは IndexedDB に保存し、同時に localStorage へ同期的に控えを書く
// （IndexedDB の書き込みは非同期のため、再読み込み・強制終了の直前の入力を失わないようにする）。読み込み時は新しい方を使う
function saveSess(key, sess) {
  S.dropSecrets(sess); // 確定後は解除の検証値、提出後は問題を端末から消す
  sess.rev = (sess.rev || 0) + 1;
  try { localStorage.setItem('tc:' + key, JSON.stringify(sess)); } catch { /* 容量超過などは IndexedDB のみ */ }
  return local.set(key, sess);
}
async function loadSess(key) {
  const a = await local.get(key);
  let b = null;
  try { b = JSON.parse(localStorage.getItem('tc:' + key) || 'null'); } catch { b = null; }
  if (!a) return b; if (!b) return a;
  return (b.rev || 0) > (a.rev || 0) ? b : a;
}
const BOOT = randomId('boot', 6); // ページ読み込みごとの識別子（再読み込みの検知）
const clock = () => ({ wall: Date.now(), mono: performance.now(), boot: BOOT });

// 通信がない状態での起動（権限の情報をサーバーで確認できない）：端末内に保存した本番環境モードの受験だけを扱う
export async function routeOffline(ctx, path) {
  const [, area, a, b] = path.split('/');
  if (area === 's' && a === 'exam' && b) return exam(ctx, b);
  return offlineHome(ctx);
}

async function offlineHome(ctx) {
  const uid = ctx.repo.uid;
  const rows = new Map();
  for (const k of await local.keys(`pkg:${uid}:`)) { const p = await local.get(k); if (p) rows.set(p.examId, { title: p.title, st: p.share || p.package?.sealed?.keyRelease === 'none' ? '<span class="badge accent">開始できます</span>' : '<span class="badge">開始の鍵が未受取</span>', act: '開く' }); }
  for (const k of await local.keys(`sess:${uid}:`)) {
    const s = await loadSess(k);
    if (!s || s.mode !== 'secure') continue;
    const st = s.status === 'submitted' ? '<span class="badge ok">提出済み</span>' : s.status === 'finalized' ? '<span class="badge warn">確定済み・未提出</span>' : '<span class="badge info">受験中</span>';
    rows.set(s.examId, { title: s.title || s.examId, st, act: s.status === 'submitted' ? '' : s.status === 'finalized' ? '確認' : '続ける' });
  }
  ctx.render(`<div class="notice"><b>通信がありません（オフライン）。</b>この端末に保存した本番環境モードのテストだけを表示しています。通信が戻ったら再読み込みしてください。</div>
    <div class="card"><h2>この端末に保存したテスト</h2>${rows.size ? `<table>${[...rows].map(([id, r]) => `<tr><td><b>${esc(r.title)}</b></td><td>${r.st}</td><td class="row end">${r.act ? `<a class="btn small" href="#/s/exam/${esc(id)}">${r.act}</a>` : ''}</td></tr>`).join('')}</table>` : '<p class="muted">ありません。通常のテストは通信がある状態で受けてください。</p>'}</div>`);
}

export async function route(ctx, path) {
  const [, area, a, b] = path.split('/');
  if (!ctx.profile.classes?.length && !(area === 's' && a === 'join')) return join(ctx);
  if (area !== 's') return home(ctx);
  if (a === 'take') return list(ctx, 'main');
  if (a === 'retest') return list(ctx, 'retest');
  if (a === 'history') return history(ctx);
  if (a === 'exam') return exam(ctx, b);
  if (a === 'result') return result(ctx, b);
  if (a === 'join') return join(ctx);
  return home(ctx);
}

async function join(ctx) {
  ctx.render(`<div class="card"><h2>クラスに参加</h2><p class="small muted">先生から伝えられたクラスコード（例：c1234abcd:ABCD2345）を入力してください。先生が承認すると、テストが表示されます。</p>
    <div class="form"><label>クラスコード<input id="code" autocomplete="off" autocapitalize="characters"></label><label>表示名（先生が確認できる名前）<input id="dn" maxlength="40" value="${esc(ctx.profile.displayName)}"></label></div>
    <div class="row end">${ctx.profile.classes?.length ? '<a class="btn ghost" href="#/">戻る</a>' : ''}<button class="btn" id="go">参加を申請</button></div></div>`);
  ctx.app.querySelector('#go').onclick = async () => {
    const [classId, code] = ctx.app.querySelector('#code').value.trim().split(':');
    if (!classId || !code) return toast('クラスコードの形式を確認してください', 'ng');
    try { await ctx.repo.joinClass(classId, code.toUpperCase(), ctx.app.querySelector('#dn').value.trim() || ctx.profile.displayName); await ctx.refreshProfile(); toast('申請しました。先生の承認をお待ちください', 'ok'); ctx.nav('/'); }
    catch { toast('参加できませんでした。コードを確認してください', 'ng'); }
  };
}

async function home(ctx) {
  const feed = await ctx.repo.studentFeed().catch(() => []);
  const now = Date.now();
  const openMain = feed.filter((f) => f.kind === 'main' && f.status === 'published' && now <= f.closesAt).length;
  const retests = feed.filter((f) => f.kind === 'retest').length;
  const pending = await pendingUploads(ctx);
  ctx.render(`${pending.length ? `<div class="notice"><b>未提出の答案が ${pending.length} 件あります。</b>通信を戻して「テストを受ける」から提出してください。</div>` : ''}
    <nav class="tiles three" aria-label="生徒メニュー">
      <a class="tile" href="#/s/take"><span class="ico">📝</span><b>テストを受ける</b><small>受験できるテスト</small>${openMain ? `<span class="count">${openMain}</span>` : ''}</a>
      <a class="tile" href="#/s/retest"><span class="ico">🔁</span><b>再テストを受ける</b><small>先生から指定された再テスト</small>${retests ? `<span class="count">${retests}</span>` : ''}</a>
      <a class="tile" href="#/s/history"><span class="ico">📊</span><b>テスト結果・履歴</b><small>返却された結果</small></a>
    </nav><div class="row end" style="margin-top:8px"><a class="small" href="#/s/join">別のクラスに参加</a></div>`);
}

async function pendingUploads(ctx) {
  const keys = await local.keys(`sess:${ctx.repo.uid}:`);
  const out = [];
  for (const k of keys) { const s = await loadSess(k); if (s?.status === 'finalized' && s.mode === 'secure') out.push(s); }
  return out;
}

async function list(ctx, kind) {
  const feed = (await ctx.repo.studentFeed()).filter((f) => (kind === 'main' ? f.kind === 'main' : f.kind === 'retest'));
  const rows = await Promise.all(feed.map(async (f) => ({ f, a: await ctx.repo.getAttempt(f.examId).catch(() => null), s: await loadSess(`sess:${ctx.repo.uid}:${f.examId}`) })));
  const now = Date.now();
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › ${kind === 'main' ? 'テストを受ける' : '再テストを受ける'}</div>
    <div class="card">${rows.length ? `<table>${rows.map(({ f, a, s }) => {
      let st, act = '';
      if (a?.status === 'submitted' || s?.status === 'submitted') st = '<span class="badge ok">提出済み</span>';
      else if (s?.status === 'finalized') { st = '<span class="badge warn">確定済み・未提出</span>'; act = `<a class="btn small" href="#/s/exam/${esc(f.examId)}">提出する</a>`; }
      else if (a?.status === 'in_progress' || s?.status === 'running' || s?.status === 'locked') { st = '<span class="badge info">受験中</span>'; act = `<a class="btn small" href="#/s/exam/${esc(f.examId)}">続ける</a>`; }
      else if (f.opensAt && now < f.opensAt && f.mode !== 'secure') st = `<span class="badge info">${fmtTime(f.opensAt)} から</span>`;
      else if (f.closesAt && now > f.closesAt) st = '<span class="badge">終了</span>';
      else { st = a?.status === 'in_progress' || s ? '<span class="badge info">受験中</span>' : '<span class="badge accent">受験できます</span>'; act = `<a class="btn small" href="#/s/exam/${esc(f.examId)}">${a || s ? '続ける' : '開く'}</a>`; }
      return `<tr><td><b>${esc(f.title)}</b><div class="small muted">${f.minutes ? f.minutes + '分' : ''} ${f.mode === 'secure' ? '・本番環境モード' : ''}</div></td><td>${st}</td><td class="row end">${act}</td></tr>`;
    }).join('')}</table>` : '<p class="muted">現在、受験できるテストはありません。</p>'}</div>`);
}

async function history(ctx) {
  const feed = await ctx.repo.studentFeed();
  const items = await Promise.all(feed.map(async (f) => ({ f, r: await ctx.repo.getMyResult(f.examId).catch(() => null), a: await ctx.repo.getAttempt(f.examId).catch(() => null) })));
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › テスト結果・履歴</div>
    <div class="card">${items.length ? `<table><tr><th>テスト</th><th>状態</th><th>得点</th></tr>${items.map(({ f, r, a }) => `<tr><td>${esc(f.title)} ${f.kind === 'retest' ? '<span class="badge accent">再テスト</span>' : ''}</td>
      <td>${r ? '<span class="badge ok">返却済み</span>' : a?.status === 'submitted' ? '<span class="badge">採点・確認中</span>' : '<span class="badge">未受験</span>'}</td>
      <td>${r ? `<a href="#/s/result/${esc(f.examId)}"><b>${r.total}</b> / ${r.max}</a>` : '—'}</td></tr>`).join('')}</table>` : '<p class="muted">まだありません。</p>'}
    <p class="small muted">結果は先生が確認して返却した後に表示されます。</p></div>`);
}

async function result(ctx, examId) {
  const [r, e, a] = await Promise.all([ctx.repo.getMyResult(examId), ctx.repo.getExam(examId), ctx.repo.getAttempt(examId)]);
  if (!r || !e) return ctx.render('<div class="card"><p>結果はまだ返却されていません。</p><a href="#/s/history">戻る</a></div>');
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › <a href="#/s/history">結果・履歴</a> › ${esc(e.title)}</div>
    <div class="card"><h2>${esc(e.title)}</h2><p class="codebig">${r.total} <small class="muted" style="font-size:16px">/ ${r.max} 点</small></p></div>
    ${e.questions.map((q, i) => { const x = r.questions.find((y) => y.questionId === q.id); return `<div class="qitem"><div class="qhead"><b>第${i + 1}問</b><span class="badge ${x?.earned === x?.max ? 'ok' : x?.earned ? 'warn' : 'ng'}">${x?.earned ?? '—'} / ${x?.max ?? q.points}</span></div>
      ${q.text != null ? `<div class="qtext">${richText(q.text)} ${mathHtml(q.math)}</div>` : ''}${q.template ? templateHtml(q.template, { values: a?.answers?.[q.id] || {}, mode: 'view' }) : ''}</div>`; }).join('')}`);
}

// ---------- 受験 ----------
async function exam(ctx, examId) {
  const key = `sess:${ctx.repo.uid}:${examId}`;
  let sess = await loadSess(key);
  // 通信がないときは端末内の情報だけで開く（本番環境モードのみ）
  const e = ctx.offline ? null : await ctx.repo.getExam(examId).catch((err) => { if (sess || /unavailable|offline/i.test(err.code || err.message)) return null; throw err; });
  const pkgOnly = !e && !sess && (await local.get(key.replace('sess:', 'pkg:')));
  if (pkgOnly) return secureExam(ctx, null, key, null);
  if (!e && !sess) return ctx.render('<div class="card"><p>このテストは開けません（開始前、または対象外です）。</p><a href="#/">戻る</a></div>');
  if ((e?.mode || sess?.mode) === 'secure') return secureExam(ctx, e, key, sess);
  if (!e) return ctx.render('<div class="card"><h2>通信がありません</h2><p>このテストは通信がある状態で受けます。解答はこの端末にも保存されています。通信が戻ったら開き直してください。</p><a class="btn" href="#/">戻る</a></div>');
  const attempt = await ctx.repo.getAttempt(examId);
  if (attempt?.status === 'submitted') return ctx.render('<div class="card"><h2>提出済みです</h2><p>結果は先生が返却した後に「テスト結果・履歴」で確認できます。</p><a class="btn" href="#/">トップへ</a></div>');
  if (!attempt) {
    ctx.render(`<div class="card"><h2>${esc(e.title)}</h2><div class="kv"><span>問題数</span><span>${e.questions.length}問</span><span>制限時間</span><span>${e.minutes}分</span><span>受付終了</span><span>${fmtTime(e.closesAt)}</span></div>
      <p class="small muted">開始すると時間が始まります。解答は自動で保存されます。時間になると解答は確定します。</p><div class="row end"><a class="btn ghost" href="#/s/take">戻る</a><button class="btn" id="start">受験を開始</button></div></div>`);
    ctx.app.querySelector('#start').onclick = async () => {
      try { await ctx.repo.startAttempt(e); exam(ctx, examId); } catch (err) { toast('開始できませんでした：' + (err.code || err.message), 'ng'); }
    };
    return;
  }
  // 通常モード：締切はサーバーの開始時刻 + 制限時間
  const deadline = attempt.startedAt + e.minutes * 60000;
  if (!sess || sess.attemptId !== examId + ':' + attempt.startedAt) {
    sess = S.start(S.createSession({ examId, attemptId: examId + ':' + attempt.startedAt, mode: 'normal', durationMs: e.minutes * 60000, questionIds: e.questions.map((q) => q.id), deadlineWall: deadline }), clock());
    for (const [qid, ans] of Object.entries(attempt.answers || {})) sess.answers[qid] = { ...ans };
  }
  sess.deadlineWall = deadline;
  // 図表（原画像）を読み込む
  const questions = await Promise.all(e.questions.map(async (q) => (q.figure ? { ...q, figureData: (await ctx.repo.getAsset(examId, q.figure).catch(() => null))?.data || null } : q)));
  const remote = { attempt, lastSaved: JSON.stringify(attempt.answers || {}) };
  const saveRemote = async (force = false) => {
    const body = JSON.stringify(sess.answers);
    if (!force && body === remote.lastSaved) return;
    try { await ctx.repo.saveAttempt(examId, remote.attempt, { answers: sess.answers, flags: sess.flags }); remote.lastSaved = body; setSaved('保存済み'); }
    catch (err) { setSaved('端末内に保存（通信を確認中）'); if (/permission|deadline/i.test(err.code || '')) { /* 締切後 */ } }
  };
  const submit = async () => {
    S.finalize(sess, clock(), sess.status === 'running' ? 'submit' : sess.finalReason || 'timeout');
    await saveSess(key, sess);
    for (let i = 0; i < 4; i++) {
      try {
        await ctx.repo.submitAttempt(examId, remote.attempt, { answers: sess.answers, flags: sess.flags, submission: { eventCount: sess.events.length, chainHead: S.submissionOf(sess).chainHead, eventCounts: S.submissionOf(sess).eventCounts } });
        S.markSubmitted(sess, clock(), null); await saveSess(key, sess);
        return true;
      } catch (err) {
        // 締切後は Rules で拒否される：保存済みの解答が採点対象になる（自動確定）
        if (err.code === 'permission-denied') { S.markSubmitted(sess, clock(), { autoFinalized: true }); await saveSess(key, sess); return true; }
        await new Promise((r) => setTimeout(r, 1500 * 2 ** i + Math.random() * 1000)); // 一斉提出時の再送は間隔をずらす
      }
    }
    return false;
  };
  runExam(ctx, { e, sess, key, questions, onSaveRemote: saveRemote, onSubmit: submit });
}

let saveLabel = null;
function setSaved(t) { if (saveLabel) saveLabel.textContent = t; }

// 受験画面（通常・本番環境モード共通）
function runExam(ctx, { e, sess, key, questions, onSaveRemote, onSubmit, unlockSet = null }) {
  let qi = 0, active = null;
  const persist = () => saveSess(key, sess).then(() => setSaved(onSaveRemote ? '端末に保存' : '端末に保存済み'));
  persist.flush = () => {};
  const remoteEvery = Math.max(15, ctx.cfg.autosaveSeconds) * 1000;
  let lastRemote = Date.now();
  const finish = async (reason) => {
    stop();
    if (sess.status === 'running' || sess.status === 'locked') S.finalize(sess, clock(), reason);
    await saveSess(key, sess);
    ctx.render('<div class="card center"><h2>解答を確定しました</h2><p>提出しています…</p></div>');
    const ok = await onSubmit();
    ctx.render(ok ? `<div class="card center"><h2>提出しました</h2><p>結果は先生が返却した後に表示されます。</p><a class="btn" href="#/">トップへ</a></div>`
      : `<div class="card center"><h2>解答は確定済み・未提出です</h2><p>通信を確認して、もう一度開いて提出してください。解答はこの端末に保存されています。</p><a class="btn" href="#/s/take">戻る</a></div>`);
  };

  const draw = () => {
    const q = questions[qi];
    const answered = (id) => Object.keys(sess.answers[id] || {}).length > 0;
    const tpl = q.template;
    const cells = tpl?.cells || [];
    if (!active || !cells.includes(active)) active = cells.find((c) => !sess.answers[q.id]?.[c]) || cells[0];
    ctx.app.innerHTML = `<div class="exam-head"><b class="grow">${esc(e?.title || sess.title || '')}</b><span id="timer" class="timer"></span>
      <span class="badge">${questions.filter((x) => answered(x.id)).length} / ${questions.length} 解答</span><span id="saved" class="small muted"></span></div>
      <nav class="qnav" aria-label="問題番号">${questions.map((x, i) => `<button class="${answered(x.id) ? 'answered' : ''} ${i === qi ? 'cur' : ''} ${sess.flags[x.id] ? 'flag' : ''}" data-q="${i}" aria-label="第${i + 1}問">${i + 1}</button>`).join('')}</nav>
      <div class="exam-body" style="margin-top:8px"><div class="card"><div class="qhead"><b>第${qi + 1}問</b><span class="badge">${q.points}点</span>${sess.flags[q.id] ? '<span class="badge warn">見直し</span>' : ''}</div>
        <div class="qtext">${richText(q.text)} ${mathHtml(q.math)}</div>${q.figureData || q.figureUrl ? `<img class="qfig" src="${q.figureData || q.figureUrl}" alt="図">` : ''}</div>
        <div class="card"><div id="tpl">${templateHtml(tpl, { values: sess.answers[q.id] || {}, active, mode: 'input' })}</div>
        <div class="keypad" role="group" aria-label="入力">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-'].map((k) => `<button data-k="${k}" aria-label="${k === '-' ? 'マイナス' : k}">${k === '-' ? '−' : k}</button>`).join('')}<button class="fn" data-k="del">消す</button></div>
        <div class="row" style="margin-top:10px"><button class="btn ghost" id="flag">${sess.flags[q.id] ? '見直しを外す' : '見直しに印'}</button><span class="grow"></span>
        <button class="btn ghost" id="prev" ${qi ? '' : 'disabled'}>前へ</button><button class="btn ghost" id="next" ${qi < questions.length - 1 ? '' : 'disabled'}>次へ</button></div></div></div>
      <div class="row end" style="margin-top:8px"><button class="btn" id="submit">提出する</button></div>`;
    saveLabel = ctx.app.querySelector('#saved');
    const $ = (s) => ctx.app.querySelector(s);
    ctx.app.querySelectorAll('[data-q]').forEach((b) => b.onclick = () => { qi = Number(b.dataset.q); active = null; draw(); maybeRemote(); });
    ctx.app.querySelectorAll('[data-cell]').forEach((b) => b.onclick = () => { active = b.dataset.cell; redrawTpl(); });
    ctx.app.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => pressKey(b.dataset.k));
    $('#flag').onclick = () => { S.toggleFlag(sess, clock(), q.id); persist(); draw(); };
    $('#prev').onclick = () => { qi--; active = null; draw(); maybeRemote(); };
    $('#next').onclick = () => { qi++; active = null; draw(); maybeRemote(); };
    $('#submit').onclick = async () => {
      const blank = questions.filter((x) => (x.template?.cells || []).some((c) => !sess.answers[x.id]?.[c])).length;
      const flagged = questions.filter((x) => sess.flags[x.id]).length;
      if (await confirmDialog(`提出しますか？${blank ? `\n未入力の空欄がある問題：${blank}問` : ''}${flagged ? `\n見直しの印：${flagged}問` : ''}\n提出後は変更できません。`, { ok: '提出する' })) finish('submit');
    };
    tick();
  };
  const redrawTpl = () => {
    const q = questions[qi];
    ctx.app.querySelector('#tpl').innerHTML = templateHtml(q.template, { values: sess.answers[q.id] || {}, active, mode: 'input' });
    ctx.app.querySelectorAll('[data-cell]').forEach((b) => b.onclick = () => { active = b.dataset.cell; redrawTpl(); });
    const nb = ctx.app.querySelector(`[data-q="${qi}"]`); if (nb) nb.classList.toggle('answered', Object.keys(sess.answers[q.id] || {}).length > 0);
  };
  const pressKey = (k) => {
    if (sess.status !== 'running' || !active) return;
    const q = questions[qi];
    try {
      S.setCell(sess, clock(), q.id, active, k === 'del' ? '' : k);
      if (k !== 'del') { const cells = q.template.cells; const i = cells.indexOf(active); if (i < cells.length - 1) active = cells[i + 1]; }
      persist(); redrawTpl();
    } catch (err) { toast(err.message, 'ng'); }
  };
  const maybeRemote = () => { if (onSaveRemote && Date.now() - lastRemote > 15000) { lastRemote = Date.now(); onSaveRemote(); } };
  const tick = () => {
    const before = sess.status;
    S.tick(sess, clock());
    const t = ctx.app.querySelector('#timer');
    const rem = S.remainingMs(sess, clock());
    if (t) { t.textContent = '残り ' + fmtClock(rem); t.classList.toggle('low', rem < 60000); }
    if (sess.status === 'finalized' && before !== 'finalized') { finish('timeout'); return; }
    if (sess.status === 'locked' && before !== 'locked') { persist.flush(); showLock(); }
    if (onSaveRemote && Date.now() - lastRemote > remoteEvery) { lastRemote = Date.now(); onSaveRemote(); }
  };
  const timer = setInterval(tick, 500);
  // 検知：画面離脱・通信の変化など。本番環境モードでは受験を停止、通常モードは記録のみ
  const on = (type) => () => { S.report(sess, clock(), type); persist(); if (sess.status === 'locked') showLock(); };
  const handlers = [['visibilitychange', () => on(document.hidden ? 'hidden' : 'visible')()], ['pagehide', on('pagehide')], ['blur', on('blur')], ['focus', on('focus')],
    ['online', on('online')], ['offline', on('offline')]];
  const docHandlers = [['copy', on('copy')], ['paste', on('paste')], ['contextmenu', (ev) => { if (sess.mode === 'secure') ev.preventDefault(); on('contextmenu')(); }],
    ['fullscreenchange', () => { if (!document.fullscreenElement) on('fullscreen-exit')(); }]];
  handlers.forEach(([t, f]) => (t === 'visibilitychange' ? document : window).addEventListener(t, f));
  docHandlers.forEach(([t, f]) => document.addEventListener(t, f));
  const beforeUnload = (ev) => { if (sess.status === 'running') { saveSess(key, sess); ev.preventDefault(); ev.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  const stop = () => {
    clearInterval(timer);
    handlers.forEach(([t, f]) => (t === 'visibilitychange' ? document : window).removeEventListener(t, f));
    docHandlers.forEach(([t, f]) => document.removeEventListener(t, f));
    window.removeEventListener('beforeunload', beforeUnload);
    document.querySelector('.lockscreen')?.remove();
  };
  ctx.setLeaveGuard(async () => { stop(); await saveSess(key, sess); if (onSaveRemote && sess.status === 'running') await onSaveRemote(); });

  function showLock() {
    if (document.querySelector('.lockscreen')) return;
    const l = S.currentLock(sess);
    if (!l) return;
    const div = document.createElement('div');
    div.className = 'lockscreen';
    div.innerHTML = `<div class="card center" role="alertdialog" aria-labelledby="lk"><h2 id="lk">受験を一時停止しました</h2><p>手を挙げて先生を呼んでください。先生に次の番号を伝えます。</p>
      <p class="slot">${String(l.slot).padStart(2, '0')}</p><p class="small muted">理由：${esc(S.EVENT_LABELS[l.reason] || l.reason)}。${({ run: '停止中も残り時間は減ります。', cap: `停止の合計が ${Math.round((sess.pause?.capMs || 0) / 60000)} 分までは残り時間が減りません。` })[sess.pause?.policy] || '停止中は残り時間が減りません。'}</p>
      <label>解除コード（先生が入力）<input id="uc" inputmode="numeric" maxlength="6" autocomplete="off" style="text-align:center;font-size:24px"></label>
      <div class="row end" style="margin-top:8px"><button class="btn ghost" id="fin">このまま解答を確定する</button><button class="btn" id="ub">解除</button></div><p id="um" class="small"></p></div>`;
    document.body.append(div);
    let waitUntil = 0;
    div.querySelector('#ub').onclick = async () => {
      if (Date.now() < waitUntil) return (div.querySelector('#um').textContent = `${Math.ceil((waitUntil - Date.now()) / 1000)} 秒待ってください`);
      const ok = unlockSet ? await checkUnlockCode(unlockSet, l.slot, div.querySelector('#uc').value.trim()) : false;
      const r = S.applyUnlock(sess, clock(), ok);
      await saveSess(key, sess);
      if (r.ok) { div.remove(); draw(); } else { waitUntil = Date.now() + r.waitMs; div.querySelector('#um').textContent = '解除コードが違います' + (r.waitMs ? `（${Math.round(r.waitMs / 1000)} 秒後に再入力）` : ''); }
    };
    div.querySelector('#fin').onclick = async () => { if (await confirmDialog('解答を確定しますか？確定後は変更できません。停止の記録は先生に届きます。')) { div.remove(); finish('student-while-locked'); } };
  }
  draw();
  if (sess.status === 'locked') showLock();
}

// ---------- 本番環境モード（オフライン受験・実験機能） ----------
async function secureExam(ctx, e, key, sess) {
  // 確定済み → 通信復帰後に提出
  if (sess && (sess.status === 'finalized' || sess.status === 'submitted')) return secureUpload(ctx, e, key, sess);
  if (sess && (sess.status === 'running' || sess.status === 'locked')) {
    S.resume(sess, clock(), { offline: !!ctx.offline || !navigator.onLine, appVersion: ctx.cfg.version }); await saveSess(key, sess);
    return runSecure(ctx, key, sess);
  }
  const pkgKey = key.replace('sess:', 'pkg:');
  let pkg = await local.get(pkgKey);
  if (!pkg && e?.package) { pkg = { examId: e.id, title: e.title, minutes: e.minutes, package: e.package, keyReleaseAt: e.keyReleaseAt || null, savedAt: Date.now() }; await local.set(pkgKey, pkg); }
  if (!pkg) return ctx.render('<div class="card"><p>問題データをまだ受け取っていません。事前取得の時刻になったら通信がある状態で開いてください。</p></div>');
  // 開始の鍵（鍵片）：受験開始時刻以降、通信がある間に受け取る。受け取った後に機内モードにする
  const needShare = pkg.package.sealed.keyRelease === 'time';
  if (needShare && !pkg.share && navigator.onLine && pkg.keyReleaseAt && Date.now() >= pkg.keyReleaseAt) {
    const share = await ctx.repo.getRelease({ id: pkg.examId, keyReleaseAt: pkg.keyReleaseAt }).catch(() => null);
    if (share) { pkg.share = share; await local.set(pkgKey, pkg); }
  }
  ctx.render(`<div class="card"><h2>${esc(pkg.title)}（本番環境モード）</h2>
    <p><span class="badge ok">問題データを端末に保存しました</span>（暗号化されており、開始コードがないと読めません）</p>
    <h3>受験前の確認（先生の指示に従ってください）</h3>
    <table class="small"><tr><th>項目</th><th>確認方法</th><th>状態</th></tr>
      ${needShare ? `<tr><td>開始の鍵</td><td>受験開始（${fmtTime(pkg.keyReleaseAt)}）以降に、通信がある状態で受け取る</td><td id="ks">${pkg.share ? '<span class="badge ok">受け取り済み</span>' : '<button class="btn small" id="getkey">受け取る</button>'}</td></tr>` : ''}
      <tr><td>機内モード</td><td>端末の設定（アプリでは強制できません）</td><td id="net">${navigator.onLine ? '<span class="badge ng">通信あり</span>' : '<span class="badge ok">通信なし</span>'}</td></tr>
      <tr><td>Wi-Fi・Bluetooth オフ</td><td>端末の設定・先生の目視</td><td>自己確認</td></tr>
      <tr><td>アクセスガイド（iPad）</td><td>端末の設定・先生の目視</td><td>自己確認</td></tr>
      <tr><td>画面離脱・通信復帰・時刻変更・再起動</td><td>アプリが検知し、受験を停止</td><td><span class="badge ok">有効</span></td></tr></table>
    <label class="inline" style="margin-top:8px"><input type="checkbox" id="ready"> 上の準備をしました</label>
    <div class="form" style="margin-top:8px"><label>開始コード（6桁）<input id="sc" inputmode="numeric" maxlength="6" autocomplete="off"></label></div>
    <p class="small muted">この機能は実機検証前の実験機能です。不正行為を完全に防ぐものではありません。停止の記録は先生が確認し、自動で0点になることはありません。</p>
    <div class="row end"><a class="btn ghost" href="#/s/take">戻る</a><button class="btn" id="go">開始</button></div></div>`);
  const netUpdate = () => { const el = ctx.app.querySelector('#net'); if (el) el.innerHTML = navigator.onLine ? '<span class="badge ng">通信あり</span>' : '<span class="badge ok">通信なし</span>'; };
  addEventListener('online', netUpdate); addEventListener('offline', netUpdate);
  const gk = ctx.app.querySelector('#getkey');
  if (gk) gk.onclick = async () => {
    if (!navigator.onLine) return toast('通信がある状態で受け取ってください（受け取った後に機内モードにします）', 'ng');
    if (pkg.keyReleaseAt && Date.now() < pkg.keyReleaseAt) return toast(`受験開始（${fmtTime(pkg.keyReleaseAt)}）まで受け取れません`, 'ng');
    const share = await ctx.repo.getRelease({ id: pkg.examId, keyReleaseAt: pkg.keyReleaseAt }).catch(() => null);
    if (!share) return toast('受け取れませんでした。先生に伝えてください', 'ng');
    pkg.share = share; await local.set(pkgKey, pkg);
    ctx.app.querySelector('#ks').innerHTML = '<span class="badge ok">受け取り済み</span>';
    toast('開始の鍵を受け取りました。機内モードにしてください', 'ok');
  };
  ctx.app.querySelector('#go').onclick = async (ev) => {
    if (!ctx.app.querySelector('#ready').checked) return toast('準備の確認にチェックしてください', 'ng');
    if (needShare && !pkg.share) return toast('先に「開始の鍵」を受け取ってください', 'ng');
    if (navigator.onLine && !(await confirmDialog('通信がつながっています。機内モードにしてから開始してください。\nこのまま開始すると、記録に残ります。', { ok: 'このまま開始' }))) return;
    ev.target.disabled = true; ev.target.textContent = '確認中…';
    let payload;
    try { payload = await openPackage(pkg.package.sealed, ctx.app.querySelector('#sc').value.trim(), pkg.share || null); }
    catch (err) { ev.target.disabled = false; ev.target.textContent = '開始'; return toast(err.message, 'ng'); }
    const s = S.createSession({ examId: pkg.examId, attemptId: randomId('a', 8), mode: 'secure', durationMs: payload.minutes * 60000, questionIds: payload.questions.map((q) => q.id), pause: payload.pause || null });
    s.title = payload.title; s.questions = payload.questions; s.unlock = pkg.package.unlock; s.startedOnline = navigator.onLine;
    S.start(s, clock());
    if (navigator.onLine) S.report(s, clock(), 'online-at-start'); // 記録のみ（開始直後に停止させない）
    removeEventListener('online', netUpdate); removeEventListener('offline', netUpdate);
    await saveSess(key, s);
    // 開始後は暗号化された問題データと開始の鍵（鍵片）を端末に残さない（受験の続きは保存した受験データで行う）
    await local.del(pkgKey);
    document.documentElement.requestFullscreen?.().catch(() => {});
    runSecure(ctx, key, s);
  };
}

function runSecure(ctx, key, sess) {
  runExam(ctx, { e: null, sess, key, questions: sess.questions, unlockSet: sess.unlock, onSaveRemote: null,
    onSubmit: async () => { await secureUpload(ctx, null, key, sess, true); return sess.status === 'submitted'; } });
}

async function secureUpload(ctx, e, key, sess, silent = false) {
  const tryUpload = async () => {
    const exam = e || (await ctx.repo.getExam(sess.examId));
    if (!exam) throw new Error('通信を確認してください');
    const sub = { ...S.submissionOf(sess), notes: S.reviewNotes(sess) };
    await ctx.repo.uploadSecureAttempt(exam, sub);
    S.markSubmitted(sess, clock(), null); await saveSess(key, sess);
    await local.del(key.replace('sess:', 'pkg:'));
  };
  if (sess.status === 'submitted') {
    if (!silent) ctx.render('<div class="card center"><h2>提出済みです</h2><a class="btn" href="#/">トップへ</a></div>');
    return;
  }
  if (silent) { if (navigator.onLine) await tryUpload().catch(() => {}); return; }
  ctx.render(`<div class="card center"><h2>解答は確定しています</h2><p>機内モードを解除して通信を戻し、「提出する」を押してください。解答はこの端末に保存されています。</p>
    <p id="st" class="small"></p><button class="btn" id="up">提出する</button></div>`);
  ctx.app.querySelector('#up').onclick = async (ev) => {
    ev.target.disabled = true;
    try { await tryUpload(); ctx.render('<div class="card center"><h2>提出しました</h2><a class="btn" href="#/">トップへ</a></div>'); }
    catch (err) { ctx.app.querySelector('#st').textContent = '提出できませんでした：' + (err.code === 'permission-denied' ? '提出期限を過ぎたか、既に提出済みです。先生に伝えてください' : '通信を確認してください'); ev.target.disabled = false; }
  };
}
