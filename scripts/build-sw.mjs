// sw.js の MANIFEST（端末に保存するファイルの一覧と内容のハッシュ）を生成する。
//   node scripts/build-sw.mjs          … 更新
//   node scripts/build-sw.mjs --check  … 最新でなければ失敗（CI）
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
async function walk(dir) {
  const out = [];
  for (const d of await readdir(join(root, dir), { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isDirectory()) out.push(...(await walk(p)));
    else if (/\.(js|css|svg|webp|png)$/.test(d.name)) out.push(p.split(sep).join('/'));
  }
  return out;
}
export async function manifest() {
  const files = ['index.html', ...(await walk('app')).sort(), ...(await walk('assets')).sort()];
  const h = createHash('sha256');
  for (const f of files) { h.update(f + '\0'); h.update(await readFile(join(root, f))); }
  const { CONFIG } = await import(pathToFileURL(join(root, 'app/config.js')).href);
  const version = CONFIG.version;
  return { version, hash: h.digest('hex').slice(0, 16), files };
}
const swPath = join(root, 'sw.js');
const src = await readFile(swPath, 'utf8');
const m = await manifest();
const next = src.replace(/(\/\/ @@MANIFEST-BEGIN\n)[\s\S]*?(\/\/ @@MANIFEST-END)/, `$1const MANIFEST = ${JSON.stringify(m)};\n$2`);
if (process.argv.includes('--check')) {
  if (next !== src) { console.error('sw.js の MANIFEST が古いです。node scripts/build-sw.mjs を実行してください'); process.exit(1); }
  console.log(`sw.js OK（${m.files.length} files, ${m.version}, ${m.hash}）`);
} else {
  await writeFile(swPath, next);
  console.log(`sw.js updated（${m.files.length} files, ${m.version}, ${m.hash}）`);
}
