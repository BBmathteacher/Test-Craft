# 専用 Firebase の設定手順（管理者用・承認後に実施）

版：**rc.4 で確定した手順**（実施は未。実施後に結果を記録する）。順番：検証用（staging）で 0〜8 をすべて行い、
合格してから本番（production）で 1〜8 を行う。

**この手順は管理者の承認後に実施します。** 開発・自動テストは Firebase エミュレータ（`demo-testcraft`）だけを使い、実在のプロジェクトには接続しません。
プロジェクト ID・API キーなどの値は、作成後に管理者が記入します（このリポジトリには入れません）。

## 0. 開発はエミュレータで行う

| 目的 | コマンド |
|---|---|
| Rules・業務処理・攻撃シナリオ | `npm run test:rules` |
| ブラウザ × エミュレータ（Google 認証・教員承認・権限） | `npm run test:emulator` |
| 負荷試験 | `npm run test:load` |
| 画面で試す | `firebase emulators:start --project demo-testcraft --only firestore,auth` を起動し、`npm run serve` → `http://localhost:8080/?emulator=1` |

- `?emulator=1` は `localhost` / `127.0.0.1` のときだけ有効です。公開ページでは無視されます。
- エミュレータでは合成アカウント（合成管理者・合成教員・合成生徒）でログインします。管理者は `admins/{uid}` をエミュレータの管理権限で作ります（`tests/e2e/emulator.test.mjs` を参照）。

## 1. プロジェクトの作成（本番・検証の2つ）

1. Firebase コンソールでプロジェクトを作成する（プランは Spark のまま。課金アカウントは紐づけない）。
2. Firestore データベースを作成する。**場所は `asia-northeast1`（東京）**。作成後は変更できません。
3. `.firebaserc.example` を `.firebaserc` に写し、`staging` と `production` にプロジェクト ID を記入する（コミットしない運用でもよい）。

## 2. 認証

1. Authentication → ログイン方法 → **Google だけ**を有効にする（メール・匿名などは有効にしない。Rules も Google 以外を拒否します）。
2. 承認済みドメインに公開ページのドメインを追加する。検証用プロジェクトだけ `localhost` を残す。
3. Google Cloud コンソールで API キーに制限をかける。
   - アプリケーションの制限：HTTP リファラー（公開ページの URL）
   - API の制限：Identity Toolkit API、Token Service API、Cloud Firestore API（App Check を使うときは Firebase App Check API も）

## 3. Rules とインデックスの反映

```
firebase deploy --project staging --only firestore:rules,firestore:indexes
```

- Cloud Storage（`storage.rules`）は Blaze が必要なため反映しません。
- 緊急時は `firestore.lockdown.rules` を `firebase.json` の rules に指定して反映すると、すべての読み書きを止められます。

## 4. 管理者・アプリの設定

1. 管理者が本番のページで一度 Google ログインし、Authentication の一覧で uid を確認する。
2. Firestore コンソールで `admins/{uid}` を作る（フィールドは `note` など任意。アプリからは作れません）。
3. `app/config.js` の `firebase` に、コンソールの「ウェブアプリの構成」の値を記入する。

## 5. App Check（段階的に導入）

| 段階 | 内容 | 戻し方 |
|---|---|---|
| 0. 準備（実装済み） | `app/config.js` の `appCheck.siteKey` が null の間は無効 | — |
| 1. 検証用で試す | 検証用プロジェクトでアプリを App Check に登録し、reCAPTCHA Enterprise のサイトキーを作成。`siteKey` を設定した版を検証用で動かす | `siteKey` を null に戻す |
| 2. 計測（強制しない） | 本番にも `siteKey` を設定して公開し、Firebase コンソールの App Check 指標で「確認済み」の割合を数日見る | `siteKey` を null に戻す |
| 3. 一部で強制 | 割合が十分になったら、まず Firestore だけ「適用」にする。教員・生徒の画面で読み書きができることを確認 | コンソールで「適用」を解除（即時） |
| 4. 運用 | 指標と、拒否された要求の件数を定期的に確認する | 同上 |

- 古い端末やブラウザの拡張機能で確認に失敗することがあります。段階2の数字で判断してください。
- デバッグトークンは検証用プロジェクトだけで一時的に使い、リポジトリ・CI に置きません。
- App Check は Rules の代わりではありません。正答・他人の答案・成績の保護は Rules で行います（`tests/rules/attacks.test.mjs`）。
- reCAPTCHA の無料枠・単価は導入時に公式の料金表で確認します（未確認の値は記載しません）。

## 6. 公開ページと Service Worker（オフライン受験）

1. 公開ページは HTTPS で配信する（Service Worker は HTTPS か localhost でしか動かない）。
2. `sw.js` はページと同じフォルダに置く（範囲はそのフォルダ以下）。公開前に `npm run check:sw` で保存一覧が最新か確認する
   （CI でも確認）。`app/` などを変えたら `npm run build:sw` を実行してからコミットする。
3. `sw.js` の HTTP キャッシュは短くする（GitHub Pages は既定で 10 分。ブラウザは `updateViaCache: 'none'` で sw.js を取り直す）。
4. 新しい版の公開は**試験の時間帯を避ける**。受験中の端末は新しい版に切り替わらない（受験が終わって「更新する」を押すか、
   すべての画面を閉じた後）。版の切り替えでは、古い版と新しい版のファイルが混ざらない（`tests/e2e/sw-update.test.mjs`）。
5. Firebase SDK（gstatic の版固定 URL）も端末に保存される。SDK の版を上げるときは `app/data/backend-firestore.js` と `sw.js` の
   `SDK_VERSION` を同時に変える。
6. 認証の情報（Firebase Auth の IndexedDB）はオフライン再起動に必要なため、端末に残る（ログアウトで消える）。

## 7. 採点ワーカー・権限・費用の上限（Blaze が必要。別途承認）

- 手順：`docs/GRADING-WORKER.md`、権限と上限：`docs/CLOUD-OPERATIONS.md`
- 予算アラートを課金の設定より先に作る。金額は管理者が決める（未定）。

## 8. 本番接続の前に確認すること

- [ ] `npm test`・`npm run check:sw`・`npm run test:rules`・`npm run test:e2e`・`npm run test:emulator`・`npm run test:load` が合格（CI）
- [ ] 検証用プロジェクトで、教員の承認・クラス参加・受験・採点・返却を合成アカウントで確認
- [ ] 検証用プロジェクトで、`getDocFromServer` による利用者情報の確認（承認待ちの教員・生徒が教員の画面に入れない）
- [ ] 本番環境モードの実機検証（`docs/IPAD-VERIFICATION.md`：オフライン再起動・Safari の終了・版の更新を含む）
- [ ] 公開リポジトリに鍵・トークン・実在の個人情報がない（`docs/SECURITY.md` の確認手順）
- [ ] 管理者が `admins/{uid}` を作成し、本番の教員を承認
