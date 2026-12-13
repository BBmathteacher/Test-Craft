// 教員修正の記録（解析結果 → 教員が確認した式）。依存なしの ES モジュール（Math Practice でも再利用できる）。
// 記録するのは数式の文字列だけ。画像・切り抜き・ファイル名・URL・利用者ID・氏名・クラス・得点は入れない。
// 記録は教員の作業データ（問題の analysis.corrections）に残り、外部へは送らない。
// 研究に使う場合は、教員の明示的な同意（source: 'teacher-consented'）があるものだけを、別の手順で書き出す（未実装）。
import { classify, canonical } from './ocr-suspects.js';

const FIELDS = new Set(['schema', 'source', 'engine', 'engineVersion', 'field', 'before', 'after', 'categories', 'distance', 'suspectsFlagged', 'day']);
const FORBIDDEN = [
  [/[\w.+-]+@[\w-]+\.[\w.]+/, 'メールアドレス'], [/https?:\/\/|www\./, 'URL'], [/\b0\d{1,4}-\d{1,4}-\d{3,4}\b/, '電話番号'],
  [/(氏名|名前|学籍|出席番号|生徒番号|組\s*\d+\s*番)/, '個人を特定する語'], [/\b(sk|AIza|ghp|gho)[-_A-Za-z0-9]{12,}/, '鍵・トークンらしい文字列'],
  [/\.(png|jpe?g|pdf|heic)\b/i, 'ファイル名'],
];
const MAX = 200;

export function validateRecord(r) {
  const extra = Object.keys(r).filter((k) => !FIELDS.has(k));
  if (extra.length) throw new Error(`記録できない項目：${extra.join(', ')}`);
  if (!['local', 'synthetic', 'teacher-consented'].includes(r.source)) throw new Error('記録の出所が不正です');
  if (r.field !== 'math') throw new Error('記録できるのは数式だけです（問題文は教材の著作権のため記録しません）');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.day)) throw new Error('日付は日単位です');
  for (const k of ['before', 'after', 'engine']) {
    const v = r[k];
    if (typeof v !== 'string' || v.length > MAX) throw new Error(`${k} は ${MAX} 文字以内`);
    for (const [re, label] of FORBIDDEN) if (re.test(v)) throw new Error(`${label}を含むため記録しません`);
  }
  return r;
}

/** before：解析結果の式、after：教員が確認した式。変化がなければ null */
export function makeCorrection(before, after, { engine = 'unknown', engineVersion = null, suspectsFlagged = null, today = new Date() } = {}) {
  if (canonical(before) === canonical(after) && before === after) return null;
  const c = classify(after, before);
  const day = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  try {
    return validateRecord({ schema: 'analysis-correction/1', source: 'local', engine, engineVersion, field: 'math', before, after, categories: c.categories, distance: c.distance, suspectsFlagged, day });
  } catch { return null; } // 記録できない内容（個人情報らしい文字列など）は記録しない。作業自体は止めない
}
