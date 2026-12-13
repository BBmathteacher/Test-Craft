// BB SPECTRA 連携アダプター。
//  manual … 未接続。教員が問題文・数式を入力する（既定）
//  mock   … 合成の解析結果（動作確認用。画面に MOCK と表示）
//  http   … SPECTRA 実接続（/api/v4/quality → /api/v7/education）。SPECTRA 側の Test Craft 教員スコープと CORS 対応が前提で未検証
// 送るのは教員が切り出した教材画像のみ。生徒の氏名・得点・答案は送らない。
import { toJpegBlob } from '../ui/image-tools.js';

const MOCK = [
  { text: '次の計算をせよ。', math: '3^2-4' },
  { text: '次の計算をせよ。', math: '1/2+1/4' },
  { text: '次の計算をせよ。', math: '√18-√2' },
  { text: '次の方程式を解け。', math: '2x+3=11' },
  { text: '次の方程式を解け。', math: 'x^2-5x+6=0' },
  { text: 'x=2 のときの式の値を求めよ。', math: 'x=2; x^2-3x+1' },
];

export function createSpectra(cfg) {
  const mode = cfg.spectra.mode === 'auto' ? (cfg.spectra.endpoint ? 'http' : 'manual') : cfg.spectra.mode;
  if (mode === 'mock') return new MockSpectra();
  if (mode === 'http') return new HttpSpectra(cfg.spectra.endpoint);
  return new ManualSpectra();
}

class ManualSpectra {
  constructor() { this.mode = 'manual'; this.label = 'SPECTRA 未接続（手入力）'; }
  async analyze() {
    return { status: 'manual', engine: 'manual', text: '', math: '', figures: [], unreadable: [], note: 'SPECTRA に接続していないため、問題文と数式を入力してください' };
  }
}

class MockSpectra {
  constructor() { this.mode = 'mock'; this.label = 'SPECTRA MOCK（合成データ）'; this.n = 0; }
  async analyze(problem) {
    await new Promise((r) => setTimeout(r, 60));
    const m = MOCK[(problem.index ?? this.n++) % MOCK.length];
    return { status: 'done', engine: 'spectra-mock', text: m.text, math: m.math, figures: [], unreadable: [], note: 'MOCK：画像は解析していません' };
  }
}

// 実接続。トークンは教員が入力し、sessionStorage（タブを閉じると消える）にのみ保持する
// 再試行：通信の失敗・429・5xx は最大3回まで間隔を延ばして再試行する。依頼（jobs）は冪等キーで重複作成されない。
const RETRY = [500, 1500, 4000];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export class HttpSpectra {
  constructor(endpoint, { fetchImpl, wait = sleep, sessionMode = 'FREE' } = {}) {
    this.mode = 'http'; this.label = 'SPECTRA 実接続（未検証）'; this.endpoint = endpoint.replace(/\/$/, '');
    this.fetch = fetchImpl || ((...a) => fetch(...a)); this.wait = wait; this.sessionMode = sessionMode;
    this.connectedMode = null; this.retries = 0;
  }
  token() { return globalThis.sessionStorage?.getItem('tc-spectra-token') || ''; }
  async call(path, opts = {}, { json = true } = {}) {
    for (let attempt = 0; ; attempt++) {
      let r;
      try {
        r = await this.fetch(this.endpoint + path, { ...opts, headers: { Authorization: 'Bearer ' + this.token(), ...(opts.headers || {}) } });
      } catch (e) {
        if (attempt >= RETRY.length) throw new Error('SPECTRA に接続できません');
        this.retries++; await this.wait(RETRY[attempt]); continue;
      }
      if ((r.status === 429 || r.status >= 500) && attempt < RETRY.length) { this.retries++; await this.wait(RETRY[attempt]); continue; }
      const body = json ? await r.json().catch(() => ({})) : null;
      if (!r.ok) throw Object.assign(new Error((body && body.error) || `SPECTRA ${r.status}`), { status: r.status });
      return body;
    }
  }
  async analyze(problem) {
    if (!this.token()) return { status: 'manual', engine: 'manual', text: '', math: '', figures: [], unreadable: [], note: 'SPECTRA の接続トークンが未入力です' };
    // 接続（MOCK/FREE のみ。教員トークンでは LIVE を使えない）→ 下書き → 匿名化プレビューの確認 → 依頼 → 実行 → 出力
    if (!this.connectedMode) {
      const c = await this.call('/api/v7/education/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: this.sessionMode }) });
      this.connectedMode = c.mode || this.sessionMode;
    }
    const blob = problem.blob || await toJpegBlob(problem.image);
    const draft = await this.call('/api/v4/quality/drafts', { method: 'POST', headers: { 'Content-Type': blob.type || 'image/jpeg' }, body: blob });
    // 教材のみを送る前提だが、SPECTRA の匿名化プレビュー確認を経由する
    await this.call(`/api/v4/quality/drafts/${draft.id}/pages/1/masked`, {}, { json: false });
    // 冪等キー：画像の sha と下書き ID（同じ下書きへの再送では依頼を重複作成しない）
    const key = `${String(problem.sha).slice(0, 40)}-${draft.id}`;
    const job = await this.call('/api/v7/education/jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ draft_id: draft.id, revision: draft.revision, confirmed: true, client_reference: 'tc-' + String(problem.sha).slice(0, 24), contains_math_or_figures: true, quoted_max_microusd: 0 }),
    });
    const ran = await this.call(`/api/v7/education/jobs/${job.id}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => null);
    let state = ran?.state || ran?.status;
    for (let i = 0; i < 60 && state !== 'completed'; i++) {
      const s = await this.call(`/api/v7/education/jobs/${job.id}`);
      state = s.state || s.status;
      if (state === 'completed') break;
      if (state === 'failed' || state === 'cancelled') throw new Error('SPECTRA の解析に失敗しました' + (s.error_code ? `（${s.error_code}）` : ''));
      await this.wait(2000);
    }
    if (state !== 'completed') throw new Error('SPECTRA の解析が時間内に終わりませんでした');
    const out = await this.call(`/api/v7/education/jobs/${job.id}/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return fromSections(out.sections || [], { sessionMode: this.connectedMode });
  }
}

// SPECTRA の test-craft 出力（sections）→ Test Craft の問題（1つ目の小問を採用し、残りは参考として保持）
// 構造化された problem_text・formulas が空の場合（無料の OCR など）は、読み取った行（original_transcription）から
// 日本語を含む行を問題文、それ以外を数式の候補とし、必ず「要確認」にする。
// かな・漢字が2文字以上ある行を問題文とする。先頭のマイナスが長音符「ー」や漢字の「一」と読まれた式の行を、
// 問題文と取り違えないため（解析の研究で確認した誤り）。
const KANA_KANJI = '\u3040-\u30fb\u30fd-\u30ff\u4e01-\u9fff';
const JA = new RegExp(`[${KANA_KANJI}].*[${KANA_KANJI}]`);
export function fromSections(sections, { sessionMode = 'FREE' } = {}) {
  const engine = sessionMode === 'MOCK' ? 'spectra-mock' : 'spectra-http';
  const problems = sections.flatMap((s) => s.problems || []);
  if (!problems.length) return { status: 'error', engine, text: '', math: '', figures: [], unreadable: [], note: '問題を抽出できませんでした' };
  const p = problems[0];
  const latex = (p.formulas || []).map((f) => f.latex).filter(Boolean);
  let text = [...(p.problem_text || []), ...(p.conditions || [])].join('\n');
  let math = latex[0] || '';
  const notes = [];
  let fallback = false;
  let mathLines = [];
  if (!text && !math && (p.original_transcription || []).length) {
    fallback = true;
    const lines = p.original_transcription.map((l) => String(l).trim()).filter(Boolean);
    text = lines.filter((l) => JA.test(l)).map((l) => l.replace(/^[(（]\s*\d+\s*[)）]\s*/, '')).join('\n');
    mathLines = lines.filter((l) => !JA.test(l));
    math = mathLines.join(' ');
    notes.push('文字の読み取り結果です。数式（指数・分数・根号）は読み違えやすいため、原画像と照合して修正してください');
  }
  if (sessionMode === 'MOCK') notes.push('MOCK：画像は解析していません');
  if (p.image_quality && !['PASS', 'OK'].includes(p.image_quality)) notes.push(`画像の品質：${p.image_quality}`);
  const unreadable = (p.unreadable || []).map((u) => u.description || String(u));
  return {
    status: fallback || unreadable.length || (p.image_quality && p.image_quality !== 'PASS') || sessionMode === 'MOCK' ? 'review' : 'done',
    engine, text, math, mathAll: latex, mathLines,
    figures: (p.figures_tables || []).map((f) => ({ kind: f.kind, description: f.description })),
    unreadable, note: notes.join(' / '),
    modelAnswers: p.model_answers || [],
    others: problems.length - 1,
    sourceProblemId: p.problem_id,
  };
}
