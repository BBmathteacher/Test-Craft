// TEST CRAFT の設定。firebase が null の間は「デモ（端末内・合成データ）」で動作する。
// 本番の Firebase 設定は管理者承認後に記入する（API キーは公開前提の値だが、Rules で保護する）。
export const CONFIG = {
  version: '1.0.0-rc.4',
  firebase: null,
  // App Check（導入準備のみ）。サイトキーは管理者が専用 Firebase を作成した後に記入する（docs/FIREBASE-PLAN.md）
  appCheck: { provider: 'recaptcha-enterprise', siteKey: null },
  // SPECTRA 実接続（教員の「連携設定」から接続先を入れる）。トークンはコードに置かない
  spectra: { mode: 'auto', endpoint: null },
  // QUANTUM 実接続（教員の「連携設定」から接続先を入れる。未設定時はブラウザ内の代替エンジン）
  quantum: { mode: 'local', endpoint: null },
  pdfjsBase: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build',
  autosaveSeconds: 60,
};

export function runtimeConfig() {
  const params = new URLSearchParams(location.search);
  const cfg = structuredClone(CONFIG);
  // テスト用：?spectra=mock で合成の解析結果を返す
  if (params.get('spectra') === 'mock') cfg.spectra.mode = 'mock';
  // 開発用：Firebase エミュレータ（localhost のときだけ。本番の Firebase には接続しない demo- プロジェクト）
  if (params.get('emulator') === '1' && ['localhost', '127.0.0.1'].includes(location.hostname)) {
    cfg.firebase = { projectId: 'demo-testcraft', apiKey: 'demo-api-key', authDomain: 'demo-testcraft.firebaseapp.com' };
    cfg.emulator = { host: '127.0.0.1', firestorePort: 8180, authPort: 9099 };
  }
  // 教員が「連携設定」で入れた接続先（https のみ）。トークンは sessionStorage
  try {
    const se = localStorage.getItem('tc-spectra-endpoint'), qe = localStorage.getItem('tc-quantum-endpoint');
    if (se && cfg.spectra.mode !== 'mock') { cfg.spectra.endpoint = se; cfg.spectra.mode = 'http'; }
    if (qe) { cfg.quantum.endpoint = qe; cfg.quantum.mode = 'http'; }
  } catch { /* 保存領域が使えない端末 */ }
  return cfg;
}
