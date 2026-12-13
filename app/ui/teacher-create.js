// テスト作成（10手順）：作成 → ファイル → トリミング → 解析 → 比較 → 生徒画面 → 模範解答・解答欄 → 配点・順序・時間 → 最終承認 → 配信
import { esc, toast, confirmDialog, debounce, toLocalInput, fromLocalInput } from './dom.js';
import { richText, mathHtml, templateHtml } from './math-view.js';
import { filesToPages, cropAndCompress } from './image-tools.js';
import { QuantumRunner } from '../integrations/quantum.js';
import { newProblem, editProblem, approvalBlockers, approveProblem, isApproved } from '../core/revision.js';
import { buildTemplate, checkTemplate, publicTemplate, totalPoints, distributePoints } from '../core/answer-format.js';
import { extractTask, verify, solve } from '../core/quantum-lite.js';
import { MathUnsupported } from '../core/math-expr.js';
import { digest, randomId } from '../core/hash.js';
import { sealPackage, buildUnlockVerifiers, randomDigits, newShare } from '../core/codes.js';
import { SPARE_RULES } from '../core/retest.js';
import { PAUSE_POLICIES, normalizePause } from '../core/exam-session.js';
import { engineBadge, provenance, provenanceWarnings } from '../integrations/engines.js';
import { detect, detectLines, applyCandidate, basis } from '../core/ocr-suspects.js';
import { makeCorrection } from '../core/correction-record.js';

export const STEPS = ['テスト作成', 'ファイル選択・撮影', 'トリミング', 'SPECTRA解析', '原画像と比較', '生徒画面の確認', '模範解答・解答欄', '配点・順序・時間', '最終承認', '配信'];

let S = null; // 作業中の状態 {ws, pages, images, runner, step}

function defaults(classId) {
  const t = Date.now();
  const start = Math.ceil(t / 600000) * 600000 + 600000;
  return { title: '', classId, minutes: 10, mode: 'normal', opensAt: start, closesAt: start + 3600000, packageOpenAt: start - 1800000, uploadUntil: start + 86400000,
    spareRule: 'variant-unavailable', problems: [], step: 0, version: 1 };
}

export async function open(ctx, wid) {
  if (!S || S.ws.id !== wid || !wid) {
    const classes = await ctx.repo.listClasses();
    let ws = wid ? await ctx.repo.getWorkspace(wid) : null;
    if (wid && !ws) { toast('下書きが見つかりません', 'ng'); return ctx.nav('/t/create'); }
    if (!wid) {
      const list = (await ctx.repo.listWorkspaces()).filter((w) => !w.publishedExamId).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      if (list.length && !sessionStorage.getItem('tc-new-ws')) return chooser(ctx, list, classes);
      sessionStorage.removeItem('tc-new-ws');
      if (!classes.length) {
        return ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › テストを作る</div><div class="card"><h2>先にクラスを作成してください</h2><p>配信先のクラスが必要です。</p><a class="btn" href="#/t/classes">クラス・名簿へ</a></div>`);
      }
      ws = defaults(classes[0].id);
    } else ws = { ...defaults(ws.classId), ...ws, id: wid };
    S = { ws, classes, pages: [], images: new Map(), ctx };
    S.runner = new QuantumRunner(ctx.cfg, { onResult: (job, r) => onQuantum(job, r), onState: () => updateQueueBadge() });
    S.runner.lookup = (id) => S.ws.problems.find((p) => p.id === id);
    // 再開時：画像を読み込み、未生成の問題を再依頼
    if (ws.id) for (const p of ws.problems) {
      if (p.imageSha && !S.images.has(p.imageSha)) { const im = await ctx.repo.getImage(ws.id, p.imageSha); if (im) S.images.set(p.imageSha, im.data); }
      if (p.analysis && (!p.artifacts || p.artifacts.revisionId !== p.revisionId || p.artifacts.status === 'pending')) S.runner.request(p);
    }
  }
  S.ctx = ctx;
  render();
}

function chooser(ctx, list, classes) {
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › テストを作る</div>
    <div class="card"><div class="row between"><h2>作成中の下書き</h2><button class="btn" id="newws">新しいテストを作る</button></div>
    <table>${list.map((w) => `<tr><td><a href="#/t/create/${esc(w.id)}">${esc(w.title || '（無題）')}</a></td><td>${w.problems?.length || 0}問</td><td>${esc(STEPS[w.step || 0])}</td><td class="small muted">${classes.find((c) => c.id === w.classId)?.name ?? ''}</td></tr>`).join('')}</table></div>`);
  ctx.app.querySelector('#newws').onclick = () => { sessionStorage.setItem('tc-new-ws', '1'); S = null; open(ctx, null); };
}

const saveSoon = debounce(async () => {
  if (!S) return;
  const ws = { ...S.ws };
  try {
    const id = await S.ctx.repo.saveWorkspace(ws);
    if (!S.ws.id) { S.ws.id = id; history.replaceState(null, '', '#/t/create/' + id); }
    for (const p of S.ws.problems) {
      if (p.imageSha && S.images.has(p.imageSha) && !p.imageSaved) {
        const data = S.images.get(p.imageSha);
        await S.ctx.repo.putImage(S.ws.id, p.imageSha, { data, type: data.slice(5, data.indexOf(';')), w: p.imageW || 0, h: p.imageH || 0, bytes: Math.round(data.length * 0.75) });
        p.imageSaved = true;
      }
    }
    const el = document.getElementById('saved'); if (el) el.textContent = '保存済み';
  } catch (e) { toast('下書きを保存できません：' + (e.message || e), 'ng'); }
}, 700);
function changed() { const el = document.getElementById('saved'); if (el) el.textContent = '保存中…'; saveSoon(); }

function updateQueueBadge() {
  const el = document.getElementById('qbadge');
  if (!el || !S) return;
  const s = S.runner.status();
  el.textContent = s.queued + s.running ? `QUANTUM 処理中 ${s.queued + s.running}件` : 'QUANTUM 待機なし';
  el.className = 'badge ' + (s.queued + s.running ? 'info' : 'ok');
}

// QUANTUM の結果を問題に反映（リビジョンが一致するものだけ。照合は QuantumRunner と acceptJobResult で実施）
function onQuantum(job, r) {
  const p = S.ws.problems.find((x) => x.id === job.problemId);
  if (!p || r.revisionId !== p.revisionId) return;
  const a = p.artifacts && p.artifacts.revisionId === p.revisionId ? p.artifacts : { revisionId: p.revisionId };
  a.engine = r.engine || 'quantum'; a.jobIds = { ...(a.jobIds || {}), [job.kind]: job.jobId };
  if (r.status === 'done') {
    if (job.kind === 'model-answer' || !a.modelAnswer) {
      if (a.answerSource !== 'teacher') {
        a.modelAnswer = r.modelAnswer; a.steps = r.steps; a.verification = r.verification; a.answerSource = 'quantum';
        a.template = safeTemplate(r.modelAnswer, p.points);
      } else a.quantumAnswer = r.modelAnswer;
    }
    if (job.kind === 'variants') {
      a.variants = (r.variants || []).map((v) => ({ ...v, template: safeTemplate(v.modelAnswer, p.points), approved: false }));
      a.variantsReady = true;
    }
    a.status = 'ready';
  } else if (r.status === 'unsupported') {
    a.status = 'manual'; a.verification = a.verification || r.verification; a.reason = r.reason; if (job.kind === 'variants') a.variantsReady = true;
  } else { a.status = 'error'; a.reason = r.reason; }
  p.artifacts = a;
  changed();
  if ([4, 6].includes(S.ws.step)) rerenderProblem(p.id); else updateQueueBadge();
}

function safeTemplate(answer, points = 10) {
  try { return buildTemplate(answer, { points }); } catch { return null; }
}

function render() {
  const { ws } = S;
  const step = ws.step || 0;
  S.ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › <a href="#/t/create">テストを作る</a> › ${esc(ws.title || '新しいテスト')}
      <span class="grow"></span><span id="qbadge" class="badge"></span><span id="saved" class="small muted">${ws.id ? '保存済み' : '未保存'}</span></div>
    <nav class="stepper" aria-label="作成手順">${STEPS.map((s, i) => `<a href="#" data-step="${i}" class="${i === step ? 'on' : i < step ? 'done' : ''}">${i + 1}. ${s}</a>`).join('')}</nav>
    <section id="stepbody"></section>
    <div class="row between noprint" style="margin-top:8px">
      <button class="btn ghost" id="prev" ${step === 0 ? 'disabled' : ''}>← 戻る</button>
      ${step < 9 ? '<button class="btn" id="next">次へ →</button>' : ''}</div>`);
  updateQueueBadge();
  const app = S.ctx.app;
  app.querySelectorAll('[data-step]').forEach((a) => a.onclick = (e) => { e.preventDefault(); go(Number(a.dataset.step)); });
  app.querySelector('#prev').onclick = () => go(step - 1);
  const nx = app.querySelector('#next'); if (nx) nx.onclick = () => go(step + 1);
  [step0, step1, step2, step3, step4, step5, step6, step7, step8, step9][step](app.querySelector('#stepbody'));
}

function go(n) {
  if (n < 0 || n > 9) return;
  const block = gate(n);
  if (block) return toast(block, 'ng');
  S.ws.step = n; changed(); render(); scrollTo(0, 0);
}

function gate(n) {
  const ws = S.ws;
  if (n >= 1 && !ws.title.trim()) return 'テスト名を入力してください';
  if (n >= 3 && !ws.problems.length) return '問題をトリミングしてください';
  if (n >= 9 && ws.problems.some((p) => !isApproved(p))) return '未承認の問題があります（手順9）';
  return null;
}

// 1. テスト作成
function step0(el) {
  const ws = S.ws;
  el.innerHTML = `<div class="card"><h2>1. テスト作成</h2><div class="form">
    <label>テスト名<input id="title" maxlength="60" value="${esc(ws.title)}" placeholder="例：数学Ⅰ 確認テスト 第3回"></label>
    <label>配信先クラス<select id="cls">${S.classes.map((c) => `<option value="${esc(c.id)}" ${c.id === ws.classId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label>制限時間（分）<input id="min" type="number" min="1" max="180" value="${ws.minutes}"></label>
    <label>本番環境モード<select id="mode"><option value="normal">OFF（通常のオンライン小テスト）</option><option value="secure" ${ws.mode === 'secure' ? 'selected' : ''}>ON（オフライン受験・実験機能）</option></select></label></div>
    <p class="small muted">定期テストは対象外です。鮮明に撮影した印刷教材を主な対象にしています。</p></div>`;
  el.querySelector('#title').oninput = (e) => { ws.title = e.target.value; changed(); };
  el.querySelector('#cls').onchange = (e) => { ws.classId = e.target.value; changed(); };
  el.querySelector('#min').onchange = (e) => { ws.minutes = Math.max(1, Math.min(180, Number(e.target.value) || 10)); changed(); };
  el.querySelector('#mode').onchange = (e) => { ws.mode = e.target.value; changed(); };
}

// 2. ファイル選択・撮影
function step1(el) {
  el.innerHTML = `<div class="card"><h2>2. ファイル選択・撮影</h2>
    <div class="row"><label class="btn">📷 撮影する<input id="cam" type="file" accept="image/*" capture="environment" hidden></label>
    <label class="btn ghost">🖼️ 写真・PDF を選ぶ<input id="files" type="file" accept="image/*,application/pdf" multiple hidden></label></div>
    <p class="small muted">問題集のページを正面から明るく撮影してください。生徒の氏名・答案が写らないようにします。ページ画像はこの端末内だけで扱い、保存するのは次の手順で切り出した問題の画像（圧縮済み）です。</p>
    <div id="pg" class="pages"></div></div>`;
  const show = () => { el.querySelector('#pg').innerHTML = S.pages.map((p, i) => `<figure><img src="${p.src}" alt="${i + 1}ページ"><figcaption>${esc(p.name)} <button class="btn small ghost" data-rm="${i}">削除</button></figcaption></figure>`).join('') || '<p class="muted">まだ選択されていません。</p>';
    el.querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => { S.pages.splice(Number(b.dataset.rm), 1); show(); }); };
  const add = async (files) => {
    if (!files.length) return;
    try { const pages = await filesToPages([...files], (n) => toast(`${n} ページ読み込み`, 'info', 800)); S.pages.push(...pages); show(); }
    catch (e) { toast(e.message, 'ng'); }
  };
  el.querySelector('#cam').onchange = (e) => add(e.target.files);
  el.querySelector('#files').onchange = (e) => add(e.target.files);
  show();
}

// 3. トリミング（ドラッグで問題ごとに範囲を指定）
function step2(el) {
  let pi = S.cropPage || 0;
  const draw = () => {
    const page = S.pages[pi];
    const boxes = S.ws.problems.filter((p) => p.crop?.pageKey === page?.name);
    el.innerHTML = `<div class="card"><h2>3. 問題単位でトリミング</h2>
      ${S.pages.length ? `<div class="row">${S.pages.map((p, i) => `<button class="btn small ${i === pi ? '' : 'ghost'}" data-pg="${i}">${i + 1}</button>`).join('')}
        <span class="grow"></span><button class="btn small ghost" id="whole">ページ全体を1問にする</button></div>
        <p class="small muted">画像の上をドラッグして、1問ずつ範囲を囲みます（指でも操作できます）。</p>
        <div class="cropper" id="cr"><img src="${page.src}" alt="ページ画像" draggable="false">${boxes.map((p) => boxHtml(p.crop.box, '問' + (S.ws.problems.indexOf(p) + 1))).join('')}</div>`
      : '<p class="muted">前の手順でファイルを選んでください。再開した下書きでは、切り出し済みの問題をそのまま使えます。</p>'}
      <h3 style="margin-top:12px">切り出した問題（${S.ws.problems.length}問）</h3>
      <div class="pages">${S.ws.problems.map((p, i) => `<figure><img src="${S.images.get(p.imageSha) || ''}" alt="問${i + 1}"><figcaption>問${i + 1} <button class="btn small ghost" data-del="${esc(p.id)}">削除</button></figcaption></figure>`).join('')}</div></div>`;
    el.querySelectorAll('[data-pg]').forEach((b) => b.onclick = () => { pi = S.cropPage = Number(b.dataset.pg); draw(); });
    el.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog('この問題を削除しますか？'))) return;
      S.ws.problems = S.ws.problems.filter((p) => p.id !== b.dataset.del); changed(); draw();
    });
    const whole = el.querySelector('#whole'); if (whole) whole.onclick = () => addCrop(page, { x: 0, y: 0, w: 1, h: 1 }).then(draw);
    const cr = el.querySelector('#cr'); if (cr) attachCropper(cr, (box) => addCrop(page, box).then(draw));
  };
  draw();
}
const boxHtml = (b, label, cls = '') => `<div class="box ${cls}" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.w * 100}%;height:${b.h * 100}%"><span>${esc(label)}</span></div>`;

function attachCropper(cr, onBox) {
  const img = cr.querySelector('img');
  let start = null, draft = null;
  const pos = (e) => { const r = img.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
  cr.addEventListener('pointerdown', (e) => { start = pos(e); cr.setPointerCapture(e.pointerId); draft = document.createElement('div'); draft.className = 'box draft'; cr.append(draft); });
  cr.addEventListener('pointermove', (e) => {
    if (!start) return; const p = pos(e);
    const b = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
    Object.assign(draft.style, { left: b.x * 100 + '%', top: b.y * 100 + '%', width: b.w * 100 + '%', height: b.h * 100 + '%' });
  });
  cr.addEventListener('pointerup', (e) => {
    if (!start) return; const p = pos(e);
    const b = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
    start = null; draft?.remove();
    if (b.w > 0.03 && b.h > 0.02) onBox(b);
  });
}

async function addCrop(page, box) {
  try {
    const img = await cropAndCompress(page.src, box);
    if (S.ws.problems.some((p) => p.imageSha === img.sha)) return toast('同じ範囲の問題が既にあります', 'ng');
    S.images.set(img.sha, img.data);
    const p = newProblem({ index: S.ws.problems.length, crop: { pageKey: page.name, box }, imageSha: img.sha, imageW: img.w, imageH: img.h, points: 10 });
    S.ws.problems.push(p);
    changed();
  } catch (e) { toast(e.message, 'ng'); }
}

// 4. SPECTRA 解析（終わった問題から QUANTUM をバックグラウンドで起動）
function step3(el) {
  const list = () => S.ws.problems.map((p, i) => `<tr><td>問${i + 1}</td><td>${p.analysis ? statusBadge(p.analysis.status) + ' ' + engineBadge(p.analysis.engine) : '<span class="badge">未解析</span>'}</td>
    <td class="small">${esc(p.analysis?.note || '')}${p.analysis?.unreadable?.length ? `<br><span class="badge warn">判読不能 ${p.analysis.unreadable.length}</span>` : ''}</td><td>${qBadge(p)}</td></tr>`).join('');
  el.innerHTML = `<div class="card"><h2>4. BB SPECTRA による解析</h2>
    <p class="small"><span class="badge info">${esc(S.ctx.spectra.label)}</span> 送るのは切り出した教材画像だけです。生徒の氏名・得点・個人情報は送りません。</p>
    ${S.ctx.spectra.mode === 'http' ? `<label>SPECTRA 接続トークン（このタブを閉じると消えます）<input id="tok" type="password" autocomplete="off" value=""></label>` : ''}
    <div class="row"><button class="btn" id="run">未解析の問題を解析</button><button class="btn ghost" id="rerun">すべて再解析</button></div>
    <div class="scroll"><table id="tbl"><tr><th>問題</th><th>解析</th><th>メモ</th><th>QUANTUM</th></tr>${list()}</table></div>
    <p class="small muted">解析が終わった問題から、模範解答・検算・類題の準備を裏で始めます。次の手順で内容を確認している間に進みます。</p></div>`;
  const tok = el.querySelector('#tok'); if (tok) tok.onchange = () => sessionStorage.setItem('tc-spectra-token', tok.value);
  const run = async (all) => {
    for (const p of S.ws.problems) {
      if (p.analysis && !all) continue;
      try {
        const r = await S.ctx.spectra.analyze({ image: S.images.get(p.imageSha), sha: p.imageSha, index: p.index });
        p.analysis = { engine: r.engine, status: r.status, note: r.note || '', unreadable: r.unreadable || [], figures: r.figures || [], at: Date.now(),
          ocrMath: r.math || '', ocrLines: r.mathLines || [] }; // 誤認識候補と教員修正の記録に使う（解析結果のまま保持）
        if (r.text || r.math) {
          const { problem } = editProblem(p, { text: r.text, math: r.math });
          Object.assign(p, problem);
        }
        S.ctx.repo.metric({ analyses: 1 });
        S.runner.request(p);
      } catch (e) { p.analysis = { engine: 'error', status: 'error', note: String(e.message || e) }; S.ctx.repo.metric({ errors: 1 }); }
      changed();
      const t = el.querySelector('#tbl'); if (t) t.innerHTML = `<tr><th>問題</th><th>解析</th><th>メモ</th><th>QUANTUM</th></tr>${list()}`;
    }
  };
  el.querySelector('#run').onclick = () => run(false);
  el.querySelector('#rerun').onclick = async () => { if (await confirmDialog('すべての問題を再解析しますか？（編集した問題文は上書きされます）')) run(true); };
  if (S.ws.problems.some((p) => !p.analysis)) run(false);
}
const statusBadge = (s) => ({ done: '<span class="badge ok">解析済み</span>', review: '<span class="badge warn">要確認</span>', manual: '<span class="badge info">手入力</span>', error: '<span class="badge ng">失敗</span>' }[s] || `<span class="badge">${esc(s)}</span>`);

function qBadge(p) {
  const a = p.artifacts;
  if (!a || a.revisionId !== p.revisionId) return p.history?.length ? '<span class="badge warn">修正により再生成中</span>' : '<span class="badge">待機</span>';
  if (a.status === 'pending' || !a.status) return '<span class="badge info">準備中</span>';
  if (a.status === 'manual') return '<span class="badge warn">未対応：教員入力</span>';
  if (a.status === 'error') return '<span class="badge ng">エラー</span>';
  const v = a.verification?.status;
  return v === 'pass' ? '<span class="badge ok">模範解答・検算 合格</span>' : v === 'fail' ? '<span class="badge ng">検算 不合格</span>' : '<span class="badge warn">未検証</span>';
}

// 5. 原画像と解析結果の比較・修正
function step4(el) {
  el.innerHTML = `<div class="card"><h2>5. 原画像と解析結果の比較</h2><p class="small muted">問題文は文章、数式は「数式」欄に入力します（例：<code>x^2-5x+6=0</code>、<code>\\frac{1}{2}+\\sqrt{3}</code>、式の値は <code>x=2; x^2+1</code>）。文中に <code>$…$</code> で数式も書けます。修正すると、前の版の模範解答・類題・採点基準は無効になり、作り直します。</p></div>
    <div id="plist">${S.ws.problems.map((p, i) => `<div class="qitem" id="pi-${esc(p.id)}">${compareHtml(p, i)}</div>`).join('')}</div>`;
  S.ws.problems.forEach((p) => bindCompare(p));
}
function compareHtml(p, i) {
  return `<div class="qhead"><b>問${i + 1}</b>${p.analysis ? statusBadge(p.analysis.status) : ''}${qBadge(p)}</div>
    <div class="compare"><div><img src="${S.images.get(p.imageSha) || ''}" alt="原画像 問${i + 1}">${p.analysis?.unreadable?.length ? `<p class="notice">判読不能：${p.analysis.unreadable.map(esc).join('、')}</p>` : ''}${p.analysis?.note ? `<p class="small muted">${esc(p.analysis.note)}</p>` : ''}
      ${suspectsHtml(p)}
      ${p.analysis?.status === 'review' ? `<label class="inline"><input type="checkbox" data-c="checked" ${p.analysis.teacherChecked ? 'checked' : ''}> 原画像と照合し、問題文・数式を確認した</label>` : ''}</div>
    <div><label>問題文<textarea data-f="text">${esc(p.text)}</textarea></label>
    <label>数式<input data-f="math" value="${esc(p.math)}" autocomplete="off" spellcheck="false"></label>
    <div class="small muted">表示：</div><div class="qtext" data-prev>${richText(p.text)} ${mathHtml(p.math)}</div>
    <label class="inline"><input type="checkbox" data-f="useFigure" ${p.useFigure ? 'checked' : ''}> 図表は原画像を生徒に表示する</label></div></div>`;
}
// 誤認識の候補（読み取り結果の式だけから、数式の形で推定）。本文は書き換えない。
function suspectsOf(p) {
  const a = p.analysis;
  if (!a || a.status !== 'review' || !a.ocrMath) return [];
  return [...detect(a.ocrMath), ...detectLines(a.ocrLines || [])];
}
function suspectsHtml(p) {
  const list = suspectsOf(p);
  if (!list.length) return '';
  const pristine = basis(p.math) === basis(p.analysis.ocrMath);
  const conf = { high: '高', medium: '中', low: '低' };
  return `<div class="notice small"><b>読み違いの可能性（原画像で確認してください）</b><ul>${list.map((s, k) => `<li>${esc(s.label)}：「${esc(s.found)}」${s.candidate != null ? ` → 「${esc(s.candidate.trim())}」` : ''}（可能性 ${conf[s.confidence]}）<br><span class="muted">${esc(s.reason)}</span>
    ${s.candidate != null && s.line == null ? ` <button class="btn small ghost" data-sus="${k}" ${pristine ? '' : 'disabled title="数式欄を修正済みのため、手で直してください"'}>候補を数式欄に入れる</button>` : ''}</li>`).join('')}</ul>
    <p class="muted">候補は自動では反映しません。数式として正しくても、原画像と同じとは限りません。</p></div>`;
}
function bindCompare(p) {
  const box = document.getElementById('pi-' + p.id);
  if (!box) return;
  const apply = debounce(() => {
    const cur = S.ws.problems.find((x) => x.id === p.id);
    const text = box.querySelector('[data-f="text"]').value, math = box.querySelector('[data-f="math"]').value;
    const useFigure = box.querySelector('[data-f="useFigure"]').checked;
    const { problem, changed: ch } = editProblem(cur, { text, math, useFigure, figure: useFigure ? { imageHash: cur.imageSha } : null });
    Object.assign(cur, problem);
    // 教員修正の記録（数式の文字列だけ。端末の作業データに残し、外部へは送らない）
    if (cur.analysis?.ocrMath != null && ch) cur.analysis = { ...cur.analysis, correction: makeCorrection(cur.analysis.ocrMath, math, { engine: cur.analysis.engine, suspectsFlagged: suspectsOf(cur).length }) };
    if (ch) { S.runner.request(cur); changed(); box.querySelector('.qhead').innerHTML = compareHtml(cur, S.ws.problems.indexOf(cur)).match(/<div class="qhead">([\s\S]*?)<\/div>/)[1]; }
  }, 700);
  const chk = box.querySelector('[data-c="checked"]');
  if (chk) chk.onchange = () => { const cur = S.ws.problems.find((x) => x.id === p.id); cur.analysis = { ...cur.analysis, teacherChecked: chk.checked }; changed(); };
  box.querySelectorAll('[data-sus]').forEach((b) => b.onclick = () => {
    const cur = S.ws.problems.find((x) => x.id === p.id);
    const sus = suspectsOf(cur)[Number(b.dataset.sus)];
    const inp = box.querySelector('[data-f="math"]');
    inp.value = applyCandidate(cur.analysis.ocrMath, sus);
    // 候補を入れた後も、原画像との照合をやり直す
    cur.analysis = { ...cur.analysis, teacherChecked: false };
    if (chk) chk.checked = false;
    inp.dispatchEvent(new Event('input'));
    box.querySelectorAll('[data-sus]').forEach((x) => { x.disabled = true; });
  });
  box.querySelectorAll('[data-f]').forEach((inp) => inp.addEventListener(inp.type === 'checkbox' ? 'change' : 'input', () => {
    box.querySelector('[data-prev]').innerHTML = `${richText(box.querySelector('[data-f="text"]').value)} ${mathHtml(box.querySelector('[data-f="math"]').value)}`;
    apply();
  }));
}
function rerenderProblem(id) {
  const p = S.ws.problems.find((x) => x.id === id);
  const el = document.getElementById('pi-' + id);
  if (!p || !el) return updateQueueBadge();
  const i = S.ws.problems.indexOf(p);
  if (S.ws.step === 4) { const head = el.querySelector('.qhead'); if (head) head.innerHTML = `<b>問${i + 1}</b>${p.analysis ? statusBadge(p.analysis.status) : ''}${qBadge(p)}`; }
  if (S.ws.step === 6) { el.innerHTML = answerHtml(p, i); bindAnswer(p); }
  updateQueueBadge();
}

// 6. 生徒画面の表示確認
function step5(el) {
  el.innerHTML = `<div class="card"><h2>6. 生徒画面の表示確認</h2><p class="small muted">スマートフォンでの見え方です。解答欄は次の手順で確定します。</p>
    <div class="preview-phone">${S.ws.problems.map((p, i) => `<div class="card"><div class="qhead"><b>第${i + 1}問</b><span class="badge">${p.artifacts?.template ? totalPoints(p.artifacts.template) : p.points}点</span></div>
      <div class="qtext">${richText(p.text)} ${mathHtml(p.math)}</div>${p.useFigure ? `<img class="qfig" src="${S.images.get(p.imageSha) || ''}" alt="図">` : ''}
      <div style="margin-top:8px">${p.artifacts?.template ? templateHtml(p.artifacts.template, { mode: 'view' }) : '<span class="badge warn">解答欄の準備中</span>'}</div></div>`).join('')}</div></div>`;
}

// 7. 模範解答・解答欄・類題の確認
function step6(el) {
  el.innerHTML = `<div class="card"><h2>7. 模範解答・解答欄の確認</h2><p class="small muted">模範解答の表記から共通テスト型の空欄（ア・イ・ウ…）を作ります。1マスに数字または「−」が1文字入ります。分数・根号・指数・小数・複数の空欄に対応し、空欄のまとまりごとに配点できます。検算が合格していない模範解答は、確認するまで採用しません。</p></div>
    <div>${S.ws.problems.map((p, i) => `<div class="qitem" id="pi-${esc(p.id)}">${answerHtml(p, i)}</div>`).join('')}</div>`;
  S.ws.problems.forEach((p) => bindAnswer(p));
}
function answerHtml(p, i) {
  const a = p.artifacts?.revisionId === p.revisionId ? p.artifacts : null;
  const t = a?.template;
  const issues = t ? checkTemplate(t, a.modelAnswer) : [];
  return `<div class="qhead"><b>問${i + 1}</b>${qBadge(p)}${a?.engine ? engineBadge(a.answerSource === 'teacher' ? 'teacher' : a.engine) : ''}</div>
    <div class="qtext">${richText(p.text)} ${mathHtml(p.math)}</div>
    ${!a ? '<p class="muted">QUANTUM で準備中です…</p>' : `
    <div class="form" style="margin-top:6px"><label>模範解答（表記どおりに空欄を作ります）<input data-a="answer" value="${esc(a.modelAnswer || '')}" placeholder="例：-3/4、2√3、x=2, 3"></label>
    <label>配点<input data-a="points" type="number" min="0" max="100" value="${t ? totalPoints(t) : p.points}"></label></div>
    ${a.verification ? `<p class="small">検算：${a.verification.status === 'pass' ? '<span class="badge ok">合格</span>' : a.verification.status === 'fail' ? '<span class="badge ng">不合格</span>' : '<span class="badge warn">未検証</span>'} ${esc(a.verification.method || '')} ${esc(a.verification.detail || '')}</p>` : ''}
    ${a.quantumAnswer && a.quantumAnswer !== a.modelAnswer ? `<p class="notice">QUANTUM の答は「${esc(a.quantumAnswer)}」です。教員の入力と異なります。</p>` : ''}
    ${a.steps?.length ? `<details><summary class="small">解き方（自動生成）</summary><ul class="small">${a.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></details>` : ''}
    ${t ? `<div style="margin:8px 0">${templateHtml(t, { values: t.key, mode: 'key' })}</div>
      <div class="scroll"><table><tr><th>配点のまとまり</th><th>空欄</th><th>正答</th><th>配点</th></tr>${t.groups.map((g) => `<tr><td>${esc(g.id)}</td><td>${g.cells.join('')}</td><td>${g.cells.map((c) => t.key[c] === '-' ? '−' : t.key[c]).join('')}</td>
        <td><input data-gp="${esc(g.id)}" type="number" min="0" max="100" value="${g.points}" style="width:5em"></td></tr>`).join('')}</table></div>
      ${t.unordered?.length ? '<p class="small muted">複数の解は順不同で採点します。</p>' : ''}
      ${t.cells.length > 1 ? `<button class="btn small ghost" data-split>空欄ごとに配点を分ける</button>` : ''}
      ${issues.length ? `<p class="notice ng">${issues.map(esc).join('<br>')}</p>` : ''}` : '<p class="notice">模範解答から解答欄を作れません。表記を確認してください（例：3/4、2√3、x=2, 3）。</p>'}
    ${a.verification?.status !== 'pass' ? `<label class="inline"><input type="checkbox" data-a="confirm" ${a.teacherConfirmedUnverified ? 'checked' : ''}> 検算できない模範解答を、教員が確認して採用する</label>` : ''}
    <h3 style="margin-top:10px">再テスト用の類題</h3>
    ${!a.variantsReady ? '<p class="small muted">準備中…</p>' : (a.variants || []).length ? (a.variants || []).map((v, k) => `<div class="row" style="margin:4px 0">
      <span class="badge ${v.role === 'retest' ? 'accent' : ''}">${v.role === 'retest' ? '再テスト用' : '予備'}</span><span>${mathHtml(v.math)}</span><span>→ ${esc(v.modelAnswer)}</span>
      ${v.verification?.status === 'pass' ? '<span class="badge ok">検算合格</span>' : '<span class="badge warn">未検証</span>'}
      <label class="inline"><input type="checkbox" data-v="${k}" ${v.approved ? 'checked' : ''} ${v.verification?.status === 'pass' && v.template ? '' : 'disabled'}> 再テストで使う</label></div>`).join('')
      : '<p class="small muted">この形式の類題は自動で作れませんでした。必要な場合は下に入力してください。</p>'}
    <details><summary class="small">類題を手入力する</summary><div class="form"><label>数式<input data-mv="math" placeholder="例：x^2-7x+12=0"></label><label>役割<select data-mv="role"><option value="retest">再テスト用</option><option value="spare">予備</option></select></label></div>
      <button class="btn small ghost" data-mv-add>類題を追加（検算して追加）</button></details>`}`;
}
function bindAnswer(p) {
  const box = document.getElementById('pi-' + p.id);
  if (!box) return;
  const cur = () => S.ws.problems.find((x) => x.id === p.id);
  const refresh = () => { const q = cur(); box.innerHTML = answerHtml(q, S.ws.problems.indexOf(q)); bindAnswer(q); changed(); };
  const a = () => cur().artifacts;
  const ans = box.querySelector('[data-a="answer"]');
  if (ans) ans.onchange = () => {
    const q = cur(); const art = a(); const v = ans.value.trim();
    art.modelAnswer = v; art.answerSource = 'teacher'; art.teacherConfirmedUnverified = false;
    art.template = safeTemplate(v, q.points);
    art.verification = (() => { try { return verify(extractTask(q), v); } catch (e) { return { status: 'unsupported', method: 'none', detail: e instanceof MathUnsupported ? e.message : '検算できません' }; } })();
    if (art.verification.status === 'unsupported') art.verification.detail = '教員入力（自動検算の対象外）';
    refresh();
  };
  const pts = box.querySelector('[data-a="points"]');
  if (pts) pts.onchange = () => { const q = cur(); q.points = Math.max(0, Number(pts.value) || 0); if (a().template) distributePoints(a().template.groups, q.points); refresh(); };
  box.querySelectorAll('[data-gp]').forEach((inp) => inp.onchange = () => { const g = a().template.groups.find((x) => x.id === inp.dataset.gp); g.points = Math.max(0, Number(inp.value) || 0); cur().points = totalPoints(a().template); refresh(); });
  const split = box.querySelector('[data-split]');
  if (split) split.onclick = () => { const t = a().template; const total = totalPoints(t); t.groups = t.cells.map((c) => ({ id: 'g-' + c, cells: [c], points: 0 })); t.unordered = []; distributePoints(t.groups, total); refresh(); };
  const conf = box.querySelector('[data-a="confirm"]');
  if (conf) conf.onchange = () => { a().teacherConfirmedUnverified = conf.checked; changed(); };
  box.querySelectorAll('[data-v]').forEach((c) => c.onchange = () => { a().variants[Number(c.dataset.v)].approved = c.checked; changed(); });
  const add = box.querySelector('[data-mv-add]');
  if (add) add.onclick = () => {
    const math = box.querySelector('[data-mv="math"]').value.trim();
    const role = box.querySelector('[data-mv="role"]').value;
    try {
      const task = extractTask({ math });
      const sol = solve(task);
      const verification = verify(task, sol.answer);
      a().variants = [...(a().variants || []).filter((v) => v.role !== role), { role, math, text: cur().text, modelAnswer: sol.answer, verification, template: safeTemplate(sol.answer, cur().points), approved: false, source: 'teacher' }];
      a().variantsReady = true;
      refresh();
    } catch (e) { toast('類題を検算できません：' + e.message, 'ng'); }
  };
}

// 8. 配点・問題順・制限時間
function step7(el) {
  const ws = S.ws;
  const total = ws.problems.reduce((s, p) => s + (p.artifacts?.template ? totalPoints(p.artifacts.template) : p.points), 0);
  el.innerHTML = `<div class="card"><h2>8. 配点・問題順・制限時間</h2>
    <div class="scroll"><table><tr><th>順</th><th>問題</th><th>配点</th><th></th></tr>${ws.problems.map((p, i) => `<tr><td>${i + 1}</td><td>${richText(p.text).slice(0, 200)} ${mathHtml(p.math)}</td>
      <td>${p.artifacts?.template ? totalPoints(p.artifacts.template) : p.points}</td><td class="row end"><button class="btn small ghost" data-up="${i}" ${i ? '' : 'disabled'}>↑</button><button class="btn small ghost" data-down="${i}" ${i < ws.problems.length - 1 ? '' : 'disabled'}>↓</button></td></tr>`).join('')}</table></div>
    <p>合計 <b>${total}</b> 点（配点の変更は手順7）</p>
    <div class="form"><label>制限時間（分）<input id="min" type="number" min="1" max="180" value="${ws.minutes}"></label>
    <label>受験開始<input id="oa" type="datetime-local" value="${toLocalInput(ws.opensAt)}"></label>
    <label>受付終了<input id="ca" type="datetime-local" value="${toLocalInput(ws.closesAt)}"></label>
    ${ws.mode === 'secure' ? `<label>事前取得の開始<input id="pa" type="datetime-local" value="${toLocalInput(ws.packageOpenAt)}"></label>
      <label>オフライン答案の提出期限<input id="ua" type="datetime-local" value="${toLocalInput(ws.uploadUntil)}"></label>
      <label class="inline"><input type="checkbox" id="kr" ${ws.keyRelease !== 'none' ? 'checked' : ''}> 開始の鍵を受験開始時刻まで配らない（推奨）</label>
      <label>停止中の制限時間<select id="pp">${Object.entries(PAUSE_POLICIES).map(([k, v]) => `<option value="${k}" ${(ws.pause?.policy || 'pause') === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <label ${ws.pause?.policy === 'cap' ? '' : 'hidden'} id="ppcapl">停止を止めておく上限（分）<input id="ppcap" type="number" min="0" max="30" value="${Math.round((ws.pause?.capMs ?? 180000) / 60000)}"></label>` : ''}
    <label>予備類題の使用条件<select id="spare">${Object.entries(SPARE_RULES).map(([k, v]) => `<option value="${k}" ${ws.spareRule === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label></div>
    ${ws.mode === 'secure' ? '<p class="notice">本番環境モードは実機検証前の実験機能です。問題は開始コードで暗号化して事前に配りますが、端末を解析できる生徒に対して完全な秘匿はできません。事前取得の開始は受験の直前にしてください。</p>' : ''}</div>`;
  const mv = (i, d) => { const a = ws.problems; [a[i], a[i + d]] = [a[i + d], a[i]]; changed(); step7(el); };
  el.querySelectorAll('[data-up]').forEach((b) => b.onclick = () => mv(Number(b.dataset.up), -1));
  el.querySelectorAll('[data-down]').forEach((b) => b.onclick = () => mv(Number(b.dataset.down), 1));
  el.querySelector('#min').onchange = (e) => { ws.minutes = Math.max(1, Math.min(180, Number(e.target.value) || 10)); changed(); };
  el.querySelector('#oa').onchange = (e) => { ws.opensAt = fromLocalInput(e.target.value); changed(); };
  el.querySelector('#ca').onchange = (e) => { ws.closesAt = fromLocalInput(e.target.value); changed(); };
  el.querySelector('#spare').onchange = (e) => { ws.spareRule = e.target.value; changed(); };
  const pa = el.querySelector('#pa'); if (pa) pa.onchange = (e) => { ws.packageOpenAt = fromLocalInput(e.target.value); changed(); };
  const ua = el.querySelector('#ua'); if (ua) ua.onchange = (e) => { ws.uploadUntil = fromLocalInput(e.target.value); changed(); };
  const pp = el.querySelector('#pp');
  if (pp) {
    pp.onchange = (e) => { ws.pause = normalizePause({ ...ws.pause, policy: e.target.value }); el.querySelector('#ppcapl').hidden = ws.pause.policy !== 'cap'; changed(); };
    el.querySelector('#ppcap').onchange = (e) => { ws.pause = normalizePause({ policy: 'cap', capMs: Number(e.target.value) * 60000 }); changed(); };
  }
  const kr = el.querySelector('#kr'); if (kr) kr.onchange = (e) => { ws.keyRelease = e.target.checked ? 'time' : 'none'; changed(); };
}

// 9. 教員による最終承認
function step8(el) {
  const rows = S.ws.problems.map((p, i) => ({ p, i, blockers: approvalBlockers(p), ok: isApproved(p) }));
  el.innerHTML = `<div class="card"><h2>9. 教員による最終承認</h2><p class="small muted">承認は現在の問題文・模範解答・解答欄に対して記録します。後から修正すると承認は外れます。</p>
    <div class="scroll"><table><tr><th>問題</th><th>模範解答</th><th>状態</th><th></th></tr>${rows.map(({ p, i, blockers, ok }) => `<tr><td>問${i + 1}</td><td>${esc(p.artifacts?.modelAnswer || '—')}</td>
      <td>${ok ? '<span class="badge ok">承認済み</span>' : blockers.length ? blockers.map((b) => `<div class="small" style="color:var(--ng)">${esc(b)}</div>`).join('') : '<span class="badge warn">未承認</span>'}</td>
      <td>${ok ? `<button class="btn small ghost" data-un="${esc(p.id)}">取消</button>` : `<button class="btn small ok" data-ap="${esc(p.id)}" ${blockers.length ? 'disabled' : ''}>承認</button>`}</td></tr>`).join('')}</table></div>
    ${provenanceWarnings(S.ws.problems).map((w) => `<p class="notice">${esc(w)}</p>`).join('')}
    <div class="row end"><button class="btn ok" id="all" ${rows.every((r) => r.ok || !r.blockers.length) ? '' : 'disabled'}>すべて承認</button></div></div>`;
  const uid = S.ctx.repo.uid;
  el.querySelectorAll('[data-ap]').forEach((b) => b.onclick = () => { const p = S.ws.problems.find((x) => x.id === b.dataset.ap); Object.assign(p, approveProblem(p, uid)); changed(); step8(el); });
  el.querySelectorAll('[data-un]').forEach((b) => b.onclick = () => { S.ws.problems.find((x) => x.id === b.dataset.un).approval = null; changed(); step8(el); });
  el.querySelector('#all').onclick = () => { for (const p of S.ws.problems) if (!isApproved(p)) Object.assign(p, approveProblem(p, uid)); changed(); step8(el); };
}

// 10. 配信
function step9(el) {
  const ws = S.ws;
  if (ws.publishedExamId) {
    el.innerHTML = `<div class="card"><h2>10. 配信済み</h2><p>このテストは配信しました。</p>${ws.secureInfo ? secureInfoHtml(ws) : ''}<div class="row"><a class="btn" href="#/t/manage">テスト管理へ</a></div></div>`;
    return;
  }
  const total = ws.problems.reduce((s, p) => s + totalPoints(p.artifacts.template), 0);
  el.innerHTML = `<div class="card"><h2>10. 配信</h2><div class="kv"><span>テスト名</span><b>${esc(ws.title)}</b><span>クラス</span><span>${esc(S.classes.find((c) => c.id === ws.classId)?.name || '')}</span>
    <span>問題数・満点</span><span>${ws.problems.length}問・${total}点</span>
    <span>解析・模範解答</span><span>${[...new Set(ws.problems.flatMap((p) => Object.values(provenance(p))).filter(Boolean))].map(engineBadge).join(' ')}</span><span>制限時間</span><span>${ws.minutes}分</span>
    <span>受験期間</span><span>${new Date(ws.opensAt).toLocaleString('ja-JP')} 〜 ${new Date(ws.closesAt).toLocaleString('ja-JP')}</span>
    <span>本番環境モード</span><span>${ws.mode === 'secure' ? 'ON（実験機能）' : 'OFF'}</span></div>
    <p class="small muted">配信後は問題・配点・採点基準を変更できません。結果は教員が確認して返却するまで生徒に公開されません。</p>
    <div class="row end"><button class="btn" id="pub">配信する</button></div></div>`;
  el.querySelector('#pub').onclick = async (e) => {
    if (ws.closesAt <= ws.opensAt) return toast('受付終了は受験開始より後にしてください', 'ng');
    if (!(await confirmDialog('配信しますか？配信後は問題・配点・正答を変更できません。'))) return;
    e.target.disabled = true; e.target.textContent = '配信中…';
    try { await publish(); toast('配信しました', 'ok'); step9(el); } catch (err) { console.error(err); toast('配信できませんでした：' + (err.message || err), 'ng'); e.target.disabled = false; e.target.textContent = '配信する'; }
  };
}

function secureInfoHtml(ws) {
  return `<div class="notice info"><p>開始コード（受験開始時に生徒へ伝える）：<b class="codebig">${esc(ws.secureInfo.startCode)}</b></p>
    <p>停止した端末の解除コードは <a href="#/t/unlock/${esc(ws.publishedExamId)}">解除コード表</a> で確認します（印刷可）。</p></div>`;
}

async function publish() {
  const ws = S.ws, repo = S.ctx.repo;
  const examId = randomId('e', 10);
  const keys = {}, modelAnswers = {}, sources = {}, assets = {};
  const questions = ws.problems.map((p, i) => {
    const t = p.artifacts.template;
    keys[p.id] = t; modelAnswers[p.id] = p.artifacts.modelAnswer;
    sources[p.id] = { revisionId: p.revisionId, approvedBy: p.approval.by, verification: p.artifacts.verification?.status || 'unverified', engine: p.artifacts.engine || null, provenance: provenance(p) };
    if (p.useFigure) assets[p.imageSha] = { data: S.images.get(p.imageSha), type: 'image/webp' };
    return { id: p.id, no: i + 1, points: totalPoints(t), text: p.text, math: p.math, figure: p.useFigure ? p.imageSha : null, template: publicTemplate(t) };
  });
  const exam = { id: examId, title: ws.title, kind: 'main', classId: ws.classId, mode: ws.mode, minutes: ws.minutes, opensAt: ws.opensAt, closesAt: ws.closesAt,
    questions, contentDigest: digest(questions), workspaceId: ws.id || null };
  const keyDoc = { keys, modelAnswers, sources, spareRule: ws.spareRule };
  let release = null;
  if (ws.mode === 'secure') {
    const startCode = randomDigits(6);
    const unlockSecret = randomId('', 24);
    const payload = { examId, title: ws.title, minutes: ws.minutes, pause: normalizePause(ws.pause), questions: questions.map((q) => ({ ...q, figureData: q.figure ? assets[q.figure].data : null })) };
    // 既定：開始の鍵（鍵片）は受験開始時刻まで配らない。事前取得した問題を総当たりで開けないようにする
    const share = ws.keyRelease === 'none' ? null : newShare();
    exam.package = { sealed: await sealPackage(payload, startCode, { share }), unlock: await buildUnlockVerifiers(unlockSecret, examId) };
    if (share) { exam.keyReleaseAt = ws.opensAt; release = { share }; }
    exam.questions = questions.map((q) => ({ id: q.id, no: q.no, points: q.points }));
    exam.contentDigest = digest(questions);
    exam.packageOpenAt = ws.packageOpenAt; exam.uploadUntil = ws.uploadUntil;
    keyDoc.startCode = startCode; keyDoc.unlockSecret = unlockSecret;
    ws.secureInfo = { startCode };
  }
  const id = await repo.publishExam({ exam, keys: keyDoc, assets: ws.mode === 'secure' ? {} : assets, release });
  ws.publishedExamId = id;
  await repo.metric({ modelAnswers: ws.problems.length, verifyPass: ws.problems.filter((p) => p.artifacts.verification?.status === 'pass').length,
    verifyFail: ws.problems.filter((p) => p.artifacts.verification?.status === 'fail').length,
    verifyUnsupported: ws.problems.filter((p) => !['pass', 'fail'].includes(p.artifacts.verification?.status)).length });
  saveSoon.flush();
}
