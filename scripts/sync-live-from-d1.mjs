/**
 * Pull live Cloudflare D1 datasets (stories, reels, and optionally lessons)
 * into local data/*.json and data/*.xlsx workbooks with exact timestamps and
 * sourceOrigin: "admin-d1", so AI Studio code pushes never revert live data.
 *
 * Usage:
 *   node scripts/sync-live-from-d1.mjs                 # syncs stories, reels, lessons
 *   node scripts/sync-live-from-d1.mjs stories reels   # syncs only stories and reels
 */
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';

const WORKER_BASE = process.env.CF_WORKER_URL || 'https://edu-learning-hub.suyi-huper.workers.dev';

const DOMAIN_CONFIG = {
  lessons: {
    jsonPath: 'data/lessons.json',
    xlsxPath: 'data/lessons.xlsx',
    sheetNames: ['Lessons', 'Vocabulary', 'Writing', 'Exercises', 'Games', 'Pronunciation']
  },
  stories: {
    jsonPath: 'data/stories.json',
    xlsxPath: 'data/stories.xlsx',
    sheetNames: ['Lessons', 'Story', 'Vocabulary', 'Exercises']
  },
  reels: {
    jsonPath: 'data/reels_stories.json',
    xlsxPath: 'data/reels_stories.xlsx',
    sheetNames: ['Videos']
  }
};

function writeWorkbookAndJson(domain, sheets, updatedAt, sourceOrigin = 'admin-d1') {
  const cfg = DOMAIN_CONFIG[domain];
  if (!cfg) throw new Error(`Unknown domain: ${domain}`);

  const wb = XLSX.utils.book_new();
  const orderedSheets = {};
  for (const name of cfg.sheetNames) {
    const rows = Array.isArray(sheets[name]) ? sheets[name] : [];
    orderedSheets[name] = rows;
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  const metaRows = [
    { key: 'domain', value: domain },
    { key: 'updatedAt', value: updatedAt },
    { key: 'sourceOrigin', value: sourceOrigin }
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(metaRows), '_Meta');

  XLSX.writeFile(wb, path.resolve(cfg.xlsxPath));
  fs.writeFileSync(
    path.resolve(cfg.jsonPath),
    JSON.stringify(
      {
        sheetNames: cfg.sheetNames,
        sourceOrigin,
        updatedAt,
        sheets: orderedSheets
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
}

async function main() {
  const args = process.argv.slice(2).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const domains = args.length ? args : ['stories', 'reels', 'lessons'];

  for (const domain of domains) {
    if (!DOMAIN_CONFIG[domain]) {
      console.error(`Skipping unknown domain: ${domain}`);
      continue;
    }
    const url = `${WORKER_BASE}/api/database/bundle?domain=${encodeURIComponent(domain)}&t=${Date.now()}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed fetching ${domain} from live D1 (HTTP ${res.status})`);
    }
    const data = await res.json();
    if (!data?.success || !data?.sheets) {
      throw new Error(`Invalid bundle response for ${domain}`);
    }
    const updatedAt = String(data.updatedAt || new Date().toISOString());
    writeWorkbookAndJson(domain, data.sheets, updatedAt, 'admin-d1');
    const summary = DOMAIN_CONFIG[domain].sheetNames
      .map((n) => `${n}:${(data.sheets[n] || []).length}`)
      .join(', ');
    console.log(`Synced live D1 -> ${domain} (${updatedAt}) [${summary}]`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
