// IndexedDB の簡易キー・バリュー保存（オフライン受験の自動保存・デモ用データ）。
// IndexedDB が使えない環境ではメモリ保存に切り替え、画面に警告を出せるよう available を返す。
const dbs = new Map();

function open(name) {
  if (dbs.has(name)) return dbs.get(name);
  const p = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(() => null);
  dbs.set(name, p);
  return p;
}

export class KV {
  constructor(name) { this.name = name; this.mem = new Map(); }
  async db() { return open(this.name); }
  async available() { return !!(await this.db()); }
  async tx(mode, fn) {
    const db = await this.db();
    if (!db) return fn(null);
    return new Promise((resolve, reject) => {
      const t = db.transaction('kv', mode);
      const store = t.objectStore('kv');
      let out;
      Promise.resolve(fn(store)).then((v) => { out = v; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('保存に失敗しました'));
    });
  }
  async get(key) {
    const db = await this.db();
    if (!db) return structuredClone(this.mem.get(key));
    return new Promise((resolve, reject) => {
      const r = db.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async set(key, value) {
    const db = await this.db();
    if (!db) { this.mem.set(key, structuredClone(value)); return; }
    return new Promise((resolve, reject) => {
      const t = db.transaction('kv', 'readwrite');
      t.objectStore('kv').put(value, key);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }
  async del(key) {
    const db = await this.db();
    if (!db) { this.mem.delete(key); return; }
    return new Promise((resolve, reject) => {
      const t = db.transaction('kv', 'readwrite');
      t.objectStore('kv').delete(key);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }
  async keys(prefix = '') {
    const db = await this.db();
    if (!db) return [...this.mem.keys()].filter((k) => k.startsWith(prefix));
    return new Promise((resolve, reject) => {
      const r = db.transaction('kv').objectStore('kv').getAllKeys();
      r.onsuccess = () => resolve(r.result.filter((k) => String(k).startsWith(prefix)));
      r.onerror = () => reject(r.error);
    });
  }
}
