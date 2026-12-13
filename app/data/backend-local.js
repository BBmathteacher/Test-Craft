// デモ用の端末内バックエンド（合成データ・1台の端末で教員と生徒を切り替えて試す）。
// Firestore と同じ文書パスで保存する。Rules による保護はないため、実運用には使わない。
import { KV } from './idb.js';

export const SERVER_TIME = { __serverTime: true };

export class LocalBackend {
  constructor(name = 'testcraft-demo') {
    this.kind = 'demo';
    this.kv = new KV(name);
    this.listeners = new Set();
    this.user = null;
    try { this.user = JSON.parse(sessionStorage.getItem('tc-demo-user') || 'null'); } catch { this.user = null; }
  }
  now() { return Date.now(); }
  resolve(data) {
    const t = this.now();
    const walk = (v) => {
      if (v === SERVER_TIME) return t;
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    return walk(data);
  }
  // 端末が通信なし（機内モード）のときは、サーバーへの書き込みと同じく失敗させる（本番環境モードの確認用）
  offlineGuard() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw Object.assign(new Error('通信がありません'), { code: 'unavailable' });
  }
  async get(path) { return (await this.kv.get('doc:' + path)) ?? null; }
  async getServer(path) { this.offlineGuard(); return this.get(path); }
  async set(path, data) { this.offlineGuard(); await this.kv.set('doc:' + path, this.resolve(data)); }
  async create(path, data) {
    this.offlineGuard();
    if (await this.get(path)) throw Object.assign(new Error('既に存在します'), { code: 'already-exists' });
    await this.set(path, data);
  }
  async update(path, patch) {
    this.offlineGuard();
    const cur = await this.get(path);
    if (!cur) throw Object.assign(new Error('見つかりません'), { code: 'not-found' });
    await this.kv.set('doc:' + path, { ...cur, ...this.resolve(patch) });
  }
  async remove(path) { await this.kv.del('doc:' + path); }
  async list(collectionPath, filters = []) {
    const prefix = 'doc:' + collectionPath + '/';
    const keys = (await this.kv.keys(prefix)).filter((k) => !k.slice(prefix.length).includes('/'));
    const out = [];
    for (const k of keys) {
      const d = await this.kv.get(k);
      if (filters.every(([f, op, v]) => (op === '==' ? d?.[f] === v : op === 'in' ? v.includes(d?.[f]) : true))) out.push({ id: k.slice(prefix.length), ...d });
    }
    return out;
  }
  async batch(ops) { for (const op of ops) await this[op.op](op.path, op.data); }
  // 期限付きロック（Firestore ではトランザクション）
  async acquire(path, holder, ttlMs) {
    const cur = await this.get(path);
    if (cur && cur.expiresAt > this.now() && (cur.holder !== holder.uid || cur.run !== holder.run)) return false;
    await this.set(path, { holder: holder.uid, run: holder.run, expiresAt: this.now() + ttlMs });
    return true;
  }
  async release(path, holder) {
    const cur = await this.get(path);
    if (cur && cur.holder === holder.uid && cur.run === holder.run) await this.set(path, { ...cur, expiresAt: 0 });
  }
  async increment(path, fields) {
    const cur = (await this.get(path)) || {};
    for (const [k, v] of Object.entries(fields)) cur[k] = (cur[k] || 0) + v;
    cur.updatedAt = this.now();
    await this.kv.set('doc:' + path, cur);
  }
  // 認証（デモ：利用者を選ぶだけ）
  currentUser() { return this.user; }
  onAuth(fn) { this.listeners.add(fn); fn(this.user); return () => this.listeners.delete(fn); }
  async signIn(demoUser) {
    this.user = demoUser;
    sessionStorage.setItem('tc-demo-user', JSON.stringify(demoUser));
    this.listeners.forEach((f) => f(this.user));
  }
  async signOut() { this.user = null; sessionStorage.removeItem('tc-demo-user'); this.listeners.forEach((f) => f(null)); }
  async isAdmin() { return this.user?.uid === 'demo-admin'; }

  // デモ用の合成データ
  async seedDemo() {
    if (await this.get('meta/seeded')) return;
    const t = this.now();
    await this.set('users/demo-teacher', { role: 'teacher', status: 'approved', displayName: 'デモ教員', createdAt: t });
    await this.set('classes/demo-class', { ownerUid: 'demo-teacher', name: 'デモクラス（合成）', joinCode: 'DEMO2026', createdAt: t });
    for (let i = 1; i <= 4; i++) {
      await this.set(`users/demo-s${i}`, { role: 'student', status: 'pending', displayName: `デモ生徒${i}`, createdAt: t, classes: ['demo-class'] });
      await this.set(`classes/demo-class/members/demo-s${i}`, { status: 'approved', displayName: `デモ生徒${i}`, label: `${i}番`, joinCode: 'DEMO2026', joinedAt: t });
    }
    await this.set('meta/seeded', { at: t });
  }
}
