# Cloud Run ジョブの準備物

- `../Dockerfile`：採点ワーカーのイメージ（採点に必要なコードと firebase-admin のみ）。rc.4 でビルドと、
  イメージでの採点テスト（エミュレータ、7件）を確認済み
- `job.example.yaml`：通常のジョブ（終了から3日以内の試験。東京リージョン、同時実行1、最大600秒、再実行1回）
- `job-rescue.example.yaml`：救済処理のジョブ（終了から3日を超えて未採点の試験。1日1回）
- `iam/grader-role.yaml`：ワーカー専用のカスタムロール案（最小権限）

手順・権限・費用の上限は [docs/GRADING-WORKER.md](../../docs/GRADING-WORKER.md) と
[docs/CLOUD-OPERATIONS.md](../../docs/CLOUD-OPERATIONS.md) を参照。
本番プロジェクトの作成、デプロイ、スケジューラの作成、課金の設定は管理者の承認後に行う。
