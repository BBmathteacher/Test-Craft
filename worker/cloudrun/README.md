# Cloud Run ジョブの準備物

- `../Dockerfile`：採点ワーカーのイメージ（採点に必要なコードと firebase-admin のみ）
- `job.example.yaml`：ジョブ設定の例（東京リージョン、同時実行1、最大600秒、再実行1回）

手順・権限・費用の上限は [docs/GRADING-WORKER.md](../../docs/GRADING-WORKER.md) を参照。
本番プロジェクトの作成、デプロイ、スケジューラの作成は管理者の承認後に行う。
