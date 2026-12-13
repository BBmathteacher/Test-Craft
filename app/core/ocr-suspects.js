// 読み取り結果（OCR）の誤認識候補を、数式の形から見つける（依存なしの ES モジュール。Math Practice でも再利用できる）。
// 候補は教員への確認事項であり、本文を書き換えない。「候補を入れる」も教員の操作で行い、その後も原画像との照合を必須とする。
// 数学的に正しい式（例：32-4 と 3^2-4）でも、原画像と一致するとは限らないため。
// 規則は解析エンジン側の研究実装と同じ。tests/fixtures/misread-cases.json を両方のテストで実行して一致を保つ。

export const MINUS_LIKE = '−‒–—―ー－‐‑一'; // − ‒ – — ― ー － ‐ ‑ 一
const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const LABELS = {
  exponent: '指数の読み落とし', root: '根号の読み落とし', fraction: '分数の崩れ',
  sign: '符号の読み違い', confusion: '文字と数字の取り違え', structure: '式の形の不整合',
};
const esc = (s) => s.replace(/[\\\]^-]/g, '\\$&');
const MINUS_RE = new RegExp(`[${esc(MINUS_LIKE)}]`, 'g');

export const basis = (text) => String(text ?? '').normalize('NFKC');

/** 比較用の正規化：NFKC、マイナスを1種類に、空白なし、上付き数字は ^ に */
export function canonical(text) {
  let t = String(text ?? '');
  t = t.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a, b) => `${/^[\w.]+$/.test(a) ? a : `(${a})`}/${/^[\w.]+$/.test(b) ? b : `(${b})`}`)
    .replace(/\\sqrt\{([^{}]*)\}/g, (_, a) => '√' + (/^[\w.]+$/.test(a) ? a : `(${a})`))
    .replace(/\^\{([^{}]*)\}/g, (_, a) => '^' + (/^[\w.]+$/.test(a) ? a : `(${a})`))
    .replace(/\\times/g, '×').replace(/\\cdot/g, '·').replace(/\\pm/g, '±');
  t = t.replace(new RegExp(`[${SUP}]+`, 'g'), (m) => '^' + [...m].map((c) => SUP.indexOf(c)).join(''));
  t = t.normalize('NFKC').replace(MINUS_RE, '-').replace(/[✕✖]/g, '×');
  return t.replace(/\s+/g, '');
}

const S = (kind, start, end, found, candidate, confidence, reason) =>
  ({ kind, label: LABELS[kind], start, end, found, candidate, confidence, reason, requiresTeacherConfirmation: true });
const within = (out, i, kind) => out.some((s) => (!kind || s.kind === kind) && s.start <= i && i < s.end);

/** 1行の数式の読み取り結果から候補を返す（位置は basis(text) に対する位置） */
export function detect(text) {
  const raw = basis(text);
  const out = [];
  for (const m of raw.matchAll(MINUS_RE)) out.push(S('sign', m.index, m.index + 1, m[0], '-', 'medium', 'マイナス記号に似た文字（長音符・ダッシュ・漢字の一など）'));
  const t = raw.replace(MINUS_RE, '-');
  for (const m of t.matchAll(/[-+]{2,}/g)) out.push(S('sign', m.index, m.index + m[0].length, m[0], null, 'medium', '演算子が連続している'));

  for (const m of t.matchAll(/(?<![A-Za-z])([a-z]|\))(\s+)([2-9])(?![\d.])/g))
    out.push(S('exponent', m.index, m.index + m[0].length, m[0], `${m[1]}^${m[3]}`, 'high', '文字や括弧の後に空白と数字がある（小さい指数が離れて読まれた可能性）'));
  for (const m of t.matchAll(/(?<![A-Za-z\d^])([a-z])([2-9])(?![\d.])/g))
    if (!within(out, m.index, 'exponent')) out.push(S('exponent', m.index, m.index + 2, m[0], `${m[1]}^${m[2]}`, 'high', '文字の直後に数字がある（係数は通常、文字の前に書く。上付きの2は7と読まれることがある）'));
  for (const m of t.matchAll(/(?:(?<=^)|(?<=[-+×=(\s]))([2-9])([237])(?=\s*[-+×=)])/g)) {
    const e = m[2] === '7' ? '2' : m[2];
    out.push(S('exponent', m.index, m.index + 2, m[0], `${m[1]}^${e}`, 'low', '2桁の数の後に演算子がある（累乗が並んで読まれた可能性。上付きの2は7と読まれることがある。そのままの数のことも多い）'));
  }
  for (const m of t.matchAll(/([a-z)])\?/g)) out.push(S('exponent', m.index, m.index + 2, m[0], `${m[1]}^2`, 'medium', '文字の後に「?」がある（上付きの2が「?」と読まれた可能性）'));

  for (const m of t.matchAll(/(?:(?<=^)|(?<=[-+×=(\s\d]))([Vv✓J])\s*(?=[\d(])/g)) out.push(S('root', m.index, m.index + m[0].length, m[0], '√', 'medium', '根号が文字として読まれた可能性'));
  for (const m of t.matchAll(/(?:(?<=^)|(?<=[-+×=(\s]))y(?=\d{2,})/g)) out.push(S('root', m.index, m.index + 1, 'y', '√', 'low', 'y の直後に2桁以上の数がある（根号が y と読まれた可能性）'));
  for (const m of t.matchAll(/\((\/)(?=\d)/g)) out.push(S('root', m.index + 1, m.index + 2, '/', '√', 'medium', '括弧の直後の / （根号が / と読まれた可能性）'));

  for (const m of t.matchAll(/(\d+)\s+\/\s*(\d+)|(\d+)\s*\/\s+(\d+)/g)) {
    const [a, b] = m[1] ? [m[1], m[2]] : [m[3], m[4]];
    out.push(S('fraction', m.index, m.index + m[0].length, m[0], `${a}/${b}`, 'medium', '分数線の前後に空白がある（縦に並んだ分数を横に読んだ可能性）'));
  }
  for (const m of t.matchAll(/(?<![\d./^])(\d+)\s+(\d+)(?![\d./])/g))
    if (!within(out, m.index)) out.push(S('fraction', m.index, m.index + m[0].length, m[0], null, 'low', '数が空白だけで並んでいる（分数・指数・掛け算が崩れた可能性）'));

  for (const m of t.matchAll(/(?<=\d)[lIO](?=\d|\b)|\b[lIO](?=\d)/g)) out.push(S('confusion', m.index, m.index + 1, m[0], { l: '1', I: '1', O: '0' }[m[0]], 'medium', '数字の中に文字がある（1・0 との取り違えの可能性）'));
  for (const m of t.matchAll(/(?<=[\dA-Za-z)])\s+x\s+(?=[\d(])/g)) out.push(S('confusion', m.index, m.index + m[0].length, m[0], ' × ', 'medium', '項の間に離れた x がある（× の可能性）'));
  if (/[a-z]/.test(t) && t.includes('×')) for (const m of t.matchAll(/×/g)) out.push(S('confusion', m.index, m.index + 1, '×', 'x', 'low', '式に文字があり、× が x の可能性'));

  if ((t.match(/\(/g) || []).length !== (t.match(/\)/g) || []).length) out.push(S('structure', 0, t.length, t, null, 'medium', '括弧の数が合わない'));
  if (/[-+×/=]\s*$/.test(t) || /^\s*[+×/=]/.test(t)) out.push(S('structure', 0, t.length, t, null, 'medium', '式が演算子で始まる・終わる'));
  if ((t.match(/=/g) || []).length > 1 && !/[,、]/.test(t)) out.push(S('structure', 0, t.length, t, null, 'low', '等号が2つ以上ある'));
  return out.sort((a, b) => a.start - b.start || a.kind.localeCompare(b.kind));
}

/** 行の並びが必要な候補：縦の分数が「分子の行」「分母の行」に分かれて読まれた */
export function detectLines(lines) {
  const nums = (lines || []).map((l) => String(l).trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < nums.length - 1; i++) {
    const a = nums[i].split(/\s+/), b = nums[i + 1].split(/\s+/);
    if ([...a, ...b].every((x) => /^\d+$/.test(x)) && (a.length === b.length || a.length === 1 || b.length === 1))
      out.push({ ...S('fraction', 0, 0, `${nums[i]} / ${nums[i + 1]}`, null, 'medium', '数字だけの行が上下に並んでいる（分数の分子と分母が別の行に読まれた可能性）'), line: i });
  }
  return out;
}

/** 教員の操作でのみ使う。呼び出し側は、この後も原画像との照合を必須にすること */
export function applyCandidate(text, s) {
  if (s.candidate == null) throw new Error('置き換え候補がないため、手で修正してください');
  const t = basis(text);
  return t.slice(0, s.start) + s.candidate + t.slice(s.end);
}

// ---- 誤認識の分類（教員修正の記録に使う） ----
export function distance(a, b) {
  if (a.length > b.length) [a, b] = [b, a];
  let prev = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let i = 1; i <= b.length; i++) {
    const line = [i];
    for (let j = 1; j <= a.length; j++) line.push(Math.min(line[j - 1] + 1, prev[j] + 1, prev[j - 1] + (b[i - 1] !== a[j - 1])));
    prev = line;
  }
  return prev[a.length];
}
const dropExp = (s) => s.replace(/\^\(([^()]*)\)|\^/g, (_, g) => g || '');
const dropRoot = (s) => s.replace(/√\(([^()]*)\)|√/g, (_, g) => g || '');
const dropFrac = (s) => s.replace(/\(([^()]*)\)\/\(([^()]*)\)/g, '$1$2').replace(/\//g, '');
const dropSign = (s) => s.replace(/[±-]/g, '');
const CONFUSIONS = [['×', 'x'], ['1', 'l'], ['1', 'I'], ['0', 'O'], ['5', 'S'], ['2', 'z'], ['9', 'g'], ['8', 'B'], ['6', 'b']];
const count = (s, c) => s.split(c).length - 1;

/** reference（正しい式）と ocr（読み取り結果）から誤認識の種類を返す */
export function classify(reference, ocr) {
  const ref = canonical(reference);
  let got = canonical(ocr);
  if (ref === got) return { categories: reference === ocr ? [] : ['glyph'], distance: 0 };
  const cats = [];
  let cur = ref;
  const base = distance(cur, got);
  for (const letter of ['V', 'v', 'J', '✓', 'y', '/']) {
    if (cur.includes('√') && got.includes(letter) && !cur.includes(letter)) {
      const nxt = cur.split('√').join(letter);
      if (distance(nxt, got) < distance(cur, got)) { cats.push('root'); cur = nxt; break; }
    }
  }
  for (const [name, fn] of [['exponent', dropExp], ['root', dropRoot], ['fraction', dropFrac], ['sign', dropSign]]) {
    if (!distance(cur, got)) break;
    if (cats.includes(name)) continue;
    const nxt = fn(cur);
    const probe = name === 'sign' ? fn(got) : got;
    if (nxt !== cur && distance(nxt, probe) < distance(cur, got)) { cats.push(name); cur = nxt; if (name === 'sign') got = probe; }
  }
  if (distance(cur, got)) {
    let nxt = cur;
    for (const [a, b] of CONFUSIONS) for (const [x, y] of [[a, b], [b, a]]) {
      let k = count(nxt, x) - count(got, x);
      if (k > 0 && count(got, y) > count(nxt, y)) while (k-- > 0) nxt = nxt.replace(x, y);
    }
    if (nxt !== cur && distance(nxt, got) < distance(cur, got)) { cats.push('confusion'); cur = nxt; }
  }
  if (distance(cur, got) > 0) cats.push('other');
  return { categories: cats, distance: base };
}
