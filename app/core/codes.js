// 開始コード・解除コード・配信パッケージの暗号化（WebCrypto、ブラウザと Node 22 で動作）。
// 限界：端末内で検証する以上、端末を解析できる利用者に対する完全な秘匿はできない。
// 6桁コードは総当たりに弱いため、PBKDF2 の反復回数で時間がかかるようにし、配布時刻の制限と併用する。
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const PACKAGE_ITERATIONS = 400000;
export const UNLOCK_ITERATIONS = 150000;
export const UNLOCK_SLOTS = 48;

export function randomDigits(n = 6) {
  const a = new Uint32Array(n);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (v) => String(v % 10)).join('');
}

export function randomBytes(n) { const a = new Uint8Array(n); globalThis.crypto.getRandomValues(a); return a; }
export const b64 = (bytes) => (typeof Buffer !== 'undefined' ? Buffer.from(bytes).toString('base64') : btoa(String.fromCharCode(...bytes)));
export const unb64 = (s) => (typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(s, 'base64')) : Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

async function pbkdf2(secret, salt, iterations, bits = 256) {
  const key = await subtle().importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, bits));
}

async function aesKey(code, salt, iterations) {
  const raw = await pbkdf2(code, salt, iterations);
  return subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// 配信パッケージ：問題（正答なし）を開始コードで暗号化
// share（開始時刻まで配らない128ビットの鍵片）を渡すと、鍵は「開始コード + 鍵片」から作る。
// 事前取得したパッケージだけでは、6桁の総当たりをしても復号できない（docs/START-CODE-OPTIONS.md）。
export const SHARE_PATTERN = /^[0-9a-f]{32}$/;
export function newShare() { return Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join(''); }

export async function sealPackage(payload, startCode, { iterations = PACKAGE_ITERATIONS, share = null } = {}) {
  if (!/^\d{6}$/.test(startCode)) throw new Error('開始コードは6桁の数字です');
  if (share != null && !SHARE_PATTERN.test(share)) throw new Error('鍵片の形式が不正です');
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await aesKey(share ? `${startCode}:${share}` : startCode, salt, iterations);
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(payload))));
  return { alg: 'PBKDF2-SHA256/AES-256-GCM', iterations, salt: b64(salt), iv: b64(iv), cipher: b64(cipher), keyRelease: share ? 'time' : 'none' };
}

export async function openPackage(sealed, startCode, share = null) {
  if (!/^\d{6}$/.test(String(startCode))) throw new Error('開始コードは6桁の数字です');
  if (sealed.keyRelease === 'time' && !SHARE_PATTERN.test(String(share || ''))) throw new Error('開始の鍵をまだ受け取っていません');
  const key = await aesKey(sealed.keyRelease === 'time' ? `${startCode}:${share}` : String(startCode), unb64(sealed.salt), sealed.iterations);
  try {
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv) }, key, unb64(sealed.cipher));
    return JSON.parse(dec.decode(plain));
  } catch {
    throw new Error('開始コードが違います');
  }
}

// 解除コード：教員側は HMAC(解除用秘密, 試験ID:番号) から6桁を計算する。
// 生徒端末には各番号の検証用ハッシュ（PBKDF2）だけを入れ、秘密そのものは入れない。
export async function unlockCodeFor(unlockSecret, examId, slot) {
  const key = await subtle().importKey('raw', enc.encode(unlockSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await subtle().sign('HMAC', key, enc.encode(`${examId}:unlock:${slot}`)));
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1000000).padStart(6, '0');
}

export async function buildUnlockVerifiers(unlockSecret, examId, { slots = UNLOCK_SLOTS, iterations = UNLOCK_ITERATIONS } = {}) {
  const verifiers = [];
  for (let slot = 0; slot < slots; slot++) {
    const code = await unlockCodeFor(unlockSecret, examId, slot);
    const salt = randomBytes(16);
    verifiers.push({ slot, salt: b64(salt), hash: b64(await pbkdf2(code, salt, iterations, 128)) });
  }
  return { iterations, slots, verifiers };
}

export async function checkUnlockCode(set, slot, code) {
  const v = set?.verifiers?.find((x) => x.slot === slot);
  if (!v || !/^\d{6}$/.test(String(code))) return false;
  const h = b64(await pbkdf2(String(code), unb64(v.salt), set.iterations, 128));
  // 定数時間比較
  if (h.length !== v.hash.length) return false;
  let diff = 0;
  for (let i = 0; i < h.length; i++) diff |= h.charCodeAt(i) ^ v.hash.charCodeAt(i);
  return diff === 0;
}
