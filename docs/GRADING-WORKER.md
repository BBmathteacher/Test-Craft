# 採点ワーカー（Cloud Run ジョブ案）

状態：**準備のみ（rc.4）**。イメージのビルド・イメージでの採点テスト・設定例・救済処理まで。TEST CRAFT 専用プロジェクトの作成、デプロイ、
定期実行の作成、課金の設定は管理者の承認後に行う。権限（最小権限 IAM）・上限・救済処理の詳細は [CLOUD-OPERATIONS.md](CLOUD-OPERATIONS.md)。

## 採点方式の区別

| 方式 | 位置づけ | 内容 |
|---|---|---|
| 教員端末で採点（「採点する」ボタン） | **暫定運用** | 教員がブラウザで実行。教員がその場にいないと採点されない。Rules の範囲内で動く |
| 採点ワーカー（Cloud Run ジョブ） | 本運用の候補 | 終了した試験を定期的に採点し、「未返却」で保存。返却は教員が行う |

どちらも同じ採点処理（`app/core/grader.js`・`Repo.gradeExam`）を使うため、結果は同じになる。
両方が同時に動いても、同じ答案を二重に採点しない（下記のロック）。

## 構成

```
Cloud Scheduler（例：平日 8〜18 時に 10 分ごと）
   └─ Cloud Run ジョブ testcraft-grader（asia-northeast1、同時実行 1、最大 600 秒、再実行 1 回）
        └─ Firestore（TEST CRAFT 専用プロジェクト、asia-northeast1）
```

- イメージ：`worker/Dockerfile`（採点に必要な `app/core`・`app/data`・`worker/` と firebase-admin のみ）
- 設定例：`worker/cloudrun/job.example.yaml`
- コマンド：`node worker/grader.mjs --once`（通常）、`node worker/grader.mjs --rescue`（救済：終了から3日超、1日1回）

## イメージのビルド（rc.4 で確認）

```
docker build -f worker/Dockerfile -t grader .
```

- rc.4 でビルドし、同じイメージで `tests/rules/worker.test.mjs`（7件、エミュレータ）を実行して合格。
  `WORKER_IMAGE=grader npm run test:rules` の形で、Node 直接実行と同じテストをコンテナで実行できる。
- この開発環境では Docker Hub・public.ecr.aws の取得制限（429）に当たったため、基本イメージは
  同じ Node.js 22 の代替（`--build-arg NODE_IMAGE=...`）でビルドした。本番のビルドは既定の `node:22-slim` を使う。
- 社内プロキシの証明書が必要な環境だけ `--secret id=ca,src=<証明書>` で渡す（イメージに残らない）。
- イメージの中身を確認済み：`node` 利用者で実行、採点に必要なコードと firebase-admin のみ、鍵・証明書・プロキシ設定なし。

## 認証：サービスアカウント鍵を使わない

- ジョブに**専用のサービスアカウント**（例：`testcraft-grader@<PROJECT_ID>`）を接続し、
  アプリケーションのデフォルト認証情報（ADC）で Firestore に接続する。**鍵ファイルは作らない**。
- 付与する権限は Firestore の読み書きのみ。`roles/datastore.user` から不要な権限を除いたカスタムロール案
  `worker/cloudrun/iam/grader-role.yaml` を使う（[CLOUD-OPERATIONS.md](CLOUD-OPERATIONS.md)）。オーナー・編集者は付与しない。
- 組織のポリシーで「サービスアカウント鍵の作成を禁止」（`iam.disableServiceAccountKeyCreation`）を有効にすることを推奨。
- GitHub Actions からデプロイする場合は Workload Identity 連携（鍵なし）を使う。リポジトリに鍵・トークンを置かない。
- ワーカーは Admin SDK のため Rules を経由しない。採点・ロック以外の処理を追加しない。
- ログには試験IDと件数だけを出し、生徒の識別子・答案は出さない（テストで確認）。

## 重複実行の防止

| 状況 | 動き | 検証 |
|---|---|---|
| ワーカーが2つ同時に動く | `exams/{id}/locks/grading` を取得できた方だけが採点。他方は `skipped: locked` で終了 | `tests/rules/worker.test.mjs` |
| 教員端末とワーカーが同時 | 同上（同じロック） | 負荷試験（同時2回の採点） |
| 同じ答案の再採点 | 入力の要約値（`inputDigest`）が同じなら書き直さない | 同上 |
| 返却済みの結果 | 変更しない | 同上 |

Cloud Run ジョブ側でも `parallelism: 1`・`taskCount: 1` とし、定期実行の間隔（10 分）を最大実行時間（600 秒）以上にする。

## 失敗時の安全な再実行

- 途中で止まった場合、ロックは期限（120 秒）で切れ、次の実行が引き継ぐ。
- 一部の結果だけ書き込まれた状態からでも、欠けた答案だけを採点する（検証済み）。
- 試験単位で失敗を記録し、他の試験の採点は続ける。失敗があれば終了コード 1 でジョブを失敗として記録し、
  `maxRetries: 1` の範囲で再実行する。再実行しても結果は変わらない。
- 他の実行が採点中（ロックが有効）の場合は失敗にしない。

## 利用量・最大実行時間・費用の上限案

| 項目 | 案 | 理由 |
|---|---|---|
| 1回の最大実行時間 | 600 秒（ワーカーは 480 秒で新しい試験の処理を止める） | 暴走の防止 |
| 1回に処理する試験数 | 20（`WORKER_MAX_EXAMS`） | 超えた分は次回へ。前回の確認が古い試験から処理し、後回しが続かない（検証済み） |
| 対象期間 | 終了から 3 日以内（救済のジョブは 3 日超〜30 日、1 日 1 回） | 過去の試験を毎回読まない（status + closesAt の複合インデックス、検証済み） |
| 同時実行 | 1 | 重複の防止・費用の上限 |
| 再実行 | 1 回 | 無限の再実行を防ぐ |
| 定期実行 | 平日 8〜18 時、10 分ごと（1日 60 回） | 夜間・休日は動かさない |
| CPU・メモリ | 1 vCPU・512 MiB | 採点は軽い計算のみ |
| 予算アラート | 管理者が月額の上限を決めて設定 | 金額は未定（null） |

読み取りの目安（エミュレータの計数）：1回の実行で「対象の試験一覧＋試験ごとに 試験・正答・答案・結果」。
生徒 40 人の試験 1 件の採点で約 125 回（`tests/load/out/stages-report.md`）。
採点対象がない実行は、試験一覧の 1 回程度。1日 60 回の定期実行で、対象がなければ約 60 回。

費用：Cloud Run ジョブは実行時間（vCPU 秒・メモリ）で課金される。料金・無料枠の適用は**未確認**（null）。
管理者が最新の料金表で確認し、予算アラートを設定してから定期実行を作成する。

## 管理者の作業（承認後）

1. TEST CRAFT 専用プロジェクトで Cloud Run・Artifact Registry・Cloud Scheduler の API を有効化（課金アカウントの接続が必要）
2. サービスアカウント `testcraft-grader` を作成し、カスタムロール `testcraftGrader` のみ付与（鍵は作らない）
3. イメージをビルドして Artifact Registry（asia-northeast1）に登録
4. `job.example.yaml`・`job-rescue.example.yaml` の `<...>` を埋めて `gcloud run jobs replace`
5. 手動で1回実行し、ログに生徒の識別子が出ていないこと・採点件数を確認
6. 予算アラートを設定してから Cloud Scheduler を作成

## 未検証（実環境が必要）

- 既定の基本イメージ（`node:22-slim`）でのビルド（rc.4 は取得制限のため代替の Node.js 22 イメージで確認）
- カスタムロールだけで動くこと
- Cloud Run 上での ADC 接続、実行時間、費用
- Cloud Scheduler からの起動
