// Service Worker の登録と、新しい版への切り替え（受験中は切り替えない）
import { KV } from './data/idb.js';

const local = new KV('testcraft-offline');

// 端末内に受験中（running・locked）の答案があるか。ほかのタブの受験も含めて確認する
export async function examInProgress() {
  for (const k of await local.keys('sess:')) {
    const s = await local.get(k);
    if (s && (s.status === 'running' || s.status === 'locked')) return true;
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith('tc:sess:') && /"status":"(running|locked)"/.test(localStorage.getItem(k) || '')) return true;
    }
  } catch { /* 保存領域が使えない端末 */ }
  return false;
}

export const swState = { supported: false, registration: null, controlled: false, waiting: false, error: null };

export async function registerSW({ onUpdateReady } = {}) {
  if (!('serviceWorker' in navigator) || new URLSearchParams(location.search).has('nosw')) return swState;
  swState.supported = true;
  swState.controlled = !!navigator.serviceWorker.controller;
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    swState.registration = reg;
    const check = () => { swState.waiting = !!(reg.waiting && navigator.serviceWorker.controller); if (swState.waiting) onUpdateReady?.(); };
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') check(); });
    });
    check();
    if (navigator.onLine) reg.update().catch(() => {});
  } catch (e) { swState.error = String(e?.message || e); }
  return swState;
}

// 新しい版へ切り替える。受験中（この端末のどのタブでも）なら切り替えない
export async function applyUpdate() {
  const reg = swState.registration;
  if (!reg?.waiting) return { ok: false, reason: 'no-update' };
  if (await examInProgress()) return { ok: false, reason: 'exam' };
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
  reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  return { ok: true };
}
