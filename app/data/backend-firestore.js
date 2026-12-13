// Firestore バックエンド。SDK の関数は外から渡す（ブラウザは gstatic の CDN、テストは npm の firebase）。
// 時刻の項目（TIME_FIELDS）はアプリ内ではミリ秒の数値、Firestore では Timestamp として保存する。
import { SERVER_TIME } from './backend-local.js';

export const TIME_FIELDS = new Set(['opensAt', 'closesAt', 'packageOpenAt', 'uploadUntil', 'createdAt', 'startedAt', 'savedAt', 'submittedAt',
  'joinedAt', 'at', 'expiresAt', 'updatedAt', 'approvedAt', 'releasedAt', 'gradedAt']);

export class FirestoreBackend {
  // sdk: { db, auth, fs: {doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp, Timestamp,
  //        runTransaction, writeBatch, increment}, au: {onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut} }
  constructor(sdk) {
    this.kind = 'firebase';
    this.sdk = sdk;
    this.fs = sdk.fs;
    this.db = sdk.db;
    this.user = null;
    this.reads = 0; this.writes = 0; // 端末内の概算（Dev Core 表示用）
  }
  now() { return Date.now(); }
  toStore(data) {
    const { serverTimestamp, Timestamp } = this.fs;
    const walk = (v, key) => {
      if (v === SERVER_TIME) return serverTimestamp();
      if (TIME_FIELDS.has(key) && typeof v === 'number') return Timestamp.fromMillis(v);
      if (Array.isArray(v)) return v.map((x) => walk(x));
      if (v && typeof v === 'object' && v.constructor === Object) return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, walk(x, k)]));
      return v;
    };
    return walk(data);
  }
  fromStore(data) {
    const walk = (v) => {
      if (v && typeof v.toMillis === 'function') return v.toMillis();
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    return walk(data);
  }
  ref(path) { return this.fs.doc(this.db, path); }
  async get(path) {
    this.reads++;
    try {
      const s = await this.fs.getDoc(this.ref(path));
      return s.exists() ? this.fromStore(s.data()) : null;
    } catch (e) {
      if (e.code === 'permission-denied') return null;
      throw e;
    }
  }
  async set(path, data) { this.writes++; await this.fs.setDoc(this.ref(path), this.toStore(data)); }
  async create(path, data) {
    this.writes++;
    // 存在確認と作成を1回のトランザクションで行う（Rules 側でも二重作成を拒否）
    await this.fs.runTransaction(this.db, async (tx) => {
      const cur = await tx.get(this.ref(path));
      if (cur.exists()) throw Object.assign(new Error('既に存在します'), { code: 'already-exists' });
      tx.set(this.ref(path), this.toStore(data));
    });
  }
  async update(path, patch) { this.writes++; await this.fs.updateDoc(this.ref(path), this.toStore(patch)); }
  async remove(path) { this.writes++; await this.fs.deleteDoc(this.ref(path)); }
  async list(collectionPath, filters = []) {
    const { collection, query, where, getDocs } = this.fs;
    const q = query(collection(this.db, collectionPath), ...filters.map(([f, op, v]) => where(f, op, v)));
    const snap = await getDocs(q);
    this.reads += Math.max(1, snap.size);
    return snap.docs.map((d) => ({ id: d.id, ...this.fromStore(d.data()) }));
  }
  async batch(ops) {
    // 500件ごとに分けて書き込む
    for (let i = 0; i < ops.length; i += 450) {
      const b = this.fs.writeBatch(this.db);
      for (const op of ops.slice(i, i + 450)) {
        if (op.op === 'set' || op.op === 'create') b.set(this.ref(op.path), this.toStore(op.data));
        else if (op.op === 'update') b.update(this.ref(op.path), this.toStore(op.data));
        else if (op.op === 'remove') b.delete(this.ref(op.path));
      }
      this.writes += Math.min(450, ops.length - i);
      await b.commit();
    }
  }
  async acquire(path, holder, ttlMs) {
    try {
      return await this.fs.runTransaction(this.db, async (tx) => {
        const cur = await tx.get(this.ref(path));
        const d = cur.exists() ? this.fromStore(cur.data()) : null;
        if (d && d.expiresAt > Date.now() && (d.holder !== holder.uid || d.run !== holder.run)) return false; // 同じ教員の別端末・別タブも締め出す
        tx.set(this.ref(path), this.toStore({ holder: holder.uid, run: holder.run, expiresAt: Date.now() + ttlMs }));
        return true;
      });
    } catch (e) {
      if (e.code === 'permission-denied') return false;
      throw e;
    }
  }
  async release(path, holder) {
    // 自分の実行（run）が持っているロックだけを解放する
    try {
      await this.fs.runTransaction(this.db, async (tx) => {
        const cur = await tx.get(this.ref(path));
        const d = cur.exists() ? this.fromStore(cur.data()) : null;
        if (d && d.holder === holder.uid && d.run === holder.run) tx.update(this.ref(path), this.toStore({ holder: holder.uid, expiresAt: Date.now() - 1 }));
      });
    } catch { /* 期限切れで自然に解放 */ }
  }
  async increment(path, fields) {
    const data = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, this.fs.increment(v)]));
    await this.fs.setDoc(this.ref(path), { ...data, updatedAt: this.fs.serverTimestamp() }, { merge: true });
  }
  currentUser() { return this.user; }
  onAuth(fn) {
    return this.sdk.au.onAuthStateChanged(this.sdk.auth, (u) => {
      this.user = u ? { uid: u.uid, displayName: u.displayName || '', email: u.email || '' } : null;
      fn(this.user);
    });
  }
  async signIn() {
    const p = new this.sdk.au.GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    await this.sdk.au.signInWithPopup(this.sdk.auth, p);
  }
  async signOut() { await this.sdk.au.signOut(this.sdk.auth); }
  async isAdmin() { return !!(this.user && (await this.get('admins/' + this.user.uid))); }
}

// ブラウザ用：CDN から Firebase SDK を読み込む
export async function loadFirebase(config, version = '11.10.0') {
  const base = `https://www.gstatic.com/firebasejs/${version}`;
  const [{ initializeApp }, fs, au] = await Promise.all([
    import(`${base}/firebase-app.js`), import(`${base}/firebase-firestore.js`), import(`${base}/firebase-auth.js`),
  ]);
  const app = initializeApp(config);
  return new FirestoreBackend({ db: fs.getFirestore(app), auth: au.getAuth(app), fs, au });
}
