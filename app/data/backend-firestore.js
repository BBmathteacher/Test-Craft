// Firestore バックエンド。SDK の関数は外から渡す（ブラウザは gstatic の CDN、テストは npm の firebase）。
// 時刻の項目（TIME_FIELDS）はアプリ内ではミリ秒の数値、Firestore では Timestamp として保存する。
import { SERVER_TIME } from './backend-local.js';

export const TIME_FIELDS = new Set(['opensAt', 'closesAt', 'packageOpenAt', 'uploadUntil', 'keyReleaseAt', 'createdAt', 'startedAt', 'savedAt', 'submittedAt',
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
  // 時刻で解放される文書の読み取り。拒否された場合は通信を張り直して1回だけ再試行する。
  // （エミュレータでは、接続を開いた時刻が Rules の request.time に使われ、事前取得から接続を
  //   保ったままだと開始時刻後も拒否されることを確認した。本番の挙動は実機で要確認）
  async getFresh(path) {
    const first = await this.get(path);
    if (first || !this.fs.disableNetwork) return first;
    try { await this.fs.disableNetwork(this.db); } finally { await this.fs.enableNetwork(this.db); }
    return this.get(path);
  }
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
  // 権限の判定用：端末内のキャッシュ（送信待ちの書き込みを含む）を使わず、サーバーの確定値だけを読む。
  // 通信がない・応答がないときは code: 'unavailable' で失敗する（呼び出し側はオフライン扱いにする）
  async getServer(path, timeoutMs = 8000) {
    this.reads++;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw Object.assign(new Error('通信がありません'), { code: 'unavailable' });
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('応答がありません'), { code: 'unavailable' })), timeoutMs); });
    try {
      let s = await Promise.race([this.fs.getDocFromServer(this.ref(path)), timeout]);
      // getDocFromServer でも、送信待ちの書き込みは結果に重ねて返される（エミュレータで確認）。
      // 送信待ちがあれば、サーバーの受理・拒否が決まるまで待って読み直す。決まらなければ確定値なしとして失敗する
      if (s.metadata?.hasPendingWrites) {
        if (this.fs.waitForPendingWrites) await Promise.race([this.fs.waitForPendingWrites(this.db), timeout]);
        s = await Promise.race([this.fs.getDocFromServer(this.ref(path)), timeout]);
        if (s.metadata?.hasPendingWrites) throw Object.assign(new Error('サーバーで確定していない変更があります'), { code: 'unavailable' });
      }
      return s.exists() ? this.fromStore(s.data()) : null;
    } catch (e) {
      if (e.code === 'permission-denied') return null;
      throw e;
    } finally { clearTimeout(timer); }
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
  async signIn(synthetic = null) {
    // エミュレータ専用：合成アカウントでログイン（Auth エミュレータは署名なしの ID トークンを受け付ける）
    if (this.emulator && synthetic) {
      const cred = this.sdk.au.GoogleAuthProvider.credential(JSON.stringify({ sub: synthetic.uid, email: `${synthetic.uid}@example.com`, email_verified: true, name: synthetic.displayName }));
      await this.sdk.au.signInWithCredential(this.sdk.auth, cred);
      return;
    }
    const p = new this.sdk.au.GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    await this.sdk.au.signInWithPopup(this.sdk.auth, p);
  }
  async signOut() { await this.sdk.au.signOut(this.sdk.auth); }
  async isAdmin() { return !!(this.user && (await this.getServer('admins/' + this.user.uid))); }
}

// ブラウザ用：CDN から Firebase SDK を読み込む
// appCheck（任意）：{ provider: 'recaptcha-enterprise' | 'recaptcha-v3', siteKey }。
// siteKey が null の間は App Check を使わない（rc.2 は導入準備のみ。強制は Firebase コンソール側で管理者承認後に行う）
export const SDK_VERSION = '12.19.0';
// emulator（開発用）：{ host, firestorePort, authPort }。localhost で ?emulator=1 のときだけ config.js が設定する
export async function loadFirebase(config, version = SDK_VERSION, appCheck = null, emulator = null) {
  const base = `https://www.gstatic.com/firebasejs/${version}`;
  const [{ initializeApp }, fs, au] = await Promise.all([
    import(`${base}/firebase-app.js`), import(`${base}/firebase-firestore.js`), import(`${base}/firebase-auth.js`),
  ]);
  const app = initializeApp(config);
  const ac = emulator ? null : appCheckOptions(appCheck);
  if (ac) {
    // Firestore・Auth より先に初期化する
    const m = await import(`${base}/firebase-app-check.js`);
    const Provider = ac.provider === 'recaptcha-v3' ? m.ReCaptchaV3Provider : m.ReCaptchaEnterpriseProvider;
    m.initializeAppCheck(app, { provider: new Provider(ac.siteKey), isTokenAutoRefreshEnabled: true });
  }
  const db = fs.getFirestore(app), auth = au.getAuth(app);
  if (emulator) {
    fs.connectFirestoreEmulator(db, emulator.host, emulator.firestorePort);
    au.connectAuthEmulator(auth, `http://${emulator.host}:${emulator.authPort}`, { disableWarnings: true });
  }
  const backend = new FirestoreBackend({ db, auth, fs, au });
  backend.emulator = !!emulator;
  return backend;
}

// App Check 設定の検査（不正な設定では有効化しない）
export function appCheckOptions(appCheck) {
  if (!appCheck || !appCheck.siteKey) return null;
  if (!['recaptcha-enterprise', 'recaptcha-v3'].includes(appCheck.provider)) throw new Error('App Check の provider が不正です');
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(appCheck.siteKey)) throw new Error('App Check の siteKey が不正です');
  return { provider: appCheck.provider, siteKey: appCheck.siteKey };
}
