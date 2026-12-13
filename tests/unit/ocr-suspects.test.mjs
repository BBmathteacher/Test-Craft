// 誤認識候補の検出・分類・教員修正の記録（合成データ）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detect, detectLines, applyCandidate, classify, canonical } from '../../app/core/ocr-suspects.js';
import { makeCorrection, validateRecord } from '../../app/core/correction-record.js';

const cases = JSON.parse(readFileSync(new URL('../fixtures/misread-cases.json', import.meta.url))).cases;

test('過去の誤認識（共通の回帰ケース）で、同じ候補と分類になる', () => {
  for (const c of cases) {
    const found = [...detect(c.ocr), ...detectLines(c.lines || [])].map((s) => ({ kind: s.kind, candidate: s.candidate }));
    for (const e of c.suspects) assert.ok(found.some((f) => f.kind === e.kind && f.candidate === e.candidate), `${c.id}: ${JSON.stringify(e)} / ${JSON.stringify(found)}`);
    if (!c.suspects.length) assert.deepEqual(found, [], c.id);
    assert.deepEqual(classify(c.reference, c.ocr).categories, c.categories, c.id);
  }
});

test('候補は本文を書き換えず、すべて教員の確認が必要', () => {
  const text = '32-4';
  const s = detect(text);
  assert.equal(text, '32-4');
  assert.ok(s.length && s.every((x) => x.requiresTeacherConfirmation));
  assert.equal(s[0].confidence, 'low', '32-4 はそのままの数のことも多い');
  assert.equal(applyCandidate(text, s[0]), '3^2-4');
  assert.throws(() => applyCandidate('(x+1', detect('(x+1')[0]), /手で修正/);
});

test('正規化', () => {
  assert.equal(canonical('x²−5x+6＝0'), 'x^2-5x+6=0');
  assert.equal(canonical('\\frac{x+1}{2}'), '(x+1)/2');
  assert.equal(canonical('ー3 ＋ 2'), '-3+2');
});

test('教員修正の記録は数式だけ・個人情報らしい文字列は記録しない', () => {
  const r = makeCorrection('32-4', '3^2-4', { engine: 'spectra-http', today: new Date(2026, 11, 13, 10) });
  assert.deepEqual(r.categories, ['exponent']);
  assert.equal(r.day, '2026-12-13');
  assert.equal(r.field, 'math');
  assert.equal(makeCorrection('x', 'x'), null, '変化なしは記録しない');
  assert.equal(makeCorrection('a@example.com', 'x'), null);
  assert.equal(makeCorrection('氏名 x+1', 'x+1'), null);
  assert.throws(() => validateRecord({ ...r, image: 'data:' }), /記録できない項目/);
  assert.throws(() => validateRecord({ ...r, field: 'text' }), /著作権/);
});
