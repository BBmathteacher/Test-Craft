// 問題文の数式表示と、共通テスト型解答欄の描画（外部ライブラリなし・オフラインで動作）
import { esc } from './dom.js';
import { parse } from '../core/math-expr.js';

const stripP = (n) => (n.k === 'paren' ? n.a : n);
function nodeHtml(n) {
  switch (n.k) {
    case 'num': return `<span class="mn">${esc(n.v)}</span>`;
    case 'var': return `<i class="mi">${esc(n.v)}</i>`;
    case 'paren': return `(${nodeHtml(n.a)})`;
    case 'neg': return `−${nodeHtml(n.a)}`;
    case 'sqrt': return `<span class="msqrt"><span class="rad">√</span><span class="rbody">${nodeHtml(stripP(n.a))}</span></span>`;
    case '^': return `${nodeHtml(n.a)}<sup>${nodeHtml(stripP(n.b))}</sup>`;
    case '/': return `<span class="mfrac"><span class="num">${nodeHtml(stripP(n.a))}</span><span class="den">${nodeHtml(stripP(n.b))}</span></span>`;
    case '*': return n.implicit ? nodeHtml(n.a) + nodeHtml(n.b) : `${nodeHtml(n.a)} × ${nodeHtml(n.b)}`;
    case '+': return `${nodeHtml(n.a)} + ${nodeHtml(n.b)}`;
    case '-': return `${nodeHtml(n.a)} − ${nodeHtml(n.b)}`;
    default: return '';
  }
}

// 数式（x=2; 式 や 方程式を含む）を HTML に。読めない場合はそのまま表示
export function mathHtml(src) {
  const s = String(src ?? '').trim();
  if (!s) return '';
  try {
    const sub = /^\s*([a-z])\s*=\s*([^;；]+)[;；](.+)$/.exec(s);
    if (sub) return `<span class="math">${esc(sub[1])} = ${nodeHtml(parse(sub[2]))} のとき　${nodeHtml(parse(sub[3]))}</span>`;
    if (s.includes('=')) return `<span class="math">${s.split('=').map((p) => nodeHtml(parse(p))).join(' = ')}</span>`;
    return `<span class="math">${nodeHtml(parse(s))}</span>`;
  } catch {
    return `<span class="math raw">${esc(s)}</span>`;
  }
}

// 問題文中の $...$ を数式として表示
export function richText(text) {
  return esc(text).replace(/\$([^$]+)\$/g, (_, m) => mathHtml(m.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))).replace(/\n/g, '<br>');
}

// 解答欄：parts を描画。values = {ア:'3'}、active = 選択中の空欄、mode = 'input' | 'key' | 'view'
export function partsHtml(parts, { values = {}, active = null, mode = 'view', correct = null } = {}) {
  return parts.map((p) => {
    if (p.t === 'text') return `<span class="ptext">${esc(p.v)}</span>`;
    if (p.t === 'cell') {
      const v = values[p.id];
      const cls = ['cell', v ? 'filled' : '', active === p.id ? 'active' : '', correct ? (correct[p.id] === true ? 'ok' : correct[p.id] === false ? 'ng' : '') : ''].join(' ');
      const shown = v === '-' ? '−' : v ?? '';
      const tag = mode === 'input' ? 'button type="button"' : 'span';
      return `<${tag} class="${cls}" data-cell="${p.id}" aria-label="空欄${p.id}${v ? '：' + shown : '（未入力）'}"><small>${p.id}</small><b>${esc(shown)}</b></${tag.split(' ')[0]}>`;
    }
    if (p.t === 'sqrt') return `<span class="msqrt"><span class="rad">√</span><span class="rbody">${partsHtml(p.body, { values, active, mode, correct })}</span></span>`;
    if (p.t === 'sup') return `<sup>${partsHtml(p.body, { values, active, mode, correct })}</sup>`;
    if (p.t === 'frac') return `<span class="mfrac"><span class="num">${partsHtml(p.num, { values, active, mode, correct })}</span><span class="den">${partsHtml(p.den, { values, active, mode, correct })}</span></span>`;
    return '';
  }).join('');
}

export function templateHtml(tpl, opts = {}) {
  if (!tpl) return '<span class="muted">解答欄なし</span>';
  return `<div class="answer-tpl">${tpl.items.map((it) => `<div class="tpl-item">${it.prefix ? `<span class="ptext">${esc(it.prefix)}</span>` : ''}${partsHtml(it.parts, opts)}</div>`).join('')}</div>`;
}
