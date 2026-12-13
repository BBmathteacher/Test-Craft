# QUANTUM 連携（契約 `testcraft-quantum-v1`）

## 現状

| 方式 | 状態 | 内容 |
|---|---|---|
| ローカル代替エンジン `quantum-lite` | 実装済み | ブラウザの Web Worker で動く。外部へ送信しない |
| 実接続（`/api/testcraft/v1/jobs`） | 未実装（QUANTUM 側） | 下記の契約に従って QUANTUM 側に API を追加する必要がある |

quantum-lite の対応範囲：
- 計算（整数・分数・根号・指数）
- 式の値（`x=2; 式`）
- 一次方程式・二次方程式（実数解）

それ以外は `unsupported` を返し、教員が手入力する。

## 処理の順序

- 原題の模範解答・検算（`kind: model-answer`、優先度0）を先に処理する。
- 類題（`kind: variants`、優先度1）はその後に処理する。
- 問題文を修正すると、新しい `revisionId` でジョブを登録し直す。旧版の結果は採用しない。

## 要求

```json
POST /api/testcraft/v1/jobs
Idempotency-Key: <jobId>
{ "schema": "testcraft-quantum-v1", "jobId": "...", "problemId": "...", "revisionId": "...",
  "kind": "model-answer" | "variants", "text": "問題文", "math": "数式" }
```

送るのは問題文と数式だけ。生徒の情報は含めない。

## 応答

```json
{ "schema": "testcraft-quantum-v1", "jobId": "...", "problemId": "...", "revisionId": "...",
  "engine": "quantum", "engineVersion": "x.y.z", "status": "done" | "unsupported" | "error",
  "problemKind": "compute" | "value" | "linear" | "quadratic",
  "modelAnswer": "x=2, 3", "steps": ["..."],
  "verification": { "status": "pass" | "fail" | "unsupported", "method": "...", "detail": "..." },
  "variants": [ { "role": "retest" | "spare", "math": "...", "modelAnswer": "...", "steps": [], "verification": { ... } } ],
  "reason": "unsupported/error の理由" }
```

- `jobId`・`problemId`・`revisionId` は要求と同じ値を返すこと。一致しない応答は Test Craft が捨てる。
- `modelAnswer` は解答欄を自動生成できる表記にする（`7`、`-3/4`、`2√2`、`x=2, 3`、`x=1±√3`）。
- `verification.status` が `pass` 以外の場合、教員が確認するまで承認できない。
- 類題は原題1問につき2問（再テスト用1、予備1）。それぞれに模範解答と独立検算を付ける。大量生成はしない。

## QUANTUM 側の実装候補

- 既存の `quantum/spectra/verify.py` の `solve_intent`（SymPy）を模範解答と独立検算に使う。
- `mathii.py` の `similar_rows` を類題生成に使う。
- API の上限（1日あたりのジョブ数）とキャッシュ（`revisionId` 単位）を設ける。
