// Firestore の読み書き回数・通信量の推計（Spark 無料枠：読み取り5万/日、書き込み2万/日、削除2万/日、保存1GiB、転送10GiB/月）。
// 実測ではない。設計上の上限見積もりとして Dev Core に表示する。
export const FREE_TIER = { readsPerDay: 50000, writesPerDay: 20000, storageGiB: 1, egressGiBPerMonth: 10 };

export function estimateExam({ students = 100, questions = 10, minutes = 15, autosaveSec = 60, teacherRefreshes = 10, mode = 'normal' }) {
  const autosaves = mode === 'secure' ? 0 : Math.ceil((minutes * 60) / autosaveSec);
  const student = {
    reads: 1 /* 試験一覧 */ + 1 /* 配信データ */ + 1 /* 自分の答案 */ + 1 /* 結果 */ + 2 /* Rules の get() */,
    writes: 1 /* 答案作成 */ + autosaves + 1 /* 提出 */,
  };
  const teacher = {
    // 一覧取得は答案数ぶんの読み取り。リアルタイム監視は使わず手動更新
    reads: teacherRefreshes * students + questions + 5,
    writes: students /* 採点結果 */ + students /* 返却 */ + 5,
  };
  const reads = students * student.reads + teacher.reads + students * (autosaves + 2) /* 書き込み時の Rules get() */;
  const writes = students * student.writes + teacher.writes;
  return {
    reads, writes,
    readShare: reads / FREE_TIER.readsPerDay,
    writeShare: writes / FREE_TIER.writesPerDay,
    bytesPerSubmission: 600 + questions * 120,
  };
}
