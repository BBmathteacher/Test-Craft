# SPECTRA 連携

## 現状

| 方式 | 状態 | 内容 |
|---|---|---|
| 手入力 | 実装済み | SPECTRA 未接続時。教員が問題文と数式を入力する |
| MOCK（`?spectra=mock`） | モック | 合成の解析結果を返す。画像は解析しない。自動テストで使用 |
| 実接続（`HttpSpectra`） | 未検証 | 既存の SPECTRA API を呼ぶ。下記の SPECTRA 側の対応が必要 |

Test Craft は解析エンジンを新たに作らず、SPECTRA の既存の API と出力形式を使います。

## 呼び出し（`app/integrations/spectra.js`）

1. `POST /api/v4/quality/drafts`
   - 本文：切り出した画像（JPEG）の生バイト。`Content-Type: image/jpeg`
2. `POST /api/v7/education/jobs`
   - 本文：`{draft_id, revision, confirmed: true, client_reference: 'tc-<画像sha先頭>', contains_math_or_figures: true, quoted_max_microusd: 0}`
   - `Idempotency-Key`：画像の sha256。同じ画像を二重に解析しない。
   - `quoted_max_microusd: 0`：有料の処理を起動しないための上限。
3. `GET /api/v7/education/jobs/{id}`：2秒間隔で最大60回まで確認する。
4. `POST /api/v7/education/jobs/{id}/export` で得た `sections[].problems[]` を `fromSections()` で Test Craft の問題に変換する。
   - `problem_text`・`conditions`：問題文
   - `formulas[].latex`：数式
   - `figures_tables`：図表の説明
   - `unreadable`：判読不能な箇所（教員の確認が必要）

## 送るもの・送らないもの

- 送るのは、教員が切り出した教材の画像だけ。
- 生徒の氏名・答案・得点は送らない。採点は SPECTRA を使わない。

## SPECTRA 側に必要な対応（Test Craft からは変更しない）

1. **Test Craft の教員用の接続トークン**：教育ジョブの作成と出力の取得だけを許可するスコープ。教員が画面で入力し、`sessionStorage` にだけ保持する。
2. **CORS**：Test Craft の公開 URL（GitHub Pages）からの呼び出しを許可する。
3. **入力形式**：現在は JPEG に変換して送る。PDF はブラウザでページ画像にしてから送る。
4. **解析結果のキャッシュ**：同じ画像（sha256）の再解析を避けるため、`client_reference` による再利用を推奨する。
5. 上記が整うまでは、手入力と MOCK で運用・検証する。

## 解析件数の記録

`metrics/{日付}.analyses` に件数を加算する（教員の端末から）。Dev Core に反映する値は、管理者承認後に取得する。
