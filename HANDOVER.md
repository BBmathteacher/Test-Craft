# HANDOVER — Test Craft

最終更新：2026-12-13　担当：Claude（TEST CRAFT Ver.1.0.0-rc.3）

## 現在地
- 開発ブランチ `claude/eager-mendel-kw1efx` に Ver.1.0.0-rc.3 を実装した。main（公開中の 0.8）には未マージ。
- Firebase 未接続（`app/config.js` の `firebase: null`）。デモ（端末内・合成データ）で全機能が動く。
  ローカルでは `?emulator=1` で Auth・Firestore エミュレータに接続できる（合成アカウントのボタンが出る）。
- テスト（2026-12-13、すべて合格）
  - CI：単体43、Rules・業務・ワーカー・攻撃27、負荷6（10・40・100・150人を含む）、ブラウザ × エミュレータ6、ブラウザ通し29
  - ローカルのみ：解析エンジンとの結合試験10（解析・検算エンジンの作業コピーが必要。CI では実行しない）
- 状態の区分（詳細は `devcore.json` の features.state）
  - 実装済み：教員・生徒画面、解答欄、採点、返却、再テスト、Rules、エンジンの区別、修正時の無効化、読み違いの可能性の表示
  - ローカルで通し検証済み・未配置：SPECTRA・QUANTUM の実接続
  - 準備のみ：App Check（サイトキー未設定）、採点ワーカーの Cloud Run ジョブ（docs/GRADING-WORKER.md）
  - 実機検証待ち：本番環境モード、カメラ撮影、学校の端末での表示

## rc.3 で分かったこと（次の担当者へ）
1. 解析の検算が「合格」でも、読み取った式が原画像と同じとは限らない（`3^2-4` を `32-4` と読み、`32-4=28` が合格）。
   読み取りだけの結果は「要確認」にし、照合しないと承認できない。読み違いの可能性も表示するが、自動では直さない。
2. 先頭のマイナスが「ー」と読まれると、式の行が問題文として扱われていた（修正済み）。
3. 通信がない状態で Safari を閉じると、通信が戻るまでページを開けない（オフライン起動は未実装）。解答は端末に残る。
4. Firestore エミュレータでは、接続を保ったままの開始の鍵片の取得が1回目に拒否される（アプリは張り直して再試行）。本番で確認が必要。
5. 採点ワーカーの上限を超えた試験が後回しにされ続ける問題を修正した。過去の試験を毎回読まないよう、対象を3日以内に絞った。

## 次の作業（優先順）
1. 管理者承認：TEST CRAFT 専用 Firebase プロジェクトの作成（東京リージョン、Spark）。手順は docs/FIREBASE-SETUP.md。
   - `.firebaserc.example` を参考に本番の別名を追加し、`firebase deploy --only firestore:rules,firestore:indexes`。
   - `admins/{uid}` をコンソールで登録する。
2. 本番環境モードの実機検証（docs/IPAD-VERIFICATION.md）。停止中の時間の3案、Safari を閉じた後の再開、開始の鍵片の受け取りを確認する。
3. SPECTRA・QUANTUM の配置・トークン発行（管理者）→「連携設定」で実接続を確認する。
4. App Check：サイトキーを設定し、指標を確認してから強制する（段階は docs/FIREBASE-SETUP.md）。
5. 採点ワーカー：Cloud Run ジョブの作成・予算アラート・定期実行（管理者承認後、docs/GRADING-WORKER.md）。それまでは教員端末での採点（暫定運用）。
6. 管理者承認後：main へのマージ（GitHub Pages の表示が 1.0 に切り替わる。0.8 は `legacy/v0.8/` に残る）。
   ブランチの初期の履歴には内部の名前を含むコミットがあるため、**スカッシュマージ**を推奨する（強制プッシュはしない）。

## 緊急遮断
`firestore.lockdown.rules` を一時的に `firebase.json` の rules に指定してデプロイすると、すべての読み書きを拒否する。
戻すときは `firestore.rules` に戻して再デプロイする。

## 注意（壊してはいけないもの・承認待ち）
- 生徒の氏名・答案・得点をログ・テストデータ・コミットに含めない。名簿は番号のみ。
- 正答（keys）を配信データ（exams）に入れない。`publicTemplate` を使う。
- 未検証の模範解答・照合していない解析結果を自動で正式採用しない（`approvalBlockers`）。
- 読み違いの候補を自動で反映しない。
- 停止記録を理由に自動で0点にしない。採点できない答案は「要確認」。
- 保存期間は未確定のため、自動削除を入れない。
- 本番データの変更、課金の変更、正式公開、main へのマージは、管理者の承認まで保留。

## 開発環境メモ
- エミュレータには Java が必要。プロジェクトIDは `demo-` で始まるもの（本番に接続しない）。
- E2E は `?spectra=mock` を使う。pdf.js・Firebase SDK はテストでは node_modules から配信する。
- 結合試験：`SPECTRA_DIR=<作業コピー> QUANTUM_DIR=<作業コピー> npm run test:integration`（tesseract の jpn が必要）。
- 誤認識の回帰ケース `tests/fixtures/misread-cases.json` は解析エンジン側の研究と共通。更新するときは両方に反映する。

## 状態の根拠
`devcore.json` の各機能の `evidence`、`tests/`、`.github/workflows/ci.yml` を参照。
