# TEST CRAFT

学校の小テスト・確認テスト専用のアプリ（BB Education）。定期テストは対象外です。

教員が問題集を撮影 → 問題の解析（SPECTRA）→ 模範解答・検算・再テスト用類題（QUANTUM）→ 共通テスト型解答欄 → 受験 → 自動採点 → オンライン返却 → 再テスト

- 状態：**Ver.1.0.0-rc.4（開発中）**。公開中のページは旧試作 0.8。1.0 の公開は管理者の承認後に行います。
- 現在は Firebase 未接続の**デモ（端末内・合成データ）**として動きます。

## 使い方（開発）

```sh
npm install           # テスト用の依存（firebase-tools・Playwright など）
npm run serve         # http://127.0.0.1:8080/?spectra=mock でデモ
npm test              # 単体テスト
npm run test:rules    # Firestore Rules・業務フロー・採点ワーカー（エミュレータ、Java 必要）
npm run test:load     # 生徒100人の負荷試験（エミュレータ）
npm run test:e2e      # ブラウザ通しテスト（Playwright Chromium、Service Worker の版の切り替えを含む）
npm run test:emulator # ブラウザ × Auth・Firestore エミュレータ（権限・オフライン再起動）
npm run build:sw      # app/ などを変えたら Service Worker の保存一覧を更新（CI は check:sw で確認）
```

## 文書

| 文書 | 内容 |
|---|---|
| [docs/DESIGN-1.0.md](docs/DESIGN-1.0.md) | 全体設計・データ配置 |
| [docs/TEACHER-MANUAL.md](docs/TEACHER-MANUAL.md) | 操作の手引き |
| [docs/SECURITY.md](docs/SECURITY.md) | 権限・個人情報・監査メモ |
| [docs/SECURE-MODE.md](docs/SECURE-MODE.md) | 本番環境モード（実験機能）と限界 |
| [docs/OFFLINE.md](docs/OFFLINE.md) | オフライン受験（Service Worker・再起動後の復元・版の切り替え・鍵の後始末）と検証状況 |
| [docs/START-CODE-OPTIONS.md](docs/START-CODE-OPTIONS.md) | 開始コードの総当たり対策（方式の比較） |
| [docs/IPAD-VERIFICATION.md](docs/IPAD-VERIFICATION.md) | iPad 実機検証の手順書 |
| [docs/FIREBASE-SETUP.md](docs/FIREBASE-SETUP.md) / [GRADING-WORKER.md](docs/GRADING-WORKER.md) / [CLOUD-OPERATIONS.md](docs/CLOUD-OPERATIONS.md) | 専用 Firebase の手順、採点ワーカー、最小権限・上限・救済処理 |
| [docs/CAPACITY.md](docs/CAPACITY.md) | 容量・読み書き回数の推計、Firestore と Cloud Storage の比較 |
| [docs/INTEGRATION-SPECTRA.md](docs/INTEGRATION-SPECTRA.md) / [INTEGRATION-QUANTUM.md](docs/INTEGRATION-QUANTUM.md) | 連携仕様 |
| [HANDOVER.md](HANDOVER.md) / [CHANGELOG.md](CHANGELOG.md) / [ROADMAP.md](ROADMAP.md) / `devcore.json` | 引継ぎ・変更履歴・計画・Dev Core 連携 |
