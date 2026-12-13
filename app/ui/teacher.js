// 教員画面：トップ（4機能）と画面の振り分け、クラス管理
import { esc, toast, confirmDialog, fmtTime } from './dom.js';
import * as create from './teacher-create.js';
import * as manage from './teacher-manage.js';

export async function route(ctx, path) {
  const [, area, a, b] = path.split('/');
  if (area !== 't') return home(ctx);
  if (a === 'create') return create.open(ctx, b);
  if (a === 'manage') return manage.list(ctx);
  if (a === 'grade') return b ? manage.grade(ctx, b) : manage.pickExam(ctx, 'grade');
  if (a === 'retest') return b ? manage.retest(ctx, b) : manage.pickExam(ctx, 'retest');
  if (a === 'unlock') return manage.unlockCodes(ctx, b);
  if (a === 'classes') return classes(ctx);
  return home(ctx);
}

async function home(ctx) {
  const [exams, ws] = await Promise.all([ctx.repo.listExams(), ctx.repo.listWorkspaces()]);
  const open = exams.filter((e) => e.status === 'published').length;
  const drafts = ws.filter((w) => !w.publishedExamId).length;
  ctx.render(`
    <nav class="tiles" aria-label="教員メニュー">
      <a class="tile" href="#/t/create"><span class="ico">📸</span><b>テストを作る</b><small>撮影・PDF から問題を作成${drafts ? `（下書き ${drafts}）` : ''}</small></a>
      <a class="tile" href="#/t/manage"><span class="ico">🗂️</span><b>テスト管理</b><small>配信中 ${open} 件・終了・下書き</small></a>
      <a class="tile" href="#/t/grade"><span class="ico">✅</span><b>採点・返却</b><small>自動採点・得点修正・返却</small></a>
      <a class="tile" href="#/t/retest"><span class="ico">🔁</span><b>再テスト管理</b><small>未受験者・指定した生徒</small></a>
    </nav>
    <div class="row between" style="margin-top:10px"><span class="small muted">${esc(ctx.spectra.label)} ／ QUANTUM：${ctx.cfg.quantum.mode === 'http' ? '実接続' : 'ローカル代替エンジン'}</span>
    <a class="btn ghost small" href="#/t/classes">クラス・名簿</a></div>`);
}

async function classes(ctx) {
  const list = await ctx.repo.listClasses();
  const members = await Promise.all(list.map((c) => ctx.repo.listMembers(c.id)));
  ctx.render(`<div class="crumbs"><a href="#/">トップ</a> › クラス・名簿</div>
    <div class="card"><h2>クラス</h2><div class="row"><input id="cname" placeholder="例：1年A組 数学" maxlength="60"><button class="btn" id="cadd">クラスを作成</button></div>
    <p class="small muted">生徒には「クラスコード」を伝えます。生徒が参加を申請したら、ここで承認します。氏名などの個人情報は TEST CRAFT の Firebase 内にのみ保存し、解析サービスには送りません。</p></div>
    ${list.map((c, i) => `<div class="card"><div class="row between"><h3>${esc(c.name)}</h3><span class="badge accent">クラスコード <b class="codebig" style="font-size:16px">${esc(c.id)}:${esc(c.joinCode)}</b></span></div>
      <div class="scroll"><table><tr><th>表示名</th><th>出席番号など</th><th>状態</th><th></th></tr>
      ${members[i].map((m) => `<tr><td>${esc(m.displayName)}</td><td><input data-label="${esc(c.id)}|${esc(m.id)}" value="${esc(m.label || '')}" maxlength="40" style="width:8em"></td>
        <td>${m.status === 'approved' ? '<span class="badge ok">承認済み</span>' : m.status === 'pending' ? '<span class="badge warn">申請中</span>' : '<span class="badge">除外</span>'}</td>
        <td class="row end">${m.status !== 'approved' ? `<button class="btn small ok" data-st="${esc(c.id)}|${esc(m.id)}|approved">承認</button>` : ''}${m.status !== 'removed' ? `<button class="btn small ghost" data-st="${esc(c.id)}|${esc(m.id)}|removed">除外</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">まだ参加者はいません</td></tr>'}
      </table></div></div>`).join('')}`);
  ctx.app.querySelector('#cadd').onclick = async () => {
    const n = ctx.app.querySelector('#cname').value.trim();
    if (!n) return toast('クラス名を入力してください', 'ng');
    await ctx.repo.createClass(n); classes(ctx);
  };
  ctx.app.querySelectorAll('[data-st]').forEach((b) => b.onclick = async () => {
    const [c, u, st] = b.dataset.st.split('|');
    if (st === 'removed' && !(await confirmDialog('この生徒をクラスから除外しますか？（答案・成績は削除されません）', { danger: true }))) return;
    await ctx.repo.setMember(c, u, { status: st }); classes(ctx);
  });
  ctx.app.querySelectorAll('[data-label]').forEach((inp) => inp.onchange = async () => {
    const [c, u] = inp.dataset.label.split('|');
    await ctx.repo.setMember(c, u, { label: inp.value.trim().slice(0, 40) }); toast('保存しました', 'ok');
  });
}

export function examStatusBadge(e) {
  const now = Date.now();
  if (e.status === 'closed') return '<span class="badge">終了</span>';
  if (e.status === 'draft') return '<span class="badge">下書き</span>';
  if (now < e.opensAt) return `<span class="badge info">開始前 ${fmtTime(e.opensAt)}</span>`;
  if (now > e.closesAt) return '<span class="badge warn">終了時刻を過ぎています</span>';
  return '<span class="badge ok">配信中</span>';
}
