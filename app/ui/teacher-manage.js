// テスト管理・採点・返却・再テスト管理・解除コード表
import { esc, toast, confirmDialog, promptDialog, fmtTime, pct, toLocalInput, fromLocalInput } from './dom.js';
import { mathHtml, templateHtml } from './math-view.js';
import { examSummary } from '../core/stats.js';
import { retestCandidates, SPARE_RULES } from '../core/retest.js';
import { unlockCodeFor, UNLOCK_SLOTS } from '../core/codes.js';
import { EVENT_LABELS } from '../core/exam-session.js';
import { examStatusBadge } from './teacher.js';

export async function list(ctx) {
  const [exams, wss, classes] = await Promise.all([ctx.repo.listExams(), ctx.repo.listWorkspaces(), ctx.repo.listClasses()]);
  const cname = (id) => classes.find((c) => c.id === id)?.name || '';
  const drafts = wss.filter((w) => !w.publishedExamId);
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › テスト管理</div>
    <div class="card"><h2>配信したテスト</h2>${exams.length ? `<div class="scroll"><table><tr><th>テスト</th><th>クラス</th><th>状態</th><th>期間</th><th></th></tr>
    ${exams.map((e) => `<tr><td>${esc(e.title)} ${e.kind === 'retest' ? '<span class="badge accent">再テスト</span>' : ''} ${e.mode === 'secure' ? '<span class="badge warn">本番環境モード</span>' : ''}</td><td>${esc(cname(e.classId))}</td>
      <td>${examStatusBadge(e)}</td><td class="small">${fmtTime(e.opensAt)}〜${fmtTime(e.closesAt)}</td>
      <td class="row end"><a class="btn small" href="#/t/grade/${esc(e.id)}">採点・返却</a>${e.kind === 'main' ? `<a class="btn small ghost" href="#/t/retest/${esc(e.id)}">再テスト</a>` : ''}
      ${e.mode === 'secure' ? `<a class="btn small ghost" href="#/t/unlock/${esc(e.id)}">解除コード</a>` : ''}
      ${e.status === 'published' ? `<button class="btn small ghost" data-close="${esc(e.id)}">受付終了</button>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="muted">まだありません。</p>'}</div>
    <div class="card"><h2>作成中の下書き</h2>${drafts.length ? `<table>${drafts.map((w) => `<tr><td><a href="#/t/create/${esc(w.id)}">${esc(w.title || '（無題）')}</a></td><td>${w.problems?.length || 0}問</td><td class="small muted">${fmtTime(w.updatedAt)}</td>
      <td class="row end"><button class="btn small ghost" data-delws="${esc(w.id)}">削除</button></td></tr>`).join('')}</table>` : '<p class="muted">ありません。</p>'}</div>`);
  ctx.app.querySelectorAll('[data-close]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('受付を終了しますか？受験中の生徒は提出できなくなります（保存済みの解答は採点対象です）。'))) return;
    await ctx.repo.closeExam(b.dataset.close); toast('受付を終了しました', 'ok'); list(ctx);
  });
  ctx.app.querySelectorAll('[data-delws]').forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog('下書きを削除しますか？', { danger: true }))) return;
    await ctx.repo.deleteWorkspace(b.dataset.delws); list(ctx);
  });
}

export async function pickExam(ctx, kind) {
  const exams = (await ctx.repo.listExams()).filter((e) => kind === 'grade' || e.kind === 'main');
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › ${kind === 'grade' ? '採点・返却' : '再テスト管理'}</div>
    <div class="card"><h2>テストを選択</h2>${exams.length ? `<table>${exams.map((e) => `<tr><td><a href="#/t/${kind}/${esc(e.id)}">${esc(e.title)}</a> ${e.kind === 'retest' ? '<span class="badge accent">再テスト</span>' : ''}</td><td>${examStatusBadge(e)}</td><td class="small muted">${fmtTime(e.opensAt)}</td></tr>`).join('')}</table>` : '<p class="muted">配信したテストはまだありません。</p>'}</div>`);
}

async function load(ctx, examId) {
  const exam = await ctx.repo.getExam(examId);
  if (!exam) throw new Error('テストが見つかりません');
  let roster = await ctx.repo.roster(exam.classId);
  if (exam.kind === 'retest') {
    const targets = new Set((await ctx.repo.listTargets(examId)).map((t) => t.id));
    roster = roster.filter((r) => targets.has(r.uid));
  }
  const [attempts, results, keys] = await Promise.all([ctx.repo.listAttempts(examId), ctx.repo.listResults(examId), ctx.repo.getKeys(examId)]);
  const ws = exam.workspaceId ? await ctx.repo.getWorkspace(exam.workspaceId) : null;
  return { exam, roster, attempts, results, keys, ws };
}

export async function grade(ctx, examId, openUid = null) {
  const d = await load(ctx, examId);
  const { exam, roster, attempts, results, ws } = d;
  const sum = examSummary(exam, roster, attempts, results);
  const designated = new Set((ws?.retest?.[examId] || []).map((x) => x.uid));
  const label = (uid) => roster.find((r) => r.uid === uid)?.label || uid;
  const statusText = { absent: '<span class="badge">未受験</span>', in_progress: '<span class="badge info">受験中</span>', submitted: '<span class="badge info">提出済み・未採点</span>',
    graded: '<span class="badge ok">採点済み</span>', review: '<span class="badge warn">要確認</span>', released: '<span class="badge accent">返却済み</span>' };
  const max = exam.questions.reduce((s, q) => s + (q.points || 0), 0);
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › <a href="#/t/grade">採点・返却</a> › ${esc(exam.title)} ${examStatusBadge(exam)}</div>
    <div class="card"><div class="stats">
      <div class="stat"><small>名簿</small><b>${sum.counts.roster}</b></div><div class="stat"><small>提出</small><b>${sum.counts.submitted}</b></div>
      <div class="stat"><small>受験中</small><b>${sum.counts.inProgress}</b></div><div class="stat"><small>未受験</small><b>${sum.counts.absent}</b></div>
      <div class="stat"><small>平均点</small><b>${sum.average == null ? '—' : sum.average.toFixed(1)}</b><small>/ ${max}</small></div>
      <div class="stat"><small>採点確認待ち</small><b>${sum.counts.review}</b></div><div class="stat"><small>返却済み</small><b>${sum.counts.released}</b></div></div>
      <div class="row" style="margin-top:10px"><button class="btn" id="grade">採点を実行</button>${exam.status === 'published' ? '<button class="btn ghost" id="close">受付終了</button>' : ''}
      <button class="btn ghost" id="relAll">採点済みを一括返却</button><button class="btn ghost" id="relSel">選択した生徒に返却</button><button class="btn ghost" id="csv">CSV</button>
      ${exam.kind === 'main' ? `<a class="btn ghost" href="#/t/retest/${esc(exam.id)}">再テスト管理</a>` : ''}</div>
      <p class="small muted">現在は、この画面の「採点を実行」で採点します（暫定運用）。採点ワーカー（終了後の自動採点）は管理者が設定した場合のみ動きます。同時に実行されないよう保護しています。結果は返却するまで生徒に見えません。要確認の答案は返却されません。</p></div>
    <div class="card"><h3>問題別正答率</h3><div class="scroll"><table><tr><th>問題</th><th>満点の割合</th><th>得点率</th><th>人数</th></tr>
      ${sum.perQuestion.map((q, i) => `<tr><td>第${i + 1}問</td><td><div class="row"><div class="bar grow"><i style="width:${(q.fullRate || 0) * 100}%"></i></div>${pct(q.fullRate)}</div></td><td>${pct(q.scoreRate)}</td><td>${q.n}</td></tr>`).join('')}</table></div></div>
    <div class="card"><h3>受験者一覧</h3><div class="scroll"><table><tr><th><input type="checkbox" id="selall" aria-label="すべて選択"></th><th>生徒</th><th>状態</th><th>得点</th><th>確認事項</th>${exam.kind === 'main' ? '<th>再テスト対象</th>' : ''}<th></th></tr>
      ${sum.rows.map((r) => {
        const res = results.find((x) => x.uid === r.uid);
        const att = attempts.find((x) => x.uid === r.uid);
        const notes = [...(res?.attention || []), ...(res?.autoFinalized ? [{ text: '時間切れで自動確定' }] : [])];
        return `<tr><td>${res && !res.released ? `<input type="checkbox" data-sel="${esc(r.uid)}">` : ''}</td><td>${esc(r.label)}${r.outsideRoster ? ' <span class="badge warn">名簿外</span>' : ''}</td><td>${statusText[r.status] || esc(r.status)}</td>
          <td>${res ? (res.status === 'review' && res.total != null ? `${res.total}＋要確認` : `${res.total ?? '—'} / ${res.max}`) : '—'}</td>
          <td class="small">${notes.map((n) => esc(n.text)).join('<br>')}${att?.mode === 'secure' && att.submission?.locks?.length ? `<br>停止 ${att.submission.locks.length} 回` : ''}</td>
          ${exam.kind === 'main' ? `<td><input type="checkbox" data-rt="${esc(r.uid)}" ${designated.has(r.uid) ? 'checked' : ''} ${ws ? '' : 'disabled'}></td>` : ''}
          <td>${att || res ? `<button class="btn small ghost" data-open="${esc(r.uid)}">詳細</button>` : ''}</td></tr>
          <tr id="detail-${esc(r.uid)}" hidden><td colspan="7"></td></tr>`;
      }).join('')}</table></div></div>`);

  const $ = (s) => ctx.app.querySelector(s);
  $('#grade').onclick = async (e) => {
    e.target.disabled = true;
    const r = await ctx.repo.gradeExam(examId).catch((err) => ({ error: err.message }));
    if (r.skipped === 'locked') toast('別の端末またはワーカーが採点中です。少し待って再実行してください', 'ng');
    else if (r.error) toast('採点できませんでした：' + r.error, 'ng');
    else toast(`採点 ${r.graded} 件（変更なし ${r.skipped} 件・要確認 ${r.review} 件）`, 'ok');
    grade(ctx, examId);
  };
  const close = $('#close'); if (close) close.onclick = async () => { if (await confirmDialog('受付を終了しますか？')) { await ctx.repo.closeExam(examId); grade(ctx, examId); } };
  const releaseTo = async (uids) => {
    if (!uids.length) return toast('対象がありません', 'ng');
    if (!(await confirmDialog(`${uids.length} 人に結果を返却しますか？返却後は生徒が得点を見られます。`))) return;
    const n = await ctx.repo.release(examId, uids); toast(`${n} 人に返却しました`, 'ok'); grade(ctx, examId);
  };
  $('#relAll').onclick = () => releaseTo(results.filter((r) => !r.released && r.status === 'graded').map((r) => r.uid));
  $('#relSel').onclick = () => releaseTo([...ctx.app.querySelectorAll('[data-sel]:checked')].map((c) => c.dataset.sel));
  $('#selall').onchange = (e) => ctx.app.querySelectorAll('[data-sel]').forEach((c) => { c.checked = e.target.checked; });
  $('#csv').onclick = () => downloadCsv(exam, sum.rows, results);
  ctx.app.querySelectorAll('[data-rt]').forEach((c) => c.onchange = async () => {
    const cur = await ctx.repo.getWorkspace(exam.workspaceId);
    const listRt = (cur.retest?.[examId] || []).filter((x) => x.uid !== c.dataset.rt);
    if (c.checked) listRt.push({ uid: c.dataset.rt, note: '' });
    await ctx.repo.saveWorkspace({ ...cur, id: exam.workspaceId, retest: { ...(cur.retest || {}), [examId]: listRt } });
    toast(c.checked ? '再テスト対象に指定しました' : '指定を外しました', 'ok');
  });
  ctx.app.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => toggleDetail(ctx, d, b.dataset.open, label));
  if (openUid) toggleDetail(ctx, d, openUid, label);
}

async function toggleDetail(ctx, d, uid, label) {
  const row = ctx.app.querySelector('#detail-' + CSS.escape(uid));
  if (!row) return;
  if (!row.hidden) { row.hidden = true; return; }
  const { exam, attempts, results, keys } = d;
  const att = attempts.find((a) => a.uid === uid);
  const res = results.find((r) => r.uid === uid);
  const edits = res ? await ctx.repo.listEdits(exam.id, uid) : [];
  const questions = exam.mode === 'secure' && !exam.questions[0]?.template
    ? exam.questions.map((q) => ({ ...q, template: keys?.keys?.[q.id] })) : exam.questions;
  row.hidden = false;
  row.firstElementChild.innerHTML = `<div class="card"><h3>${esc(label(uid))}</h3>
    ${questions.map((q, i) => {
      const r = res?.questions?.find((x) => x.questionId === q.id);
      const key = keys?.keys?.[q.id];
      const values = att?.answers?.[q.id] || {};
      const correct = {};
      if (key && r?.groups) for (const g of r.groups) for (const c of key.groups.find((x) => x.id === g.id)?.cells || []) correct[c] = g.correct;
      return `<div class="qitem"><div class="qhead"><b>第${i + 1}問</b>${r ? (r.status === 'review' ? '<span class="badge warn">要確認</span>' : `<span class="badge ${r.earned === r.max ? 'ok' : r.earned ? 'warn' : 'ng'}">${r.earned} / ${r.max}</span>`) : ''}
        ${r?.overridden ? '<span class="badge accent">修正済み</span>' : ''}<span class="small muted">正答 ${esc(keys?.modelAnswers?.[q.id] || '')}</span></div>
        ${q.template || key ? templateHtml(q.template || key, { values, mode: 'view', correct }) : ''}
        ${r?.reasons?.length ? `<p class="small" style="color:var(--warn)">${r.reasons.map(esc).join('、')}</p>` : ''}
        ${res ? `<div class="row"><button class="btn small ghost" data-edit="${esc(q.id)}" data-max="${r?.max ?? q.points}">得点を修正</button></div>` : ''}</div>`;
    }).join('')}
    ${att?.submission?.locks?.length ? `<h3>本番環境モードの記録</h3><ul class="small">${att.submission.locks.map((l) => `<li>${esc(EVENT_LABELS[l.reason] || l.reason)}：${fmtTime(l.at)}（${l.unlockedAt ? '解除 ' + fmtTime(l.unlockedAt) : '未解除のまま確定'}・誤入力 ${l.fails} 回）</li>`).join('')}</ul>
      <p class="small muted">停止の記録は確認の材料です。自動で減点・0点にはしません。時刻は生徒端末の時計によるため、端末時刻が変更された場合は前後することがあります。</p>` : ''}
    ${edits.length ? `<h3>得点修正の履歴</h3><ul class="small">${edits.sort((a, b) => a.at - b.at).map((e) => `<li>${fmtTime(e.at)} 第${questions.findIndex((q) => q.id === e.questionId) + 1}問 ${e.from ?? '—'} → ${e.to}：${esc(e.reason)}</li>`).join('')}</ul>` : ''}</div>`;
  row.querySelectorAll('[data-edit]').forEach((b) => b.onclick = async () => {
    const v = await promptDialog(`新しい得点（0〜${b.dataset.max}）`, { inputmode: 'numeric' });
    if (v == null) return;
    const reason = await promptDialog('修正の理由（履歴に残ります）');
    if (reason == null) return;
    try { await ctx.repo.editScore(exam.id, uid, b.dataset.edit, Number(v), reason); toast('修正しました', 'ok'); grade(ctx, exam.id, uid); }
    catch (e) { toast(e.message, 'ng'); }
  });
}

function downloadCsv(exam, rows, results) {
  const head = ['生徒', '状態', '合計', '満点', ...exam.questions.map((q, i) => `第${i + 1}問`)];
  const lines = [head, ...rows.map((r) => {
    const res = results.find((x) => x.uid === r.uid);
    return [r.label, r.status, res?.total ?? '', res?.max ?? '', ...exam.questions.map((q) => res?.questions?.find((x) => x.questionId === q.id)?.earned ?? '')];
  })];
  const cell = (v) => '"' + String(v).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""') + '"';
  const blob = new Blob(['﻿' + lines.map((l) => l.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `test-craft-${exam.id}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export async function retest(ctx, examId) {
  const d = await load(ctx, examId);
  const { exam, roster, attempts, ws } = d;
  if (!ws) return ctx.render(`<div class="card"><h2>再テスト</h2><p>このテストの作成データが見つからないため、類題を使えません。</p></div>`);
  const designated = ws.retest?.[examId] || [];
  const cands = retestCandidates(roster, attempts, designated);
  const label = (uid) => roster.find((r) => r.uid === uid)?.label || uid;
  const children = (await ctx.repo.listExams()).filter((e) => e.parentExamId === examId);
  const childResults = await Promise.all(children.map((c) => ctx.repo.listResults(c.id)));
  const variantInfo = ws.problems.map((p, i) => {
    const v = p.artifacts?.variants || [];
    return `<tr><td>第${i + 1}問</td><td>${v.filter((x) => x.role === 'retest').map((x) => `${mathHtml(x.math)} ${x.approved ? '<span class="badge ok">使用可</span>' : '<span class="badge">未承認</span>'}`).join('') || '<span class="badge warn">なし</span>'}</td>
      <td>${v.filter((x) => x.role === 'spare').map((x) => `${mathHtml(x.math)} ${x.approved ? '<span class="badge ok">使用可</span>' : '<span class="badge">未承認</span>'}`).join('') || '—'}</td></tr>`;
  }).join('');
  const start = Math.ceil(Date.now() / 600000) * 600000 + 600000;
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › <a href="#/t/retest">再テスト管理</a> › ${esc(exam.title)}</div>
    <div class="card"><h2>再テストの対象者</h2><p class="small muted">当日の未受験者は自動で候補になります。教員が必要と判断した生徒は「採点・返却」の一覧で指定します。合否は判定せず、得点を記録します。本テストと再テストの得点は別々に保存されます。</p>
      ${cands.length ? `<table><tr><th></th><th>生徒</th><th>理由</th></tr>${cands.map((c) => `<tr><td><input type="checkbox" data-c="${esc(c.uid)}" checked></td><td>${esc(label(c.uid))}</td><td>${c.reasons.map((r) => r === 'absent' ? '<span class="badge">未受験</span>' : '<span class="badge accent">教員指定</span>').join(' ')}</td></tr>`).join('')}</table>` : '<p class="muted">候補はいません。</p>'}</div>
    <div class="card"><h3>出題する類題（QUANTUM が事前に作成）</h3><div class="scroll"><table><tr><th>問題</th><th>再テスト用</th><th>予備</th></tr>${variantInfo}</table></div>
      <p class="small muted">類題の採否は作成画面の手順7で変更できます（<a href="#/t/create/${esc(exam.workspaceId)}">開く</a>）。</p>
      <div class="form"><label>予備類題の使用条件<select id="rule">${Object.entries(SPARE_RULES).map(([k, v]) => `<option value="${k}" ${(ws.spareRule || 'variant-unavailable') === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <label>回数<select id="round"><option value="1">1回目</option><option value="2">2回目以降</option></select></label>
      <label>制限時間（分）<input id="min" type="number" min="1" max="180" value="${exam.minutes}"></label>
      <label>受験開始<input id="oa" type="datetime-local" value="${toLocalInput(start)}"></label><label>受付終了<input id="ca" type="datetime-local" value="${toLocalInput(start + 7 * 86400000)}"></label></div>
      <div class="row end"><button class="btn" id="pub" ${cands.length ? '' : 'disabled'}>再テストを配信</button></div></div>
    <div class="card"><h3>配信した再テスト</h3>${children.length ? `<table>${children.map((c, i) => `<tr><td><a href="#/t/grade/${esc(c.id)}">${esc(c.title)}</a></td><td>${examStatusBadge(c)}</td>
      <td class="small">${childResults[i].map((r) => `${esc(label(r.uid))}：${r.total ?? '—'}/${r.max}`).join('、') || '結果なし'}</td></tr>`).join('')}</table>` : '<p class="muted">まだありません。</p>'}</div>`);
  ctx.app.querySelector('#pub').onclick = async (e) => {
    const selected = cands.filter((c) => ctx.app.querySelector(`[data-c="${CSS.escape(c.uid)}"]`)?.checked);
    if (!selected.length) return toast('対象者を選んでください', 'ng');
    const opts = { rule: ctx.app.querySelector('#rule').value, round: Number(ctx.app.querySelector('#round').value), minutes: Number(ctx.app.querySelector('#min').value) || exam.minutes,
      opensAt: fromLocalInput(ctx.app.querySelector('#oa').value), closesAt: fromLocalInput(ctx.app.querySelector('#ca').value) };
    if (!(await confirmDialog(`${selected.length} 人に再テストを配信しますか？`))) return;
    e.target.disabled = true;
    try { const ids = await ctx.repo.publishRetest(exam, ws, selected, opts); toast(`再テストを配信しました（${ids.length}件）`, 'ok'); retest(ctx, examId); }
    catch (err) { toast(err.message, 'ng'); e.target.disabled = false; }
  };
}

// 本番環境モード：解除コード表（教員端末で計算。印刷して手元に置ける）
export async function unlockCodes(ctx, examId) {
  const exam = await ctx.repo.getExam(examId);
  const keys = await ctx.repo.getKeys(examId);
  if (!exam || !keys?.unlockSecret) return ctx.render('<div class="card"><p>本番環境モードのテストではありません。</p></div>');
  const codes = await Promise.all(Array.from({ length: exam.package?.unlock?.slots || UNLOCK_SLOTS }, (_, i) => unlockCodeFor(keys.unlockSecret, examId, i)));
  ctx.render(`<div class="crumbs noprint"><a href="#/">トップ</a> › <a href="#/t/manage">テスト管理</a> › 解除コード</div>
    <div class="card"><h2>${esc(exam.title)}：開始コードと解除コード</h2>
    <p>開始コード <b class="codebig">${esc(keys.startCode)}</b></p>
    <div class="row noprint"><label>生徒の端末に表示された番号<input id="slot" inputmode="numeric" maxlength="2" style="width:6em"></label><span id="code" class="codebig"></span></div>
    <p class="small muted">停止した理由を生徒に確認し、問題がなければ解除コードを伝えます。解除しない場合、生徒は「このまま確定」を選べます。停止の記録は採点画面に残ります。このページを他の人に見せないでください。</p>
    <table><tr>${codes.map((c, i) => `<td><small>${String(i).padStart(2, '0')}</small> <b>${c}</b></td>${i % 6 === 5 ? '</tr><tr>' : ''}`).join('')}</tr></table>
    <div class="row end noprint"><button class="btn ghost" onclick="print()">印刷</button></div></div>`);
  ctx.app.querySelector('#slot').oninput = (e) => { const n = Number(e.target.value); ctx.app.querySelector('#code').textContent = Number.isInteger(n) && codes[n] ? codes[n] : ''; };
}

