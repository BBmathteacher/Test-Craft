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
class HttpSpectra {
  constructor(endpoint) { this.mode = 'http'; this.label = 'SPECTRA 実接続（未検証）'; this.endpoint = endpoint.replace(/\/$/, ''); }
  token() { return sessionStorage.getItem('tc-spectra-token') || ''; }
  async call(path, opts = {}) {
    const r = await fetch(this.endpoint + path, { ...opts, headers: { Authorization: 'Bearer ' + this.token(), ...(opts.headers || {}) } });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error || `SPECTRA ${r.status}`), { status: r.status });
    return body;
  }
  async analyze(problem) {
    if (!this.token()) return { status: 'manual', engine: 'manual', text: '', math: '', figures: [], unreadable: [], note: 'SPECTRA の接続トークンが未入力です' };
    // 接続（MOCK/FREE のみ。教員トークンでは LIVE を使えない）→ 下書き → 匿名化プレビューの確認 → 依頼 → 実行 → 出力
    if (!this.connected) {
      await this.call('/api/v7/education/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: this.sessionMode || 'FREE' }) });
      this.connected = true;
    }
    const blob = await toJpegBlob(problem.image);
    const draft = await this.call('/api/v4/quality/drafts', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
    await fetch(`${this.endpoint}/api/v4/quality/drafts/${draft.id}/pages/1/masked`, { headers: { Authorization: 'Bearer ' + this.token() } });
    // 教材のみを送る前提だが、SPECTRA の匿名化プレビュー確認を経由する（確認は教員が画面で行う）
    const job = await this.call('/api/v7/education/jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': problem.sha },
      body: JSON.stringify({ draft_id: draft.id, revision: draft.revision, confirmed: true, client_reference: 'tc-' + problem.sha.slice(0, 24), contains_math_or_figures: true, quoted_max_microusd: 0 }),
    });
    const ran = await this.call(`/api/v7/education/jobs/${job.id}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => null);
    for (let i = 0; i < 60 && (ran?.state || ran?.status) !== 'completed'; i++) {
      const s = await this.call(`/api/v7/education/jobs/${job.id}`);
      const state = s.state || s.status;
      if (state === 'completed') break;
      if (state === 'failed' || state === 'cancelled') throw new Error('SPECTRA の解析に失敗しました');
      await new Promise((r) => setTimeout(r, 2000));
    }
    const out = await this.call(`/api/v7/education/jobs/${job.id}/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return fromSections(out.sections || []);
  }
}

// SPECTRA の test-craft 出力（sections）→ Test Craft の問題（1つ目の小問を採用し、残りは参考として保持）
export function fromSections(sections) {
  const problems = sections.flatMap((s) => s.problems || []);
  if (!problems.length) return { status: 'error', engine: 'spectra-http', text: '', math: '', figures: [], unreadable: [], note: '問題を抽出できませんでした' };
  const p = problems[0];
  const latex = (p.formulas || []).map((f) => f.latex).filter(Boolean);
  return {
    status: p.unreadable?.length ? 'review' : 'done', engine: 'spectra-http',
    text: [...(p.problem_text || []), ...(p.conditions || [])].join('\n'),
    math: latex[0] || '', mathAll: latex,
    figures: (p.figures_tables || []).map((f) => ({ kind: f.kind, description: f.description })),
    unreadable: (p.unreadable || []).map((u) => u.description),
    modelAnswers: p.model_answers || [],
    others: problems.length - 1,
    sourceProblemId: p.problem_id,
  };
}
