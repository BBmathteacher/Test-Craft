// TEST CRAFT の設定。firebase が null の間は「デモ（端末内・合成データ）」で動作する。
// 本番の Firebase 設定は管理者承認後に記入する（API キーは公開前提の値だが、Rules で保護する）。
export const CONFIG = {
  version: '1.0.0-rc.1',
  firebase: null,
  // SPECTRA 実接続（SPECTRA 側の対応後に設定）。ブラウザにアプリ用トークンは置かない
  spectra: { mode: 'auto', endpoint: null },
  // QUANTUM 実接続（QUANTUM 側の Test Craft API 実装後に設定）
  quantum: { mode: 'local', endpoint: null },
  pdfjsBase: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build',
  autosaveSeconds: 60,
};

export function runtimeConfig() {
  const params = new URLSearchParams(location.search);
  const cfg = structuredClone(CONFIG);
  // テスト用：?spectra=mock で合成の解析結果を返す
  if (params.get('spectra') === 'mock') cfg.spectra.mode = 'mock';
  return cfg;
}
