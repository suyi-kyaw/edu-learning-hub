#!/usr/bin/env node
'use strict';

/**
 * Unified multi-portal static builder for JiedeEdu:
 *   - student -> dist-student/ (entry: index.html, also Capacitor mobile webDir)
 *   - teacher -> dist-teacher/ (entry: index.html from teacher.html, Teaching Slides hidden)
 *   - admin   -> dist-admin/   (entry: index.html from admin.html, all 12 backend pages)
 *
 * Usage:
 *   node scripts/build-apps.js                 (builds all 3)
 *   node scripts/build-apps.js --target=student
 *   node scripts/build-apps.js --target=teacher
 *   node scripts/build-apps.js --target=admin
 *
 * Leaves the root Cloudflare deployment (`wrangler.jsonc` / `src/index.ts`) untouched.
 * Never bundles private user/auth data, secrets, SQL scripts, or server source files.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_SITE_URL = 'https://jiede-edu.com';

const DATA_DENYLIST = new Set([
  'auth-store.json',
  'auth-secret.json',
  'users.json',
  'users.xlsx',
  'edu-hub-db-hsk2-reset.sql'
]);

const SHARED_CORE_FILES = [
  'style.css',
  'backend-config.js',
  'fast-auth.js',
  'auth-ui.js',
  'header.js',
  'footer.js',
  'audio-engine.js',
  'favicon.ico',
  'apple-touch-icon.png'
];

const SHARED_PARTIALS = [
  'header.html',
  'footer.html',
  'offline.html'
];

const STUDENT_CONFIG = {
  target: 'student',
  outDir: path.join(ROOT, 'dist-student'),
  htmlFiles: [
    'index.html',
    'subjects.html',
    'lessons.html',
    'lessons-adult.html',
    'lessons-kids.html',
    'story.html',
    'games.html',
    'games-embed.html',
    'reels.html',
    'mock-exam.html',
    'account.html',
    'offline.html',
    'header.html',
    'footer.html'
  ],
  coreFiles: [
    ...SHARED_CORE_FILES,
    'main.js',
    'lessons.js',
    'story.js',
    'story-scroll.js',
    'stroke-order-demo.js',
    'mock-exam.js',
    'sw.js',
    'manifest.json'
  ],
  vendorFiles: [
    'firebase-app.js',
    'hanzi-writer.min.js',
    'slide-exporter.js',
    'xlsx.full.min.js'
  ],
  flagSnippet: `<script>window.__JIEDE_APP_TARGET__ = 'student'; window.__JIEDE_MOBILE_APP__ = true;</script>`
};

const TEACHER_CONFIG = {
  target: 'teacher',
  outDir: path.join(ROOT, 'dist-teacher'),
  entrySource: 'teacher.html',
  partials: SHARED_PARTIALS,
  coreFiles: [
    ...SHARED_CORE_FILES,
    'mock-exam-manager.js',
    'teacher.js'
  ],
  vendorFiles: [
    'firebase-app.js',
    'hanzi-writer.min.js',
    'slide-exporter.js',
    'pdf-importer.js',
    'pptx-importer.js',
    'pdf.worker.min.mjs',
    'xlsx.full.min.js'
  ],
  flagSnippet: `<script>window.__JIEDE_APP_TARGET__ = 'teacher'; window.__JIEDE_HIDE_TEACHING_SLIDES__ = true;</script>`
};

const ADMIN_CONFIG = {
  target: 'admin',
  outDir: path.join(ROOT, 'dist-admin'),
  entrySource: 'admin.html',
  partials: SHARED_PARTIALS,
  coreFiles: [
    ...SHARED_CORE_FILES,
    'welcome-email-client.js',
    'mock-exam-manager.js',
    'admin.js'
  ],
  vendorFiles: [
    'firebase-app.js',
    'hanzi-writer.min.js',
    'slide-exporter.js',
    'pdf-importer.js',
    'pptx-importer.js',
    'pdf.worker.min.mjs',
    'xlsx.full.min.js'
  ],
  flagSnippet: `<script>window.__JIEDE_APP_TARGET__ = 'admin';</script>`
};

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFileIfExists(src, dest) {
  if (!fs.existsSync(src)) return false;
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  return true;
}

function copyDirRecursive(srcDir, destDir, filterFn) {
  if (!fs.existsSync(srcDir)) return;
  ensureDir(destDir);
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (filterFn && !filterFn(entry.name, srcPath, entry.isDirectory())) {
      continue;
    }
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath, filterFn);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function injectFlagsIntoHtml(html, flagSnippet) {
  if (html.includes('__JIEDE_APP_TARGET__')) {
    return html;
  }
  if (/<script[^>]*src=["']backend-config\.js/i.test(html)) {
    return html.replace(
      /(<script[^>]*src=["']backend-config\.js)/i,
      flagSnippet + '\n  $1'
    );
  }
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, '  ' + flagSnippet + '\n</head>');
  }
  return flagSnippet + '\n' + html;
}

function copySharedDataAndAssets(outDir) {
  copyDirRecursive(
    path.join(ROOT, 'data'),
    path.join(outDir, 'data'),
    (name, _srcPath, isDir) => {
      if (isDir) return true;
      return !DATA_DENYLIST.has(name.toLowerCase());
    }
  );
  copyDirRecursive(
    path.join(ROOT, 'assets'),
    path.join(outDir, 'assets'),
    (name, srcPath, isDir) => {
      // Workbook PDFs live on external hosting (https://www.jiede-edu.com/assets/documents/...)
      // so generated portal/mobile builds stay compact.
      if (isDir && name.toLowerCase() === 'documents' && path.dirname(srcPath) === path.join(ROOT, 'assets')) {
        return false;
      }
      return true;
    }
  );
}

function resetOutDir(outDir) {
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  ensureDir(outDir);
}

function buildStudent() {
  const cfg = STUDENT_CONFIG;
  resetOutDir(cfg.outDir);

  let htmlCount = 0;
  for (const file of cfg.htmlFiles) {
    const src = path.join(ROOT, file);
    if (!fs.existsSync(src)) continue;
    const raw = fs.readFileSync(src, 'utf8');
    const isPartial = file === 'header.html' || file === 'footer.html';
    const output = isPartial ? raw : injectFlagsIntoHtml(raw, cfg.flagSnippet);
    fs.writeFileSync(path.join(cfg.outDir, file), output, 'utf8');
    htmlCount++;
  }

  let coreCount = 0;
  for (const file of cfg.coreFiles) {
    if (copyFileIfExists(path.join(ROOT, file), path.join(cfg.outDir, file))) {
      coreCount++;
    }
  }

  let vendorCount = 0;
  for (const file of cfg.vendorFiles) {
    if (copyFileIfExists(path.join(ROOT, 'vendor', file), path.join(cfg.outDir, 'vendor', file))) {
      vendorCount++;
    }
  }

  copySharedDataAndAssets(cfg.outDir);

  console.log(
    `[build-apps] Built dist-student/ (${htmlCount} HTML pages, ${coreCount} core files, ${vendorCount} vendor scripts). Admin & Teacher portals excluded.`
  );
}

function buildPortal(cfg, transformEntryHtml) {
  resetOutDir(cfg.outDir);

  const entrySrcPath = path.join(ROOT, cfg.entrySource);
  let entryHtml = fs.readFileSync(entrySrcPath, 'utf8');
  if (typeof transformEntryHtml === 'function') {
    entryHtml = transformEntryHtml(entryHtml);
  }
  entryHtml = injectFlagsIntoHtml(entryHtml, cfg.flagSnippet);
  fs.writeFileSync(path.join(cfg.outDir, 'index.html'), entryHtml, 'utf8');

  let partialCount = 0;
  for (const file of cfg.partials) {
    if (copyFileIfExists(path.join(ROOT, file), path.join(cfg.outDir, file))) {
      partialCount++;
    }
  }

  let coreCount = 0;
  for (const file of cfg.coreFiles) {
    if (copyFileIfExists(path.join(ROOT, file), path.join(cfg.outDir, file))) {
      coreCount++;
    }
  }

  let vendorCount = 0;
  for (const file of cfg.vendorFiles) {
    if (copyFileIfExists(path.join(ROOT, 'vendor', file), path.join(cfg.outDir, 'vendor', file))) {
      vendorCount++;
    }
  }

  copySharedDataAndAssets(cfg.outDir);

  console.log(
    `[build-apps] Built dist-${cfg.target}/ (index.html from ${cfg.entrySource}, ${partialCount} partials, ${coreCount} core files, ${vendorCount} vendor scripts).`
  );
}

function buildTeacher() {
  buildPortal(TEACHER_CONFIG, (html) =>
    html.replace(/href="index\.html"/g, `href="${PUBLIC_SITE_URL}/"`)
  );
}

function buildAdmin() {
  buildPortal(ADMIN_CONFIG, (html) =>
    html
      .replace(/href="teacher\.html"/g, `href="${PUBLIC_SITE_URL}/teacher"`)
      .replace(/href="index\.html"/g, `href="${PUBLIC_SITE_URL}/"`)
  );
}

function parseTargetArg(argv) {
  const arg = argv.find((a) => a.startsWith('--target='));
  if (arg) return arg.split('=')[1].trim().toLowerCase();
  const idx = argv.indexOf('--target');
  if (idx >= 0 && argv[idx + 1]) return String(argv[idx + 1]).trim().toLowerCase();
  return 'all';
}

const target = parseTargetArg(process.argv.slice(2));
if (target === 'student') {
  buildStudent();
} else if (target === 'teacher') {
  buildTeacher();
} else if (target === 'admin') {
  buildAdmin();
} else if (target === 'all') {
  buildStudent();
  buildTeacher();
  buildAdmin();
} else {
  console.error(`[build-apps] Unknown target "${target}". Use student, teacher, admin, or all.`);
  process.exit(1);
}
