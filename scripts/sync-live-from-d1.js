#!/usr/bin/env node
/**
 * Pulls live Cloudflare D1 content (Stories, Reels, Lessons, and Site Settings)
 * into this workspace's data/ directory with explicit _Meta timestamps so
 * pushing code from Google AI Studio to GitHub never overwrites live edits.
 *
 * Usage: npm run sync:live
 */
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const WORKER_BASE = (process.env.WORKER_API_BASE || 'https://edu-learning-hub.suyi-huper.workers.dev').replace(/\/+$/, '');

const DOMAIN_SPECS = {
  stories: {
    xlsxFile: 'stories.xlsx',
    jsonFile: 'stories.json',
    sheets: [
      {
        name: 'Lessons',
        headers: ['id', 'title', 'chineseTitle', 'pinyin', 'level', 'course', 'description', 'video', 'poster', 'fullAudio', 'accessType', 'price', 'practicePrice']
      },
      {
        name: 'Story',
        headers: ['lessonId', 'order', 'chinese', 'pinyin', 'english', 'image', 'audio']
      },
      {
        name: 'Vocabulary',
        headers: ['lessonId', 'order', 'character', 'pinyin', 'meaning', 'audio']
      },
      {
        name: 'Exercises',
        headers: ['lessonId', 'order', 'type', 'groupId', 'groupTitle', 'pinyin', 'question', 'audioUrl', 'audioText', 'optionA', 'optionB', 'optionC', 'optionD', 'optionE', 'optionAImage', 'optionBImage', 'optionCImage', 'optionDImage', 'optionEImage', 'answer', 'explanation']
      }
    ]
  },
  reels: {
    xlsxFile: 'reels_stories.xlsx',
    jsonFile: 'reels_stories.json',
    sheets: [
      {
        name: 'Videos',
        headers: ['id', 'title', 'category', 'level', 'duration', 'description', 'video_path', 'thumbnail_path', 'featured', 'status', 'tags', 'transcript']
      }
    ]
  },
  lessons: {
    xlsxFile: 'lessons.xlsx',
    jsonFile: 'lessons.json',
    sheets: [
      {
        name: 'Lessons',
        headers: ['id', 'course', 'category', 'categoryKey', 'categoryNum', 'title', 'chineseTitle', 'pinyin', 'meaning', 'level', 'description', 'videoUrl', 'posterUrl', 'fullAudio', 'keywords', 'accessType', 'price', 'practicePrice']
      },
      {
        name: 'Exercises',
        headers: ['lessonId', 'order', 'type', 'groupId', 'groupTitle', 'pinyin', 'question', 'audioUrl', 'audioText', 'optionA', 'optionB', 'optionC', 'optionD', 'optionE', 'optionAImage', 'optionBImage', 'optionCImage', 'optionDImage', 'optionEImage', 'answer', 'explanation']
      },
      {
        name: 'Writing',
        headers: ['lessonId', 'order', 'character', 'pinyin', 'meaning', 'strokeCount', 'radical', 'strokeAnimationUrl', 'svgPath', 'strokeOrderSteps']
      },
      {
        name: 'Vocabulary',
        headers: ['lessonId', 'order', 'character', 'pinyin', 'meaning', 'audio']
      },
      {
        name: 'Games',
        headers: ['id', 'order', 'title', 'category', 'badge', 'description', 'embed_code', 'embed_url', 'width', 'height', 'active']
      },
      {
        name: 'Pronunciation',
        headers: ['lessonId', 'order', 'chinese', 'pinyin', 'meaning', 'focus']
      }
    ]
  }
};

function readExistingJsonTimestamp(filePath) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return String(parsed?.updatedAt || '');
  } catch (_) {
    return '';
  }
}

function writeDomainWorkbook(domain, sheetsObj, updatedAt) {
  const spec = DOMAIN_SPECS[domain];
  const wb = XLSX.utils.book_new();
  let totalRows = 0;
  const cleanSheets = {};

  for (const s of spec.sheets) {
    const rawRows = Array.isArray(sheetsObj?.[s.name]) ? sheetsObj[s.name] : [];
    const normalizedRows = rawRows.map((row) => {
      const out = {};
      for (const h of s.headers) {
        out[h] = row && row[h] !== undefined && row[h] !== null ? row[h] : '';
      }
      return out;
    });
    cleanSheets[s.name] = normalizedRows;
    totalRows += normalizedRows.length;
    const ws =
      normalizedRows.length > 0
        ? XLSX.utils.json_to_sheet(normalizedRows, { header: s.headers })
        : XLSX.utils.aoa_to_sheet([s.headers]);
    XLSX.utils.book_append_sheet(wb, ws, s.name);
  }

  const metaWs = XLSX.utils.json_to_sheet(
    [
      { key: 'domain', value: domain },
      { key: 'fileName', value: spec.xlsxFile },
      { key: 'rowCount', value: totalRows },
      { key: 'updatedAt', value: updatedAt || '' }
    ],
    { header: ['key', 'value'] }
  );
  XLSX.utils.book_append_sheet(wb, metaWs, '_Meta');

  const xlsxPath = path.join(DATA_DIR, spec.xlsxFile);
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  fs.writeFileSync(xlsxPath, buf);

  const jsonPath = path.join(DATA_DIR, spec.jsonFile);
  const jsonPayload = {
    sheetNames: spec.sheets.map((s) => s.name),
    updatedAt: updatedAt || '',
    sheets: cleanSheets
  };
  fs.writeFileSync(jsonPath, JSON.stringify(jsonPayload, null, 2), 'utf8');

  return { fileName: spec.xlsxFile, totalRows, updatedAt };
}

function ensureUsersWorkbookHasMeta() {
  const usersXlsxPath = path.join(DATA_DIR, 'users.xlsx');
  if (!fs.existsSync(usersXlsxPath)) return;
  const wb = XLSX.readFile(usersXlsxPath);
  if (wb.SheetNames.some((n) => String(n).toLowerCase() === '_meta')) {
    return;
  }
  const usersRows = wb.Sheets['Users'] ? XLSX.utils.sheet_to_json(wb.Sheets['Users'], { defval: '' }) : [];
  let maxMs = 0;
  let maxIso = '';
  for (const r of usersRows) {
    const ts = String(r.updatedAt || r.createdAt || '').trim();
    const ms = Date.parse(ts);
    if (Number.isFinite(ms) && ms > maxMs) {
      maxMs = ms;
      maxIso = ts;
    }
  }
  const stamp = maxIso || '2026-11-29T02:32:00.000Z';
  const metaWs = XLSX.utils.json_to_sheet(
    [
      { key: 'domain', value: 'users' },
      { key: 'fileName', value: 'users.xlsx' },
      { key: 'rowCount', value: usersRows.length },
      { key: 'updatedAt', value: stamp }
    ],
    { header: ['key', 'value'] }
  );
  XLSX.utils.book_append_sheet(wb, metaWs, '_Meta');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  fs.writeFileSync(usersXlsxPath, buf);
  console.log(`Stamped _Meta on data/users.xlsx (updatedAt=${stamp}, users=${usersRows.length})`);
}

async function main() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  for (const domain of ['stories', 'reels', 'lessons']) {
    const url = `${WORKER_BASE}/api/database/bundle?domain=${encodeURIComponent(domain)}&t=${Date.now()}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${domain} from ${WORKER_BASE}: HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data || !data.success || !data.sheets) {
      throw new Error(`Invalid bundle payload for ${domain}`);
    }
    const existingTs = readExistingJsonTimestamp(path.join(DATA_DIR, DOMAIN_SPECS[domain].jsonFile));
    const effectiveTs = String(data.updatedAt || existingTs || '');
    const written = writeDomainWorkbook(domain, data.sheets, effectiveTs);
    console.log(`Synced ${domain} -> data/${written.fileName} (${written.totalRows} rows, updatedAt=${written.updatedAt || 'none'})`);
  }

  const cfgRes = await fetch(`${WORKER_BASE}/api/site-config?t=${Date.now()}`, { cache: 'no-store' });
  if (cfgRes.ok) {
    const cfgJson = await cfgRes.json();
    const cfg = cfgJson && cfgJson.config ? cfgJson.config : null;
    if (cfg && typeof cfg === 'object') {
      const cfgPath = path.join(DATA_DIR, 'site-config.json');
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
      console.log(`Synced site-config -> data/site-config.json (updatedAt=${cfg.updatedAt || 'none'}, logo=${cfg.siteLogoUrl || 'default'})`);
    }
  }

  ensureUsersWorkbookHasMeta();
  console.log('LIVE_SYNC_COMPLETE');
}

main().catch((err) => {
  console.error('LIVE_SYNC_ERROR:', err);
  process.exit(1);
});
