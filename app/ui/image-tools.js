// 写真・PDF の読み込み、問題単位のトリミング、圧縮（WebP）、重複防止用のハッシュ。
// 画像は canvas で再エンコードするため、撮影位置などの EXIF 情報は保存されない。
import { CONFIG } from '../config.js';

export const MAX_SIDE = 1600;     // 保存する画像の最長辺
export const QUALITY = 0.8;
export const MAX_BYTES = 850000;  // Firestore 1文書に収める上限（base64 化前）

export async function sha256Hex(bytes) {
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('画像を読み込めません'));
    img.src = src;
  });
}

let pdfjs = null;
async function loadPdfJs() {
  if (pdfjs) return pdfjs;
  const base = CONFIG.pdfjsBase;
  pdfjs = await import(`${base}/pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${base}/pdf.worker.min.mjs`;
  return pdfjs;
}

// ファイル → ページ画像（dataURL）の配列
export async function filesToPages(files, onProgress = () => {}) {
  const pages = [];
  for (const f of files) {
    if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
      const lib = await loadPdfJs().catch(() => { throw new Error('PDF の表示部品を読み込めません（通信を確認してください）'); });
      const doc = await lib.getDocument({ data: new Uint8Array(await f.arrayBuffer()), isEvalSupported: false }).promise;
      const n = Math.min(doc.numPages, 30);
      for (let i = 1; i <= n; i++) {
        const page = await doc.getPage(i);
        const vp1 = page.getViewport({ scale: 1 });
        const scale = Math.min(2.5, 2000 / Math.max(vp1.width, vp1.height));
        const vp = page.getViewport({ scale });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        pages.push({ name: `${f.name} p.${i}`, src: c.toDataURL('image/jpeg', 0.9), w: c.width, h: c.height });
        onProgress(pages.length);
      }
    } else if (f.type.startsWith('image/')) {
      const url = URL.createObjectURL(f);
      try {
        const img = await loadImage(url);
        // 大きすぎる写真はここで縮小（トリミングの操作を軽くする）
        const s = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        pages.push({ name: f.name, src: c.toDataURL('image/jpeg', 0.92), w: c.width, h: c.height });
      } finally { URL.revokeObjectURL(url); }
      onProgress(pages.length);
    } else {
      throw new Error(`${f.name}：写真（JPEG・PNG など）または PDF を選んでください`);
    }
  }
  return pages;
}

// 範囲（0〜1 の割合）で切り出して圧縮。rotation は 0/90/180/270
export async function cropAndCompress(pageSrc, box, { rotation = 0, maxSide = MAX_SIDE } = {}) {
  const img = await loadImage(pageSrc);
  const sx = Math.round(box.x * img.naturalWidth), sy = Math.round(box.y * img.naturalHeight);
  const sw = Math.max(1, Math.round(box.w * img.naturalWidth)), sh = Math.max(1, Math.round(box.h * img.naturalHeight));
  const s = Math.min(1, maxSide / Math.max(sw, sh));
  const rot = ((rotation % 360) + 360) % 360;
  const c = document.createElement('canvas');
  const w = Math.round(sw * s), h = Math.round(sh * s);
  c.width = rot % 180 ? h : w; c.height = rot % 180 ? w : h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.translate(c.width / 2, c.height / 2); g.rotate((rot * Math.PI) / 180);
  g.drawImage(img, sx, sy, sw, sh, -w / 2, -h / 2, w, h);
  return encode(c);
}

async function encode(canvas) {
  let q = QUALITY, blob, type = 'image/webp';
  for (let i = 0; i < 5; i++) {
    blob = await new Promise((r) => canvas.toBlob(r, type, q));
    if (!blob || (blob.type !== 'image/webp' && type === 'image/webp')) { type = 'image/jpeg'; blob = await new Promise((r) => canvas.toBlob(r, type, q)); }
    if (blob.size <= MAX_BYTES) break;
    q -= 0.15;
  }
  if (blob.size > MAX_BYTES) throw new Error('画像が大きすぎます。範囲を小さくしてください');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const sha = await sha256Hex(bytes);
  const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  return { sha, data, type: blob.type, w: canvas.width, h: canvas.height, bytes: blob.size };
}

// SPECTRA は JPEG・PNG・PDF のみ受け付けるため、送信用に JPEG を作る
export async function toJpegBlob(dataUrl) {
  const img = await loadImage(dataUrl);
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
}
