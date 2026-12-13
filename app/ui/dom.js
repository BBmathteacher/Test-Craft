// 画面共通の小さな部品
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function toast(msg, kind = 'info', ms = 3200) {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); document.body.append(box); }
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  box.append(el);
  setTimeout(() => el.remove(), ms);
}

// 確認ダイアログ（Promise<boolean>）
export function confirmDialog(message, { ok = 'OK', cancel = 'キャンセル', danger = false } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'dlg';
    d.innerHTML = `<p>${esc(message).replace(/\n/g, '<br>')}</p><div class="row end"><button class="btn ghost" value="0">${esc(cancel)}</button><button class="btn ${danger ? 'danger' : ''}" value="1">${esc(ok)}</button></div>`;
    document.body.append(d);
    d.addEventListener('click', (e) => { const v = e.target.closest('button')?.value; if (v != null) { d.close(); d.remove(); resolve(v === '1'); } });
    d.addEventListener('cancel', () => { d.remove(); resolve(false); });
    d.showModal();
  });
}

export function promptDialog(message, { value = '', placeholder = '', inputmode = 'text' } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'dlg';
    d.innerHTML = `<form method="dialog"><label>${esc(message)}<input name="v" value="${esc(value)}" placeholder="${esc(placeholder)}" inputmode="${inputmode}" autocomplete="off"></label><div class="row end"><button class="btn ghost" value="0" type="button">キャンセル</button><button class="btn" value="1">OK</button></div></form>`;
    document.body.append(d);
    const input = d.querySelector('input');
    d.querySelector('button[value="0"]').onclick = () => { d.close(); d.remove(); resolve(null); };
    d.querySelector('form').onsubmit = () => { const v = input.value; setTimeout(() => d.remove()); resolve(v); };
    d.addEventListener('cancel', () => { d.remove(); resolve(null); });
    d.showModal(); input.focus();
  });
}

export function fmtTime(ms) {
  if (ms == null) return '—';
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export function toLocalInput(ms) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}
export const fromLocalInput = (v) => new Date(v).getTime();

export function debounce(fn, ms) {
  let t;
  const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  f.flush = (...a) => { clearTimeout(t); return fn(...a); };
  return f;
}

export const pct = (v) => (v == null ? '—' : Math.round(v * 100) + '%');
