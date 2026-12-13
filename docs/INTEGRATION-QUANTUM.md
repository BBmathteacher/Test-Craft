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

## 再試行と重複防止（rc.3）

- 通信の失敗・429・5xx は、同じ `jobId` を `Idempotency-Key` にして、間隔を延ばして最大3回まで再試行します。
- 同じ `jobId` で内容の異なる依頼は 422 で拒否され、再試行しません（古い結果を取り違えないため）。
- 4xx（422 を含む）は再試行しません。

## 検算が合格でも、問題の読み取りが正しいとは限らない

結合試験（rc.3）で、`3^2-4` が `32-4` と読み取られたまま、検算が「合格」になりました（`32-4=28` は式として正しいため）。
検算は「式に対する答え」の確認であり、「原画像と同じ式か」の確認ではありません。
そのため、読み取りだけの解析結果は教員が原画像と照合するまで承認できないようにしています。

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
