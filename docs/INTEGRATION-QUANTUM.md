# QUANTUM 連携（模範解答・独立検算・類題）

契約名：`testcraft-quantum-v1`。接続先・トークン・運用は管理者が管理します（この文書には載せません）。

## 方式の区別（画面に常に表示）

| 方式 | 種類 | 内容 |
|---|---|---|
| QUANTUM 本体（`bb-quantum`） | 実エンジン | 教員が「連携設定」で接続先とトークンを入れたときだけ使う。実環境での接続は未検証 |
| 代替エンジン（`quantum-lite`） | 代替 | ブラウザの Web Worker で動く。外部へ送信しない。**QUANTUM 本体ではない** |
| 教員入力（`teacher`） | 手入力 | 教員が模範解答を直接入力した場合 |

代替エンジンの対応範囲：計算（整数・分数・根号・指数）、式の値（`x=2; 式`）、一次・二次方程式（実数解）。それ以外は `unsupported` を返し、教員が入力します。

## 処理の順序と無効化

- 原題の模範解答・検算（`kind: model-answer`、優先度0）を先に、類題（`kind: variants`、優先度1）を後に処理します。
- 問題文・数式を修正すると `revisionId` が変わり、次のものが無効になります。
  - 模範解答・解答欄・検算・類題、教員の承認
  - 待機中の旧リビジョンのジョブ（取り消し）
  - 実行中だった旧リビジョンのジョブの結果（遅れて届いても捨てる。失敗の通知も出さない）
- 検証：`tests/unit/invalidation.test.mjs`

## 要求

```json
POST /api/testcraft/v1/jobs
Authorization: Bearer <教員が入力したトークン>
Idempotency-Key: <jobId>
{ "schema": "testcraft-quantum-v1", "jobId": "...", "problemId": "...", "revisionId": "...",
  "kind": "model-answer" | "variants", "text": "問題文", "math": "数式" }
```

送るのは問題文と数式だけです。生徒の情報は含めません。

## 応答

```json
{ "schema": "testcraft-quantum-v1", "jobId": "...", "problemId": "...", "revisionId": "...",
  "engine": "bb-quantum", "engineVersion": "...", "status": "done" | "unsupported" | "error",
  "modelAnswer": "x=2, 3", "steps": ["..."],
  "verification": { "status": "pass" | "fail" | "unsupported", "method": "...", "detail": "..." },
  "variants": [ { "role": "retest" | "spare", "math": "...", "modelAnswer": "...", "verification": { } } ] }
```

- `jobId`・`problemId`・`revisionId` が要求と一致しない応答は捨てます。
- `modelAnswer` は解答欄を自動生成できる表記です（`7`、`-3/4`、`2√2`、`x=2, 3`、`x=1±√3`）。
- `verification.status` が `pass` 以外の場合、教員が確認するまで承認できません。
- 類題は原題1問につき2問（再テスト用1、予備1）です。
