// 共通テスト型解答欄：模範解答の表記から空欄（ア・イ・ウ…）を自動生成する。
// 1つの空欄には 0〜9 または「−」を1文字入れる。符号・分数・根号・指数・小数・複数空欄に対応。
import { parse, MathUnsupported, evaluate } from './math-expr.js';

export const KANA = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワ'.split('');
export const CELL_CHARS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '-'];

function stripParen(n) { return n.k === 'paren' ? n.a : n; }

// 1つの解答（カンマ区切りの1要素）を部品列に変換
function toParts(node, ctx) {
  const P = [];
  const cell = (ch) => {
    if (ctx.n >= KANA.length) throw new MathUnsupported('空欄が多すぎます（' + KANA.length + '個まで）');
    const id = KANA[ctx.n++];
    ctx.cells.push({ id, answer: ch, item: ctx.item });
    P.push({ t: 'cell', id });
  };
  const walk = (n) => {
    switch (n.k) {
      case 'num': for (const ch of n.v) ch === '.' ? P.push({ t: 'text', v: '.' }) : cell(ch); break;
      case 'var': P.push({ t: 'text', v: n.v }); break;
      case 'neg':
        if (n.a.k === '/') { // 共通テストの慣例：負の分数は符号を分子の空欄に入れる
          const num = toParts({ k: 'neg', a: stripParen(n.a.a) }, ctx);
          P.push({ t: 'frac', num, den: toParts(stripParen(n.a.b), ctx) });
        } else { cell('-'); walk(n.a); }
        break;
      case 'paren': P.push({ t: 'text', v: '(' }); walk(n.a); P.push({ t: 'text', v: ')' }); break;
      case 'sqrt': P.push({ t: 'sqrt', body: toParts(stripParen(n.a), ctx) }); break;
      case '^': walk(n.a); P.push({ t: 'sup', body: toParts(stripParen(n.b), ctx) }); break;
      case '/': P.push({ t: 'frac', num: toParts(stripParen(n.a), ctx), den: toParts(stripParen(n.b), ctx) }); break;
      case '*': walk(n.a); if (!n.implicit) P.push({ t: 'text', v: '×' }); walk(n.b); break;
      case '+': walk(n.a); P.push({ t: 'text', v: '+' }); walk(n.b); break;
      case '-': walk(n.a); P.push({ t: 'text', v: '−' }); walk(n.b); break;
      default: throw new MathUnsupported('解答欄に変換できない形式');
    }
  };
  walk(node);
  return P;
}

export function splitAnswers(modelAnswer) {
  return String(modelAnswer ?? '').split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
}

// 模範解答の文字列 → 解答欄テンプレート
export function buildTemplate(modelAnswer, { points = 10 } = {}) {
  const answers = splitAnswers(modelAnswer);
  if (!answers.length) throw new MathUnsupported('模範解答が空です');
  const ctx = { n: 0, cells: [], item: 0 };
  const items = answers.map((raw, item) => {
    ctx.item = item;
    let prefix = '';
    let body = raw.replace(/\s+/g, '');
    const m = /^([a-zA-Z])\s*[=＝]/.exec(body);
    if (m) { prefix = m[1] + ' = '; body = body.slice(m[0].length); }
    // ± は「a±b」をそのまま表示し、両側を空欄にする
    const pm = body.split('±');
    if (pm.length > 2) throw new MathUnsupported('± が複数あります');
    const parts = [];
    pm.forEach((seg, i) => { if (i) parts.push({ t: 'text', v: '±' }); parts.push(...toParts(parse(seg), ctx)); });
    return { prefix, source: raw, parts };
  });
  const groups = items.map((it, i) => ({
    id: 'g' + (i + 1),
    cells: ctx.cells.filter((c) => c.item === i).map((c) => c.id),
    points: 0,
  }));
  distributePoints(groups, points);
  // 「x = a, b」のような複数の解は順不同で採点する
  const head = items[0].prefix;
  const unordered = items.length > 1 && head && items.slice(1).every((it) => !it.prefix || it.prefix === head) ? [{ groups: groups.map((g) => g.id) }] : []; // Firestore は入れ子の配列を保存できないため object で包む
  const key = Object.fromEntries(ctx.cells.map((c) => [c.id, c.answer]));
  return { version: 1, items, cells: ctx.cells.map((c) => c.id), key, groups, unordered, alternatives: [] };
}

export function distributePoints(groups, total) {
  const n = groups.length;
  const base = Math.floor(total / n);
  groups.forEach((g, i) => { g.points = base + (i < total - base * n ? 1 : 0); });
  return groups;
}

// 空欄を指定グループへ分割（教員の配点編集）
export function regroup(template, assignment, pointsByGroup) {
  const ids = [...new Set(template.cells.map((c) => assignment[c]))];
  const groups = ids.map((gid) => ({ id: gid, cells: template.cells.filter((c) => assignment[c] === gid), points: Number(pointsByGroup?.[gid] ?? 0) }));
  return { ...template, groups };
}

export function totalPoints(template) { return template.groups.reduce((s, g) => s + Number(g.points || 0), 0); }

// テンプレートに値を入れて式の文字列を復元（整合性確認用）
export function fillSource(parts, values) {
  let s = '';
  for (const p of parts) {
    if (p.t === 'text') s += p.v === '−' ? '-' : p.v === '×' ? '*' : p.v;
    else if (p.t === 'cell') s += values[p.id] ?? '?';
    else if (p.t === 'sqrt') s += '√(' + fillSource(p.body, values) + ')';
    else if (p.t === 'sup') s += '^(' + fillSource(p.body, values) + ')';
    else if (p.t === 'frac') s += '((' + fillSource(p.num, values) + ')/(' + fillSource(p.den, values) + '))';
  }
  return s;
}

// 生徒画面に送る形（正答を除去）
export function publicTemplate(template) {
  return { version: template.version, items: template.items.map((it) => ({ prefix: it.prefix, parts: it.parts })), cells: template.cells, groups: template.groups.map((g) => ({ id: g.id, cells: g.cells, points: g.points })) };
}

// テンプレートの検査：正答と模範解答の値が一致するか、空欄に未設定がないか
export function checkTemplate(template, modelAnswer) {
  const issues = [];
  for (const c of template.cells) if (!CELL_CHARS.includes(template.key[c])) issues.push(`空欄${c}の正答が未設定または不正です`);
  const covered = new Set(template.groups.flatMap((g) => g.cells));
  for (const c of template.cells) if (!covered.has(c)) issues.push(`空欄${c}が配点グループに含まれていません`);
  for (const g of template.groups) if (!(Number(g.points) >= 0)) issues.push(`${g.id}の配点が不正です`);
  if (modelAnswer != null) {
    const answers = splitAnswers(modelAnswer);
    template.items.forEach((it, i) => {
      if (it.parts.some((p) => p.t === 'text' && p.v === '±')) return;
      try {
        const a = evaluate(fillSource(it.parts, template.key));
        const b = evaluate(answers[i].replace(/^[a-zA-Z]\s*[=＝]/, ''));
        if (!a.eq(b)) issues.push(`解答${i + 1}の空欄の値が模範解答と一致しません`);
      } catch { /* 値で比較できない形式は検査対象外 */ }
    });
  }
  return issues;
}

// 表示用の文字列（ア/イ のような簡易表記）
export function templateLabel(parts) {
  return parts.map((p) => p.t === 'text' ? p.v : p.t === 'cell' ? p.id
    : p.t === 'sqrt' ? '√' + wrap(templateLabel(p.body))
      : p.t === 'sup' ? '^' + wrap(templateLabel(p.body))
        : wrap(templateLabel(p.num)) + '/' + wrap(templateLabel(p.den))).join('');
}
const wrap = (s) => (s.length > 1 ? '(' + s + ')' : s);
