// 業務処理（デモ・Firebase 共通）。バックエンドは backend-local.js / backend-firestore.js。
// 文書の形は firestore.rules と一致させる。個人情報は外部の解析サービスへ渡さない（このファイルは送信しない）。
import { SERVER_TIME } from './backend-local.js';
import { randomId, digest } from '../core/hash.js';
import { publicTemplate } from '../core/answer-format.js';
import { gradeAttempt, applyOverrides, GRADER_VERSION } from '../core/grader.js';
import { pickRetestQuestion } from '../core/retest.js';

export const GRADING_LOCK_MS = 120000;
const today = () => new Date().toISOString().slice(0, 10);

export class Repo {
  constructor(backend) { this.b = backend; }
  get uid() { return this.b.currentUser()?.uid; }

  // ---------- 利用者・権限 ----------
  async profile() {
    const u = this.b.currentUser();
    if (!u) return null;
    // 権限の判定はサーバーで確定した値だけで行う（送信待ちの書き込みや古いキャッシュを使わない）。
    // 通信がなければ code: 'unavailable' で失敗する → 画面はオフライン用（端末内の受験だけ）になる
    const doc = await (this.b.getServer ? this.b.getServer('users/' + u.uid) : this.b.get('users/' + u.uid));
    return { uid: u.uid, displayName: doc?.displayName || u.displayName || '', role: doc?.role || null, status: doc?.status || null, classes: doc?.classes || [], isAdmin: await this.b.isAdmin() };
  }
  async requestRole(role, displayName) {
    await this.b.create('users/' + this.uid, { role, status: 'pending', displayName: String(displayName || '').slice(0, 80), createdAt: SERVER_TIME });
  }
  async listUsers(status = 'pending') { return this.b.list('users', [['status', '==', status]]); }
  async setUserStatus(uid, status) {
    await this.b.update('users/' + uid, { status, approvedAt: SERVER_TIME, approvedBy: this.uid });
    await this.audit('user-status', 'users/' + uid, { status });
  }

  // ---------- クラス ----------
  async listClasses() { return this.b.list('classes', [['ownerUid', '==', this.uid]]); }
  async createClass(name) {
    const id = randomId('c', 8);
    const joinCode = Array.from(crypto.getRandomValues(new Uint8Array(8)), (v) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[v % 32]).join('');
    await this.b.set('classes/' + id, { ownerUid: this.uid, name: String(name).slice(0, 60), joinCode, createdAt: SERVER_TIME });
    await this.audit('class-create', 'classes/' + id);
    return id;
  }
  async listMembers(classId) { return this.b.list(`classes/${classId}/members`); }
  async setMember(classId, uid, patch) { await this.b.update(`classes/${classId}/members/${uid}`, patch); }
  async joinClass(classId, joinCode, displayName) {
    await this.b.create(`classes/${classId}/members/${this.uid}`, { status: 'pending', displayName: String(displayName).slice(0, 80), joinCode, joinedAt: SERVER_TIME });
    const me = await this.b.get('users/' + this.uid);
    const classes = [...new Set([...(me?.classes || []), classId])].slice(-20);
    await this.b.update('users/' + this.uid, { classes });
  }
  async roster(classId) {
    return (await this.listMembers(classId)).filter((m) => m.status === 'approved').map((m) => ({ uid: m.id, label: m.label || m.displayName || m.id }));
  }

  // ---------- 作問中のデータ ----------
  async listWorkspaces() { return this.b.list('workspaces', [['ownerUid', '==', this.uid]]); }
  async getWorkspace(id) { return this.b.get('workspaces/' + id); }
  async saveWorkspace(ws) {
    const id = ws.id || randomId('w', 10);
    const { id: _drop, ...rest } = ws;
    await this.b.set('workspaces/' + id, { ...rest, ownerUid: this.uid, updatedAt: SERVER_TIME, createdAt: ws.createdAt ?? SERVER_TIME });
    return id;
  }
  async deleteWorkspace(id) { await this.b.remove('workspaces/' + id); }
  async putImage(wid, sha, rec) {
    const path = `workspaces/${wid}/images/${sha}`;
    if (await this.b.get(path)) return false; // 同一画像は保存しない
    await this.b.set(path, { ...rec, createdAt: SERVER_TIME });
    return true;
  }
  async getImage(wid, sha) { return this.b.get(`workspaces/${wid}/images/${sha}`); }

  // ---------- 配信 ----------
  // exam: 配信用（正答なし）、keys: 正答・採点基準、assets: {sha: {data,type,w,h}}
  async publishExam({ exam, keys, assets = {}, targets = [], feed = true, release = null }) {
    const id = exam.id || randomId('e', 10);
    const { id: _drop, ...rest } = exam;
    const draft = { ...rest, ownerUid: this.uid, status: 'draft', createdAt: SERVER_TIME, updatedAt: SERVER_TIME };
    await this.b.set('exams/' + id, draft);
    const ops = [{ op: 'set', path: `exams/${id}/keys/main`, data: keys }];
    for (const [sha, a] of Object.entries(assets)) ops.push({ op: 'set', path: `exams/${id}/assets/${sha}`, data: a });
    for (const t of targets) ops.push({ op: 'set', path: `exams/${id}/targets/${t.uid}`, data: { reasons: t.reasons } });
    // 本番環境モード：開始時刻まで読めない鍵片（Rules で時刻を照合）
    if (release) ops.push({ op: 'set', path: `exams/${id}/release/key`, data: { share: release.share } });
    await this.b.batch(ops);
    await this.b.update('exams/' + id, { status: 'published', updatedAt: SERVER_TIME });
    const after = [];
    const summary = { title: exam.title, kind: exam.kind, mode: exam.mode, minutes: exam.minutes, opensAt: exam.opensAt, closesAt: exam.closesAt, status: 'published', updatedAt: SERVER_TIME };
    if (feed && exam.kind === 'main') after.push({ op: 'set', path: `classes/${exam.classId}/feed/${id}`, data: summary });
    for (const t of targets) after.push({ op: 'set', path: `users/${t.uid}/inbox/${id}`, data: { title: exam.title, classId: exam.classId, kind: exam.kind, at: SERVER_TIME } });
    if (after.length) await this.b.batch(after);
    await this.audit('publish', 'exams/' + id, { kind: exam.kind, mode: exam.mode, questions: exam.questions.length, digest: exam.contentDigest });
    await this.metric({ exams: 1 });
    return id;
  }
  // 本番環境モード：開始時刻以降だけ読める鍵片。デモでも同じ時刻判定をする（Firestore では Rules が判定）
  async getRelease(exam) {
    if (!exam?.keyReleaseAt || this.b.now() < exam.keyReleaseAt) return null;
    const path = `exams/${exam.id}/release/key`;
    return (await (this.b.getFresh ? this.b.getFresh(path) : this.b.get(path)))?.share || null;
  }
  async listExams() { return (await this.b.list('exams', [['ownerUid', '==', this.uid]])).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)); }
  async getExam(id) { const e = await this.b.get('exams/' + id); return e ? { id, ...e } : null; }
  async listTargets(id) { return this.b.list(`exams/${id}/targets`); }
  async getKeys(id) { return this.b.get(`exams/${id}/keys/main`); }
  async getAsset(examId, sha) { return this.b.get(`exams/${examId}/assets/${sha}`); }
  async closeExam(id) {
    const e = await this.getExam(id);
    await this.b.update('exams/' + id, { status: 'closed', updatedAt: SERVER_TIME });
    if (e.kind === 'main') await this.b.update(`classes/${e.classId}/feed/${id}`, { status: 'closed', updatedAt: SERVER_TIME }).catch(() => {});
    await this.audit('close', 'exams/' + id);
  }

  // 生徒：自分のクラスの試験一覧と、再テストのお知らせ
  async studentFeed() {
    const me = await this.profile();
    const out = [];
    for (const c of me.classes || []) {
      try { for (const f of await this.b.list(`classes/${c}/feed`)) out.push({ ...f, examId: f.id, classId: c }); } catch { /* 未承認 */ }
    }
    for (const n of await this.b.list(`users/${this.uid}/inbox`).catch(() => [])) out.push({ ...n, examId: n.id, kind: n.kind || 'retest' });
    return out;
  }

  // ---------- 答案 ----------
  async getAttempt(examId, uid = this.uid) { return this.b.get(`exams/${examId}/attempts/${uid}`); }
  async listAttempts(examId) { return (await this.b.list(`exams/${examId}/attempts`)).map((a) => ({ ...a, uid: a.id })); }
  async startAttempt(exam) {
    const path = `exams/${exam.id}/attempts/${this.uid}`;
    const cur = await this.b.get(path);
    if (cur) return cur;
    await this.b.create(path, { uid: this.uid, status: 'in_progress', mode: 'normal', minutes: exam.minutes, startedAt: SERVER_TIME, answers: {}, flags: {}, saveCount: 0 });
    return this.b.get(path);
  }
  async saveAttempt(examId, attempt, { answers, flags }) {
    const next = (attempt.saveCount || 0) + 1;
    await this.b.update(`exams/${examId}/attempts/${this.uid}`, { answers, flags, savedAt: SERVER_TIME, saveCount: next });
    attempt.saveCount = next;
    return attempt;
  }
  async submitAttempt(examId, attempt, { answers, flags, submission }) {
    const next = (attempt.saveCount || 0) + 1;
    await this.b.update(`exams/${examId}/attempts/${this.uid}`, { answers, flags, savedAt: SERVER_TIME, saveCount: next, status: 'submitted', submittedAt: SERVER_TIME, submission });
    attempt.saveCount = next; attempt.status = 'submitted';
    // 提出数の集計は採点時に教員側でまとめて行う（生徒の書き込みを1件の集計文書に集中させない）
  }
  // 本番環境モード：通信復帰後に一度だけ提出（重複は Rules と文書IDで防止）
  async uploadSecureAttempt(exam, submission) {
    const path = `exams/${exam.id}/attempts/${this.uid}`;
    const cur = await this.b.get(path);
    if (cur && cur.status === 'submitted') return { duplicate: true };
    await this.b.create(path, { uid: this.uid, status: 'submitted', mode: 'secure', minutes: exam.minutes, submittedAt: SERVER_TIME, answers: submission.answers, flags: submission.flags || {}, submission: { ...submission, answers: undefined, flags: undefined }, clientFinalizedAt: submission.finalizedAt ?? null });
    return { duplicate: false };
  }

  // ---------- 採点（教員端末・採点ワーカー共通） ----------
  async gradeExam(examId, { force = false } = {}) {
    const holder = { uid: this.uid, run: randomId('run', 6) };
    const lockPath = `exams/${examId}/locks/grading`;
    if (!(await this.b.acquire(lockPath, holder, GRADING_LOCK_MS))) return { skipped: 'locked' };
    try {
      const exam = await this.getExam(examId);
      const keysDoc = await this.getKeys(examId);
      const attempts = await this.listAttempts(examId);
      const existing = new Map((await this.listResults(examId)).map((r) => [r.uid, r]));
      const now = this.b.now();
      const ops = [];
      let graded = 0, skipped = 0, review = 0;
      for (const a of attempts) {
        const expired = a.status === 'in_progress' && a.startedAt && now > a.startedAt + (a.minutes * 60 + 30) * 1000;
        if (a.status !== 'submitted' && !expired) { skipped++; continue; }
        const r = gradeAttempt(exam, keysDoc?.keys || {}, a);
        const prev = existing.get(a.uid);
        if (prev && (prev.released || (!force && prev.inputDigest === r.inputDigest))) { skipped++; continue; }
        const attention = a.submission?.notes || [];
        let result = { ...r, uid: a.uid, released: false, gradedAt: SERVER_TIME, run: holder.run, autoFinalized: expired || undefined, attention };
        if (prev?.overrides?.length) result = { ...applyOverrides(result, prev.overrides), uid: a.uid, overrides: prev.overrides, released: false, gradedAt: SERVER_TIME, run: holder.run, attention };
        if (result.status === 'review') review++;
        ops.push({ op: 'set', path: `exams/${examId}/results/${a.uid}`, data: result });
        graded++;
      }
      if (ops.length) await this.b.batch(ops);
      await this.audit('grade', 'exams/' + examId, { graded, skipped, review, grader: GRADER_VERSION });
      await this.metric({ gradings: graded, submissions: graded });
      return { graded, skipped, review };
    } finally {
      await this.b.release(lockPath, holder);
    }
  }
  async listResults(examId) { return (await this.b.list(`exams/${examId}/results`)).map((r) => ({ ...r, uid: r.id })); }
  async getMyResult(examId) { return this.b.get(`exams/${examId}/results/${this.uid}`); }
  async editScore(examId, uid, questionId, earned, reason) {
    const path = `exams/${examId}/results/${uid}`;
    const cur = await this.b.get(path);
    if (!cur) throw new Error('採点結果がありません');
    if (!String(reason || '').trim()) throw new Error('修正理由を入力してください');
    const q = cur.questions.find((x) => x.questionId === questionId);
    const max = q?.max ?? 0;
    if (!(earned >= 0 && earned <= max)) throw new Error(`得点は 0〜${max} で入力してください`);
    const overrides = [...(cur.overrides || []).filter((o) => o.questionId !== questionId), { questionId, earned: Number(earned) }];
    const next = applyOverrides({ ...cur }, overrides);
    await this.b.set(`${path}/edits/${randomId('x', 8)}`, { by: this.uid, at: SERVER_TIME, reason: String(reason).slice(0, 200), questionId, from: q?.earned ?? null, to: Number(earned) });
    await this.b.update(path, { questions: next.questions, total: next.total, status: next.status, overrides });
    await this.audit('score-edit', path, { questionId });
  }
  async listEdits(examId, uid) { return this.b.list(`exams/${examId}/results/${uid}/edits`); }
  async release(examId, uids) {
    const results = await this.listResults(examId);
    const ops = [];
    for (const r of results) {
      if (!uids.includes(r.uid) || r.released) continue;
      if (r.status === 'review') continue; // 要確認が残る答案は返却しない
      ops.push({ op: 'update', path: `exams/${examId}/results/${r.uid}`, data: { released: true, releasedAt: SERVER_TIME } });
    }
    if (ops.length) await this.b.batch(ops);
    await this.audit('release', 'exams/' + examId, { count: ops.length });
    return ops.length;
  }

  // ---------- 再テスト ----------
  async publishRetest(parent, workspace, candidates, { rule, round = 1, opensAt, closesAt, minutes, mode = 'normal' }) {
    const keysParent = await this.getKeys(parent.id);
    const byId = new Map(workspace.problems.map((p) => [p.examQuestionId || p.id, p]));
    const plans = [];
    for (const c of candidates) {
      const items = parent.questions.map((q) => {
        const p = byId.get(q.id);
        const variants = (p?.artifacts?.variants || []).map((v) => ({ ...v, approved: !!v.approved }));
        return { q, pick: pickRetestQuestion({ id: q.id, variants }, { rule, round, reasons: c.reasons }) };
      });
      plans.push({ c, items });
    }
    // 生徒ごとに出題が変わる条件では、同じ構成の生徒をまとめて1つの再テストにする
    const groups = new Map();
    for (const plan of plans) {
      if (plan.items.some((i) => !i.pick)) throw new Error('承認済みの類題がない問題があります');
      const key = plan.items.map((i) => i.pick.source).join(',');
      if (!groups.has(key)) groups.set(key, { items: plan.items, members: [] });
      groups.get(key).members.push(plan.c);
    }
    const ids = [];
    let n = 0;
    for (const g of groups.values()) {
      n++;
      const questions = [], keys = {};
      for (const { q, pick } of g.items) {
        if (pick.source === 'original') {
          questions.push(q); keys[q.id] = keysParent.keys[q.id];
          continue;
        }
        const v = pick.item;
        const qid = q.id + '-' + pick.source;
        questions.push({ id: qid, no: q.no, points: q.points, text: v.text ?? q.text, math: v.math, figure: null, template: publicTemplate(v.template) });
        keys[qid] = v.template;
      }
      const exam = {
        title: `${parent.title}（再テスト${groups.size > 1 ? '・' + n : ''}）`, kind: 'retest', parentExamId: parent.id, round,
        classId: parent.classId, mode, minutes: minutes || parent.minutes, opensAt, closesAt, questions,
        contentDigest: digest(questions),
      };
      ids.push(await this.publishExam({ exam, keys: { keys, rule, sources: g.items.map((i) => ({ questionId: i.q.id, source: i.pick.source })) }, targets: g.members }));
    }
    return ids;
  }

  // ---------- 操作履歴・集計 ----------
  async audit(action, target, detail = null) {
    if (!this.uid) return;
    try { await this.b.set('auditLogs/' + randomId('a', 10), { actor: this.uid, action, target: String(target).slice(0, 120), detail, at: SERVER_TIME }); } catch { /* 履歴の失敗で本処理を止めない */ }
  }
  async metric(fields) {
    try { await this.b.increment('metrics/' + today(), fields); } catch { /* 集計の失敗で本処理を止めない */ }
  }
}
