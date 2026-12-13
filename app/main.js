// TEST CRAFT 起動・ログイン・権限・画面の切り替え
import { runtimeConfig } from './config.js';
import { LocalBackend } from './data/backend-local.js';
import { loadFirebase } from './data/backend-firestore.js';
import { Repo } from './data/repo.js';
import { $, esc, toast } from './ui/dom.js';
import { createSpectra } from './integrations/spectra.js';
import * as teacher from './ui/teacher.js';
import * as student from './ui/student.js';
import { registerSW, applyUpdate } from './sw-client.js';

const cfg = runtimeConfig();
const app = $('#app');

export const ctx = { cfg, app, repo: null, backend: null, profile: null, offline: false, spectra: createSpectra(cfg) };

ctx.render = (html) => { app.innerHTML = html; app.focus({ preventScroll: true }); };
ctx.nav = (path) => { if (location.hash === '#' + path) route(); else location.hash = path; };
ctx.refreshProfile = async () => { await loadProfile(ctx.backend.currentUser()); return ctx.profile; };

// 権限（役割・承認状態・管理者）はサーバーで確定した値だけで判定する（repo.profile は getDocFromServer）。
// 通信がなければオフライン扱い：役割を使わず、端末内に保存した本番環境モードの受験だけを開ける
const offlineError = (e) => !navigator.onLine || /unavailable|deadline-exceeded|offline|network/i.test(String(e?.code || '') + ' ' + String(e?.message || ''));
async function loadProfile(user) {
  ctx.offline = false;
  if (!user) { ctx.profile = null; $('#who').textContent = ''; return; }
  try { ctx.profile = await ctx.repo.profile(); }
  catch (e) {
    if (!offlineError(e)) throw e;
    ctx.offline = true;
    ctx.profile = { uid: user.uid, displayName: user.displayName || '', role: null, status: null, classes: [], isAdmin: false, offline: true };
  }
  $('#who').textContent = `${ctx.profile?.displayName || user.displayName || ''}（${roleLabel(ctx.profile)}）`;
}

function showUpdate() {
  if ($('#swupdate')) return;
  const bar = document.createElement('div');
  bar.id = 'swupdate'; bar.className = 'notice'; bar.setAttribute('role', 'status');
  bar.innerHTML = '新しい版があります。受験中でないときに更新してください。 <button class="btn small" id="swgo">更新する</button>';
  document.querySelector('header.top').after(bar);
  bar.querySelector('#swgo').onclick = async () => {
    const r = await applyUpdate();
    if (!r.ok) toast(r.reason === 'exam' ? '受験中の答案がこの端末にあるため、更新できません。受験が終わってから更新してください' : '更新はありません', 'ng');
  };
}

async function boot() {
  $('#ver').textContent = 'Ver.' + cfg.version;
  registerSW({ onUpdateReady: showUpdate }); // 待たない（オフライン起動を遅らせない）
  try {
    ctx.backend = cfg.firebase ? await loadFirebase(cfg.firebase, undefined, cfg.appCheck, cfg.emulator || null) : new LocalBackend();
  } catch {
    ctx.render('<div class="card"><h2>接続できません</h2><p>通信を確認して再読み込みしてください。</p></div>');
    return;
  }
  ctx.repo = new Repo(ctx.backend);
  const demo = ctx.backend.kind === 'demo';
  const badge = $('#modeBadge');
  badge.textContent = demo ? 'デモ（端末内・合成データ）' : ctx.backend.emulator ? 'エミュレータ（開発用・合成データ）' : '';
  badge.className = 'badge ' + (demo || ctx.backend.emulator ? 'demo' : '');
  if (demo) await ctx.backend.seedDemo();
  $('#signout').onclick = async () => {
    // 外部連携のトークン（教員が入力、sessionStorage のみ）もログアウト時に消す。端末内の答案（未提出を含む）は消さない
    try { for (const k of ['tc-spectra-token', 'tc-quantum-token']) sessionStorage.removeItem(k); } catch { /* 保存領域が使えない端末 */ }
    await ctx.backend.signOut(); location.hash = '#/';
  };
  ctx.backend.onAuth(async (user) => {
    $('#signout').hidden = !user;
    try { await loadProfile(user); } catch (e) { console.error(e); ctx.profile = null; return ctx.render('<div class="card"><h2>利用者情報を確認できません</h2><p>再読み込みしてください。</p></div>'); }
    route();
  });
  addEventListener('hashchange', route);
  // 通信が戻ったら利用者情報を確認し直す（受験画面では行わない：受験画面は自身で通信復帰を記録する）
  addEventListener('online', () => { if (ctx.offline && !(location.hash || '').startsWith('#/s/exam/')) route(); });
}

function roleLabel(p) {
  if (!p) return '';
  if (p.offline) return 'オフライン';
  if (p.isAdmin) return '管理者';
  return p.role === 'teacher' ? (p.status === 'approved' ? '教員' : '教員・承認待ち') : p.role === 'student' ? '生徒' : '未登録';
}

let leaveGuard = null;
ctx.setLeaveGuard = (fn) => { leaveGuard = fn; };

async function route() {
  if (leaveGuard) { const g = leaveGuard; leaveGuard = null; await g(); }
  const user = ctx.backend.currentUser();
  if (!user) return loginScreen();
  const path = (location.hash || '#/').slice(1);
  try {
    if (ctx.offline && navigator.onLine && !path.startsWith('/s/exam/')) await ctx.refreshProfile();
    const p = ctx.profile || (await ctx.refreshProfile());
    if (ctx.offline || p.offline) return await student.routeOffline(ctx, path);
    if (p.isAdmin && (path === '/' || path.startsWith('/admin'))) return await adminScreen();
    if (!p.role) return registerScreen();
    if (p.role === 'teacher') {
      if (p.status !== 'approved') return ctx.render(`<div class="card"><h2>管理者の承認待ち</h2><p>教員として利用するには、管理者の承認が必要です。承認後に再読み込みしてください。</p></div>`);
      return await teacher.route(ctx, path);
    }
    return await student.route(ctx, path); // await：画面の非同期エラーも下の catch で表示する
  } catch (e) {
    console.error(e);
    ctx.render(`<div class="card"><h2>表示できませんでした</h2><p class="muted">${esc(e.message || e)}</p><a class="btn ghost" href="#/">トップへ</a></div>`);
  }
}
ctx.route = route;

function loginScreen() {
  if (ctx.backend.kind === 'demo') {
    ctx.render(`
      <div class="card"><h2>デモで試す</h2>
      <p class="small muted">この画面は端末内だけで動く体験用です。合成データのみを使い、外部へ送信しません。本番の利用には管理者による Firebase の設定が必要です。</p>
      <div class="tiles">
        <a class="tile" href="#/" data-demo="demo-teacher|デモ教員"><span class="ico">🧑‍🏫</span><b>教員として試す</b><small>テスト作成・採点・返却</small></a>
        ${[1, 2, 3, 4].map((i) => `<a class="tile" href="#/" data-demo="demo-s${i}|デモ生徒${i}"><span class="ico">🧑‍🎓</span><b>生徒${i}として試す</b><small>受験・結果の確認</small></a>`).join('')}
        <a class="tile" href="#/" data-demo="demo-admin|デモ管理者"><span class="ico">🛡️</span><b>管理者</b><small>教員の承認</small></a>
      </div></div>`);
    app.querySelectorAll('[data-demo]').forEach((a) => a.addEventListener('click', async (e) => {
      e.preventDefault();
      const [uid, name] = a.dataset.demo.split('|');
      await ctx.backend.signIn({ uid, displayName: name });
    }));
    return;
  }
  if (ctx.backend.emulator) {
    // 開発用（エミュレータ）：合成アカウントでログイン。本番では表示されない
    const accounts = [['syn-admin', '合成管理者'], ['syn-teacher', '合成教員A'], ['syn-teacher2', '合成教員B'], ['syn-s1', '合成生徒1'], ['syn-s2', '合成生徒2']];
    ctx.render(`<div class="card"><h2>エミュレータ（開発用）</h2><p class="small muted">Firebase エミュレータに接続しています。合成アカウントだけを使います。</p>
      <div class="row">${accounts.map(([uid, name]) => `<button class="btn ghost" data-syn="${uid}|${name}">${name}</button>`).join('')}</div></div>`);
    app.querySelectorAll('[data-syn]').forEach((b) => b.onclick = async () => { const [uid, displayName] = b.dataset.syn.split('|'); await ctx.backend.signIn({ uid, displayName }); });
    return;
  }
  ctx.render(`<div class="card center"><h2>ログイン</h2><p>学校の Google アカウントでログインしてください。</p><button class="btn" id="g">Google でログイン</button></div>`);
  $('#g').onclick = () => ctx.backend.signIn().catch((e) => toast('ログインできませんでした：' + (e.code || e.message), 'ng'));
}

function registerScreen() {
  ctx.render(`<div class="card"><h2>利用登録</h2><p class="small muted">初回のみ。教員は管理者の承認後に利用できます。生徒は登録後、担当の先生から伝えられたクラスコードで参加します。</p>
    <div class="form"><label>表示名<input id="dn" maxlength="40" value="${esc(ctx.backend.currentUser()?.displayName || '')}"></label>
    <label>区分<select id="role"><option value="student">生徒</option><option value="teacher">教員</option></select></label></div>
    <div class="row end"><button class="btn" id="go">登録</button></div></div>`);
  $('#go').onclick = async () => {
    const dn = $('#dn').value.trim();
    if (!dn) return toast('表示名を入力してください', 'ng');
    await ctx.repo.requestRole($('#role').value, dn);
    await ctx.refreshProfile();
    route();
  };
}

async function adminScreen() {
  const pending = await ctx.repo.listUsers('pending');
  const teachers = pending.filter((u) => u.role === 'teacher');
  ctx.render(`<div class="card"><h2>管理者：教員の承認</h2>
    ${teachers.length ? `<table><tr><th>表示名</th><th>申請日時</th><th></th></tr>${teachers.map((u) => `<tr><td>${esc(u.displayName)}</td><td>${new Date(u.createdAt).toLocaleString('ja-JP')}</td><td class="row end"><button class="btn small ok" data-ok="${esc(u.id)}">承認</button><button class="btn small ghost" data-ng="${esc(u.id)}">停止</button></td></tr>`).join('')}</table>` : '<p class="muted">承認待ちの教員はいません。</p>'}
    <p class="small muted">緊急時は firestore.lockdown.rules を反映するとすべての読み書きを止められます（docs/SECURITY.md）。</p></div>`);
  app.querySelectorAll('[data-ok],[data-ng]').forEach((b) => b.onclick = async () => {
    await ctx.repo.setUserStatus(b.dataset.ok || b.dataset.ng, b.dataset.ok ? 'approved' : 'suspended');
    toast('更新しました', 'ok'); adminScreen();
  });
}

boot();
