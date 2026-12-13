# HANDOVER — Test Craft

最終更新：2026-12-13　担当：Claude（TEST CRAFT Ver.1.0.0-rc.2）

## 現在地
- 開発ブランチ `claude/eager-mendel-kw1efx` に Ver.1.0.0-rc.2 を実装した。main（公開中の 0.8）には未マージ。
- Firebase 未接続（`app/config.js` の `firebase: null`）。デモ（端末内・合成データ）で全機能が動く。
- テスト：単体29、Rules・業務・ワーカー15、負荷2（エミュレータ）、ブラウザ通し21。すべて合格（2026-12-13）。
- 状態の区分（詳細は `devcore.json` の features.state）
  - 実装済み：教員・生徒画面、解答欄、採点、返却、再テスト、Rules、エンジンの区別、修正時の無効化
  - モック／未検証：SPECTRA（実接続コードあり。SPECTRA 側の連携 API はレビュー中）
  - ローカル代替：QUANTUM（quantum-lite。QUANTUM 本体の連携 API はレビュー中）
  - 準備のみ：App Check（サイトキー未設定）
  - 実機検証待ち：本番環境モード（開始の鍵片を含む）、カメラ撮影、学校の端末での表示

## 次の作業（優先順）
1. 管理者承認：TEST CRAFT 専用 Firebase プロジェクトの作成（Spark）。構成・権限の案は管理者用の文書にある。
   - `app/config.js` に設定を記入し、`firebase deploy --only firestore:rules,firestore:indexes` を実行する。
   - `admins/{uid}` をコンソールで登録する。
2. 本番環境モードの実機検証（docs/IPAD-VERIFICATION.md）。開始の鍵片が、事前取得から接続を保ったままでも開始時刻後に受け取れるかを必ず確認する。
3. SPECTRA・QUANTUM の連携 API のレビュー後、配置・トークン発行（管理者）→「連携設定」で実接続を確認する。
4. App Check：専用 Firebase の作成後にサイトキーを設定し、指標を確認してから強制する（docs/SECURITY.md）。
5. 採点ワーカーの実行場所の決定（サービスアカウント鍵を作らない方式を推奨）。
6. 管理者承認後：main へのマージ（GitHub Pages の表示が 1.0 に切り替わる。0.8 は `legacy/v0.8/` に残る）。

## 緊急遮断
`firestore.lockdown.rules` を一時的に `firebase.json` の rules に指定してデプロイすると、すべての読み書きを拒否する。
戻すときは `firestore.rules` に戻して再デプロイする。

## 注意（壊してはいけないもの・承認待ち）
- 生徒の氏名・答案・得点をログ・テストデータ・コミットに含めない。名簿は番号のみ。
- 正答（keys）を配信データ（exams）に入れない。`publicTemplate` を使う。
- 未検証の模範解答を自動で正式採用しない（`approvalBlockers`）。
- 停止記録を理由に自動で0点にしない。採点できない答案は「要確認」。
- 保存期間は未確定のため、自動削除を入れない。
- 本番データの変更、課金の変更、正式公開、main へのマージは、管理者の承認まで保留。

## 開発環境メモ
- エミュレータには Java が必要。プロジェクトIDは `demo-` で始まるもの（本番に接続しない）。
- E2E は `?spectra=mock` を使う。pdf.js はテストでは node_modules から配信する。

## 状態の根拠
`devcore.json` の各機能の `evidence`、`tests/`、`.github/workflows/ci.yml` を参照。
