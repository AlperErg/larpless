/**
 * Sample ScreenSpot-Pro Windows tool screens into bench/win_eval/.
 *
 * Run from larpless/:
 *   node scripts/embed_bench/sample_screenspotpro.mjs --list
 *   node scripts/embed_bench/sample_screenspotpro.mjs --download
 *
 * Every k-th file from the sorted list (not cherry-picked). Does not write sidecars: labels come from
 * looking at the screen. Images stay in gitignored bench/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LARPLESS = path.resolve(HERE, '..', '..');
const OUT = path.join(LARPLESS, 'bench', 'win_eval');
const RAW = path.join(OUT, '_raw');
const REPO = 'likaixin/ScreenSpot-Pro';

/** Starting budgets from the Windows bench plan. Sample min(take, available) every k-th file. */
const BUDGET = {
  vivado_windows: 30,
  quartus_windows: 25,
  solidworks_windows: 20,
  inventor_windows: 20,
  autocad_windows: 20,
  stata_windows: 25,
  eviews_windows: 25,
  origin_windows: 20,
};

async function get(url, redirects = 0) {
  if (redirects > 8) throw new Error('too many redirects');
  const res = await fetch(url, { headers: { 'user-agent': 'larpless-bench/1.0' }, redirect: 'manual' });
  if (res.status >= 300 && res.status < 400) {
    const next = new URL(res.headers.get('location'), url).toString();
    return get(next, redirects + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res;
}

async function listTree(repo) {
  const out = [];
  let url = `https://huggingface.co/api/datasets/${repo}/tree/main?recursive=true&limit=1000`;
  let pages = 0;
  while (url && pages < 80) {
    const res = await get(url);
    out.push(...JSON.parse(await res.text()));
    pages += 1;
    const link = res.headers.get('link') || '';
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(link);
    url = m ? m[1] : null;
  }
  return out;
}

function appOf(filePath) {
  const parts = filePath.split('/');
  return parts.length > 1 ? parts[parts.length - 2] : parts[0];
}

function sampleEveryK(list, take) {
  const sorted = [...list].sort();
  if (sorted.length <= take) return sorted;
  const k = sorted.length / take;
  const picks = [];
  for (let i = 0; i < take; i++) picks.push(sorted[Math.min(sorted.length - 1, Math.floor(i * k))]);
  return [...new Set(picks)];
}

async function download(filePath, dest) {
  const url = `https://huggingface.co/datasets/${REPO}/resolve/main/${filePath}`;
  const res = await get(url);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

const tree = await listTree(REPO);
const imgs = tree.filter((e) => /\.(png|jpg|jpeg)$/i.test(e.path || '')).map((e) => e.path);
const byApp = new Map();
for (const p of imgs) {
  const app = appOf(p);
  if (!byApp.has(app)) byApp.set(app, []);
  byApp.get(app).push(p);
}

if (process.argv.includes('--list') || !process.argv.includes('--download')) {
  console.log(`images ${imgs.length}`);
  for (const [app, list] of [...byApp.entries()].sort()) {
    const mark = BUDGET[app] != null ? ` take ${Math.min(BUDGET[app], list.length)}` : '';
    console.log(`${app} ${list.length}${mark}`);
  }
  console.log('sample path', imgs[0]);
}

if (process.argv.includes('--download')) {
  fs.mkdirSync(RAW, { recursive: true });
  const jobs = [];
  for (const [app, take] of Object.entries(BUDGET)) {
    const list = byApp.get(app) || [];
    if (!list.length) {
      console.error(`missing dir ${app}`);
      continue;
    }
    for (const src of sampleEveryK(list, take)) {
      const base = path.parse(src).name;
      const dest = path.join(RAW, `${app}__${base}${path.extname(src).toLowerCase()}`);
      jobs.push({ src, dest, app });
    }
  }
  console.log(`downloading ${jobs.length} images`);
  let i = 0;
  let done = 0;
  async function worker() {
    while (i < jobs.length) {
      const job = jobs[i++];
      if (fs.existsSync(job.dest) && fs.statSync(job.dest).size > 0) {
        done += 1;
        continue;
      }
      try {
        await download(job.src, job.dest);
        done += 1;
        if (done % 10 === 0) console.log(`  ${done}/${jobs.length}`);
      } catch (e) {
        console.error('ERR', job.src, e.message);
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  const manifest = jobs.map((j) => ({ app: j.app, src: j.src, file: path.basename(j.dest) }));
  fs.writeFileSync(path.join(RAW, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`done ${done}/${jobs.length} -> ${RAW}`);
}
