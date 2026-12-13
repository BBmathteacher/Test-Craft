// firebase-admin 用のバックエンド（採点ワーカー。Rules を経由しないため、サーバー上でのみ使う）
import { TIME_FIELDS } from '../app/data/backend-firestore.js';
import { SERVER_TIME } from '../app/data/backend-local.js';

export class AdminBackend {
  constructor(db, admin, uid = 'grader-worker') {
    this.kind = 'admin'; this.db = db; this.admin = admin; this.user = { uid, displayName: '採点ワーカー' };
    this.reads = 0; this.writes = 0;
  }
  now() { return Date.now(); }
  toStore(data) {
    const { FieldValue, Timestamp } = this.admin;
    const walk = (v, key) => {
      if (v === SERVER_TIME) return FieldValue.serverTimestamp();
      if (TIME_FIELDS.has(key) && typeof v === 'number') return Timestamp.fromMillis(v);
      if (Array.isArray(v)) return v.map((x) => walk(x));
      if (v && typeof v === 'object' && v.constructor === Object) return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, walk(x, k)]));
      return v;
    };
    return walk(data);
  }
  fromStore(data) {
    const walk = (v) => (v && typeof v.toMillis === 'function' ? v.toMillis() : Array.isArray(v) ? v.map(walk)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
    return walk(data);
  }
  async get(path) { this.reads++; const s = await this.db.doc(path).get(); return s.exists ? this.fromStore(s.data()) : null; }
  async set(path, data) { this.writes++; await this.db.doc(path).set(this.toStore(data)); }
  async create(path, data) { this.writes++; await this.db.doc(path).create(this.toStore(data)); }
  async update(path, data) { this.writes++; await this.db.doc(path).update(this.toStore(data)); }
  async remove(path) { this.writes++; await this.db.doc(path).delete(); }
  async list(col, filters = []) {
    let q = this.db.collection(col);
    for (const [f, op, v] of filters) q = q.where(f, op, v);
    const snap = await q.get();
    this.reads += Math.max(1, snap.size);
    return snap.docs.map((d) => ({ id: d.id, ...this.fromStore(d.data()) }));
  }
  async batch(ops) {
    for (let i = 0; i < ops.length; i += 450) {
      const b = this.db.batch();
      for (const op of ops.slice(i, i + 450)) {
        const ref = this.db.doc(op.path);
        if (op.op === 'update') b.update(ref, this.toStore(op.data));
        else if (op.op === 'remove') b.delete(ref);
        else b.set(ref, this.toStore(op.data));
      }
      this.writes += Math.min(450, ops.length - i);
      await b.commit();
    }
  }
  async acquire(path, holder, ttlMs) {
    return this.db.runTransaction(async (tx) => {
      const ref = this.db.doc(path);
      const cur = await tx.get(ref);
      const d = cur.exists ? this.fromStore(cur.data()) : null;
      if (d && d.expiresAt > Date.now() && (d.holder !== holder.uid || d.run !== holder.run)) return false; // 同じ教員の別端末・別タブも締め出す
      tx.set(ref, this.toStore({ holder: holder.uid, run: holder.run, expiresAt: Date.now() + ttlMs }));
      return true;
    });
  }
  async release(path, holder) {
    const ref = this.db.doc(path);
    await this.db.runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      const d = cur.exists ? cur.data() : null;
      if (d && d.holder === holder.uid && d.run === holder.run) tx.update(ref, { expiresAt: this.admin.Timestamp.fromMillis(Date.now() - 1) });
    }).catch(() => {});
  }
  async increment(path, fields) {
    const data = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, this.admin.FieldValue.increment(v)]));
    await this.db.doc(path).set({ ...data, updatedAt: this.admin.FieldValue.serverTimestamp() }, { merge: true });
  }
  currentUser() { return this.user; }
  async isAdmin() { return true; }
}
