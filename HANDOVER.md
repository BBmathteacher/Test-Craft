# HANDOVER — Test Craft

最終更新：2026-12-13　担当：Claude（TEST CRAFT Ver.1.0.0-rc.4）

## 現在地
- 開発ブランチ `claude/eager-mendel-kw1efx` に Ver.1.0.0-rc.4 を実装した。main（公開中の 0.8）には未マージ。
- Firebase 未接続（`app/config.js` の `firebase: null`）。デモ（端末内・合成データ）で全機能が動く。
  ローカルでは `?emulator=1` で Auth・Firestore エミュレータに接続できる。
- テスト（2026-12-13、ローカルですべて合格。CI の結果は devcore.json の evidence を参照）
  - 単体45、Rules・業務・ワーカー・攻撃29、負荷6、ブラウザ通し33（版の切り替え4を含む）、ブラウザ × エミュレータ13（オフライン再起動7を含む）
  - 採点ワーカーのコンテナイメージで、ワーカーのテスト7件を実行して合格
  - ローカルのみ：解析エンジンとの結合試験
- 状態の区分（詳細は `docs/OFFLINE.md` の「区分」と `devcore.json`）
  - 実装済み・自動テストで検証済み：オフライン起動・強制終了後の復元・オフライン再起動の停止・版の切り替え防止・鍵と問題の削除・
    権限判定の確定値化・鍵片の失効・救済処理・ワーカーのイメージ
  - 準備のみ（承認待ち）：専用 Firebase、App Check、Cloud Run ジョブ・最小権限ロール・予算アラート
  - 実機検証待ち：iPad Safari でのオフライン起動・強制終了後の復元・版の更新（docs/IPAD-VERIFICATION.md の 8）、本番環境モード全般、カメラ撮影
  - 未実装：端末の時刻に頼らないオフラインの時間管理、通常モードのオフライン受験

## rc.4 で分かったこと（次の担当者へ）
1. Firestore SDK は `getDocFromServer` でも送信待ちの書き込みを結果に重ねて返す。権限の判定は `hasPendingWrites` を見て確定まで待つ（`getServer`）。
2. Playwright でコンテキストを閉じると、オフラインの設定が戻って「通信が復帰した」が記録されることがある。強制終了の再現は画面のプロセスを落とす（`chrome://crash`）。
3. Docker Hub・public.ecr.aws は開発環境から取得制限（429）に当たった。ワーカーのイメージは代替の Node.js 22 イメージでビルド・検証した。本番は既定の `node:22-slim`。
4. Service Worker の保存は iOS で消されることがある。消えてもオフライン起動ができないだけで、答案は IndexedDB・localStorage に残る。

## rc.3 で分かったこと
1. 解析の検算が「合格」でも、読み取った式が原画像と同じとは限らない（`3^2-4` を `32-4` と読み、`32-4=28` が合格）。読み違いの候補は自動で直さない。
2. Firestore エミュレータでは、接続を保ったままの開始の鍵片の取得が1回目に拒否される（アプリは張り直して再試行）。本番で確認が必要。

## 次の作業（優先順）
1. 管理者承認：TEST CRAFT 専用 Firebase プロジェクトの作成（東京リージョン、Spark）。手順は docs/FIREBASE-SETUP.md（rc.4 で確定）。
2. iPad 実機検証（docs/IPAD-VERIFICATION.md、特に 8：オフライン起動・強制終了後の復元・版の更新）。
3. SPECTRA・QUANTUM の配置・トークン発行（管理者）→「連携設定」で実接続を確認する。
4. App Check：サイトキーを設定し、指標を確認してから強制する。
5. 採点ワーカー：予算アラート → Cloud Run ジョブ2本（通常・救済）→ カスタムロールで動くか検証用で確認 → 定期実行（docs/CLOUD-OPERATIONS.md）。
6. 管理者承認後：main へのマージ。初期の履歴に内部の名前を含むコミットがあるため**スカッシュマージ**を推奨（強制プッシュはしない）。
   公開は試験の時間帯を避ける（受験中の端末は版を切り替えないが、念のため）。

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
- `app/`・`index.html`・`assets/` を変えたら `npm run build:sw`（Service Worker の保存一覧とハッシュ）。CI の `check:sw` が古い一覧を検出する。
- エミュレータには Java が必要。プロジェクトIDは `demo-` で始まるもの（本番に接続しない）。
- E2E は `?spectra=mock` を使う。pdf.js・Firebase SDK はテストでは node_modules から配信する。
- 結合試験：`SPECTRA_DIR=<作業コピー> QUANTUM_DIR=<作業コピー> npm run test:integration`（tesseract の jpn が必要）。
- 誤認識の回帰ケース `tests/fixtures/misread-cases.json` は解析エンジン側の研究と共通。更新するときは両方に反映する。

## 状態の根拠
`devcore.json` の各機能の `evidence`、`tests/`、`.github/workflows/ci.yml` を参照。
