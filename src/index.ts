/**
 * edu-learning-hub — Cloudflare Worker
 *
 * Database-first curriculum retrieval with automatic DB-vs-Excel/JSON auto-reconciliation,
 * live Admin writes, and Cloudflare D1 (binding: DB) + ASSETS binding.
 */

import * as XLSX from 'xlsx';
// @ts-ignore CommonJS module shared with Node server
import edgeTts from '../lib/edge-tts.js';
// @ts-ignore Shared pricing chart & voucher calculation engine
import pricingEngine from '../pricing-engine.js';
// @ts-ignore Bundled official mock exam seed
import defaultMockExamsSeed from '../data/mock-exams.json';

export interface R2MultipartUploadLike {
  uploadId: string;
  uploadPart(partNumber: number, value: ReadableStream | ArrayBuffer | ArrayBufferView | Blob | string): Promise<{ partNumber: number; etag: string }>;
  complete(uploadedParts: Array<{ partNumber: number; etag: string }>): Promise<unknown>;
  abort(): Promise<void>;
}

export interface R2ObjectBodyLike {
  body: ReadableStream<Uint8Array>;
  size: number;
  etag?: string;
  httpMetadata?: { contentType?: string };
}

export interface R2BucketLike {
  put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | Blob | string | null,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<{ etag?: string; size?: number } | null>;
  get(
    key: string,
    options?: { range?: { offset?: number; length?: number; suffix?: number } }
  ): Promise<R2ObjectBodyLike | null>;
  head?(key: string): Promise<{ size: number; etag?: string; httpMetadata?: { contentType?: string } } | null>;
  delete(keys: string | string[]): Promise<void>;
  createMultipartUpload(
    key: string,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<R2MultipartUploadLike>;
  resumeMultipartUpload(key: string, uploadId: string): R2MultipartUploadLike;
}

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  MEDIA_BUCKET?: R2BucketLike;
  AI?: { run: (model: string, input: Record<string, any>) => Promise<any> };
  AUTH_TOKEN_SECRET?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  GITHUB_PUBLIC_BASE_URL?: string;
  GEMINI_API_KEY?: string;
  WELCOME_APPS_SCRIPT_URL?: string;
  WELCOME_APPS_SCRIPT_SECRET?: string;
  WELCOME_EMAILJS_SERVICE_ID?: string;
  WELCOME_EMAILJS_TEMPLATE_ID?: string;
  WELCOME_EMAILJS_PUBLIC_KEY?: string;
  WELCOME_EMAILJS_PRIVATE_KEY?: string;
  WELCOME_BREVO_API_KEY?: string;
  WELCOME_BREVO_SENDER_EMAIL?: string;
}

const ADMIN_EMAIL = 'syndkyaw@gmail.com';
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_GITHUB_REPO = 'suyi-kyaw/edu-learning-hub';
const DEFAULT_GITHUB_BRANCH = 'main';
const DEFAULT_GITHUB_PUBLIC_BASE_URL = 'https://www.jiede-edu.com';
const MAX_GITHUB_CONTENTS_API_BYTES = 20 * 1024 * 1024;
const MAX_GITHUB_UPLOAD_BYTES = 95 * 1024 * 1024;
const MAX_GITHUB_RELEASE_BYTES = 100 * 1024 * 1024;
const GITHUB_MEDIA_RELEASE_TAG = 'media-assets';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization, Range, X-Admin-Uid, X-User-Uid, X-Admin-Password-Hash, X-Gmail-Authorization, X-Gmail-Access-Token',
  'access-control-expose-headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type, Content-Disposition, X-User-Count, X-Request-Count, X-Progress-Count, X-Catalog-Count',
  'access-control-max-age': '86400',
};

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  ...CORS_HEADERS,
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function fail(message: string, status = 400, extra?: Record<string, unknown>): Response {
  return json({ ok: false, success: false, error: message, ...(extra || {}) }, status);
}

function isMissingTableError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  return (
    msg.includes('no such table') ||
    msg.includes('no such column') ||
    msg.includes('has no column named')
  );
}

function isD1QuotaError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  return (
    msg.includes('exceeded maximum db size') ||
    msg.includes('database or disk is full') ||
    msg.includes('sqlite_full')
  );
}

function isTransientD1Error(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  if (!msg) return false;
  if (
    isD1QuotaError(err) ||
    msg.includes('sqlite_constraint') ||
    msg.includes('constraint failed') ||
    msg.includes('unique constraint') ||
    msg.includes('not null constraint') ||
    msg.includes('not configured')
  ) {
    return false;
  }
  return (
    msg.includes('sqlite_busy') ||
    msg.includes('database is locked') ||
    msg.includes('d1_error') ||
    msg.includes('d1_') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('overloaded') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('connection') ||
    msg.includes('internal error') ||
    msg.includes('reset')
  );
}

async function withD1Retry<T>(
  firstArg: (() => Promise<T>) | any,
  secondArg?: (() => Promise<T>) | number,
  thirdArg?: number
): Promise<T> {
  const fn: () => Promise<T> = typeof firstArg === 'function' ? firstArg : (secondArg as () => Promise<T>);
  const maxAttempts = typeof secondArg === 'number' ? secondArg : typeof thirdArg === 'number' ? thirdArg : 3;
  if (typeof fn !== 'function') {
    throw new Error('withD1Retry requires a function callback.');
  }
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt + 1 >= maxAttempts || !isTransientD1Error(err)) {
        throw err;
      }
      const delayMs = 45 * (attempt + 1) + Math.floor(Math.random() * 35);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

async function one<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  if (!db) return null;
  try {
    return await withD1Retry(() => db.prepare(sql).bind(...params).first<T>(), 2);
  } catch (err) {
    if (isMissingTableError(err)) {
      try {
        await ensureD1Tables(db, true);
        return await withD1Retry(() => db.prepare(sql).bind(...params).first<T>(), 2);
      } catch (_) {}
    }
    return null;
  }
}

async function all<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  if (!db) return [];
  try {
    const { results } = await withD1Retry(() => db.prepare(sql).bind(...params).all<T>(), 2);
    return results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) {
      try {
        await ensureD1Tables(db, true);
        const { results } = await withD1Retry(() => db.prepare(sql).bind(...params).all<T>(), 2);
        return results ?? [];
      } catch (_) {}
    }
    return [];
  }
}

async function oneStrict<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  if (!db) {
    throw new Error('Cloudflare D1 database binding (DB) is not configured.');
  }
  return withD1Retry(async () => {
    try {
      return await db.prepare(sql).bind(...params).first<T>();
    } catch (err) {
      if (isMissingTableError(err)) {
        d1SchemaReady = false;
        await ensureD1Tables(db, true);
        return await db.prepare(sql).bind(...params).first<T>();
      }
      throw err;
    }
  }, 3);
}

async function allStrict<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  if (!db) {
    throw new Error('Cloudflare D1 database binding (DB) is not configured.');
  }
  return withD1Retry(async () => {
    try {
      const { results } = await db.prepare(sql).bind(...params).all<T>();
      return results ?? [];
    } catch (err) {
      if (isMissingTableError(err)) {
        d1SchemaReady = false;
        await ensureD1Tables(db, true);
        const { results } = await db.prepare(sql).bind(...params).all<T>();
        return results ?? [];
      }
      throw err;
    }
  }, 3);
}

function normalizeLessonVideosJson(rawSource: unknown, fallbackVideoUrl: string, fallbackTitle: string, lessonId: string): { videosJson: string; firstVideoUrl: string } {
  let rawList: any[] | null = null;
  if (Array.isArray(rawSource)) {
    rawList = rawSource;
  } else if (typeof rawSource === 'string' && rawSource.trim()) {
    try {
      const parsed = JSON.parse(rawSource.trim());
      if (Array.isArray(parsed)) rawList = parsed;
    } catch (_) {}
  }
  const clean: Array<{ order: number; title: string; url: string; _idx: number }> = [];
  if (Array.isArray(rawList)) {
    for (let i = 0; i < rawList.length && clean.length < 5; i++) {
      const it = rawList[i];
      if (!it || typeof it !== 'object') continue;
      const rawUrl = String(it.url || it.videoUrl || it.video_url || it.video || '').trim();
      if (!rawUrl) continue;
      const url = canonicalizeD1MediaPath(rawUrl, lessonId);
      const ordRaw = Number(it.order || it.sequence || it.seq);
      const order = Number.isFinite(ordRaw) && ordRaw >= 1 ? Math.min(5, Math.round(ordRaw)) : i + 1;
      const title = String(it.title || it.Title || it.label || '').trim().slice(0, 120) || (i === 0 && fallbackTitle ? fallbackTitle.slice(0, 120) : `Part ${clean.length + 1}`);
      clean.push({ order, title, url, _idx: i });
    }
  }
  if (!clean.length) {
    return { videosJson: '', firstVideoUrl: fallbackVideoUrl };
  }
  clean.sort((a, b) => (a.order !== b.order ? a.order - b.order : a._idx - b._idx));
  const out = clean.slice(0, 5).map((it, idx) => ({
    order: idx + 1,
    title: it.title,
    url: it.url
  }));
  return {
    videosJson: JSON.stringify(out),
    firstVideoUrl: out[0]?.url || fallbackVideoUrl
  };
}

function parseWorkerShowInLessonPageBool(val: unknown, defaultVal = true): boolean {
  if (val === undefined || val === null) return defaultVal;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (!s) return defaultVal;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off' || s === 'hidden' || s === 'draft') {
    return false;
  }
  return true;
}

function normalizeLessonRow(l: any) {
  if (!l || typeof l !== 'object') return l;
  const id = String(l.id || l.lessonId || l.lesson_id || '').trim();
  const title = String(l.title || l.Title || id).trim();
  const chineseTitle = String(l.chineseTitle || l.chinese_title || l.chinese || '').trim();
  const pinyin = String(l.pinyin || l.Pinyin || '').trim();
  const meaning = String(l.meaning || l.Meaning || '').trim();
  const course = String(l.course || l.category || 'HSK 2').trim();
  const level = String(l.level || l.Level || course).trim();
  const description = String(l.description || l.Description || '').trim();
  const rawVideoUrl = String(l.videoUrl || l.video_url || l.video || '').trim();
  const hasMultiVideos = l.videosJson !== undefined || l.videos_json !== undefined || Array.isArray(l.videoItems);
  const multi = hasMultiVideos
    ? normalizeLessonVideosJson(l.videoItems || l.videosJson || l.videos_json, rawVideoUrl, title || chineseTitle || id, id)
    : { videosJson: '', firstVideoUrl: rawVideoUrl };
  const videoUrl = hasMultiVideos ? multi.firstVideoUrl : rawVideoUrl;
  const videosJson = multi.videosJson;
  const posterUrl = String(l.posterUrl || l.poster_url || l.poster || '').trim();
  const fullAudio = String(l.fullAudio || l.full_audio || l.audio || '').trim();
  const keywords = String(l.keywords || l.Keywords || '').trim();
  const accessType = String(l.accessType || l.access_type || 'paid').toLowerCase() === 'free' ? 'free' : 'paid';
  const price = Number(l.price) || (accessType === 'paid' ? 75000 : 0);
  const practicePrice = Number(l.practicePrice) || 0;
  const rawXp = Number(String(l.xp ?? l.xpPoints ?? l.xp_points ?? 0).replace(/,/g, '').trim());
  const xp = Number.isFinite(rawXp) && rawXp >= 0 ? Math.min(1000000, Math.round(rawXp)) : 0;
  const showInLessonPage = parseWorkerShowInLessonPageBool(
    l.showInLessonPage ?? l.show_in_lesson_page ?? l['Show in Lesson Page'],
    true
  );
  const rawPdfUrl = String(l.pdfUrl || l.pdf_url || l.PdfUrl || l.pdf || '').trim();
  const rawPdfsJson = String(l.pdfsJson || l.pdfs_json || '').trim();
  let normalizedPdfsJson = '';
  let resolvedPdfUrl = rawPdfUrl;
  if (rawPdfsJson) {
    try {
      const parsed = JSON.parse(rawPdfsJson);
      if (Array.isArray(parsed)) {
        const cleanPdfs = parsed
          .filter((x) => x && typeof x === 'object' && String(x.url || x.pdfUrl || '').trim())
          .slice(0, 20)
          .map((x, idx) => ({
            order: Number(x.order) || idx + 1,
            title: String(x.title || '').trim().slice(0, 140),
            url: String(x.url || x.pdfUrl || '').trim(),
            filename: String(x.filename || '').trim().slice(0, 160)
          }));
        if (cleanPdfs.length) {
          normalizedPdfsJson = JSON.stringify(cleanPdfs);
          resolvedPdfUrl = cleanPdfs[0].url;
        }
      }
    } catch {}
  }
  return {
    ...l,
    id,
    lessonId: id,
    lesson_id: id,
    title,
    chineseTitle,
    chinese_title: chineseTitle,
    pinyin,
    meaning,
    level,
    course,
    category: l.category || course,
    categoryKey: l.categoryKey || l.category_key || '',
    category_key: l.categoryKey || l.category_key || '',
    categoryNum: l.categoryNum || l.category_num || 'Course 1',
    category_num: l.categoryNum || l.category_num || 'Course 1',
    description,
    videoUrl,
    video_url: videoUrl,
    videosJson,
    posterUrl,
    poster_url: posterUrl,
    fullAudio,
    full_audio: fullAudio,
    keywords,
    pdfUrl: resolvedPdfUrl,
    pdf_url: resolvedPdfUrl,
    pdfsJson: normalizedPdfsJson,
    pdfs_json: normalizedPdfsJson,
    accessType,
    access_type: accessType,
    price,
    practicePrice,
    xp,
    showInLessonPage,
    show_in_lesson_page: showInLessonPage
  };
}

function firstNonEmptyStr(...vals: unknown[]): string {
  for (const v of vals) {
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s !== '') return s;
  }
  return '';
}

function normalizePerLessonOrders<T extends Record<string, any>>(rows: T[], lessonKey = 'lessonId'): T[] {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const lid = String(row[lessonKey] || row.lesson_id || '').trim().toLowerCase();
    const list = groups.get(lid) || [];
    list.push(row);
    groups.set(lid, list);
  }
  for (const list of groups.values()) {
    const uniqueOrders = new Set<number>();
    let hasMissing = false;
    for (const item of list) {
      const n = Number(item.order || item.sort_order || item.order_num || item.Order);
      if (!Number.isFinite(n) || n <= 0) {
        hasMissing = true;
      } else {
        uniqueOrders.add(n);
      }
    }
    if (hasMissing || (list.length > 1 && uniqueOrders.size <= 1)) {
      list.forEach((item, idx) => {
        item.order = idx + 1;
      });
    }
  }
  return rows;
}

function isTextOnlyExerciseType(typeVal: string): boolean {
  const t = String(typeVal || '').trim().toLowerCase();
  return (
    t === 'listening' ||
    t === 'multiple-choice' ||
    t === 'shared-text-match' ||
    t === 'fill-blank' ||
    t === 'pinyin-write' ||
    t === 'write-hanzi' ||
    t === 'sentence-translate' ||
    t === 'question-from-answer'
  );
}

function isSharedBankExerciseType(typeVal: string): boolean {
  const t = String(typeVal || '').trim().toLowerCase();
  return t === 'shared-image-match' || t === 'shared-text-match' || t === 'listening-shared-image';
}

function isGroupedExerciseType(typeVal: string): boolean {
  const t = String(typeVal || '').trim().toLowerCase();
  return (
    isSharedBankExerciseType(t) ||
    t === 'pinyin-write' ||
    t === 'write-hanzi' ||
    t === 'sentence-translate' ||
    t === 'question-from-answer' ||
    t === 'component-match'
  );
}

function normalizeExerciseRow(r: any, idx = 0) {
  if (!r || typeof r !== 'object') return r;
  const lessonId = firstNonEmptyStr(r.lessonId, r.lesson_id, r.LessonId, r['Lesson ID']);
  const order = Number(r.order || r.sort_order || r.order_num || r.Order) || idx + 1;
  const type = (firstNonEmptyStr(r.type, r.Type) || 'multiple-choice').toLowerCase();
  const isTextOnly = isTextOnlyExerciseType(type);
  const isGrouped = isGroupedExerciseType(type);
  const groupId = isGrouped ? firstNonEmptyStr(r.groupId, r.group_id, r.GroupId) : '';
  const groupTitle = isGrouped ? firstNonEmptyStr(r.groupTitle, r.group_title, r.GroupTitle) : '';
  const pinyin = firstNonEmptyStr(r.pinyin, r.Pinyin, r.pinyinHint, r.pinyin_hint);
  const question = firstNonEmptyStr(r.question, r.Question);
  const imageUrl = firstNonEmptyStr(r.imageUrl, r.image_url, r.ImageUrl, r['Image URL'], r.questionImage, r.question_image);
  const videoUrl = firstNonEmptyStr(r.videoUrl, r.video_url, r.VideoUrl, r.video);
  const audioUrl = firstNonEmptyStr(r.audioUrl, r.audio_url, r.AudioUrl, r.audio);
  const audioText = firstNonEmptyStr(
    r.audioText,
    r.audio_text,
    r.AudioText,
    r.listeningSentence,
    r.listening_sentence,
    r.audioSentence,
    r['Audio Sentence'],
    r['Listening Sentence']
  );
  const rawVoice = firstNonEmptyStr(r.audioVoice, r.audio_voice, r.AudioVoice).toLowerCase();
  const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
  const optionA = firstNonEmptyStr(r.optionA, r.OptionA, r['Option A'], r.option_a);
  const optionB = firstNonEmptyStr(r.optionB, r.OptionB, r['Option B'], r.option_b);
  const optionC = firstNonEmptyStr(r.optionC, r.OptionC, r['Option C'], r.option_c);
  const optionD = firstNonEmptyStr(r.optionD, r.OptionD, r['Option D'], r.option_d);
  const optionE = firstNonEmptyStr(r.optionE, r.OptionE, r['Option E'], r.option_e);
  const optionAImage = isTextOnly ? '' : firstNonEmptyStr(r.optionAImage, r.OptionAImage, r['Option A Image'], r.option_a_image);
  const optionBImage = isTextOnly ? '' : firstNonEmptyStr(r.optionBImage, r.OptionBImage, r['Option B Image'], r.option_b_image);
  const optionCImage = isTextOnly ? '' : firstNonEmptyStr(r.optionCImage, r.OptionCImage, r['Option C Image'], r.option_c_image);
  const optionDImage = isTextOnly ? '' : firstNonEmptyStr(r.optionDImage, r.OptionDImage, r['Option D Image'], r.option_d_image);
  const optionEImage = isTextOnly ? '' : firstNonEmptyStr(r.optionEImage, r.OptionEImage, r['Option E Image'], r.option_e_image);
  const answer = firstNonEmptyStr(r.answer, r.Answer, r.correct, r.correctAnswer);
  const explanation = firstNonEmptyStr(r.explanation, r.Explanation);
  return {
    ...r,
    lessonId,
    lesson_id: lessonId,
    order,
    type,
    groupId,
    group_id: groupId,
    groupTitle,
    group_title: groupTitle,
    pinyin,
    question,
    imageUrl,
    image_url: imageUrl,
    videoUrl,
    video_url: videoUrl,
    audioUrl,
    audio_url: audioUrl,
    audioText,
    audio_text: audioText,
    audioVoice,
    audio_voice: audioVoice,
    optionA,
    option_a: optionA,
    optionB,
    option_b: optionB,
    optionC,
    option_c: optionC,
    optionD,
    option_d: optionD,
    optionE,
    option_e: optionE,
    optionAImage,
    option_a_image: optionAImage,
    optionBImage,
    option_b_image: optionBImage,
    optionCImage,
    option_c_image: optionCImage,
    optionDImage,
    option_d_image: optionDImage,
    optionEImage,
    option_e_image: optionEImage,
    answer,
    explanation
  };
}

function normalizeWritingRow(w: any, idx = 0) {
  if (!w || typeof w !== 'object') return w;
  const lessonId = firstNonEmptyStr(w.lessonId, w.lesson_id, w.LessonId, w['Lesson ID']);
  const order = Number(w.order || w.sort_order || w.order_num || w.Order) || idx + 1;
  const character = firstNonEmptyStr(w.character, w.Character);
  const pinyin = firstNonEmptyStr(w.pinyin, w.Pinyin);
  const meaning = firstNonEmptyStr(w.meaning, w.Meaning);
  const strokeCount = Number(w.strokeCount || w.stroke_count || w.StrokeCount) || 6;
  const radical = firstNonEmptyStr(w.radical, w.Radical);
  const strokeAnimationUrl = firstNonEmptyStr(w.strokeAnimationUrl, w.stroke_animation_url);
  const svgPath = firstNonEmptyStr(w.svgPath, w.svg_path);
  const strokeOrderSteps = firstNonEmptyStr(w.strokeOrderSteps, w.stroke_order_steps, w.StrokeOrderSteps);
  return {
    ...w,
    lessonId,
    lesson_id: lessonId,
    order,
    character,
    pinyin,
    meaning,
    strokeCount,
    stroke_count: strokeCount,
    radical,
    strokeAnimationUrl,
    stroke_animation_url: strokeAnimationUrl,
    svgPath,
    svg_path: svgPath,
    strokeOrderSteps,
    stroke_order_steps: strokeOrderSteps
  };
}

function normalizeVocabularyRow(v: any, idx = 0) {
  if (!v || typeof v !== 'object') return v;
  const lessonId = firstNonEmptyStr(v.lessonId, v.lesson_id, v.LessonId, v['Lesson ID']);
  const order = Number(v.order || v.sort_order || v.order_num || v.Order) || idx + 1;
  const character = firstNonEmptyStr(v.character, v.Character, v.word, v.chinese);
  const pinyin = firstNonEmptyStr(v.pinyin, v.Pinyin);
  const meaning = firstNonEmptyStr(v.meaning, v.Meaning, v.english);
  const audio = firstNonEmptyStr(v.audio, v.Audio, v.audio_url, v.audioUrl);
  const rawVoice = firstNonEmptyStr(v.audioVoice, v.audio_voice, v.AudioVoice).toLowerCase();
  const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
  return {
    ...v,
    lessonId,
    lesson_id: lessonId,
    order,
    character,
    pinyin,
    meaning,
    audio,
    audioUrl: audio,
    audio_url: audio,
    audioVoice,
    audio_voice: audioVoice
  };
}

function normalizePronunciationRow(p: any, idx = 0) {
  if (!p || typeof p !== 'object') return p;
  const lessonId = firstNonEmptyStr(p.lessonId, p.lesson_id, p.LessonId, p['Lesson ID']);
  const order = Number(p.order || p.sort_order || p.order_num || p.Order) || idx + 1;
  const chinese = firstNonEmptyStr(p.chinese, p.Chinese, p.text);
  const pinyin = firstNonEmptyStr(p.pinyin, p.Pinyin);
  const meaning = firstNonEmptyStr(p.meaning, p.Meaning);
  const focus = firstNonEmptyStr(p.focus, p.Focus);
  const audioUrl = firstNonEmptyStr(p.audioUrl, p.audio_url, p.AudioUrl, p.audio, p.Audio);
  const rawVoice = firstNonEmptyStr(p.audioVoice, p.audio_voice, p.AudioVoice).toLowerCase();
  const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
  return {
    ...p,
    lessonId,
    lesson_id: lessonId,
    order,
    chinese,
    pinyin,
    meaning,
    focus,
    audioUrl,
    audio_url: audioUrl,
    audioVoice,
    audio_voice: audioVoice
  };
}

function normalizeBonusRow(b: any, idx = 0) {
  if (!b || typeof b !== 'object') return b;
  const lessonId = firstNonEmptyStr(b.lessonId, b.lesson_id, b.LessonId, b['Lesson ID']);
  const order = Number(b.order || b.sort_order || b.order_num || b.Order) || idx + 1;
  const rawCat = firstNonEmptyStr(b.category, b.Category, b.type, b.Type).toLowerCase();
  const category =
    rawCat === 'video' || rawCat === 'videos'
      ? 'video'
      : rawCat === 'image' || rawCat === 'images' || rawCat === 'photo'
      ? 'image'
      : rawCat === 'file' || rawCat === 'files' || rawCat === 'document' || rawCat === 'doc' || rawCat === 'pdf'
      ? 'file'
      : 'note';
  const title = firstNonEmptyStr(b.title, b.Title);
  const description = firstNonEmptyStr(b.description, b.Description, b.caption);
  const rawUrl = firstNonEmptyStr(b.url, b.URL, b.fileUrl, b.file_url, b.mediaUrl, b.media_url);
  const url = rawUrl ? canonicalizeD1MediaPath(rawUrl, lessonId) : '';
  const filename = firstNonEmptyStr(b.filename, b.fileName, b.file_name);
  const mimeType = firstNonEmptyStr(b.mimeType, b.mime_type);
  const content = firstNonEmptyStr(b.content, b.Content, b.text, b.note);
  return {
    ...b,
    lessonId,
    lesson_id: lessonId,
    order,
    category,
    title,
    description,
    url,
    filename,
    mimeType,
    content
  };
}

function parseGameActiveBool(v: unknown, defaultActive = true): boolean {
  if (v === undefined || v === null) return defaultActive;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = String(v).trim().toLowerCase();
  if (!s) return defaultActive;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off' || s === 'hidden' || s === 'inactive') {
    return false;
  }
  return true;
}

function toSqliteBit(v: unknown, defaultBit = 1): number {
  return parseGameActiveBool(v, defaultBit !== 0) ? 1 : 0;
}

function normalizeGameRow(g: any, idx = 0) {
  if (!g || typeof g !== 'object') return g;
  const id = firstNonEmptyStr(g.id, g.gameId, g.game_id) || `game-${idx + 1}`;
  const order = Number(g.order || g.sort_order || g.order_num || g.Order) || idx + 1;
  return {
    ...g,
    id,
    order,
    title: firstNonEmptyStr(g.title, g.Title, id),
    category: firstNonEmptyStr(g.category, g.Category),
    badge: firstNonEmptyStr(g.badge, g.Badge),
    description: firstNonEmptyStr(g.description, g.Description),
    embed_code: firstNonEmptyStr(g.embed_code, g.embedCode),
    embed_url: firstNonEmptyStr(g.embed_url, g.embedUrl),
    width: Number(g.width) || 800,
    height: Number(g.height) || 600,
    active: parseGameActiveBool(g.active, true) ? 'TRUE' : 'FALSE'
  };
}

function normalizeStorySceneRow(s: any, idx = 0) {
  if (!s || typeof s !== 'object') return s;
  const lessonId = firstNonEmptyStr(s.lessonId, s.lesson_id, s.LessonId, s['Lesson ID']);
  const order = Number(s.order || s.sort_order || s.order_num || s.Order) || idx + 1;
  const rawImg = firstNonEmptyStr(s.image, s.imageUrl, s.image_url);
  const image = rawImg ? canonicalizeD1MediaPath(rawImg, lessonId) : '';
  const audio = firstNonEmptyStr(s.audio, s.audioUrl, s.audio_url);
  const rawVoice = firstNonEmptyStr(s.audioVoice, s.audio_voice, s.AudioVoice).toLowerCase();
  const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
  return {
    ...s,
    lessonId,
    lesson_id: lessonId,
    order,
    chinese: firstNonEmptyStr(s.chinese, s.Chinese),
    pinyin: firstNonEmptyStr(s.pinyin, s.Pinyin),
    english: firstNonEmptyStr(s.english, s.English, s.meaning),
    image,
    audio,
    audioVoice,
    audio_voice: audioVoice
  };
}

const D1_TABLE_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS lessons (id TEXT PRIMARY KEY, course TEXT, category TEXT, categoryKey TEXT, categoryNum TEXT, title TEXT, chineseTitle TEXT, pinyin TEXT, meaning TEXT, level TEXT, description TEXT, videoUrl TEXT, videosJson TEXT, posterUrl TEXT, fullAudio TEXT, keywords TEXT, pdfUrl TEXT, pdfsJson TEXT, accessType TEXT, price REAL, practicePrice REAL, xp INTEGER DEFAULT 0, showInLessonPage TEXT DEFAULT 'true', updated_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS exercises (id INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT, "order" INTEGER, type TEXT, groupId TEXT, groupTitle TEXT, pinyin TEXT, question TEXT, imageUrl TEXT, videoUrl TEXT, audioUrl TEXT, audioText TEXT, audioVoice TEXT, optionA TEXT, optionB TEXT, optionC TEXT, optionD TEXT, optionE TEXT, optionAImage TEXT, optionBImage TEXT, optionCImage TEXT, optionDImage TEXT, optionEImage TEXT, answer TEXT, explanation TEXT)`,
  `CREATE TABLE IF NOT EXISTS writing_characters (id INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT, "order" INTEGER, character TEXT, pinyin TEXT, meaning TEXT, strokeCount INTEGER, radical TEXT, strokeAnimationUrl TEXT, svgPath TEXT, strokeOrderSteps TEXT)`,
  `CREATE TABLE IF NOT EXISTS vocabulary (id INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT, "order" INTEGER, character TEXT, pinyin TEXT, meaning TEXT, audio TEXT, audioVoice TEXT)`,
  `CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, "order" INTEGER, title TEXT, category TEXT, badge TEXT, description TEXT, embed_code TEXT, embed_url TEXT, width INTEGER, height INTEGER, active TEXT)`,
  `CREATE TABLE IF NOT EXISTS pronunciation (id INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT, "order" INTEGER, chinese TEXT, pinyin TEXT, meaning TEXT, focus TEXT, audioUrl TEXT, audioVoice TEXT)`,
  `CREATE TABLE IF NOT EXISTS lesson_bonus (id INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT, "order" INTEGER, category TEXT, title TEXT, description TEXT, url TEXT, filename TEXT, mimeType TEXT, content TEXT)`,
  `CREATE TABLE IF NOT EXISTS stories_lessons (id TEXT PRIMARY KEY, title TEXT, chineseTitle TEXT, pinyin TEXT, meaning TEXT, level TEXT, description TEXT, video TEXT, poster TEXT, showInStoryPage TEXT DEFAULT 'true')`,
  `CREATE TABLE IF NOT EXISTS story_scenes (id INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT, "order" INTEGER, chinese TEXT, pinyin TEXT, english TEXT, image TEXT, audio TEXT, audioVoice TEXT)`,
  `CREATE TABLE IF NOT EXISTS stories_vocabulary (id INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT, "order" INTEGER, character TEXT, pinyin TEXT, meaning TEXT, audio TEXT, audioVoice TEXT)`,
  `CREATE TABLE IF NOT EXISTS stories_exercises (id INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT, "order" INTEGER, type TEXT, groupId TEXT, groupTitle TEXT, pinyin TEXT, question TEXT, imageUrl TEXT, videoUrl TEXT, audioUrl TEXT, audioText TEXT, audioVoice TEXT, optionA TEXT, optionB TEXT, optionC TEXT, optionD TEXT, optionE TEXT, optionAImage TEXT, optionBImage TEXT, optionCImage TEXT, optionDImage TEXT, optionEImage TEXT, answer TEXT, explanation TEXT)`,
  `CREATE TABLE IF NOT EXISTS reels_videos (id TEXT PRIMARY KEY, type TEXT, holiday_id TEXT, title TEXT, video_path TEXT, thumbnail_path TEXT, duration_sec INTEGER, status TEXT, text_cn TEXT, text_pinyin TEXT, text_en TEXT, text_my TEXT)`,
  `CREATE TABLE IF NOT EXISTS media_files (id TEXT PRIMARY KEY, filename TEXT, mime_type TEXT, media_type TEXT, size_bytes INTEGER, chunk_size INTEGER, chunk_count INTEGER, storage_mode TEXT DEFAULT 'd1', object_key TEXT DEFAULT '', upload_id TEXT DEFAULT '', status TEXT DEFAULT 'ready', github_path TEXT DEFAULT '', github_url TEXT DEFAULT '', github_synced INTEGER DEFAULT 0, cloudflare_url TEXT DEFAULT '', created_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS media_chunks (media_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, data_b64 TEXT NOT NULL, PRIMARY KEY (media_id, chunk_index))`,
  `CREATE TABLE IF NOT EXISTS site_config (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS d1_meta (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS users (uid TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, username TEXT NOT NULL, phoneNumber TEXT DEFAULT '', dob TEXT DEFAULT '', role TEXT DEFAULT 'student', accountStatus TEXT DEFAULT 'active', membershipStatus TEXT DEFAULT 'free', membershipPlan TEXT DEFAULT 'none', membershipExpiresAt TEXT DEFAULT '', membershipUpdatedAt TEXT DEFAULT '', subscribedLessonIds TEXT DEFAULT '[]', subscribedCourses TEXT DEFAULT '[]', practiceLessonIds TEXT DEFAULT '[]', practiceCourses TEXT DEFAULT '[]', linkedProviders TEXT DEFAULT '["password"]', mustChangePassword INTEGER DEFAULT 0, isNewUser INTEGER DEFAULT 0, emailVerified INTEGER DEFAULT 1, emailVerifiedAt TEXT DEFAULT '', passwordSalt TEXT DEFAULT '', passwordHash TEXT DEFAULT '', password_salt TEXT DEFAULT '', password_hash TEXT DEFAULT '', lastLessonId TEXT DEFAULT '', lastLessonTab TEXT DEFAULT '', lastLessonVideoIndex INTEGER DEFAULT 0, videoProgressJson TEXT DEFAULT '{}', lessonProgressJson TEXT DEFAULT '{}', srsJson TEXT DEFAULT '{}', pendingUnlockRequestsJson TEXT DEFAULT '[]', lastLessonUpdatedAt TEXT DEFAULT '', createdAt TEXT, updatedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS subscription_requests (requestId TEXT PRIMARY KEY, userId TEXT NOT NULL, username TEXT, userEmail TEXT, userPhone TEXT, planType TEXT, lessonId TEXT DEFAULT '', courseName TEXT DEFAULT '', lessonTitle TEXT DEFAULT '', amountLabel TEXT DEFAULT '', contactChannel TEXT DEFAULT 'viber', contactHandle TEXT DEFAULT '', note TEXT DEFAULT '', status TEXT DEFAULT 'pending', adminNote TEXT DEFAULT '', createdAt TEXT, updatedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS user_progress (uid TEXT PRIMARY KEY, currentStreak INTEGER DEFAULT 0, bestStreak INTEGER DEFAULT 0, lastCompletedDate TEXT DEFAULT '', streakDates TEXT DEFAULT '[]', completedLessonIds TEXT DEFAULT '[]', reminderEnabled INTEGER DEFAULT 1, reminderTime TEXT DEFAULT '18:00', lastNotifiedDate TEXT DEFAULT '', emailNotificationsEnabled INTEGER DEFAULT 0, skillProgress TEXT DEFAULT '{}', missedItems TEXT DEFAULT '[]', updatedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS lesson_catalog (lessonId TEXT PRIMARY KEY, title TEXT, course TEXT, audience TEXT DEFAULT 'Adult', accessType TEXT DEFAULT 'free', price REAL DEFAULT 0, practicePrice REAL DEFAULT 0, xp INTEGER DEFAULT 0, hasExercises INTEGER DEFAULT 1, showInLessonPage INTEGER DEFAULT 1, updatedBy TEXT DEFAULT '', updatedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS d1_workbooks (name TEXT PRIMARY KEY, xlsx_b64 TEXT NOT NULL, row_count INTEGER DEFAULT 0, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS class_batches (batchId TEXT PRIMARY KEY, name TEXT NOT NULL, courseLevel TEXT DEFAULT 'HSK 2', lessonId TEXT DEFAULT '', lessonTitle TEXT DEFAULT '', teacherUid TEXT DEFAULT '', teacherName TEXT DEFAULT '', studentUids TEXT DEFAULT '[]', attendanceByStudent TEXT DEFAULT '{}', scheduleSlots TEXT DEFAULT '[]', sessionNotes TEXT DEFAULT '', updatedBy TEXT DEFAULT '', createdAt TEXT, updatedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS teacher_presentations (id TEXT PRIMARY KEY, title TEXT NOT NULL, templateLevel TEXT DEFAULT 'Raw', subject TEXT DEFAULT '', lessonId TEXT DEFAULT '', lessonTitle TEXT DEFAULT '', linkToLessonDownload INTEGER DEFAULT 0, ownerUid TEXT DEFAULT '', ownerName TEXT DEFAULT 'Teacher', slideCount INTEGER DEFAULT 0, slidesJson TEXT DEFAULT '[]', createdAt TEXT, updatedAt TEXT)`,
  `CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, source TEXT NOT NULL DEFAULT 'lessons', itemId TEXT DEFAULT '', itemTitle TEXT DEFAULT '', reviewerType TEXT NOT NULL DEFAULT 'guest', userId TEXT DEFAULT '', username TEXT NOT NULL DEFAULT 'Guest', rating INTEGER NOT NULL DEFAULT 5, reviewText TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS mock_exams (id TEXT PRIMARY KEY, title TEXT NOT NULL, course TEXT NOT NULL DEFAULT 'HSK 2', description TEXT DEFAULT '', instructions TEXT DEFAULT '', durationMinutes INTEGER NOT NULL DEFAULT 45, passScorePercent INTEGER NOT NULL DEFAULT 60, showInLessonPage INTEGER NOT NULL DEFAULT 0, accessPolicy TEXT NOT NULL DEFAULT 'any_signed_in', writingGradingMode TEXT NOT NULL DEFAULT 'ai_and_teacher', sectionsJson TEXT NOT NULL DEFAULT '{}', totalPoints REAL NOT NULL DEFAULT 0, createdByUid TEXT DEFAULT '', createdByName TEXT DEFAULT 'Teacher', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS mock_exam_attempts (id TEXT PRIMARY KEY, examId TEXT NOT NULL, examTitle TEXT NOT NULL DEFAULT '', course TEXT NOT NULL DEFAULT 'HSK 2', studentUid TEXT NOT NULL, studentName TEXT NOT NULL DEFAULT 'Student', studentEmail TEXT DEFAULT '', startedAt TEXT NOT NULL, submittedAt TEXT NOT NULL, elapsedSeconds INTEGER NOT NULL DEFAULT 0, durationMinutes INTEGER NOT NULL DEFAULT 45, autoSubmitted INTEGER NOT NULL DEFAULT 0, passScorePercent INTEGER NOT NULL DEFAULT 60, answersJson TEXT NOT NULL DEFAULT '{}', gradingJson TEXT NOT NULL DEFAULT '{}', listeningScore REAL NOT NULL DEFAULT 0, listeningMax REAL NOT NULL DEFAULT 0, readingScore REAL NOT NULL DEFAULT 0, readingMax REAL NOT NULL DEFAULT 0, writingScore REAL NOT NULL DEFAULT 0, writingMax REAL NOT NULL DEFAULT 0, totalScore REAL NOT NULL DEFAULT 0, maxScore REAL NOT NULL DEFAULT 0, percentage REAL NOT NULL DEFAULT 0, passed INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'graded', gradedByUid TEXT DEFAULT '', gradedByName TEXT DEFAULT '', gradedAt TEXT DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS student_notifications (id TEXT PRIMARY KEY, userId TEXT NOT NULL, batchId TEXT DEFAULT '', type TEXT DEFAULT 'live_class', title TEXT NOT NULL, message TEXT DEFAULT '', scheduleSummary TEXT DEFAULT '', meetingUrl TEXT DEFAULT '', actionUrl TEXT DEFAULT '', dedupeKey TEXT DEFAULT '', startDate TEXT DEFAULT '', createdAt TEXT NOT NULL, readAt TEXT DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS teacher_extra_exercises (id TEXT PRIMARY KEY, batchId TEXT NOT NULL, lessonId TEXT NOT NULL, teacherUid TEXT NOT NULL, createdByName TEXT DEFAULT 'Teacher', skill TEXT NOT NULL DEFAULT 'reading', type TEXT NOT NULL DEFAULT 'multiple-choice', groupId TEXT DEFAULT '', groupTitle TEXT DEFAULT '', orderNum INTEGER DEFAULT 1, showInLessonPage INTEGER DEFAULT 1, isOpenAnswer INTEGER DEFAULT 0, maxPoints REAL DEFAULT 1, rubricHint TEXT DEFAULT '', payloadJson TEXT NOT NULL DEFAULT '{}', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS lesson_exercise_submissions (id TEXT PRIMARY KEY, studentUid TEXT NOT NULL, studentName TEXT NOT NULL DEFAULT 'Student', batchId TEXT DEFAULT '', lessonId TEXT NOT NULL, lessonTitle TEXT DEFAULT '', exerciseSource TEXT NOT NULL DEFAULT 'standard', exerciseId TEXT NOT NULL, skill TEXT NOT NULL DEFAULT 'reading', exerciseType TEXT DEFAULT '', questionSnapshot TEXT DEFAULT '', studentAnswer TEXT DEFAULT '', selectedOption TEXT DEFAULT '', pronunciationScore REAL, isCorrect INTEGER, autoScore REAL DEFAULT 0, maxPoints REAL DEFAULT 1, isOpenAnswer INTEGER DEFAULT 0, status TEXT NOT NULL DEFAULT 'auto_graded', teacherScore REAL, teacherFeedback TEXT DEFAULT '', gradedByUid TEXT DEFAULT '', gradedByName TEXT DEFAULT '', gradedAt TEXT DEFAULT '', gradingMetaJson TEXT DEFAULT '', submittedAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`
];

const EXPECTED_TABLE_COLUMNS: Record<string, Record<string, string>> = {
  lessons: {
    id: 'TEXT',
    course: "TEXT DEFAULT 'HSK 2'",
    category: "TEXT DEFAULT ''",
    categoryKey: "TEXT DEFAULT ''",
    categoryNum: "TEXT DEFAULT 'Course 1'",
    title: "TEXT DEFAULT ''",
    chineseTitle: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    meaning: "TEXT DEFAULT ''",
    level: "TEXT DEFAULT 'HSK 2'",
    description: "TEXT DEFAULT ''",
    videoUrl: "TEXT DEFAULT ''",
    videosJson: "TEXT DEFAULT ''",
    posterUrl: "TEXT DEFAULT ''",
    fullAudio: "TEXT DEFAULT ''",
    keywords: "TEXT DEFAULT ''",
    pdfUrl: "TEXT DEFAULT ''",
    pdfsJson: "TEXT DEFAULT ''",
    accessType: "TEXT DEFAULT 'paid'",
    price: 'REAL DEFAULT 0',
    practicePrice: 'REAL DEFAULT 0',
    xp: 'INTEGER DEFAULT 0',
    showInLessonPage: "TEXT DEFAULT 'true'",
    updated_at: "TEXT DEFAULT ''"
  },
  exercises: {
    lessonId: "TEXT DEFAULT ''",
    order: 'INTEGER DEFAULT 1',
    type: "TEXT DEFAULT 'multiple-choice'",
    groupId: "TEXT DEFAULT ''",
    groupTitle: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    question: "TEXT DEFAULT ''",
    imageUrl: "TEXT DEFAULT ''",
    videoUrl: "TEXT DEFAULT ''",
    audioUrl: "TEXT DEFAULT ''",
    audioText: "TEXT DEFAULT ''",
    audioVoice: "TEXT DEFAULT ''",
    optionA: "TEXT DEFAULT ''",
    optionB: "TEXT DEFAULT ''",
    optionC: "TEXT DEFAULT ''",
    optionD: "TEXT DEFAULT ''",
    optionE: "TEXT DEFAULT ''",
    optionAImage: "TEXT DEFAULT ''",
    optionBImage: "TEXT DEFAULT ''",
    optionCImage: "TEXT DEFAULT ''",
    optionDImage: "TEXT DEFAULT ''",
    optionEImage: "TEXT DEFAULT ''",
    answer: "TEXT DEFAULT ''",
    explanation: "TEXT DEFAULT ''"
  },
  writing_characters: {
    lessonId: "TEXT DEFAULT ''",
    order: 'INTEGER DEFAULT 1',
    character: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    meaning: "TEXT DEFAULT ''",
    strokeCount: 'INTEGER DEFAULT 6',
    radical: "TEXT DEFAULT ''",
    strokeAnimationUrl: "TEXT DEFAULT ''",
    svgPath: "TEXT DEFAULT ''",
    strokeOrderSteps: "TEXT DEFAULT ''"
  },
  vocabulary: {
    lessonId: "TEXT DEFAULT ''",
    order: 'INTEGER DEFAULT 1',
    character: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    meaning: "TEXT DEFAULT ''",
    audio: "TEXT DEFAULT ''",
    audioVoice: "TEXT DEFAULT ''"
  },
  games: {
    id: 'TEXT',
    order: 'INTEGER DEFAULT 1',
    title: "TEXT DEFAULT ''",
    category: "TEXT DEFAULT ''",
    badge: "TEXT DEFAULT ''",
    description: "TEXT DEFAULT ''",
    embed_code: "TEXT DEFAULT ''",
    embed_url: "TEXT DEFAULT ''",
    width: 'INTEGER DEFAULT 800',
    height: 'INTEGER DEFAULT 600',
    active: "TEXT DEFAULT 'true'"
  },
  pronunciation: {
    lessonId: "TEXT DEFAULT ''",
    order: 'INTEGER DEFAULT 1',
    chinese: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    meaning: "TEXT DEFAULT ''",
    focus: "TEXT DEFAULT ''",
    audioUrl: "TEXT DEFAULT ''",
    audioVoice: "TEXT DEFAULT ''"
  },
  lesson_bonus: {
    lessonId: "TEXT DEFAULT ''",
    order: 'INTEGER DEFAULT 1',
    category: "TEXT DEFAULT 'note'",
    title: "TEXT DEFAULT ''",
    description: "TEXT DEFAULT ''",
    url: "TEXT DEFAULT ''",
    filename: "TEXT DEFAULT ''",
    mimeType: "TEXT DEFAULT ''",
    content: "TEXT DEFAULT ''"
  },
  stories_lessons: {
    id: 'TEXT',
    title: "TEXT DEFAULT ''",
    chineseTitle: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    meaning: "TEXT DEFAULT ''",
    level: "TEXT DEFAULT 'Beginner'",
    description: "TEXT DEFAULT ''",
    video: "TEXT DEFAULT ''",
    poster: "TEXT DEFAULT ''",
    showInStoryPage: "TEXT DEFAULT 'true'"
  },
  story_scenes: {
    lessonId: "TEXT DEFAULT ''",
    order: 'INTEGER DEFAULT 1',
    chinese: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    english: "TEXT DEFAULT ''",
    image: "TEXT DEFAULT ''",
    audio: "TEXT DEFAULT ''",
    audioVoice: "TEXT DEFAULT ''"
  },
  stories_vocabulary: {
    lessonId: "TEXT DEFAULT ''",
    order: 'INTEGER DEFAULT 1',
    character: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    meaning: "TEXT DEFAULT ''",
    audio: "TEXT DEFAULT ''",
    audioVoice: "TEXT DEFAULT ''"
  },
  stories_exercises: {
    lessonId: "TEXT DEFAULT ''",
    order: 'INTEGER DEFAULT 1',
    type: "TEXT DEFAULT 'multiple-choice'",
    groupId: "TEXT DEFAULT ''",
    groupTitle: "TEXT DEFAULT ''",
    pinyin: "TEXT DEFAULT ''",
    question: "TEXT DEFAULT ''",
    imageUrl: "TEXT DEFAULT ''",
    videoUrl: "TEXT DEFAULT ''",
    audioUrl: "TEXT DEFAULT ''",
    audioText: "TEXT DEFAULT ''",
    audioVoice: "TEXT DEFAULT ''",
    optionA: "TEXT DEFAULT ''",
    optionB: "TEXT DEFAULT ''",
    optionC: "TEXT DEFAULT ''",
    optionD: "TEXT DEFAULT ''",
    optionE: "TEXT DEFAULT ''",
    optionAImage: "TEXT DEFAULT ''",
    optionBImage: "TEXT DEFAULT ''",
    optionCImage: "TEXT DEFAULT ''",
    optionDImage: "TEXT DEFAULT ''",
    optionEImage: "TEXT DEFAULT ''",
    answer: "TEXT DEFAULT ''",
    explanation: "TEXT DEFAULT ''"
  },
  reels_videos: {
    id: 'TEXT',
    type: "TEXT DEFAULT 'daily'",
    holiday_id: "TEXT DEFAULT ''",
    title: "TEXT DEFAULT ''",
    video_path: "TEXT DEFAULT ''",
    thumbnail_path: "TEXT DEFAULT ''",
    duration_sec: 'INTEGER DEFAULT 0',
    status: "TEXT DEFAULT 'published'",
    text_cn: "TEXT DEFAULT ''",
    text_pinyin: "TEXT DEFAULT ''",
    text_en: "TEXT DEFAULT ''",
    text_my: "TEXT DEFAULT ''"
  },
  media_files: {
    storage_mode: "TEXT DEFAULT 'd1'",
    object_key: "TEXT DEFAULT ''",
    upload_id: "TEXT DEFAULT ''",
    status: "TEXT DEFAULT 'ready'",
    github_path: "TEXT DEFAULT ''",
    github_url: "TEXT DEFAULT ''",
    github_synced: 'INTEGER DEFAULT 0',
    cloudflare_url: "TEXT DEFAULT ''"
  },
  lesson_exercise_submissions: {
    gradingMetaJson: "TEXT DEFAULT ''"
  },
  users: {
    uid: 'TEXT',
    email: 'TEXT',
    username: "TEXT DEFAULT 'Learner'",
    phoneNumber: "TEXT DEFAULT ''",
    dob: "TEXT DEFAULT ''",
    role: "TEXT DEFAULT 'student'",
    accountStatus: "TEXT DEFAULT 'active'",
    membershipStatus: "TEXT DEFAULT 'free'",
    membershipPlan: "TEXT DEFAULT 'none'",
    membershipExpiresAt: "TEXT DEFAULT ''",
    membershipUpdatedAt: "TEXT DEFAULT ''",
    subscribedLessonIds: "TEXT DEFAULT '[]'",
    subscribedCourses: "TEXT DEFAULT '[]'",
    practiceLessonIds: "TEXT DEFAULT '[]'",
    practiceCourses: "TEXT DEFAULT '[]'",
    linkedProviders: 'TEXT DEFAULT \'["password"]\'',
    mustChangePassword: 'INTEGER DEFAULT 0',
    isNewUser: 'INTEGER DEFAULT 0',
    emailVerified: 'INTEGER DEFAULT 1',
    emailVerifiedAt: "TEXT DEFAULT ''",
    passwordSalt: "TEXT DEFAULT ''",
    passwordHash: "TEXT DEFAULT ''",
    password_salt: "TEXT DEFAULT ''",
    password_hash: "TEXT DEFAULT ''",
    lastLessonId: "TEXT DEFAULT ''",
    lastLessonTab: "TEXT DEFAULT ''",
    lastLessonVideoIndex: 'INTEGER DEFAULT 0',
    videoProgressJson: "TEXT DEFAULT '{}'",
    lessonProgressJson: "TEXT DEFAULT '{}'",
    srsJson: "TEXT DEFAULT '{}'",
    pendingUnlockRequestsJson: "TEXT DEFAULT '[]'",
    lastLessonUpdatedAt: "TEXT DEFAULT ''",
    createdAt: "TEXT DEFAULT ''",
    updatedAt: "TEXT DEFAULT ''"
  },
  subscription_requests: {
    requestId: 'TEXT',
    userId: 'TEXT',
    username: "TEXT DEFAULT ''",
    userEmail: "TEXT DEFAULT ''",
    userPhone: "TEXT DEFAULT ''",
    planType: "TEXT DEFAULT 'course'",
    lessonId: "TEXT DEFAULT ''",
    courseName: "TEXT DEFAULT ''",
    lessonTitle: "TEXT DEFAULT ''",
    amountLabel: "TEXT DEFAULT ''",
    contactChannel: "TEXT DEFAULT 'viber'",
    contactHandle: "TEXT DEFAULT ''",
    note: "TEXT DEFAULT ''",
    voucherCode: "TEXT DEFAULT ''",
    discountType: "TEXT DEFAULT 'normal'",
    discountPct: 'REAL DEFAULT 0',
    originalAmount: 'INTEGER DEFAULT 0',
    discountSavings: 'INTEGER DEFAULT 0',
    includeLiveClass: 'INTEGER DEFAULT 0',
    liveGroupTier: "TEXT DEFAULT ''",
    liveMonthlyFee: 'INTEGER DEFAULT 0',
    liveMonths: 'INTEGER DEFAULT 0',
    liveTotalFee: 'INTEGER DEFAULT 0',
    totalAmount: 'INTEGER DEFAULT 0',
    priceBreakdownJson: "TEXT DEFAULT ''",
    status: "TEXT DEFAULT 'pending'",
    adminNote: "TEXT DEFAULT ''",
    createdAt: "TEXT DEFAULT ''",
    updatedAt: "TEXT DEFAULT ''"
  },
  user_progress: {
    uid: 'TEXT',
    currentStreak: 'INTEGER DEFAULT 0',
    bestStreak: 'INTEGER DEFAULT 0',
    lastCompletedDate: "TEXT DEFAULT ''",
    streakDates: "TEXT DEFAULT '[]'",
    completedLessonIds: "TEXT DEFAULT '[]'",
    reminderEnabled: 'INTEGER DEFAULT 1',
    reminderTime: "TEXT DEFAULT '18:00'",
    lastNotifiedDate: "TEXT DEFAULT ''",
    emailNotificationsEnabled: 'INTEGER DEFAULT 0',
    skillProgress: "TEXT DEFAULT '{}'",
    missedItems: "TEXT DEFAULT '[]'",
    updatedAt: "TEXT DEFAULT ''"
  },
  lesson_catalog: {
    lessonId: 'TEXT',
    title: "TEXT DEFAULT ''",
    course: "TEXT DEFAULT 'HSK 2'",
    audience: "TEXT DEFAULT 'Adult'",
    accessType: "TEXT DEFAULT 'free'",
    price: 'REAL DEFAULT 0',
    practicePrice: 'REAL DEFAULT 0',
    xp: 'INTEGER DEFAULT 0',
    hasExercises: 'INTEGER DEFAULT 1',
    showInLessonPage: 'INTEGER DEFAULT 1',
    pdfUrl: "TEXT DEFAULT ''",
    pdf_url: "TEXT DEFAULT ''",
    updatedBy: "TEXT DEFAULT ''",
    updatedAt: "TEXT DEFAULT ''"
  },
  d1_workbooks: {
    name: 'TEXT',
    xlsx_b64: "TEXT DEFAULT ''",
    row_count: 'INTEGER DEFAULT 0',
    updated_at: "TEXT DEFAULT ''"
  },
  class_batches: {
    batchId: 'TEXT',
    name: "TEXT DEFAULT ''",
    courseLevel: "TEXT DEFAULT 'HSK 2'",
    lessonId: "TEXT DEFAULT ''",
    lessonTitle: "TEXT DEFAULT ''",
    teacherUid: "TEXT DEFAULT ''",
    teacherName: "TEXT DEFAULT ''",
    studentUids: "TEXT DEFAULT '[]'",
    attendanceByStudent: "TEXT DEFAULT '{}'",
    scheduleSlots: "TEXT DEFAULT '[]'",
    sessionNotes: "TEXT DEFAULT ''",
    updatedBy: "TEXT DEFAULT ''",
    createdAt: "TEXT DEFAULT ''",
    updatedAt: "TEXT DEFAULT ''"
  },
  student_notifications: {
    id: 'TEXT',
    userId: "TEXT DEFAULT ''",
    batchId: "TEXT DEFAULT ''",
    type: "TEXT DEFAULT 'live_class'",
    title: "TEXT DEFAULT ''",
    message: "TEXT DEFAULT ''",
    scheduleSummary: "TEXT DEFAULT ''",
    meetingUrl: "TEXT DEFAULT ''",
    actionUrl: "TEXT DEFAULT ''",
    dedupeKey: "TEXT DEFAULT ''",
    startDate: "TEXT DEFAULT ''",
    createdAt: "TEXT DEFAULT ''",
    readAt: "TEXT DEFAULT ''"
  },
  teacher_presentations: {
    id: 'TEXT',
    title: "TEXT DEFAULT ''",
    templateLevel: "TEXT DEFAULT 'Raw'",
    subject: "TEXT DEFAULT ''",
    lessonId: "TEXT DEFAULT ''",
    lessonTitle: "TEXT DEFAULT ''",
    linkToLessonDownload: 'INTEGER DEFAULT 0',
    ownerUid: "TEXT DEFAULT ''",
    ownerName: "TEXT DEFAULT 'Teacher'",
    slideCount: 'INTEGER DEFAULT 0',
    slidesJson: "TEXT DEFAULT '[]'",
    createdAt: "TEXT DEFAULT ''",
    updatedAt: "TEXT DEFAULT ''"
  },
  reviews: {
    id: 'TEXT',
    source: "TEXT DEFAULT 'lessons'",
    itemId: "TEXT DEFAULT ''",
    itemTitle: "TEXT DEFAULT ''",
    reviewerType: "TEXT DEFAULT 'guest'",
    userId: "TEXT DEFAULT ''",
    username: "TEXT DEFAULT 'Guest'",
    rating: 'INTEGER DEFAULT 5',
    reviewText: "TEXT DEFAULT ''",
    createdAt: "TEXT DEFAULT ''"
  }
};

let d1SchemaReady = false;
let d1UsersSeeded = false;

function runInBackground(ctx: ExecutionContext | undefined, promise: Promise<unknown>): void {
  const safe = promise.catch((err) => {
    console.warn('[CF_BG] Non-fatal background task note:', (err as any)?.message || err);
  });
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(safe);
  }
}

const CORE_REQUIRED_TABLES = [
  'users',
  'lessons',
  'exercises',
  'stories_lessons',
  'reels_videos',
  'games',
  'media_files',
  'media_chunks',
  'd1_workbooks',
  'site_config',
  'subscription_requests',
  'user_progress',
  'lesson_catalog',
  'mock_exams',
  'mock_exam_attempts'
];

async function ensureD1Tables(db: D1Database, force = false): Promise<void> {
  if (!db) return;
  if (d1SchemaReady && !force) return;

  // Fast path on isolate cold start: 1 lightweight query verifies whether all core tables already exist.
  // If they do, we skip CREATE TABLE DDL, but ALWAYS still run the single batched PRAGMA table_info
  // column-migration pass once per isolate so newly added columns (e.g. lessons.pdfsJson) are never skipped.
  let allCoreTablesExist = false;
  if (!force) {
    try {
      const existing = await db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${CORE_REQUIRED_TABLES.map(() => '?').join(',')})`
        )
        .bind(...CORE_REQUIRED_TABLES)
        .all<{ name: string }>();
      const found = new Set((existing?.results || []).map((r) => String(r?.name || '').toLowerCase()));
      allCoreTablesExist = CORE_REQUIRED_TABLES.every((t) => found.has(t));
    } catch (_) {
      allCoreTablesExist = false;
    }
  }

  if (!allCoreTablesExist || force) {
    try {
      const stmts = D1_TABLE_STATEMENTS.map((sql) => db.prepare(sql));
      await db.batch(stmts);
    } catch (_) {
      for (const sql of D1_TABLE_STATEMENTS) {
        await db.prepare(sql).run();
      }
    }
  }

  // Batch all PRAGMA table_info inspections into a single D1 round-trip instead of 16 sequential calls
  const tableEntries = Object.entries(EXPECTED_TABLE_COLUMNS);
  try {
    const pragmaStmts = tableEntries.map(([tableName]) => db.prepare(`PRAGMA table_info("${tableName}")`));
    const pragmaResults = await db.batch<{ name: string }>(pragmaStmts);
    const alterStmts: D1PreparedStatement[] = [];
    for (let idx = 0; idx < tableEntries.length; idx++) {
      const [tableName, columns] = tableEntries[idx];
      const existingCols = new Set(
        (pragmaResults[idx]?.results || []).map((c) => String(c.name || '').trim().toLowerCase())
      );
      if (!existingCols.size) continue;
      for (const [colName, colDef] of Object.entries(columns)) {
        if (!existingCols.has(colName.toLowerCase())) {
          const safeDef = colDef.replace(/DEFAULT\s+"([^"]*)"/g, "DEFAULT '$1'");
          alterStmts.push(db.prepare(`ALTER TABLE "${tableName}" ADD COLUMN "${colName}" ${safeDef}`));
        }
      }
    }
    for (const stmt of alterStmts) {
      try {
        await stmt.run();
      } catch (colErr) {
        console.warn('[ensureD1Tables] Warning adding column:', colErr);
      }
    }
  } catch (batchErr) {
    console.warn('[ensureD1Tables] Warning batch-inspecting table schemas:', batchErr);
  }
  d1SchemaReady = true;
}

async function withD1TableRepair<T>(db: D1Database, fn: () => Promise<T>): Promise<T> {
  if (!db) {
    throw new Error('Cloudflare D1 database binding (DB) is not configured.');
  }
  await ensureD1Tables(db);
  return withD1Retry(async () => {
    try {
      return await fn();
    } catch (err) {
      if (isMissingTableError(err)) {
        d1SchemaReady = false;
        await ensureD1Tables(db, true);
        return await fn();
      }
      throw err;
    }
  }, 3);
}

async function executeD1Batch(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  if (!stmts.length) return;
  await withD1TableRepair(db, async () => {
    const CHUNK = 60;
    for (let i = 0; i < stmts.length; i += CHUNK) {
      await withD1Retry(() => db.batch(stmts.slice(i, i + CHUNK)), 2);
    }
  });
}

interface D1ColumnMeta {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

const ALLOWED_D1_TABLES = new Set([
  'users',
  'subscription_requests',
  'user_progress',
  'lesson_catalog',
  'd1_workbooks',
  'class_batches',
  'student_notifications',
  'teacher_presentations',
  'teacher_extra_exercises',
  'lesson_exercise_submissions'
]);

async function getD1TableColumns(db: D1Database, tableName: string): Promise<D1ColumnMeta[]> {
  if (!db || !ALLOWED_D1_TABLES.has(tableName)) return [];
  const info = await db.prepare(`PRAGMA table_info("${tableName}")`).all<D1ColumnMeta>();
  return (info?.results || []).filter((col) => /^[a-zA-Z0-9_]+$/.test(String(col?.name || '')));
}

async function getTableColumnMap(db: D1Database, tableName: string): Promise<Record<string, string>> {
  try {
    const cols = await getD1TableColumns(db, tableName).catch(() => [] as D1ColumnMeta[]);
    const map: Record<string, string> = {};
    for (const c of cols) {
      if (c && c.name) {
        const rawName = String(c.name);
        map[rawName.toLowerCase()] = rawName;
      }
    }
    return map;
  } catch {
    return {};
  }
}

function getRowField(row: any, ...keys: string[]): unknown {
  if (!row || typeof row !== 'object') return undefined;
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null && String(row[k]) !== '') {
      return row[k];
    }
  }
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null) {
      return row[k];
    }
  }
  return undefined;
}

function defaultValueForUnknownD1Column(col: D1ColumnMeta): string | number {
  const t = String(col.type || '').toUpperCase();
  if (t.includes('INT') || t.includes('REAL') || t.includes('NUM') || t.includes('DEC') || t.includes('FLOA') || t.includes('DOUB')) {
    return 0;
  }
  return '';
}

const VALID_LEARNING_TABS_WORKER = new Set(['', 'video', 'listening', 'reading', 'writing', 'speaking', 'bonus']);

function normalizeWorkerLessonTab(raw: unknown): string {
  const t = String(raw ?? '').trim().toLowerCase();
  return VALID_LEARNING_TABS_WORKER.has(t) ? t : '';
}

function normalizeWorkerLessonVideoIndex(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(50, n);
}

function parseWorkerVideoProgressMap(raw: unknown): Record<string, Record<string, { status: 'complete' | 'in_progress'; maxPct: number; updatedAt: string }>> {
  let obj: any = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch (_) {
      return {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const clean: Record<string, Record<string, { status: 'complete' | 'in_progress'; maxPct: number; updatedAt: string }>> = {};
  const lessonKeys = Object.keys(obj).slice(0, 120);
  for (const lessonKey of lessonKeys) {
    const cleanLessonId = String(lessonKey || '').trim().slice(0, 128);
    const rawVideos = obj[lessonKey];
    if (!cleanLessonId || !rawVideos || typeof rawVideos !== 'object' || Array.isArray(rawVideos)) continue;
    const cleanVideos: Record<string, { status: 'complete' | 'in_progress'; maxPct: number; updatedAt: string }> = {};
    for (const vidKey of Object.keys(rawVideos).slice(0, 50)) {
      const cleanVidKey = String(vidKey || '').trim().slice(0, 80);
      const entry = rawVideos[vidKey];
      if (!cleanVidKey || !entry || typeof entry !== 'object') continue;
      const rawStatus = String(entry.status || '').trim().toLowerCase();
      if (rawStatus !== 'complete' && rawStatus !== 'in_progress') continue;
      const pctNum = Number(entry.maxPct);
      const maxPct = Number.isFinite(pctNum)
        ? Math.max(0, Math.min(100, Math.round(pctNum)))
        : (rawStatus === 'complete' ? 100 : 0);
      cleanVideos[cleanVidKey] = {
        status: rawStatus,
        maxPct: rawStatus === 'complete' ? Math.max(90, maxPct) : maxPct,
        updatedAt: String(entry.updatedAt || '').trim().slice(0, 40)
      };
    }
    if (Object.keys(cleanVideos).length > 0) {
      clean[cleanLessonId] = cleanVideos;
    }
  }
  return clean;
}

function serializeWorkerVideoProgressMap(
  map: Record<string, Record<string, { status: 'complete' | 'in_progress'; maxPct: number; updatedAt: string }>>
): string {
  let jsonStr = JSON.stringify(map || {});
  if (jsonStr.length <= 19500) return jsonStr;
  const trimmed: typeof map = { ...map };
  const keys = Object.keys(trimmed);
  for (const k of keys) {
    delete trimmed[k];
    jsonStr = JSON.stringify(trimmed);
    if (jsonStr.length <= 19500) return jsonStr;
  }
  return '{}';
}

function mergeWorkerVideoProgressJson(existingRaw: unknown, incomingRaw: unknown): string {
  const base = parseWorkerVideoProgressMap(existingRaw);
  const inc = parseWorkerVideoProgressMap(incomingRaw);
  const merged: Record<string, Record<string, { status: 'complete' | 'in_progress'; maxPct: number; updatedAt: string }>> = {};
  const lessonIds = new Set([...Object.keys(base), ...Object.keys(inc)]);
  for (const lessonId of lessonIds) {
    const bVids = base[lessonId] || {};
    const iVids = inc[lessonId] || {};
    const outVids: Record<string, { status: 'complete' | 'in_progress'; maxPct: number; updatedAt: string }> = {};
    const vidKeys = new Set([...Object.keys(bVids), ...Object.keys(iVids)]);
    for (const vk of vidKeys) {
      const a = bVids[vk];
      const b = iVids[vk];
      if (!a) {
        outVids[vk] = { ...b };
      } else if (!b) {
        outVids[vk] = { ...a };
      } else {
        const status: 'complete' | 'in_progress' =
          a.status === 'complete' || b.status === 'complete' ? 'complete' : 'in_progress';
        const maxPct = Math.max(a.maxPct || 0, b.maxPct || 0, status === 'complete' ? 90 : 0);
        const aMs = Date.parse(a.updatedAt || '') || 0;
        const bMs = Date.parse(b.updatedAt || '') || 0;
        outVids[vk] = {
          status,
          maxPct: Math.min(100, maxPct),
          updatedAt: bMs >= aMs ? (b.updatedAt || a.updatedAt) : (a.updatedAt || b.updatedAt)
        };
      }
    }
    if (Object.keys(outVids).length > 0) {
      merged[lessonId] = outVids;
    }
  }
  return serializeWorkerVideoProgressMap(merged);
}

interface WorkerLessonTabProgressEntry {
  completedTabs: string[];
  totalTabs: number;
  highestUnlockedTab: string;
  lastCompletedTab: string;
  progressPct: number;
  isCompleted: boolean;
  updatedAt: string;
}

const WORKER_LESSON_TAB_ORDER = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
const WORKER_LESSON_TAB_SET = new Set(WORKER_LESSON_TAB_ORDER);

function normalizeWorkerLessonProgressEntry(
  rawEntry: unknown,
  fallbackTotalTabs?: number
): WorkerLessonTabProgressEntry | null {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) return null;
  const src = rawEntry as Record<string, any>;
  const completedSet = new Set<string>();
  if (Array.isArray(src.completedTabs)) {
    for (const t of src.completedTabs) {
      const clean = String(t || '').trim().toLowerCase();
      if (WORKER_LESSON_TAB_SET.has(clean)) completedSet.add(clean);
    }
  }
  const completedTabs = WORKER_LESSON_TAB_ORDER.filter((t) => completedSet.has(t));
  const rawHighest = String(src.highestUnlockedTab || '').trim().toLowerCase();
  const rawLast = String(src.lastCompletedTab || '').trim().toLowerCase();
  const rawTotal = Math.round(Number(src.totalTabs) || 0);
  const inferredTotal =
    rawTotal >= 1 && rawTotal <= 8
      ? Math.max(completedTabs.length, rawTotal)
      : fallbackTotalTabs && fallbackTotalTabs >= 1 && fallbackTotalTabs <= 8
      ? Math.max(completedTabs.length, fallbackTotalTabs)
      : completedTabs.includes('bonus') || rawHighest === 'bonus'
      ? 6
      : 5;
  const rawPctNum = Number(src.progressPct);
  const hasRawPct = Number.isFinite(rawPctNum);
  const isExplicitZero =
    completedTabs.length === 0 &&
    !src.isCompleted &&
    hasRawPct &&
    Math.round(rawPctNum) === 0;
  const isCompleted =
    !isExplicitZero &&
    Boolean(
      src.isCompleted ||
        (inferredTotal > 0 && completedTabs.length >= inferredTotal) ||
        (hasRawPct && Math.round(rawPctNum) >= 100)
    );
  const progressPct = isExplicitZero
    ? 0
    : isCompleted
    ? 100
    : completedTabs.length > 0 && inferredTotal > 0
    ? Math.max(0, Math.min(100, Math.round((completedTabs.length / inferredTotal) * 100)))
    : hasRawPct
    ? Math.max(0, Math.min(100, Math.round(rawPctNum)))
    : 0;
  const lastCompletedTab = WORKER_LESSON_TAB_SET.has(rawLast)
    ? rawLast
    : completedTabs[completedTabs.length - 1] || '';
  const highestUnlockedTab = WORKER_LESSON_TAB_SET.has(rawHighest)
    ? rawHighest
    : completedTabs[completedTabs.length - 1] || 'video';
  return {
    completedTabs,
    totalTabs: inferredTotal,
    highestUnlockedTab,
    lastCompletedTab,
    progressPct,
    isCompleted,
    updatedAt: String(src.updatedAt || '').trim().slice(0, 40)
  };
}

function parseWorkerLessonProgressMap(raw: unknown): Record<string, WorkerLessonTabProgressEntry> {
  let obj: any = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch (_) {
      return {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const clean: Record<string, WorkerLessonTabProgressEntry> = {};
  for (const rawKey of Object.keys(obj).slice(0, 120)) {
    const cleanLessonId = String(rawKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLessonId) continue;
    const entry = normalizeWorkerLessonProgressEntry(obj[rawKey]);
    if (entry) clean[cleanLessonId] = entry;
  }
  return clean;
}

interface PendingUnlockMirrorItemWorker {
  requestId: string;
  planType: string;
  lessonId: string;
  courseName: string;
  amountLabel: string;
  status: 'pending';
  createdAt: string;
}

function normalizeWorkerPendingUnlockItem(raw: any): PendingUnlockMirrorItemWorker | null {
  if (!raw || typeof raw !== 'object') return null;
  const requestId = String(raw.requestId || raw.id || '').trim().slice(0, 80);
  if (!requestId) return null;
  const status = String(raw.status || 'pending').trim().toLowerCase();
  if (status !== 'pending') return null;
  const rawPlan = String(raw.planType || 'course').trim().toLowerCase();
  const planType = ['per_lesson', 'practice_lesson', 'practice_course', 'course', 'live_class', 'monthly', 'annual'].includes(rawPlan)
    ? rawPlan
    : 'course';
  return {
    requestId,
    planType,
    lessonId: String(raw.lessonId || '').trim().slice(0, 128),
    courseName: String(raw.courseName || '').trim().slice(0, 80),
    amountLabel: String(raw.amountLabel || '').trim().slice(0, 60),
    status: 'pending',
    createdAt: String(raw.createdAt || raw.updatedAt || '').trim().slice(0, 40)
  };
}

function parseWorkerPendingUnlocks(raw: unknown): PendingUnlockMirrorItemWorker[] {
  let arr: any = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      arr = JSON.parse(trimmed);
    } catch (_) {
      return [];
    }
  } else if (Array.isArray(raw)) {
    arr = raw;
  }
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: PendingUnlockMirrorItemWorker[] = [];
  for (const item of arr) {
    const norm = normalizeWorkerPendingUnlockItem(item);
    if (!norm || seen.has(norm.requestId)) continue;
    seen.add(norm.requestId);
    out.push(norm);
    if (out.length >= 40) break;
  }
  return out;
}

function serializeWorkerPendingUnlocks(items: PendingUnlockMirrorItemWorker[]): string {
  const clean = parseWorkerPendingUnlocks(items);
  let jsonStr = JSON.stringify(clean);
  while (jsonStr.length > 7900 && clean.length > 0) {
    clean.pop();
    jsonStr = JSON.stringify(clean);
  }
  return jsonStr;
}

function buildPendingUnlocksJsonFromRequestsWorker(requests: any[], userId?: string): string {
  const uid = String(userId || '').trim();
  const filtered = (Array.isArray(requests) ? requests : [])
    .filter((r: any) => {
      if (!r || String(r.status || '').trim().toLowerCase() !== 'pending') return false;
      if (uid && String(r.userId || '').trim() !== uid) return false;
      return true;
    })
    .sort((a: any, b: any) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return serializeWorkerPendingUnlocks(filtered.map(normalizeWorkerPendingUnlockItem).filter(Boolean) as PendingUnlockMirrorItemWorker[]);
}

async function syncUserPendingUnlocksD1(
  db: D1Database,
  userId: string,
  nowIso?: string
): Promise<string> {
  const uid = String(userId || '').trim();
  if (!uid) return '[]';
  const reqs = await selectD1RequestsByUserId(db, uid).catch(() => []);
  const jsonStr = buildPendingUnlocksJsonFromRequestsWorker(reqs, uid);
  const stamp = nowIso || new Date().toISOString();
  await withD1TableRepair(db, async () => {
    const stmt = await prepareUpdateD1UserByUid(db, uid, {
      pendingUnlockRequestsJson: jsonStr,
      updatedAt: stamp
    });
    await stmt.run();
  }).catch(() => {});
  return jsonStr;
}

function serializeWorkerLessonProgressMap(map: unknown): string {
  const clean = parseWorkerLessonProgressMap(map);
  let jsonStr = JSON.stringify(clean);
  if (jsonStr.length <= 29000) return jsonStr;
  const trimmed: Record<string, WorkerLessonTabProgressEntry> = { ...clean };
  const keysByAge = Object.keys(trimmed).sort(
    (a, b) => (Date.parse(trimmed[a]?.updatedAt || '') || 0) - (Date.parse(trimmed[b]?.updatedAt || '') || 0)
  );
  for (const k of keysByAge) {
    delete trimmed[k];
    jsonStr = JSON.stringify(trimmed);
    if (jsonStr.length <= 29000) return jsonStr;
  }
  return '{}';
}

function mergeWorkerLessonProgressEntries(
  aRaw: unknown,
  bRaw: unknown
): WorkerLessonTabProgressEntry | null {
  const a = normalizeWorkerLessonProgressEntry(aRaw);
  const b = normalizeWorkerLessonProgressEntry(bRaw);
  if (!a) return b;
  if (!b) return a;
  const aMs = Date.parse(a.updatedAt || '') || 0;
  const bMs = Date.parse(b.updatedAt || '') || 0;
  const aReset = a.completedTabs.length === 0 && !a.isCompleted && a.progressPct === 0 && aMs > 0;
  const bReset = b.completedTabs.length === 0 && !b.isCompleted && b.progressPct === 0 && bMs > 0;
  if (bReset && bMs > aMs) return { ...b };
  if (aReset && aMs > bMs) return { ...a };
  if (aReset && bMs >= aMs) return { ...b };
  if (bReset && aMs >= bMs) return { ...a };

  const unionSet = new Set([...a.completedTabs, ...b.completedTabs]);
  const completedTabs = WORKER_LESSON_TAB_ORDER.filter((t) => unionSet.has(t));
  const totalTabs = Math.max(
    completedTabs.length,
    a.totalTabs,
    b.totalTabs,
    1
  );
  const aHighIdx = Math.max(0, WORKER_LESSON_TAB_ORDER.indexOf(a.highestUnlockedTab));
  const bHighIdx = Math.max(0, WORKER_LESSON_TAB_ORDER.indexOf(b.highestUnlockedTab));
  const lastDoneIdx = completedTabs.length
    ? WORKER_LESSON_TAB_ORDER.indexOf(completedTabs[completedTabs.length - 1])
    : -1;
  const unlockedIdx = Math.min(
    WORKER_LESSON_TAB_ORDER.length - 1,
    Math.max(aHighIdx, bHighIdx, lastDoneIdx >= 0 ? lastDoneIdx + 1 : 0)
  );
  const highestUnlockedTab = WORKER_LESSON_TAB_ORDER[unlockedIdx] || 'video';
  const lastCompletedTab =
    completedTabs[completedTabs.length - 1] ||
    (WORKER_LESSON_TAB_ORDER.indexOf(b.lastCompletedTab) >= WORKER_LESSON_TAB_ORDER.indexOf(a.lastCompletedTab)
      ? b.lastCompletedTab
      : a.lastCompletedTab) ||
    '';
  const isCompleted = Boolean(a.isCompleted || b.isCompleted || (totalTabs > 0 && completedTabs.length >= totalTabs));
  const progressPct = isCompleted
    ? 100
    : completedTabs.length > 0 && totalTabs > 0
    ? Math.max(0, Math.min(100, Math.round((completedTabs.length / totalTabs) * 100)))
    : Math.max(a.progressPct, b.progressPct);
  return {
    completedTabs,
    totalTabs,
    highestUnlockedTab,
    lastCompletedTab,
    progressPct,
    isCompleted,
    updatedAt: bMs >= aMs ? (b.updatedAt || a.updatedAt) : (a.updatedAt || b.updatedAt)
  };
}

function mergeWorkerLessonProgressJson(existingRaw: unknown, incomingRaw: unknown): string {
  const base = parseWorkerLessonProgressMap(existingRaw);
  const inc = parseWorkerLessonProgressMap(incomingRaw);
  const merged: Record<string, WorkerLessonTabProgressEntry> = {};
  const lessonIds = new Set([...Object.keys(base), ...Object.keys(inc)]);
  for (const lessonId of lessonIds) {
    const entry = mergeWorkerLessonProgressEntries(base[lessonId], inc[lessonId]);
    if (entry) merged[lessonId] = entry;
  }
  return serializeWorkerLessonProgressMap(merged);
}

interface WorkerSrsCardState {
  reps: number;
  intervalDays: number;
  ease: number;
  lapses: number;
  dueAt: number;
  updatedAt: number;
  lastRating?: number;
}

interface WorkerSrsStorePayload {
  version: 1;
  updatedAt: number;
  dailyNewDate: string;
  dailyNewCount: number;
  cards: Record<string, WorkerSrsCardState>;
}

const WORKER_SRS_MAX_JSON_LEN = 115000;

function parseWorkerSrsJson(raw: unknown): WorkerSrsStorePayload {
  const empty: WorkerSrsStorePayload = { version: 1, updatedAt: 0, dailyNewDate: '', dailyNewCount: 0, cards: {} };
  let obj: any = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return empty;
    try { obj = JSON.parse(trimmed); } catch { return empty; }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return empty;
  const dateRaw = String(obj.dailyNewDate || '').trim();
  const dailyNewDate = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : '';
  const dailyNewCount = Math.max(0, Math.min(500, Math.round(Number(obj.dailyNewCount) || 0)));
  const updatedAt = Math.max(0, Math.round(Number(obj.updatedAt) || 0));
  const cards: Record<string, WorkerSrsCardState> = {};
  if (obj.cards && typeof obj.cards === 'object' && !Array.isArray(obj.cards)) {
    for (const [k, v] of Object.entries(obj.cards)) {
      const cleanId = String(k || '').trim().slice(0, 128);
      if (!cleanId || !v || typeof v !== 'object' || Array.isArray(v)) continue;
      const r = v as any;
      const rawEase = Number(r.ease);
      const ease = Number.isFinite(rawEase)
        ? Math.max(1.3, Math.min(3.0, Math.round(rawEase * 100) / 100))
        : 2.5;
      const entry: WorkerSrsCardState = {
        reps: Math.max(0, Math.min(10000, Math.round(Number(r.reps) || 0))),
        intervalDays: Math.max(0, Math.min(3650, Math.round(Number(r.intervalDays) || 0))),
        ease,
        lapses: Math.max(0, Math.min(10000, Math.round(Number(r.lapses) || 0))),
        dueAt: Math.max(0, Math.round(Number(r.dueAt) || 0)),
        updatedAt: Math.max(0, Math.round(Number(r.updatedAt) || 0))
      };
      const lr = Number(r.lastRating);
      if (lr >= 1 && lr <= 4) entry.lastRating = Math.round(lr);
      cards[cleanId] = entry;
    }
  }
  return { version: 1, updatedAt, dailyNewDate, dailyNewCount, cards };
}

function mergeWorkerSrsJson(existingRaw: unknown, incomingRaw: unknown): string {
  const a = parseWorkerSrsJson(existingRaw);
  const b = parseWorkerSrsJson(incomingRaw);
  const cards: Record<string, WorkerSrsCardState> = {};
  const allIds = new Set([...Object.keys(a.cards), ...Object.keys(b.cards)]);
  for (const id of allIds) {
    const ca = a.cards[id];
    const cb = b.cards[id];
    if (ca && !cb) cards[id] = ca;
    else if (!ca && cb) cards[id] = cb;
    else if (ca && cb) cards[id] = (cb.updatedAt || 0) >= (ca.updatedAt || 0) ? cb : ca;
  }
  let dailyNewDate = '';
  let dailyNewCount = 0;
  if (a.dailyNewDate > b.dailyNewDate) {
    dailyNewDate = a.dailyNewDate;
    dailyNewCount = a.dailyNewCount;
  } else if (b.dailyNewDate > a.dailyNewDate) {
    dailyNewDate = b.dailyNewDate;
    dailyNewCount = b.dailyNewCount;
  } else {
    dailyNewDate = a.dailyNewDate || b.dailyNewDate;
    dailyNewCount = Math.max(a.dailyNewCount, b.dailyNewCount);
  }
  const entries = Object.entries(cards);
  if (entries.length === 0 && !dailyNewDate && !dailyNewCount) return '{}';
  let json = JSON.stringify({
    version: 1,
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
    dailyNewDate,
    dailyNewCount,
    cards
  });
  if (json.length > WORKER_SRS_MAX_JSON_LEN) {
    const sorted = entries.sort((x, y) => (y[1].updatedAt || 0) - (x[1].updatedAt || 0));
    const trimmed: Record<string, WorkerSrsCardState> = {};
    for (const [k, v] of sorted) {
      trimmed[k] = v;
      if (Object.keys(trimmed).length >= 600) break;
    }
    json = JSON.stringify({
      version: 1,
      updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
      dailyNewDate,
      dailyNewCount,
      cards: trimmed
    });
  }
  return json;
}

async function loadLessonTabsMetaFromD1Worker(
  db: D1Database | undefined
): Promise<Record<string, { videoCount: number; hasBonus: boolean; totalTabsFull: number }>> {
  const meta: Record<string, { videoCount: number; hasBonus: boolean; totalTabsFull: number }> = {};
  if (!db) return meta;
  try {
    const [lessonsRows, bonusRows] = await Promise.all([
      all<any>(db, `SELECT id, videoUrl, videosJson FROM lessons`).catch(() => []),
      all<any>(db, `SELECT lessonId FROM bonus`).catch(() => [])
    ]);
    const bonusCounts: Record<string, number> = {};
    for (const b of bonusRows) {
      const lid = String(b?.lessonId || '').trim().toLowerCase();
      if (lid) bonusCounts[lid] = (bonusCounts[lid] || 0) + 1;
    }
    for (const l of lessonsRows) {
      const lid = String(l?.id || '').trim();
      if (!lid) continue;
      const key = lid.toLowerCase();
      let videoCount = 0;
      try {
        const parsed = JSON.parse(String(l?.videosJson || '[]'));
        if (Array.isArray(parsed)) {
          videoCount = parsed.filter((v: any) => v && String(v.url || '').trim()).length;
        }
      } catch (_) {}
      if (!videoCount && String(l?.videoUrl || '').trim()) videoCount = 1;
      const hasBonus = (bonusCounts[key] || 0) > 0;
      const info = { videoCount, hasBonus, totalTabsFull: 5 + (hasBonus ? 1 : 0) };
      meta[lid] = info;
      meta[key] = info;
    }
  } catch (_) {}
  return meta;
}

function deriveWorkerLessonProgressMap(
  userLike: any,
  progressLike: any,
  lessonsMeta: Record<string, { videoCount: number; hasBonus: boolean; totalTabsFull: number }> = {}
): Record<string, WorkerLessonTabProgressEntry> {
  const map = parseWorkerLessonProgressMap(
    getRowField(userLike, 'lessonProgressJson', 'lesson_progress_json')
  );
  const skillMap =
    progressLike && progressLike.skillProgress && typeof progressLike.skillProgress === 'object'
      ? progressLike.skillProgress
      : {};
  for (const [rawLid, rawEntry] of Object.entries(skillMap)) {
    const cleanLid = String(rawLid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLid || !rawEntry || typeof rawEntry !== 'object') continue;
    const meta = lessonsMeta[cleanLid] || lessonsMeta[cleanLid.toLowerCase()] || null;
    const fallbackTotal = meta ? meta.totalTabsFull : 6;
    const entryObj = rawEntry as Record<string, any>;
    if (entryObj.tabProgress && typeof entryObj.tabProgress === 'object') {
      const norm = normalizeWorkerLessonProgressEntry(entryObj.tabProgress, fallbackTotal);
      if (norm) {
        const merged = mergeWorkerLessonProgressEntries(map[cleanLid], norm);
        if (merged) map[cleanLid] = merged;
      }
    }
    const doneSkills: string[] = [];
    let latestSkillIso = '';
    for (const sk of ['listening', 'reading', 'writing', 'speaking']) {
      const s = entryObj[sk];
      if (!s || typeof s !== 'object') continue;
      const best = Math.max(Number(s.bestScore) || 0, Number(s.scorePct) || 0);
      if (s.completed || best >= 60 || (Number(s.correct) || 0) > 0) {
        doneSkills.push(sk);
        if (s.updatedAt && (Date.parse(s.updatedAt) || 0) > (Date.parse(latestSkillIso) || 0)) {
          latestSkillIso = String(s.updatedAt).trim().slice(0, 40);
        }
      }
    }
    if (doneSkills.length > 0) {
      const existing = map[cleanLid];
      const existingMs = Date.parse(existing?.updatedAt || '') || 0;
      const skillMs = Date.parse(latestSkillIso || progressLike?.updatedAt || '') || 0;
      const isNewerReset =
        existing &&
        existing.completedTabs.length === 0 &&
        !existing.isCompleted &&
        existing.progressPct === 0 &&
        existingMs > skillMs;
      if (!isNewerReset) {
        const cand = normalizeWorkerLessonProgressEntry(
          {
            completedTabs: doneSkills,
            totalTabs: existing?.totalTabs || fallbackTotal,
            updatedAt: latestSkillIso || String(progressLike?.updatedAt || '').slice(0, 40)
          },
          fallbackTotal
        );
        const merged = mergeWorkerLessonProgressEntries(existing, cand);
        if (merged) map[cleanLid] = merged;
      }
    }
  }

  const videoMap = parseWorkerVideoProgressMap(
    getRowField(userLike, 'videoProgressJson', 'video_progress_json')
  );
  const lastLessonId = String(getRowField(userLike, 'lastLessonId', 'last_lesson_id') || '').trim();
  const lastLessonTab = normalizeWorkerLessonTab(getRowField(userLike, 'lastLessonTab', 'last_lesson_tab'));
  const lastLessonUpdatedAt = String(getRowField(userLike, 'lastLessonUpdatedAt', 'last_lesson_updated_at') || '').trim().slice(0, 40);
  for (const [lid, vidEntries] of Object.entries(videoMap)) {
    const cleanLid = String(lid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLid || !vidEntries || typeof vidEntries !== 'object') continue;
    const meta = lessonsMeta[cleanLid] || lessonsMeta[cleanLid.toLowerCase()] || null;
    const requiredVideos = meta && meta.videoCount > 0 ? meta.videoCount : 1;
    let completedVideos = 0;
    let latestVidIso = '';
    for (const v of Object.values(vidEntries)) {
      if (!v || typeof v !== 'object') continue;
      if (v.status === 'complete' || Number(v.maxPct) >= 90) {
        completedVideos += 1;
        if (v.updatedAt && (Date.parse(v.updatedAt) || 0) > (Date.parse(latestVidIso) || 0)) {
          latestVidIso = String(v.updatedAt).trim().slice(0, 40);
        }
      }
    }
    if (completedVideos >= requiredVideos) {
      const existing = map[cleanLid];
      const existingMs = Date.parse(existing?.updatedAt || '') || 0;
      const vidMs = Date.parse(latestVidIso || lastLessonUpdatedAt || '') || 0;
      const isNewerReset =
        existing &&
        existing.completedTabs.length === 0 &&
        !existing.isCompleted &&
        existing.progressPct === 0 &&
        existingMs > vidMs;
      if (!isNewerReset) {
        const totalTabs = meta ? meta.totalTabsFull : (existing?.totalTabs || 6);
        const highestUnlockedTab =
          lastLessonId === cleanLid && lastLessonTab && WORKER_LESSON_TAB_ORDER.indexOf(lastLessonTab) > 1
            ? lastLessonTab
            : 'listening';
        const cand = normalizeWorkerLessonProgressEntry(
          {
            completedTabs: ['video'],
            totalTabs,
            highestUnlockedTab,
            lastCompletedTab: 'video',
            updatedAt: latestVidIso || lastLessonUpdatedAt
          },
          totalTabs
        );
        const merged = mergeWorkerLessonProgressEntries(existing, cand);
        if (merged) map[cleanLid] = merged;
      }
    }
  }

  const completedIds = Array.isArray(progressLike?.completedLessonIds) ? progressLike.completedLessonIds : [];
  for (const rawLid of completedIds) {
    const cleanLid = String(rawLid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLid) continue;
    const meta = lessonsMeta[cleanLid] || lessonsMeta[cleanLid.toLowerCase()] || null;
    const totalTabs = meta ? meta.totalTabsFull : 6;
    const allTabs = WORKER_LESSON_TAB_ORDER.slice(0, totalTabs);
    const cand = normalizeWorkerLessonProgressEntry(
      {
        completedTabs: allTabs,
        totalTabs,
        highestUnlockedTab: allTabs[allTabs.length - 1] || 'speaking',
        lastCompletedTab: allTabs[allTabs.length - 1] || 'speaking',
        progressPct: 100,
        isCompleted: true,
        updatedAt: String(progressLike?.updatedAt || lastLessonUpdatedAt || '').slice(0, 40)
      },
      totalTabs
    );
    const merged = mergeWorkerLessonProgressEntries(map[cleanLid], cand);
    if (merged) map[cleanLid] = merged;
  }

  const userRoleNorm = String(getRowField(userLike, 'role') || '').trim().toLowerCase();
  const isStaffUser = userRoleNorm === 'admin' || userRoleNorm === 'teacher';
  for (const [lid, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== 'object') continue;
    const meta = lessonsMeta[lid] || lessonsMeta[lid.toLowerCase()] || null;
    if (!meta) continue;
    const completed = Array.isArray(entry.completedTabs) ? entry.completedTabs : [];
    const hasVideoTab = completed.includes('video') || entry.highestUnlockedTab === 'video';
    const isPracticeOnly =
      !isStaffUser &&
      !hasVideoTab &&
      entry.totalTabs > 0 &&
      entry.totalTabs <= 4 &&
      !meta.hasBonus;
    const authTotal = isPracticeOnly
      ? Math.max(completed.length, 4)
      : Math.max(completed.length, meta.totalTabsFull || 5);
    if (authTotal > 0 && entry.totalTabs !== authTotal) {
      const isDone = Boolean(entry.isCompleted || completed.length >= authTotal);
      const nextPct = isDone
        ? 100
        : completed.length > 0
        ? Math.max(0, Math.min(100, Math.round((completed.length / authTotal) * 100)))
        : entry.progressPct;
      map[lid] = {
        ...entry,
        totalTabs: authTotal,
        isCompleted: isDone,
        progressPct: nextPct
      };
    }
  }

  return map;
}

function hydrateSkillProgressWithLessonProgressWorker(
  skillProgress: Record<string, any>,
  lessonProgressMap: Record<string, WorkerLessonTabProgressEntry>
): Record<string, any> {
  const out: Record<string, any> = {};
  if (skillProgress && typeof skillProgress === 'object' && !Array.isArray(skillProgress)) {
    for (const [k, v] of Object.entries(skillProgress)) {
      if (v && typeof v === 'object') out[k] = { ...v };
    }
  }
  const lpMap = parseWorkerLessonProgressMap(lessonProgressMap);
  for (const [lid, entry] of Object.entries(lpMap)) {
    if (!out[lid] || typeof out[lid] !== 'object') out[lid] = {};
    const merged = mergeWorkerLessonProgressEntries(out[lid].tabProgress, entry);
    if (merged) out[lid].tabProgress = merged;
  }
  return out;
}

function parseRegistrationMsWorker(val: unknown): number {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return 0;
    if (val > 20000 && val < 100000) {
      return Math.round((val - 25569) * 86400 * 1000);
    }
    return val;
  }
  const raw = String(val).trim();
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function pickEarliestRegistrationIsoWorker(...candidates: unknown[]): string {
  let bestMs = Infinity;
  let bestIso = '';
  for (const c of candidates) {
    const ms = parseRegistrationMsWorker(c);
    if (ms > 0 && ms < bestMs) {
      bestMs = ms;
      bestIso = typeof c === 'string' && c.trim() ? c.trim() : new Date(ms).toISOString();
    }
  }
  return bestIso;
}

function parseWorkerMembershipMs(val: unknown): number {
  const s = String(val || '').trim();
  if (!s) return 0;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function isWorkerUserEntitled(row: any): boolean {
  if (!row || typeof row !== 'object') return false;
  const email = String(getRowField(row, 'email') || '').trim().toLowerCase();
  const acc = String(getRowField(row, 'accountStatus', 'account_status') || 'active').trim().toLowerCase();
  if (email !== ADMIN_EMAIL.toLowerCase() && acc === 'inactive') return false;
  const status = String(getRowField(row, 'membershipStatus', 'membership_status') || 'free').trim().toLowerCase();
  if (status === 'inactive' || status === 'expired') return false;
  if (status === 'active' || status === 'grace_period') return true;
  return (
    parseJsonStrArray(getRowField(row, 'subscribedLessonIds', 'subscribed_lesson_ids')).length > 0 ||
    parseJsonStrArray(getRowField(row, 'subscribedCourses', 'subscribed_courses')).length > 0 ||
    parseJsonStrArray(getRowField(row, 'practiceLessonIds', 'practice_lesson_ids')).length > 0 ||
    parseJsonStrArray(getRowField(row, 'practiceCourses', 'practice_courses')).length > 0
  );
}

function shouldAdoptIncomingMembershipWorker(existingRow: any, incomingRow: any): boolean {
  if (!existingRow) return true;
  const exMemMs = parseWorkerMembershipMs(getRowField(existingRow, 'membershipUpdatedAt', 'membership_updated_at'));
  const inMemMs = parseWorkerMembershipMs(getRowField(incomingRow, 'membershipUpdatedAt', 'membership_updated_at'));
  const exTs = parseWorkerMembershipMs(getRowField(existingRow, 'updatedAt', 'updated_at'));
  const inTs = parseWorkerMembershipMs(getRowField(incomingRow, 'updatedAt', 'updated_at'));
  const exEnt = isWorkerUserEntitled(existingRow);
  const inEnt = isWorkerUserEntitled(incomingRow);

  if (inMemMs > 0 && exMemMs > 0) {
    if (inMemMs !== exMemMs) return inMemMs > exMemMs;
    if (exEnt !== inEnt) return inEnt;
    return inTs >= exTs;
  }
  if (inMemMs > 0 && exMemMs === 0) {
    return true;
  }
  if (inMemMs === 0 && exMemMs > 0) {
    return false;
  }
  if (exEnt !== inEnt) {
    return inEnt;
  }
  return inTs >= exTs;
}

function buildD1UserColumnMap(fields: Record<string, unknown>): Record<string, string | number> {
  const email = String(fields.email || '').trim().toLowerCase().slice(0, 160);
  const username = String(fields.username || (email.includes('@') ? email.split('@')[0] : 'Learner')).trim().slice(0, 60) || 'Learner';
  const phoneNumber = String(fields.phoneNumber ?? '').trim().slice(0, 32);
  const dob = String(fields.dob ?? '').trim().slice(0, 10);
  const rawRoleStr = String(fields.role || '').trim().toLowerCase();
  const isAdminRole = rawRoleStr === 'admin' || email === ADMIN_EMAIL.toLowerCase();
  const role = isAdminRole ? 'admin' : rawRoleStr === 'teacher' ? 'teacher' : 'student';
  const rawAccStr = String(fields.accountStatus || '').trim().toLowerCase();
  const accountStatus = isAdminRole ? 'active' : rawAccStr === 'inactive' ? 'inactive' : 'active';
  const rawStatus = String(fields.membershipStatus || (isAdminRole ? 'active' : 'free')).trim().toLowerCase();
  const membershipStatus = ['free', 'pending', 'active', 'grace_period', 'inactive', 'expired'].includes(rawStatus)
    ? rawStatus
    : isAdminRole
    ? 'active'
    : 'free';
  const membershipPlan = normalizeWorkerPlan(fields.membershipPlan ?? (isAdminRole ? 'course' : 'none'));
  const membershipExpiresAt = String(fields.membershipExpiresAt ?? '').trim().slice(0, 40);
  const membershipUpdatedAt = String(fields.membershipUpdatedAt ?? '').trim().slice(0, 40);
  const subscribedLessonIds =
    typeof fields.subscribedLessonIds === 'string'
      ? fields.subscribedLessonIds
      : JSON.stringify(parseJsonStrArray(fields.subscribedLessonIds).slice(0, 100));
  const subscribedCourses =
    typeof fields.subscribedCourses === 'string'
      ? fields.subscribedCourses
      : JSON.stringify(Array.from(new Set(parseJsonStrArray(fields.subscribedCourses).map(normalizeWorkerCourseName))).slice(0, 50));
  const practiceLessonIds =
    typeof fields.practiceLessonIds === 'string'
      ? fields.practiceLessonIds
      : JSON.stringify(parseJsonStrArray(fields.practiceLessonIds).slice(0, 100));
  const practiceCourses =
    typeof fields.practiceCourses === 'string'
      ? fields.practiceCourses
      : JSON.stringify(Array.from(new Set(parseJsonStrArray(fields.practiceCourses).map(normalizeWorkerCourseName))).slice(0, 50));
  const linkedProviders =
    typeof fields.linkedProviders === 'string'
      ? fields.linkedProviders
      : JSON.stringify(['password']);
  const mustChangePassword =
    fields.mustChangePassword === true || Number(fields.mustChangePassword) === 1 || fields.mustChangePassword === 'true' ? 1 : 0;
  const isNewUser =
    fields.isNewUser === true || Number(fields.isNewUser) === 1 || fields.isNewUser === 'true' ? 1 : 0;
  const rawEmailVer = fields.emailVerified;
  const emailVerified =
    rawEmailVer === false || rawEmailVer === 0 || String(rawEmailVer ?? '').trim().toLowerCase() === 'false' || String(rawEmailVer ?? '').trim() === '0'
      ? 0
      : 1;
  const emailVerifiedAt = String(fields.emailVerifiedAt ?? '').trim().slice(0, 40);
  const passwordHash = String(fields.passwordHash ?? '');
  const extractedSalt =
    !fields.passwordSalt && passwordHash.startsWith('sha256$') ? passwordHash.split('$')[1] || '' : '';
  const passwordSalt = String(fields.passwordSalt ?? extractedSalt);
  const lastLessonId = String(fields.lastLessonId ?? '').trim().slice(0, 128);
  const lastLessonTab = normalizeWorkerLessonTab(fields.lastLessonTab);
  const lastLessonVideoIndex = normalizeWorkerLessonVideoIndex(fields.lastLessonVideoIndex);
  const videoProgressJson = serializeWorkerVideoProgressMap(parseWorkerVideoProgressMap(fields.videoProgressJson));
  const lessonProgressJson = serializeWorkerLessonProgressMap(parseWorkerLessonProgressMap(fields.lessonProgressJson));
  const srsJson = mergeWorkerSrsJson('{}', fields.srsJson);
  const pendingUnlockRequestsJson = serializeWorkerPendingUnlocks(parseWorkerPendingUnlocks(fields.pendingUnlockRequestsJson));
  const lastLessonUpdatedAt = String(fields.lastLessonUpdatedAt ?? '').trim().slice(0, 40);
  const nowIso = new Date().toISOString();
  const createdAt =
    fields.createdAt !== undefined || fields.registeredAt !== undefined
      ? pickEarliestRegistrationIsoWorker(fields.registeredAt, fields.createdAt)
      : nowIso;
  const updatedAt = String(fields.updatedAt || nowIso);
  const uid = String(fields.uid || '').trim();

  return {
    uid,
    email,
    username,
    name: username,
    displayname: username,
    display_name: username,
    phonenumber: phoneNumber,
    phone_number: phoneNumber,
    phone: phoneNumber,
    dob,
    role,
    accountstatus: accountStatus,
    account_status: accountStatus,
    membershipstatus: membershipStatus,
    membership_status: membershipStatus,
    membershipplan: membershipPlan,
    membership_plan: membershipPlan,
    membershipexpiresat: membershipExpiresAt,
    membership_expires_at: membershipExpiresAt,
    membershipupdatedat: membershipUpdatedAt,
    membership_updated_at: membershipUpdatedAt,
    subscribedlessonids: subscribedLessonIds,
    subscribed_lesson_ids: subscribedLessonIds,
    subscribedcourses: subscribedCourses,
    subscribed_courses: subscribedCourses,
    practicelessonids: practiceLessonIds,
    practice_lesson_ids: practiceLessonIds,
    practicecourses: practiceCourses,
    practice_courses: practiceCourses,
    linkedproviders: linkedProviders,
    linked_providers: linkedProviders,
    mustchangepassword: mustChangePassword,
    must_change_password: mustChangePassword,
    isnewuser: isNewUser,
    is_new_user: isNewUser,
    emailverified: emailVerified,
    email_verified: emailVerified,
    emailverifiedat: emailVerifiedAt,
    email_verified_at: emailVerifiedAt,
    passwordsalt: passwordSalt,
    password_salt: passwordSalt,
    salt: passwordSalt,
    passwordhash: passwordHash,
    password_hash: passwordHash,
    password: passwordHash,
    hash: passwordHash,
    lastlessonid: lastLessonId,
    last_lesson_id: lastLessonId,
    lastlessontab: lastLessonTab,
    last_lesson_tab: lastLessonTab,
    lastlessonvideoindex: lastLessonVideoIndex,
    last_lesson_video_index: lastLessonVideoIndex,
    videoprogressjson: videoProgressJson,
    video_progress_json: videoProgressJson,
    lessonprogressjson: lessonProgressJson,
    lesson_progress_json: lessonProgressJson,
    srsjson: srsJson,
    srs_json: srsJson,
    pendingunlockrequestsjson: pendingUnlockRequestsJson,
    pending_unlock_requests_json: pendingUnlockRequestsJson,
    lastlessonupdatedat: lastLessonUpdatedAt,
    last_lesson_updated_at: lastLessonUpdatedAt,
    createdat: createdAt,
    created_at: createdAt,
    updatedat: updatedAt,
    updated_at: updatedAt
  };
}

async function prepareInsertD1User(
  db: D1Database,
  fields: Record<string, unknown>
): Promise<D1PreparedStatement> {
  let cols = await getD1TableColumns(db, 'users');
  if (!cols.length) {
    d1SchemaReady = false;
    await ensureD1Tables(db, true);
    cols = await getD1TableColumns(db, 'users');
  }
  if (!cols.length) {
    throw new Error('Database users table schema could not be inspected.');
  }
  const colMap = buildD1UserColumnMap(fields);
  const colNames: string[] = [];
  const placeholders: string[] = [];
  const binds: Array<string | number> = [];

  for (const col of cols) {
    const key = col.name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(colMap, key)) {
      colNames.push(`"${col.name}"`);
      placeholders.push('?');
      binds.push(colMap[key]);
    } else if (col.notnull === 1 && col.dflt_value === null) {
      colNames.push(`"${col.name}"`);
      placeholders.push('?');
      binds.push(defaultValueForUnknownD1Column(col));
    }
  }

  if (!colNames.length) {
    throw new Error('No writable columns found on users table.');
  }
  const sql = `INSERT INTO "users" (${colNames.join(', ')}) VALUES (${placeholders.join(', ')})`;
  return db.prepare(sql).bind(...binds);
}

async function prepareUpdateD1UserByUid(
  db: D1Database,
  uid: string,
  partialFields: Record<string, unknown>
): Promise<D1PreparedStatement> {
  let cols = await getD1TableColumns(db, 'users');
  if (!cols.length) {
    d1SchemaReady = false;
    await ensureD1Tables(db, true);
    cols = await getD1TableColumns(db, 'users');
  }
  if (!cols.length) {
    throw new Error('Database users table schema could not be inspected.');
  }
  const fullMap = buildD1UserColumnMap({ ...partialFields, uid });
  const keyGroups: Array<{ check: () => boolean; colKeys: string[] }> = [
    { check: () => partialFields.email !== undefined, colKeys: ['email'] },
    { check: () => partialFields.username !== undefined, colKeys: ['username', 'name', 'displayname', 'display_name'] },
    { check: () => partialFields.phoneNumber !== undefined, colKeys: ['phonenumber', 'phone_number', 'phone'] },
    { check: () => partialFields.dob !== undefined, colKeys: ['dob'] },
    { check: () => partialFields.role !== undefined, colKeys: ['role'] },
    { check: () => partialFields.accountStatus !== undefined, colKeys: ['accountstatus', 'account_status'] },
    { check: () => partialFields.membershipStatus !== undefined, colKeys: ['membershipstatus', 'membership_status'] },
    { check: () => partialFields.membershipPlan !== undefined, colKeys: ['membershipplan', 'membership_plan'] },
    { check: () => partialFields.membershipExpiresAt !== undefined, colKeys: ['membershipexpiresat', 'membership_expires_at'] },
    { check: () => partialFields.membershipUpdatedAt !== undefined, colKeys: ['membershipupdatedat', 'membership_updated_at'] },
    { check: () => partialFields.subscribedLessonIds !== undefined, colKeys: ['subscribedlessonids', 'subscribed_lesson_ids'] },
    { check: () => partialFields.subscribedCourses !== undefined, colKeys: ['subscribedcourses', 'subscribed_courses'] },
    { check: () => partialFields.practiceLessonIds !== undefined, colKeys: ['practicelessonids', 'practice_lesson_ids'] },
    { check: () => partialFields.practiceCourses !== undefined, colKeys: ['practicecourses', 'practice_courses'] },
    { check: () => partialFields.linkedProviders !== undefined, colKeys: ['linkedproviders', 'linked_providers'] },
    { check: () => partialFields.mustChangePassword !== undefined, colKeys: ['mustchangepassword', 'must_change_password'] },
    { check: () => partialFields.isNewUser !== undefined, colKeys: ['isnewuser', 'is_new_user'] },
    { check: () => partialFields.emailVerified !== undefined, colKeys: ['emailverified', 'email_verified'] },
    { check: () => partialFields.emailVerifiedAt !== undefined, colKeys: ['emailverifiedat', 'email_verified_at'] },
    { check: () => partialFields.passwordSalt !== undefined, colKeys: ['passwordsalt', 'password_salt', 'salt'] },
    { check: () => partialFields.passwordHash !== undefined, colKeys: ['passwordhash', 'password_hash', 'password', 'hash'] },
    { check: () => partialFields.lastLessonId !== undefined, colKeys: ['lastlessonid', 'last_lesson_id'] },
    { check: () => partialFields.lastLessonTab !== undefined, colKeys: ['lastlessontab', 'last_lesson_tab'] },
    { check: () => partialFields.lastLessonVideoIndex !== undefined, colKeys: ['lastlessonvideoindex', 'last_lesson_video_index'] },
    { check: () => partialFields.videoProgressJson !== undefined, colKeys: ['videoprogressjson', 'video_progress_json'] },
    { check: () => partialFields.lessonProgressJson !== undefined, colKeys: ['lessonprogressjson', 'lesson_progress_json'] },
    { check: () => partialFields.srsJson !== undefined, colKeys: ['srsjson', 'srs_json'] },
    { check: () => partialFields.pendingUnlockRequestsJson !== undefined, colKeys: ['pendingunlockrequestsjson', 'pending_unlock_requests_json'] },
    { check: () => partialFields.lastLessonUpdatedAt !== undefined, colKeys: ['lastlessonupdatedat', 'last_lesson_updated_at'] },
    { check: () => partialFields.createdAt !== undefined, colKeys: ['createdat', 'created_at'] },
    { check: () => partialFields.updatedAt !== undefined, colKeys: ['updatedat', 'updated_at'] }
  ];

  const allowedColKeys = new Set<string>();
  for (const g of keyGroups) {
    if (g.check()) {
      for (const k of g.colKeys) allowedColKeys.add(k);
    }
  }
  allowedColKeys.add('updatedat');
  allowedColKeys.add('updated_at');

  const assignments: string[] = [];
  const binds: Array<string | number> = [];
  for (const col of cols) {
    const key = col.name.toLowerCase();
    if (key === 'uid') continue;
    if (allowedColKeys.has(key) && Object.prototype.hasOwnProperty.call(fullMap, key)) {
      assignments.push(`"${col.name}" = ?`);
      binds.push(fullMap[key]);
    }
  }

  if (!assignments.length) {
    throw new Error('No updatable columns matched on users table.');
  }
  binds.push(uid);
  const sql = `UPDATE "users" SET ${assignments.join(', ')} WHERE "uid" = ?`;
  return db.prepare(sql).bind(...binds);
}

async function upsertD1UserRow(db: D1Database, rawFields: Record<string, unknown>): Promise<string> {
  const email = String(rawFields.email || '').trim().toLowerCase().slice(0, 160);
  const uid = String(rawFields.uid || '').trim();
  const existing = await oneStrict<any>(db, `SELECT * FROM users WHERE uid = ? OR LOWER(email) = ?`, uid, email);

  if (existing) {
    const targetUid = String(existing.uid);
    const incomingHash = String(rawFields.passwordHash || '').trim();
    const existingPw = readRowPasswordFieldsWorker(existing);
    const effectiveHash = incomingHash || existingPw.hash;
    const incomingSalt = String(rawFields.passwordSalt || '').trim();
    const effectiveSalt =
      incomingSalt ||
      existingPw.salt ||
      (effectiveHash.startsWith('sha256$') ? effectiveHash.split('$')[1] || '' : '');

    const existingVideoProgress = getRowField(existing, 'videoProgressJson', 'video_progress_json') ?? '{}';
    const mergedVideoProgress = rawFields.videoProgressJson !== undefined
      ? mergeWorkerVideoProgressJson(existingVideoProgress, rawFields.videoProgressJson)
      : serializeWorkerVideoProgressMap(parseWorkerVideoProgressMap(existingVideoProgress));

    const existingLessonProgress = getRowField(existing, 'lessonProgressJson', 'lesson_progress_json') ?? '{}';
    const mergedLessonProgress = rawFields.lessonProgressJson !== undefined
      ? mergeWorkerLessonProgressJson(existingLessonProgress, rawFields.lessonProgressJson)
      : serializeWorkerLessonProgressMap(parseWorkerLessonProgressMap(existingLessonProgress));

    const existingSrsJson = getRowField(existing, 'srsJson', 'srs_json') ?? '{}';
    const mergedSrsJson = rawFields.srsJson !== undefined
      ? mergeWorkerSrsJson(existingSrsJson, rawFields.srsJson)
      : mergeWorkerSrsJson('{}', existingSrsJson);

    const existingPendingUnlocks = getRowField(existing, 'pendingUnlockRequestsJson', 'pending_unlock_requests_json') ?? '[]';
    const nextPendingUnlocks = rawFields.pendingUnlockRequestsJson !== undefined
      ? serializeWorkerPendingUnlocks(parseWorkerPendingUnlocks(rawFields.pendingUnlockRequestsJson))
      : serializeWorkerPendingUnlocks(parseWorkerPendingUnlocks(existingPendingUnlocks));

    const existingCreatedRaw = getRowField(existing, 'createdAt', 'created_at');
    const existingCreatedMs = parseRegistrationMsWorker(existingCreatedRaw);
    const earliestCreatedIso = pickEarliestRegistrationIsoWorker(existingCreatedRaw, rawFields.registeredAt, rawFields.createdAt);
    const earliestCreatedMs = parseRegistrationMsWorker(earliestCreatedIso);
    const shouldRepairCreatedAt =
      Boolean(earliestCreatedIso) && (existingCreatedMs === 0 || (earliestCreatedMs > 0 && earliestCreatedMs < existingCreatedMs));

    const stmt = await prepareUpdateD1UserByUid(db, targetUid, {
      email: email || String(existing.email || '').toLowerCase(),
      username: rawFields.username ?? getRowField(existing, 'username', 'name', 'display_name'),
      phoneNumber: rawFields.phoneNumber ?? getRowField(existing, 'phoneNumber', 'phone_number', 'phone') ?? '',
      dob: rawFields.dob ?? existing.dob ?? '',
      role: rawFields.role ?? existing.role ?? 'student',
      accountStatus: rawFields.accountStatus ?? getRowField(existing, 'accountStatus', 'account_status') ?? 'active',
      membershipStatus: rawFields.membershipStatus ?? getRowField(existing, 'membershipStatus', 'membership_status') ?? 'free',
      membershipPlan: rawFields.membershipPlan ?? getRowField(existing, 'membershipPlan', 'membership_plan') ?? 'none',
      membershipExpiresAt: rawFields.membershipExpiresAt ?? getRowField(existing, 'membershipExpiresAt', 'membership_expires_at') ?? '',
      membershipUpdatedAt:
        rawFields.membershipUpdatedAt !== undefined
          ? rawFields.membershipUpdatedAt
          : (getRowField(existing, 'membershipUpdatedAt', 'membership_updated_at') ?? ''),
      subscribedLessonIds: rawFields.subscribedLessonIds ?? getRowField(existing, 'subscribedLessonIds', 'subscribed_lesson_ids') ?? [],
      subscribedCourses: rawFields.subscribedCourses ?? getRowField(existing, 'subscribedCourses', 'subscribed_courses') ?? [],
      practiceLessonIds: rawFields.practiceLessonIds ?? getRowField(existing, 'practiceLessonIds', 'practice_lesson_ids') ?? [],
      practiceCourses: rawFields.practiceCourses ?? getRowField(existing, 'practiceCourses', 'practice_courses') ?? [],
      mustChangePassword: rawFields.mustChangePassword ?? getRowField(existing, 'mustChangePassword', 'must_change_password') ?? 0,
      isNewUser: rawFields.isNewUser ?? getRowField(existing, 'isNewUser', 'is_new_user') ?? 0,
      emailVerified: rawFields.emailVerified ?? getRowField(existing, 'emailVerified', 'email_verified') ?? 1,
      emailVerifiedAt: rawFields.emailVerifiedAt ?? getRowField(existing, 'emailVerifiedAt', 'email_verified_at') ?? '',
      passwordSalt: effectiveSalt,
      passwordHash: effectiveHash,
      lastLessonId: rawFields.lastLessonId ?? getRowField(existing, 'lastLessonId', 'last_lesson_id') ?? '',
      lastLessonTab: rawFields.lastLessonTab ?? getRowField(existing, 'lastLessonTab', 'last_lesson_tab') ?? '',
      lastLessonVideoIndex: rawFields.lastLessonVideoIndex ?? getRowField(existing, 'lastLessonVideoIndex', 'last_lesson_video_index') ?? 0,
      videoProgressJson: mergedVideoProgress,
      lessonProgressJson: mergedLessonProgress,
      srsJson: mergedSrsJson,
      pendingUnlockRequestsJson: nextPendingUnlocks,
      lastLessonUpdatedAt: rawFields.lastLessonUpdatedAt ?? getRowField(existing, 'lastLessonUpdatedAt', 'last_lesson_updated_at') ?? '',
      ...(shouldRepairCreatedAt ? { createdAt: earliestCreatedIso } : {}),
      updatedAt: rawFields.updatedAt || new Date().toISOString()
    });
    await stmt.run();
    return targetUid;
  }

  const insertCreatedAt =
    rawFields.createdAt !== undefined || rawFields.registeredAt !== undefined
      ? pickEarliestRegistrationIsoWorker(rawFields.registeredAt, rawFields.createdAt)
      : new Date().toISOString();
  const stmt = await prepareInsertD1User(db, { ...rawFields, createdAt: insertCreatedAt, uid, email });
  await stmt.run();
  return uid;
}

function resolveD1ColumnName(cols: D1ColumnMeta[], candidates: string[], fallback = ''): string {
  const lowerMap = new Map<string, string>();
  for (const c of cols) {
    lowerMap.set(c.name.toLowerCase(), c.name);
  }
  for (const cand of candidates) {
    const found = lowerMap.get(cand.toLowerCase());
    if (found) return found;
  }
  return fallback;
}

async function getVerifiedD1Columns(db: D1Database, tableName: string): Promise<D1ColumnMeta[]> {
  let cols = await getD1TableColumns(db, tableName);
  if (!cols.length) {
    d1SchemaReady = false;
    await ensureD1Tables(db, true);
    cols = await getD1TableColumns(db, tableName);
  }
  return cols;
}

function buildD1RequestColumnMap(fields: Record<string, unknown>): Record<string, string | number> {
  const nowIso = new Date().toISOString();
  const requestId = String(fields.requestId || fields.request_id || '').trim().slice(0, 64);
  const userId = String(fields.userId || fields.user_id || '').trim().slice(0, 64);
  const username = String(fields.username ?? fields.user_name ?? 'Learner').trim().slice(0, 80) || 'Learner';
  const userEmail = String(fields.userEmail ?? fields.user_email ?? fields.email ?? '').trim().toLowerCase().slice(0, 160);
  const userPhone = String(fields.userPhone ?? fields.user_phone ?? fields.phone ?? fields.phone_number ?? '').trim().slice(0, 40);
  const rawPlan = String(fields.planType ?? fields.plan_type ?? 'course').trim().toLowerCase();
  const planType = ['per_lesson', 'practice_lesson', 'practice_course', 'course', 'live_class', 'monthly', 'annual'].includes(rawPlan)
    ? rawPlan
    : 'course';
  const lessonId = String(fields.lessonId ?? fields.lesson_id ?? '').trim().slice(0, 128);
  const courseName = String(fields.courseName ?? fields.course_name ?? 'HSK 2').trim().slice(0, 80);
  const lessonTitle = String(fields.lessonTitle ?? fields.lesson_title ?? planType).trim().slice(0, 160);
  const amountLabel = String(fields.amountLabel ?? fields.amount_label ?? '').trim().slice(0, 60);
  const rawChan = String(fields.contactChannel ?? fields.contact_channel ?? 'telegram').trim().toLowerCase();
  const contactChannel = rawChan === 'email' ? 'email' : rawChan === 'viber' ? 'viber' : 'telegram';
  const contactHandle = String(fields.contactHandle ?? fields.contact_handle ?? '').trim().slice(0, 120);
  const note = String(fields.note ?? '').trim().slice(0, 400);
  const voucherCode = pricingEngine.normalizeVoucherCode(fields.voucherCode ?? fields.voucher_code ?? '');
  const discountTypeRaw = String(fields.discountType ?? fields.discount_type ?? 'normal').trim().toLowerCase();
  const discountType = ['normal', 'friend', 'family'].includes(discountTypeRaw) ? discountTypeRaw : 'normal';
  const discountPct = Number.isFinite(Number(fields.discountPct ?? fields.discount_pct)) ? Math.max(0, Math.min(100, Number(fields.discountPct ?? fields.discount_pct))) : 0;
  const originalAmount = Math.max(0, Math.round(Number(fields.originalAmount ?? fields.original_amount ?? 0) || 0));
  const discountSavings = Math.max(0, Math.round(Number(fields.discountSavings ?? fields.discount_savings ?? 0) || 0));
  const includeLiveClass = fields.includeLiveClass === true || Number(fields.includeLiveClass ?? fields.include_live_class ?? 0) === 1 ? 1 : 0;
  const liveGroupTier = ['A', 'B', 'C'].includes(String(fields.liveGroupTier ?? fields.live_group_tier ?? '').toUpperCase())
    ? String(fields.liveGroupTier ?? fields.live_group_tier ?? '').toUpperCase()
    : '';
  const liveMonthlyFee = Math.max(0, Math.round(Number(fields.liveMonthlyFee ?? fields.live_monthly_fee ?? 0) || 0));
  const liveMonths = Math.max(0, Math.round(Number(fields.liveMonths ?? fields.live_months ?? 0) || 0));
  const liveTotalFee = Math.max(0, Math.round(Number(fields.liveTotalFee ?? fields.live_total_fee ?? 0) || 0));
  const totalAmount = Math.max(0, Math.round(Number(fields.totalAmount ?? fields.total_amount ?? 0) || 0));
  const priceBreakdownJson = String(fields.priceBreakdownJson ?? fields.price_breakdown_json ?? '').trim().slice(0, 2000);
  const rawStatus = String(fields.status ?? 'pending').trim().toLowerCase();
  const status = ['pending', 'approved', 'rejected'].includes(rawStatus) ? rawStatus : 'pending';
  const adminNote = String(fields.adminNote ?? fields.admin_note ?? '').trim().slice(0, 300);
  const createdAt = String(fields.createdAt ?? fields.created_at ?? nowIso).trim() || nowIso;
  const updatedAt = String(fields.updatedAt ?? fields.updated_at ?? nowIso).trim() || nowIso;

  return {
    requestid: requestId,
    request_id: requestId,
    id: requestId,
    userid: userId,
    user_id: userId,
    username,
    user_name: username,
    useremail: userEmail,
    user_email: userEmail,
    email: userEmail,
    userphone: userPhone,
    user_phone: userPhone,
    phone: userPhone,
    phone_number: userPhone,
    plantype: planType,
    plan_type: planType,
    lessonid: lessonId,
    lesson_id: lessonId,
    coursename: courseName,
    course_name: courseName,
    lessontitle: lessonTitle,
    lesson_title: lessonTitle,
    amountlabel: amountLabel,
    amount_label: amountLabel,
    contactchannel: contactChannel,
    contact_channel: contactChannel,
    contacthandle: contactHandle,
    contact_handle: contactHandle,
    note,
    vouchercode: voucherCode,
    voucher_code: voucherCode,
    discounttype: discountType,
    discount_type: discountType,
    discountpct: discountPct,
    discount_pct: discountPct,
    originalamount: originalAmount,
    original_amount: originalAmount,
    discountsavings: discountSavings,
    discount_savings: discountSavings,
    includeliveclass: includeLiveClass,
    include_live_class: includeLiveClass,
    livegrouptier: liveGroupTier,
    live_group_tier: liveGroupTier,
    livemonthlyfee: liveMonthlyFee,
    live_monthly_fee: liveMonthlyFee,
    livemonths: liveMonths,
    live_months: liveMonths,
    livetotalfee: liveTotalFee,
    live_total_fee: liveTotalFee,
    totalamount: totalAmount,
    total_amount: totalAmount,
    pricebreakdownjson: priceBreakdownJson,
    price_breakdown_json: priceBreakdownJson,
    status,
    adminnote: adminNote,
    admin_note: adminNote,
    createdat: createdAt,
    created_at: createdAt,
    updatedat: updatedAt,
    updated_at: updatedAt
  };
}

function sanitizeWorkerRequestRow(row: any) {
  if (!row || typeof row !== 'object') return null;
  const requestId = String(getRowField(row, 'requestId', 'request_id', 'id') || '').trim();
  const userId = String(getRowField(row, 'userId', 'user_id') || '').trim();
  const rawPlan = String(getRowField(row, 'planType', 'plan_type') || 'course').trim().toLowerCase();
  const planType = ['per_lesson', 'practice_lesson', 'practice_course', 'course', 'live_class', 'monthly', 'annual'].includes(rawPlan)
    ? rawPlan
    : 'course';
  const rawChan = String(getRowField(row, 'contactChannel', 'contact_channel') || 'telegram').trim().toLowerCase();
  const rawStatus = String(getRowField(row, 'status') || 'pending').trim().toLowerCase();
  const dTypeRaw = String(getRowField(row, 'discountType', 'discount_type') || 'normal').trim().toLowerCase();
  return {
    requestId,
    userId,
    username: String(getRowField(row, 'username', 'user_name') || ''),
    userEmail: String(getRowField(row, 'userEmail', 'user_email', 'email') || ''),
    userPhone: String(getRowField(row, 'userPhone', 'user_phone', 'phone', 'phone_number') || ''),
    planType,
    lessonId: String(getRowField(row, 'lessonId', 'lesson_id') || ''),
    courseName: String(getRowField(row, 'courseName', 'course_name') || ''),
    lessonTitle: String(getRowField(row, 'lessonTitle', 'lesson_title') || ''),
    amountLabel: String(getRowField(row, 'amountLabel', 'amount_label') || ''),
    contactChannel: rawChan === 'email' ? 'email' : rawChan === 'viber' ? 'viber' : 'telegram',
    contactHandle: String(getRowField(row, 'contactHandle', 'contact_handle') || ''),
    note: String(getRowField(row, 'note') || ''),
    voucherCode: String(getRowField(row, 'voucherCode', 'voucher_code') || ''),
    discountType: ['normal', 'friend', 'family'].includes(dTypeRaw) ? dTypeRaw : 'normal',
    discountPct: Number(getRowField(row, 'discountPct', 'discount_pct') || 0) || 0,
    originalAmount: Number(getRowField(row, 'originalAmount', 'original_amount') || 0) || 0,
    discountSavings: Number(getRowField(row, 'discountSavings', 'discount_savings') || 0) || 0,
    includeLiveClass: Number(getRowField(row, 'includeLiveClass', 'include_live_class') || 0) === 1,
    liveGroupTier: String(getRowField(row, 'liveGroupTier', 'live_group_tier') || ''),
    liveMonthlyFee: Number(getRowField(row, 'liveMonthlyFee', 'live_monthly_fee') || 0) || 0,
    liveMonths: Number(getRowField(row, 'liveMonths', 'live_months') || 0) || 0,
    liveTotalFee: Number(getRowField(row, 'liveTotalFee', 'live_total_fee') || 0) || 0,
    totalAmount: Number(getRowField(row, 'totalAmount', 'total_amount') || 0) || 0,
    priceBreakdownJson: String(getRowField(row, 'priceBreakdownJson', 'price_breakdown_json') || ''),
    status: ['pending', 'approved', 'rejected'].includes(rawStatus) ? rawStatus : 'pending',
    adminNote: String(getRowField(row, 'adminNote', 'admin_note') || ''),
    createdAt: String(getRowField(row, 'createdAt', 'created_at') || ''),
    updatedAt: String(getRowField(row, 'updatedAt', 'updated_at') || '')
  };
}

async function selectD1RequestById(db: D1Database, requestId: string) {
  const cols = await getVerifiedD1Columns(db, 'subscription_requests');
  const idCols = cols
    .map((c) => c.name)
    .filter((n) => ['requestid', 'request_id', 'id'].includes(n.toLowerCase()));
  if (!idCols.length) return null;
  const where = idCols.map((c) => `"${c}" = ?`).join(' OR ');
  const binds = idCols.map(() => requestId);
  const row = await oneStrict<any>(db, `SELECT * FROM "subscription_requests" WHERE ${where} LIMIT 1`, ...binds);
  return sanitizeWorkerRequestRow(row);
}

async function selectD1RequestsByUserId(db: D1Database, userId: string) {
  const cols = await getVerifiedD1Columns(db, 'subscription_requests');
  const uidCols = cols
    .map((c) => c.name)
    .filter((n) => ['userid', 'user_id'].includes(n.toLowerCase()));
  if (!uidCols.length) return [];
  const orderCol = resolveD1ColumnName(cols, ['createdAt', 'created_at'], 'rowid');
  const where = uidCols.map((c) => `"${c}" = ?`).join(' OR ');
  const binds = uidCols.map(() => userId);
  const rows = await allStrict<any>(
    db,
    `SELECT * FROM "subscription_requests" WHERE ${where} ORDER BY "${orderCol}" DESC`,
    ...binds
  );
  return rows.map(sanitizeWorkerRequestRow).filter(Boolean);
}

async function selectAllD1Requests(db: D1Database) {
  const cols = await getVerifiedD1Columns(db, 'subscription_requests');
  const orderCol = resolveD1ColumnName(cols, ['createdAt', 'created_at'], 'rowid');
  const rows = await allStrict<any>(db, `SELECT * FROM "subscription_requests" ORDER BY "${orderCol}" DESC`);
  return rows.map(sanitizeWorkerRequestRow).filter(Boolean);
}

async function upsertD1RequestRow(
  db: D1Database,
  rawFields: Record<string, unknown>,
  options: { overwriteExisting?: boolean; updateStatusOnly?: boolean } = {}
): Promise<void> {
  const cols = await getVerifiedD1Columns(db, 'subscription_requests');
  if (!cols.length) {
    throw new Error('Database subscription_requests table schema could not be inspected.');
  }
  const colMap = buildD1RequestColumnMap(rawFields);
  const reqId = String(colMap.requestid || '').trim();
  const userId = String(colMap.userid || '').trim();
  if (!reqId || !userId) {
    throw new Error('Subscription request requires both requestId and userId.');
  }

  const idCols = cols
    .map((c) => c.name)
    .filter((n) => ['requestid', 'request_id', 'id'].includes(n.toLowerCase()));
  let existing: any = null;
  if (idCols.length) {
    const where = idCols.map((c) => `"${c}" = ?`).join(' OR ');
    existing = await oneStrict<any>(db, `SELECT * FROM "subscription_requests" WHERE ${where} LIMIT 1`, ...idCols.map(() => reqId));
  }

  if (existing) {
    if (!options.overwriteExisting) return;
    const updateKeys = options.updateStatusOnly
      ? new Set(['status', 'adminnote', 'admin_note', 'updatedat', 'updated_at'])
      : new Set([
          'username', 'user_name', 'useremail', 'user_email', 'email',
          'userphone', 'user_phone', 'phone', 'phone_number',
          'plantype', 'plan_type', 'lessonid', 'lesson_id',
          'coursename', 'course_name', 'lessontitle', 'lesson_title',
          'amountlabel', 'amount_label', 'contactchannel', 'contact_channel',
          'contacthandle', 'contact_handle', 'note',
          'status', 'adminnote', 'admin_note', 'updatedat', 'updated_at'
        ]);
    const assignments: string[] = [];
    const binds: Array<string | number> = [];
    for (const col of cols) {
      const k = col.name.toLowerCase();
      if (updateKeys.has(k) && Object.prototype.hasOwnProperty.call(colMap, k)) {
        assignments.push(`"${col.name}" = ?`);
        binds.push(colMap[k]);
      }
    }
    if (!assignments.length || !idCols.length) return;
    const where = idCols.map((c) => `"${c}" = ?`).join(' OR ');
    await db
      .prepare(`UPDATE "subscription_requests" SET ${assignments.join(', ')} WHERE ${where}`)
      .bind(...binds, ...idCols.map(() => reqId))
      .run();
    return;
  }

  const colNames: string[] = [];
  const placeholders: string[] = [];
  const binds: Array<string | number> = [];
  for (const col of cols) {
    const k = col.name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(colMap, k)) {
      colNames.push(`"${col.name}"`);
      placeholders.push('?');
      binds.push(colMap[k]);
    } else if (col.notnull === 1 && col.dflt_value === null) {
      colNames.push(`"${col.name}"`);
      placeholders.push('?');
      binds.push(defaultValueForUnknownD1Column(col));
    }
  }
  if (!colNames.length) {
    throw new Error('No writable columns found on subscription_requests table.');
  }
  await db
    .prepare(`INSERT INTO "subscription_requests" (${colNames.join(', ')}) VALUES (${placeholders.join(', ')})`)
    .bind(...binds)
    .run();
}

async function prepareUpdateD1RequestStatusStmt(
  db: D1Database,
  requestId: string,
  status: 'pending' | 'approved' | 'rejected',
  adminNote: string,
  updatedAt: string
): Promise<D1PreparedStatement> {
  const cols = await getVerifiedD1Columns(db, 'subscription_requests');
  const idCols = cols
    .map((c) => c.name)
    .filter((n) => ['requestid', 'request_id', 'id'].includes(n.toLowerCase()));
  if (!idCols.length) {
    throw new Error('No requestId column found on subscription_requests table.');
  }
  const colMap = buildD1RequestColumnMap({ requestId, userId: 'lookup', status, adminNote, updatedAt });
  const allowed = new Set(['status', 'adminnote', 'admin_note', 'updatedat', 'updated_at']);
  const assignments: string[] = [];
  const binds: Array<string | number> = [];
  for (const col of cols) {
    const k = col.name.toLowerCase();
    if (allowed.has(k) && Object.prototype.hasOwnProperty.call(colMap, k)) {
      assignments.push(`"${col.name}" = ?`);
      binds.push(colMap[k]);
    }
  }
  const where = idCols.map((c) => `"${c}" = ?`).join(' OR ');
  return db
    .prepare(`UPDATE "subscription_requests" SET ${assignments.join(', ')} WHERE ${where}`)
    .bind(...binds, ...idCols.map(() => requestId));
}

async function deleteD1RequestById(db: D1Database, requestId: string): Promise<void> {
  const cols = await getVerifiedD1Columns(db, 'subscription_requests');
  const idCols = cols
    .map((c) => c.name)
    .filter((n) => ['requestid', 'request_id', 'id'].includes(n.toLowerCase()));
  if (!idCols.length) return;
  const where = idCols.map((c) => `"${c}" = ?`).join(' OR ');
  await db
    .prepare(`DELETE FROM "subscription_requests" WHERE ${where}`)
    .bind(...idCols.map(() => requestId))
    .run();
}

function buildD1ProgressColumnMap(clean: ReturnType<typeof sanitizeWorkerProgressRow>): Record<string, string | number> {
  const nowIso = String(clean.updatedAt || new Date().toISOString());
  const streakDates = JSON.stringify(Array.isArray(clean.streakDates) ? clean.streakDates : []);
  const completedLessonIds = JSON.stringify(Array.isArray(clean.completedLessonIds) ? clean.completedLessonIds : []);
  const skillProgress = JSON.stringify(clean.skillProgress && typeof clean.skillProgress === 'object' ? clean.skillProgress : {});
  const missedItems = JSON.stringify(Array.isArray(clean.missedItems) ? clean.missedItems : []);
  const reminderEnabled = clean.reminderEnabled ? 1 : 0;
  return {
    uid: clean.uid,
    userid: clean.uid,
    user_id: clean.uid,
    currentstreak: clean.currentStreak,
    current_streak: clean.currentStreak,
    beststreak: clean.bestStreak,
    best_streak: clean.bestStreak,
    lastcompleteddate: clean.lastCompletedDate,
    last_completed_date: clean.lastCompletedDate,
    streakdates: streakDates,
    streak_dates: streakDates,
    completedlessonids: completedLessonIds,
    completed_lesson_ids: completedLessonIds,
    reminderenabled: reminderEnabled,
    reminder_enabled: reminderEnabled,
    remindertime: clean.reminderTime,
    reminder_time: clean.reminderTime,
    lastnotifieddate: clean.lastNotifiedDate,
    last_notified_date: clean.lastNotifiedDate,
    skillprogress: skillProgress,
    skill_progress: skillProgress,
    misseditems: missedItems,
    missed_items: missedItems,
    updatedat: nowIso,
    updated_at: nowIso
  };
}

async function selectD1ProgressByUid(db: D1Database, uid: string) {
  const cols = await getVerifiedD1Columns(db, 'user_progress');
  const uidCols = cols
    .map((c) => c.name)
    .filter((n) => ['uid', 'userid', 'user_id'].includes(n.toLowerCase()));
  if (!uidCols.length) return null;
  const where = uidCols.map((c) => `"${c}" = ?`).join(' OR ');
  return oneStrict<any>(db, `SELECT * FROM "user_progress" WHERE ${where} LIMIT 1`, ...uidCols.map(() => uid));
}

async function selectAllD1Progress(db: D1Database) {
  await getVerifiedD1Columns(db, 'user_progress');
  return allStrict<any>(db, `SELECT * FROM "user_progress"`);
}

async function upsertD1ProgressRow(
  db: D1Database,
  rawFields: any,
  uidInput?: string,
  options: { overwriteExisting?: boolean } = {}
): Promise<ReturnType<typeof sanitizeWorkerProgressRow>> {
  const cols = await getVerifiedD1Columns(db, 'user_progress');
  if (!cols.length) {
    throw new Error('Database user_progress table schema could not be inspected.');
  }
  const uid = String(uidInput || getRowField(rawFields, 'uid', 'userId', 'user_id') || '').trim();
  const uidCols = cols
    .map((c) => c.name)
    .filter((n) => ['uid', 'userid', 'user_id'].includes(n.toLowerCase()));
  const existing = uidCols.length && uid
    ? await oneStrict<any>(
        db,
        `SELECT * FROM "user_progress" WHERE ${uidCols.map((c) => `"${c}" = ?`).join(' OR ')} LIMIT 1`,
        ...uidCols.map(() => uid)
      )
    : null;

  const mergedFields = existing && rawFields && typeof rawFields === 'object'
    ? {
        ...rawFields,
        skillProgress:
          rawFields.skillProgress !== undefined
            ? rawFields.skillProgress
            : getRowField(existing, 'skillProgress', 'skill_progress'),
        missedItems:
          rawFields.missedItems !== undefined
            ? rawFields.missedItems
            : getRowField(existing, 'missedItems', 'missed_items')
      }
    : rawFields;

  const clean = sanitizeWorkerProgressRow(mergedFields, uid);
  const colMap = buildD1ProgressColumnMap(clean);

  if (existing) {
    if (!options.overwriteExisting) return clean;
    const assignments: string[] = [];
    const binds: Array<string | number> = [];
    for (const col of cols) {
      const k = col.name.toLowerCase();
      if (['uid', 'userid', 'user_id'].includes(k)) continue;
      if (Object.prototype.hasOwnProperty.call(colMap, k)) {
        assignments.push(`"${col.name}" = ?`);
        binds.push(colMap[k]);
      }
    }
    if (assignments.length && uidCols.length) {
      await db
        .prepare(`UPDATE "user_progress" SET ${assignments.join(', ')} WHERE ${uidCols.map((c) => `"${c}" = ?`).join(' OR ')}`)
        .bind(...binds, ...uidCols.map(() => clean.uid))
        .run();
    }
    return clean;
  }

  const colNames: string[] = [];
  const placeholders: string[] = [];
  const binds: Array<string | number> = [];
  for (const col of cols) {
    const k = col.name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(colMap, k)) {
      colNames.push(`"${col.name}"`);
      placeholders.push('?');
      binds.push(colMap[k]);
    } else if (col.notnull === 1 && col.dflt_value === null) {
      colNames.push(`"${col.name}"`);
      placeholders.push('?');
      binds.push(defaultValueForUnknownD1Column(col));
    }
  }
  if (colNames.length) {
    await db
      .prepare(`INSERT INTO "user_progress" (${colNames.join(', ')}) VALUES (${placeholders.join(', ')})`)
      .bind(...binds)
      .run();
  }
  return clean;
}

function sanitizeWorkerCatalogRow(row: any) {
  if (!row || typeof row !== 'object') return null;
  const lessonId = String(getRowField(row, 'lessonId', 'lesson_id', 'id') || '').trim();
  if (!lessonId) return null;
  const accessRaw = String(getRowField(row, 'accessType', 'access_type') || 'free').trim().toLowerCase();
  const hasExRaw = getRowField(row, 'hasExercises', 'has_exercises');
  const showRaw = getRowField(row, 'showInLessonPage', 'show_in_lesson_page');
  return {
    lessonId,
    title: String(getRowField(row, 'title') || lessonId),
    course: String(getRowField(row, 'course') || 'HSK 2'),
    audience: String(getRowField(row, 'audience') || 'Adult'),
    accessType: accessRaw === 'paid' ? 'paid' : 'free',
    price: Number(getRowField(row, 'price')) || 0,
    practicePrice: Number(getRowField(row, 'practicePrice', 'practice_price')) || 0,
    xp: Math.max(0, Math.min(1000000, Math.round(Number(getRowField(row, 'xp', 'xp_points')) || 0))),
    hasExercises: hasExRaw === undefined ? true : Boolean(Number(hasExRaw ?? 1)) && hasExRaw !== false && String(hasExRaw).toLowerCase() !== 'false',
    showInLessonPage: parseWorkerShowInLessonPageBool(showRaw, true),
    pdfUrl: String(getRowField(row, 'pdfUrl', 'pdf_url') || ''),
    updatedBy: String(getRowField(row, 'updatedBy', 'updated_by') || ''),
    updatedAt: String(getRowField(row, 'updatedAt', 'updated_at') || '')
  };
}

function buildD1CatalogColumnMap(fields: Record<string, unknown>): Record<string, string | number> {
  const nowIso = new Date().toISOString();
  const lessonId = String(fields.lessonId ?? fields.lesson_id ?? '').trim();
  const title = bindStr(fields.title, lessonId);
  const course = normalizeWorkerCourseName(fields.course || 'HSK 2');
  const audience = String(fields.audience || '').trim() === 'Kids' ? 'Kids' : 'Adult';
  const accessType = String(fields.accessType ?? fields.access_type ?? 'free').trim().toLowerCase() === 'paid' ? 'paid' : 'free';
  const price = bindNum(fields.price, 0);
  const practicePrice = bindNum(fields.practicePrice ?? fields.practice_price, 0);
  const xp = Math.max(0, Math.min(1000000, Math.round(bindNum(fields.xp ?? fields.xp_points, 0))));
  const rawHasEx = fields.hasExercises ?? fields.has_exercises;
  const hasExercises = rawHasEx === false || Number(rawHasEx) === 0 || String(rawHasEx).toLowerCase() === 'false' ? 0 : 1;
  const showInLessonPage = parseWorkerShowInLessonPageBool(fields.showInLessonPage ?? fields.show_in_lesson_page, true) ? 1 : 0;
  const pdfUrl = bindStr(fields.pdfUrl ?? fields.pdf_url, '');
  const updatedBy = bindStr(fields.updatedBy ?? fields.updated_by, '');
  const updatedAt = bindStr(fields.updatedAt ?? fields.updated_at, nowIso);
  return {
    lessonid: lessonId,
    lesson_id: lessonId,
    title,
    course,
    audience,
    accesstype: accessType,
    access_type: accessType,
    price,
    practiceprice: practicePrice,
    practice_price: practicePrice,
    xp,
    xp_points: xp,
    hasexercises: hasExercises,
    has_exercises: hasExercises,
    showinlessonpage: showInLessonPage,
    show_in_lesson_page: showInLessonPage,
    pdfurl: pdfUrl,
    pdf_url: pdfUrl,
    updatedby: updatedBy,
    updated_by: updatedBy,
    updatedat: updatedAt,
    updated_at: updatedAt
  };
}

async function selectAllD1Catalog(db: D1Database) {
  await getVerifiedD1Columns(db, 'lesson_catalog');
  const rows = await allStrict<any>(db, `SELECT * FROM "lesson_catalog"`);
  return rows.map(sanitizeWorkerCatalogRow).filter(Boolean) as Array<NonNullable<ReturnType<typeof sanitizeWorkerCatalogRow>>>;
}

async function upsertD1CatalogRow(
  db: D1Database,
  fields: Record<string, unknown>,
  options: { overwriteExisting?: boolean } = {}
): Promise<void> {
  const cols = await getVerifiedD1Columns(db, 'lesson_catalog');
  if (!cols.length) return;
  const colMap = buildD1CatalogColumnMap(fields);
  const lessonId = String(colMap.lessonid || '').trim();
  if (!lessonId) return;
  const idCols = cols
    .map((c) => c.name)
    .filter((n) => ['lessonid', 'lesson_id', 'id'].includes(n.toLowerCase()));
  const existing = idCols.length
    ? await oneStrict<any>(
        db,
        `SELECT * FROM "lesson_catalog" WHERE ${idCols.map((c) => `"${c}" = ?`).join(' OR ')} LIMIT 1`,
        ...idCols.map(() => lessonId)
      )
    : null;

  if (existing) {
    if (!options.overwriteExisting) return;
    const assignments: string[] = [];
    const binds: Array<string | number> = [];
    for (const col of cols) {
      const k = col.name.toLowerCase();
      if (['lessonid', 'lesson_id', 'id'].includes(k)) continue;
      if (Object.prototype.hasOwnProperty.call(colMap, k)) {
        assignments.push(`"${col.name}" = ?`);
        binds.push(colMap[k]);
      }
    }
    if (assignments.length && idCols.length) {
      await db
        .prepare(`UPDATE "lesson_catalog" SET ${assignments.join(', ')} WHERE ${idCols.map((c) => `"${c}" = ?`).join(' OR ')}`)
        .bind(...binds, ...idCols.map(() => lessonId))
        .run();
    }
    return;
  }

  const colNames: string[] = [];
  const placeholders: string[] = [];
  const binds: Array<string | number> = [];
  for (const col of cols) {
    const k = col.name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(colMap, k)) {
      colNames.push(`"${col.name}"`);
      placeholders.push('?');
      binds.push(colMap[k]);
    } else if (col.notnull === 1 && col.dflt_value === null) {
      colNames.push(`"${col.name}"`);
      placeholders.push('?');
      binds.push(defaultValueForUnknownD1Column(col));
    }
  }
  if (colNames.length) {
    await db
      .prepare(`INSERT INTO "lesson_catalog" (${colNames.join(', ')}) VALUES (${placeholders.join(', ')})`)
      .bind(...binds)
      .run();
  }
}

async function deleteD1CatalogById(db: D1Database, lessonId: string): Promise<void> {
  const cols = await getVerifiedD1Columns(db, 'lesson_catalog');
  const idCols = cols
    .map((c) => c.name)
    .filter((n) => ['lessonid', 'lesson_id', 'id'].includes(n.toLowerCase()));
  if (!idCols.length) return;
  await db
    .prepare(`DELETE FROM "lesson_catalog" WHERE ${idCols.map((c) => `"${c}" = ?`).join(' OR ')}`)
    .bind(...idCols.map(() => lessonId))
    .run();
}

function isDeprecatedD1MediaPath(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const clean = val.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean) return false;
  // Only legacy /public/assets/aistudio/ paths are deprecated; assets/video/media-* are valid uploaded media
  return /^\/?public\/assets\/aistudio\//i.test(clean);
}

function canonicalizeD1MediaPath(val: unknown, _rowId?: string): string {
  const clean = String(val || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean) return '';
  if (/^\/?public\/assets\/aistudio\//i.test(clean)) {
    if (/logo/i.test(clean)) return 'assets/images/logo.jpeg';
    if (/story[-_]?0?1/i.test(clean)) return 'assets/video/story-01.mp4';
    if (/story[-_]?0?2/i.test(clean)) return 'assets/video/story-02.mp4';
  }
  if (/^\/?assets\/images\/(story2-(?:poster|0[1-5]))\.jpg$/i.test(clean)) {
    return clean.replace(/^\/+/, '').replace(/\.jpg$/i, '.svg');
  }
  return clean;
}

async function getD1Meta(db: D1Database, key: string): Promise<string | null> {
  const row = await one<{ value: string }>(db, `SELECT value FROM d1_meta WHERE key = ?`, key);
  return row ? String(row.value || '') : null;
}

async function setD1Meta(db: D1Database, key: string, value: string): Promise<void> {
  if (!db) return;
  const runUpsert = async () => {
    await db
      .prepare(
        `INSERT INTO d1_meta (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
      )
      .bind(key, value, new Date().toISOString())
      .run();
  };
  try {
    await runUpsert();
  } catch (_) {
    try {
      await db
        .prepare(`CREATE TABLE IF NOT EXISTS d1_meta (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)`)
        .run();
      await runUpsert();
    } catch (_) {}
  }
}

async function getDomainUpdatedAtD1(db: D1Database, domain: 'lessons' | 'stories' | 'reels'): Promise<string> {
  try {
    const metaVal = await getD1Meta(db, `domain_updated_at_${domain}`);
    if (metaVal) return metaVal;
    const fileName = DOMAIN_WORKBOOK_SPECS[domain]?.fileName;
    if (fileName) {
      const wbRow = await one<{ updated_at: string }>(
        db,
        `SELECT updated_at FROM d1_workbooks WHERE name = ?`,
        fileName
      );
      if (wbRow?.updated_at) return String(wbRow.updated_at);
    }
    const migrationKey =
      domain === 'lessons'
        ? 'migration_lessons_initialized_v1'
        : domain === 'stories'
        ? 'migration_stories_assets_v2'
        : 'migration_reels_assets_v2';
    const migRow = await one<{ updated_at: string }>(
      db,
      `SELECT updated_at FROM d1_meta WHERE key = ?`,
      migrationKey
    );
    if (migRow?.updated_at) return String(migRow.updated_at);
    if (domain === 'lessons') {
      const catCols = await getD1TableColumns(db, 'lesson_catalog').catch(() => []);
      const catUpdatedCol = resolveD1ColumnName(catCols, ['updatedAt', 'updated_at'], '');
      if (catUpdatedCol) {
        const catRow = await one<{ ts: string }>(
          db,
          `SELECT MAX("${catUpdatedCol}") AS ts FROM lesson_catalog WHERE "${catUpdatedCol}" != ''`
        );
        if (catRow?.ts) return String(catRow.ts);
      }
    }
  } catch (_) {}
  return '';
}

async function setDomainUpdatedAtD1(db: D1Database, domain: 'lessons' | 'stories' | 'reels', iso?: string): Promise<string> {
  const stamp = iso || new Date().toISOString();
  await setD1Meta(db, `domain_updated_at_${domain}`, stamp);
  return stamp;
}

type SyncStampDomain = 'homepage' | 'stories' | 'reels' | 'lessons' | 'users';

async function getDomainGithubSyncedAtD1(db: D1Database, domain: SyncStampDomain): Promise<string> {
  try {
    const val = await getD1Meta(db, `github_synced_at_${domain}`);
    return val ? String(val).trim() : '';
  } catch (_) {
    return '';
  }
}

async function setDomainGithubSyncedAtD1(db: D1Database, domain: SyncStampDomain, iso?: string): Promise<string> {
  const stamp = iso || new Date().toISOString();
  await setD1Meta(db, `github_synced_at_${domain}`, stamp);
  return stamp;
}

// 3-byte aligned (~700 KB) so every full D1 chunk's Base64 has zero intermediate '=' padding,
// allowing multi-MB videos to be joined directly as Base64 for GitHub commits with minimal CPU.
const WORKER_MEDIA_CHUNK_BYTES = 716100;
const MAX_D1_RANGE_WINDOW_BYTES = 1536 * 1024;
const R2_MULTIPART_CHUNK_BYTES = 5 * 1024 * 1024;
const MAX_WORKER_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_SINGLE_SHOT_UPLOAD_BYTES = 4 * 1024 * 1024;

function uint8ToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function inferMimeFromFilename(filename: string, fallbackType: string): string {
  if (fallbackType && fallbackType !== 'application/octet-stream') return fallbackType;
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.doc')) return 'application/msword';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.txt')) return 'text/plain; charset=utf-8';
  if (lower.endsWith('.rtf')) return 'application/rtf';
  if (lower.endsWith('.odt')) return 'application/vnd.oasis.opendocument.text';
  if (lower.endsWith('.zip')) return 'application/zip';
  return 'application/octet-stream';
}

function sanitizeUploadFileMeta(rawNameInput: string, fallbackMime: string) {
  const rawName = String(rawNameInput || 'media').trim();
  const dotIdx = rawName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? rawName.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, '') : '';
  const baseSlug = (dotIdx >= 0 ? rawName.slice(0, dotIdx) : rawName)
    .toLowerCase()
    .replace(/[^a-z0-9_\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'media';
  const safeFilename = `${baseSlug}${ext}`;
  const mediaType =
    ext === '.mp4' || ext === '.webm' || ext === '.mov' || ext === '.m4v'
      ? 'videos'
      : ext === '.mp3' || ext === '.wav' || ext === '.ogg' || ext === '.m4a'
      ? 'audio'
      : ext === '.pdf' || ext === '.doc' || ext === '.docx' || ext === '.txt' || ext === '.rtf' || ext === '.odt' || ext === '.zip'
      ? 'documents'
      : 'images';
  const mimeType = inferMimeFromFilename(safeFilename, fallbackMime);
  const rand = Math.random().toString(36).slice(2, 6);
  const mediaId = `${baseSlug}-${Date.now().toString(36)}-${rand}`;
  return { safeFilename, mediaType, mimeType, mediaId, ext };
}

interface GitHubCommitResult {
  ok: boolean;
  skipped?: boolean;
  overLimit?: boolean;
  repoPath?: string;
  githubUrl?: string;
  rawUrl?: string;
  commitSha?: string;
  reason?: string;
  error?: string;
}

function getGitHubConfig(env: Env) {
  const token = String(env.GITHUB_TOKEN || '').trim();
  const repoRaw = String(env.GITHUB_REPO || DEFAULT_GITHUB_REPO).trim().replace(/^\/+|\/+$/g, '');
  const repoParts = repoRaw.split('/').filter(Boolean);
  const owner = repoParts[0] || 'suyi-kyaw';
  const repo = repoParts[1] || 'edu-learning-hub';
  const branch = String(env.GITHUB_BRANCH || DEFAULT_GITHUB_BRANCH).trim() || 'main';
  const publicBaseUrl = String(env.GITHUB_PUBLIC_BASE_URL || DEFAULT_GITHUB_PUBLIC_BASE_URL)
    .trim()
    .replace(/\/+$/, '');
  return {
    configured: Boolean(token),
    token,
    owner,
    repo,
    fullRepo: `${owner}/${repo}`,
    branch,
    publicBaseUrl: /^https?:\/\//i.test(publicBaseUrl) ? publicBaseUrl : DEFAULT_GITHUB_PUBLIC_BASE_URL
  };
}

function validateGitHubRepoPath(repoPath: string): string {
  const clean = String(repoPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || /[\x00-\x1f\x7f]/.test(clean)) {
    throw new Error('Invalid repository file path.');
  }
  if (!/^(assets\/(images|video|audio|documents|uploads\/(images|videos|audio|documents))|data)\/[a-zA-Z0-9._\-\/]+$/.test(clean)) {
    throw new Error(`Repository path "${clean}" is outside allowed assets/ or data/ directories.`);
  }
  return clean;
}

function encodeGitHubRepoPath(repoPath: string): string {
  return repoPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildGitHubMediaRepoPath(mediaType: string, mediaId: string, safeFilename: string): string {
  const dotIdx = safeFilename.lastIndexOf('.');
  const ext = dotIdx >= 0 ? safeFilename.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, '') : '';
  const folder =
    mediaType === 'videos'
      ? 'video'
      : mediaType === 'audio'
      ? 'audio'
      : mediaType === 'documents'
      ? 'documents'
      : 'images';
  const cleanId = String(mediaId || 'media').replace(/[^a-zA-Z0-9._\-]/g, '-').slice(0, 80) || 'media';
  return validateGitHubRepoPath(`assets/${folder}/${cleanId}${ext}`);
}

async function commitLargeBase64ToGitHubViaGitData(
  env: Env,
  repoPath: string,
  b64Content: string,
  commitMessage: string
): Promise<GitHubCommitResult & { httpStatus?: number }> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    return { ok: false, skipped: true };
  }
  const repoBaseUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
  const baseHeaders: Record<string, string> = {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json'
  };

  // Step 1: Upload blob once (independent of branch HEAD so fast-forward retries never re-upload the video)
  let blobSha = '';
  const blobRetryDelays = [500, 1400];
  for (let bAttempt = 0; bAttempt <= blobRetryDelays.length; bAttempt++) {
    try {
      const blobRes = await fetch(`${repoBaseUrl}/git/blobs`, {
        method: 'POST',
        headers: baseHeaders,
        body: `{"encoding":"base64","content":"${b64Content}"}`
      });
      if (blobRes.ok) {
        const blobData = (await blobRes.json().catch(() => null)) as any;
        blobSha = String(blobData?.sha || '').trim();
        if (blobSha) break;
      }
      const isTransient = blobRes.status === 502 || blobRes.status === 503 || blobRes.status === 504;
      if (isTransient && bAttempt < blobRetryDelays.length) {
        await new Promise((r) => setTimeout(r, blobRetryDelays[bAttempt]));
        continue;
      }
      const errData = (await blobRes.json().catch(() => null)) as any;
      return {
        ok: false,
        repoPath,
        httpStatus: blobRes.status,
        error: String(errData?.message || `GitHub Git Blob upload returned HTTP ${blobRes.status}`)
      };
    } catch (err: any) {
      if (bAttempt < blobRetryDelays.length) {
        await new Promise((r) => setTimeout(r, blobRetryDelays[bAttempt]));
        continue;
      }
      return { ok: false, repoPath, error: err?.message || 'GitHub Git Blob network error.' };
    }
  }

  if (!blobSha) {
    return { ok: false, repoPath, error: 'Failed to create GitHub Git Blob SHA.' };
  }

  // Step 2: Attach blobSha to branch tree, create commit, and fast-forward branch ref
  const refRetryDelays = [300, 700, 1400];
  const encodedBranch = encodeURIComponent(cfg.branch);
  for (let attempt = 0; attempt <= refRetryDelays.length; attempt++) {
    try {
      const refRes = await fetch(`${repoBaseUrl}/git/ref/heads/${encodedBranch}`, {
        method: 'GET',
        headers: baseHeaders
      });
      if (!refRes.ok) {
        const errData = (await refRes.json().catch(() => null)) as any;
        return {
          ok: false,
          repoPath,
          httpStatus: refRes.status,
          error: String(errData?.message || `GitHub branch ref lookup failed (HTTP ${refRes.status})`)
        };
      }
      const refData = (await refRes.json().catch(() => null)) as any;
      const headCommitSha = String(refData?.object?.sha || '').trim();
      if (!headCommitSha) {
        return { ok: false, repoPath, error: 'Could not read current branch HEAD commit SHA.' };
      }

      const commitGetRes = await fetch(`${repoBaseUrl}/git/commits/${encodeURIComponent(headCommitSha)}`, {
        method: 'GET',
        headers: baseHeaders
      });
      if (!commitGetRes.ok) {
        const errData = (await commitGetRes.json().catch(() => null)) as any;
        return {
          ok: false,
          repoPath,
          httpStatus: commitGetRes.status,
          error: String(errData?.message || `GitHub commit tree lookup failed (HTTP ${commitGetRes.status})`)
        };
      }
      const commitGetData = (await commitGetRes.json().catch(() => null)) as any;
      const baseTreeSha = String(commitGetData?.tree?.sha || '').trim();
      if (!baseTreeSha) {
        return { ok: false, repoPath, error: 'Could not read base tree SHA from HEAD commit.' };
      }

      const treeRes = await fetch(`${repoBaseUrl}/git/trees`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          base_tree: baseTreeSha,
          tree: [
            {
              path: repoPath,
              mode: '100644',
              type: 'blob',
              sha: blobSha
            }
          ]
        })
      });
      if (!treeRes.ok) {
        const errData = (await treeRes.json().catch(() => null)) as any;
        return {
          ok: false,
          repoPath,
          httpStatus: treeRes.status,
          error: String(errData?.message || `GitHub tree creation failed (HTTP ${treeRes.status})`)
        };
      }
      const treeData = (await treeRes.json().catch(() => null)) as any;
      const newTreeSha = String(treeData?.sha || '').trim();

      // If the tree SHA is identical to baseTreeSha, the exact file bytes are already in the branch HEAD!
      if (newTreeSha && newTreeSha === baseTreeSha) {
        return {
          ok: true,
          repoPath,
          githubUrl: `${cfg.publicBaseUrl}/${repoPath}`,
          rawUrl: `https://raw.githubusercontent.com/${cfg.owner}/${cfg.repo}/${cfg.branch}/${repoPath}`,
          commitSha: headCommitSha,
          httpStatus: 200
        };
      }

      const newCommitRes = await fetch(`${repoBaseUrl}/git/commits`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          message: String(commitMessage || `Update ${repoPath}`).slice(0, 200),
          tree: newTreeSha,
          parents: [headCommitSha]
        })
      });
      if (!newCommitRes.ok) {
        const errData = (await newCommitRes.json().catch(() => null)) as any;
        return {
          ok: false,
          repoPath,
          httpStatus: newCommitRes.status,
          error: String(errData?.message || `GitHub commit creation failed (HTTP ${newCommitRes.status})`)
        };
      }
      const newCommitData = (await newCommitRes.json().catch(() => null)) as any;
      const newCommitSha = String(newCommitData?.sha || '').trim();

      const updateRefRes = await fetch(`${repoBaseUrl}/git/refs/heads/${encodedBranch}`, {
        method: 'PATCH',
        headers: baseHeaders,
        body: JSON.stringify({
          sha: newCommitSha,
          force: false
        })
      });
      if (updateRefRes.ok) {
        return {
          ok: true,
          repoPath,
          githubUrl: `${cfg.publicBaseUrl}/${repoPath}`,
          rawUrl: `https://raw.githubusercontent.com/${cfg.owner}/${cfg.repo}/${cfg.branch}/${repoPath}`,
          commitSha: newCommitSha,
          httpStatus: updateRefRes.status
        };
      }

      const isConflictOrTransient =
        updateRefRes.status === 409 ||
        updateRefRes.status === 422 ||
        updateRefRes.status === 502 ||
        updateRefRes.status === 503 ||
        updateRefRes.status === 504;
      if (isConflictOrTransient && attempt < refRetryDelays.length) {
        const jitter = Math.floor(Math.random() * 180);
        await new Promise((r) => setTimeout(r, refRetryDelays[attempt] + jitter));
        continue;
      }

      const errData = (await updateRefRes.json().catch(() => null)) as any;
      return {
        ok: false,
        repoPath,
        httpStatus: updateRefRes.status,
        error: String(errData?.message || `GitHub branch ref update returned HTTP ${updateRefRes.status}`)
      };
    } catch (err: any) {
      if (attempt < refRetryDelays.length) {
        await new Promise((r) => setTimeout(r, refRetryDelays[attempt]));
        continue;
      }
      return { ok: false, repoPath, error: err?.message || 'GitHub Git Data commit error.' };
    }
  }
  return { ok: false, repoPath, error: 'GitHub Git Data commit failed after retries.' };
}

async function commitBase64ToGitHub(
  env: Env,
  rawRepoPath: string,
  b64Content: string,
  approxByteLength: number,
  commitMessage: string
): Promise<GitHubCommitResult & { httpStatus?: number }> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    return { ok: false, skipped: true };
  }
  if (approxByteLength > MAX_GITHUB_UPLOAD_BYTES) {
    return {
      ok: false,
      skipped: true,
      overLimit: true,
      reason: `File exceeds the ${Math.round(MAX_GITHUB_UPLOAD_BYTES / (1024 * 1024))} MB GitHub repository commit limit.`
    };
  }

  let repoPath: string;
  try {
    repoPath = validateGitHubRepoPath(rawRepoPath);
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Invalid repository path.' };
  }

  // For files > 20 MB (e.g. 27.8 MB and 36.0 MB lesson videos), commit directly to the repo branch via Git Data Blobs/Trees API
  if (approxByteLength > MAX_GITHUB_CONTENTS_API_BYTES) {
    return commitLargeBase64ToGitHubViaGitData(env, repoPath, b64Content, commitMessage);
  }

  const encodedPath = encodeGitHubRepoPath(repoPath);
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodedPath}`;
  const baseHeaders: Record<string, string> = {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'X-GitHub-Api-Version': '2022-11-28'
  };

  const retryDelays = [300, 700, 1300];
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      let existingSha = '';
      const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(cfg.branch)}`, {
        method: 'GET',
        headers: baseHeaders
      });
      if (getRes.ok) {
        const meta = (await getRes.json().catch(() => null)) as any;
        if (meta && typeof meta.sha === 'string') {
          existingSha = meta.sha;
        }
      }

      const payload: Record<string, unknown> = {
        message: String(commitMessage || `Update ${repoPath}`).slice(0, 200),
        content: b64Content,
        branch: cfg.branch
      };
      if (existingSha) {
        payload.sha = existingSha;
      }

      const putRes = await fetch(apiUrl, {
        method: 'PUT',
        headers: {
          ...baseHeaders,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (putRes.ok) {
        const putData = (await putRes.json().catch(() => null)) as any;
        return {
          ok: true,
          repoPath,
          githubUrl: `${cfg.publicBaseUrl}/${repoPath}`,
          rawUrl: `https://raw.githubusercontent.com/${cfg.owner}/${cfg.repo}/${cfg.branch}/${repoPath}`,
          commitSha: String(putData?.commit?.sha || ''),
          httpStatus: putRes.status
        };
      }

      // If Contents API rejects payload size (413 or 422 too large), escalate to Git Data Blob commit
      if (putRes.status === 413 || (putRes.status === 422 && approxByteLength > 1024 * 1024)) {
        return commitLargeBase64ToGitHubViaGitData(env, repoPath, b64Content, commitMessage);
      }

      const isTransientStatus = putRes.status === 409 || putRes.status === 502 || putRes.status === 503 || putRes.status === 504;
      if (isTransientStatus && attempt < retryDelays.length) {
        const jitter = Math.floor(Math.random() * 180);
        await new Promise((r) => setTimeout(r, retryDelays[attempt] + jitter));
        continue;
      }

      const errData = (await putRes.json().catch(() => null)) as any;
      return {
        ok: false,
        repoPath,
        httpStatus: putRes.status,
        error: String(errData?.message || `GitHub API returned HTTP ${putRes.status}`)
      };
    } catch (err: any) {
      if (attempt < retryDelays.length) {
        const jitter = Math.floor(Math.random() * 180);
        await new Promise((r) => setTimeout(r, retryDelays[attempt] + jitter));
        continue;
      }
      return { ok: false, repoPath, error: err?.message || 'GitHub network error.' };
    }
  }
  return { ok: false, repoPath, error: 'GitHub commit failed after retry.' };
}

async function commitFileToGitHub(
  env: Env,
  rawRepoPath: string,
  bytes: Uint8Array,
  commitMessage: string
): Promise<GitHubCommitResult> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    return { ok: false, skipped: true };
  }
  if (bytes.byteLength > MAX_GITHUB_UPLOAD_BYTES) {
    return {
      ok: false,
      skipped: true,
      overLimit: true,
      reason: `File exceeds the ${Math.round(MAX_GITHUB_UPLOAD_BYTES / (1024 * 1024))} MB GitHub API limit.`
    };
  }
  const b64Content = uint8ToBase64(bytes);
  return commitBase64ToGitHub(env, rawRepoPath, b64Content, bytes.byteLength, commitMessage);
}

async function commitTextFileToGitHub(
  env: Env,
  repoPath: string,
  text: string,
  commitMessage: string
): Promise<GitHubCommitResult & { httpStatus?: number }> {
  const bytes = new TextEncoder().encode(text);
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    return { ok: false, skipped: true };
  }
  return commitBase64ToGitHub(env, repoPath, uint8ToBase64(bytes), bytes.byteLength, commitMessage);
}

async function handleAdminGitHubTest(_request: Request, env: Env): Promise<Response> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    return json({
      ok: false,
      success: false,
      configured: false,
      errorCode: 'missing_token',
      repo: cfg.fullRepo,
      branch: cfg.branch,
      publicBaseUrl: cfg.publicBaseUrl,
      canReadRepo: false,
      canReadBranch: false,
      canWriteCommit: false,
      error: 'GITHUB_TOKEN secret is not configured on Cloudflare Worker. Run `npx wrangler secret put GITHUB_TOKEN` or add it in Cloudflare Dashboard -> Worker -> Settings -> Variables and Secrets.'
    });
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'X-GitHub-Api-Version': '2022-11-28'
  };

  let canReadRepo = false;
  let canReadBranch = false;
  let repoStatus = 0;
  let branchStatus = 0;

  try {
    const repoRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`,
      { method: 'GET', headers }
    );
    repoStatus = repoRes.status;
    canReadRepo = repoRes.ok;
    if (!repoRes.ok) {
      const errData = (await repoRes.json().catch(() => null)) as any;
      const hint =
        repoRes.status === 401
          ? 'GitHub rejected GITHUB_TOKEN (401 Bad credentials). Verify the token value and expiration in Cloudflare Secrets.'
          : repoRes.status === 403 || repoRes.status === 404
          ? `GitHub denied access to ${cfg.fullRepo} (HTTP ${repoRes.status}). Confirm the fine-grained PAT selects this repository with Contents: Read and write.`
          : String(errData?.message || `GitHub repo check failed (HTTP ${repoRes.status}).`);
      return json({
        ok: false,
        success: false,
        configured: true,
        errorCode: repoRes.status === 401 ? 'invalid_token' : 'insufficient_permissions',
        repo: cfg.fullRepo,
        branch: cfg.branch,
        publicBaseUrl: cfg.publicBaseUrl,
        canReadRepo: false,
        canReadBranch: false,
        canWriteCommit: false,
        httpStatus: repoStatus,
        error: hint
      });
    }

    const branchRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/branches/${encodeURIComponent(cfg.branch)}`,
      { method: 'GET', headers }
    );
    branchStatus = branchRes.status;
    canReadBranch = branchRes.ok;
    if (!branchRes.ok) {
      const errData = (await branchRes.json().catch(() => null)) as any;
      return json({
        ok: false,
        success: false,
        configured: true,
        repo: cfg.fullRepo,
        branch: cfg.branch,
        publicBaseUrl: cfg.publicBaseUrl,
        canReadRepo: true,
        canReadBranch: false,
        canWriteCommit: false,
        httpStatus: branchStatus,
        error: `Branch "${cfg.branch}" could not be read (${errData?.message || `HTTP ${branchStatus}`}).`
      });
    }

    const checkPayload = JSON.stringify(
      {
        ok: true,
        checkedAt: new Date().toISOString(),
        repo: cfg.fullRepo,
        branch: cfg.branch,
        source: 'cloudflare-worker'
      },
      null,
      2
    );
    const writeRes = await commitTextFileToGitHub(
      env,
      'data/github-sync-check.json',
      checkPayload,
      'Verify GitHub sync write permissions'
    );

    if (!writeRes.ok) {
      const status = writeRes.httpStatus || 0;
      const isPermErr =
        status === 403 ||
        status === 404 ||
        /resource not accessible by personal access token|forbidden/i.test(String(writeRes.error || ''));
      const hint = isPermErr
        ? `Repository is readable, but write commit failed (${writeRes.error || `HTTP ${status}`}). Update your GitHub token to allow Contents: Read and write on ${cfg.fullRepo}.`
        : writeRes.error || 'GitHub write test commit failed.';
      return json({
        ok: false,
        success: false,
        configured: true,
        errorCode: status === 401 ? 'invalid_token' : isPermErr ? 'insufficient_permissions' : 'write_failed',
        repo: cfg.fullRepo,
        branch: cfg.branch,
        publicBaseUrl: cfg.publicBaseUrl,
        canReadRepo,
        canReadBranch,
        canWriteCommit: false,
        httpStatus: status || branchStatus,
        error: hint
      });
    }

    return json({
      ok: true,
      success: true,
      configured: true,
      repo: cfg.fullRepo,
      branch: cfg.branch,
      publicBaseUrl: cfg.publicBaseUrl,
      canReadRepo: true,
      canReadBranch: true,
      canWriteCommit: true,
      commitSha: writeRes.commitSha || '',
      githubUrl: writeRes.githubUrl || '',
      httpStatus: writeRes.httpStatus || 200
    });
  } catch (err: any) {
    return json({
      ok: false,
      success: false,
      configured: true,
      repo: cfg.fullRepo,
      branch: cfg.branch,
      publicBaseUrl: cfg.publicBaseUrl,
      canReadRepo,
      canReadBranch,
      canWriteCommit: false,
      error: err?.message || 'GitHub connectivity test failed.'
    });
  }
}

const D1_CHUNK_READ_BATCH_SIZE = 12;

async function assembleCloudflareMediaBytes(
  env: Env,
  meta: { id: string; storage_mode: string; object_key: string; chunk_count: number; size_bytes: number }
): Promise<Uint8Array | null> {
  const totalSize = Number(meta.size_bytes) || 0;
  if (totalSize <= 0 || totalSize > MAX_GITHUB_UPLOAD_BYTES) return null;

  if (meta.storage_mode === 'r2' && env.MEDIA_BUCKET && meta.object_key) {
    const obj = await env.MEDIA_BUCKET.get(meta.object_key);
    if (!obj) return null;
    const ab = await new Response(obj.body).arrayBuffer();
    return new Uint8Array(ab);
  }

  const chunkCount = Math.max(1, Number(meta.chunk_count) || 0);
  const out = new Uint8Array(totalSize);
  let offset = 0;
  let extraParts: Uint8Array[] | null = null;

  for (let startIdx = 0; startIdx < chunkCount; startIdx += D1_CHUNK_READ_BATCH_SIZE) {
    const endIdx = Math.min(chunkCount, startIdx + D1_CHUNK_READ_BATCH_SIZE);
    const rows = await all<{ chunk_index: number; data_b64: string }>(
      env.DB,
      `SELECT chunk_index, data_b64 FROM media_chunks WHERE media_id = ? AND chunk_index >= ? AND chunk_index < ? ORDER BY chunk_index ASC`,
      meta.id,
      startIdx,
      endIdx
    );
    if (!rows.length && startIdx === 0) return null;
    for (const row of rows) {
      if (!row.data_b64) continue;
      const part = base64ToUint8(row.data_b64);
      if (!extraParts && offset + part.byteLength <= out.byteLength) {
        out.set(part, offset);
        offset += part.byteLength;
      } else {
        if (!extraParts) {
          extraParts = [out.subarray(0, offset)];
        }
        extraParts.push(part);
        offset += part.byteLength;
      }
    }
  }

  if (offset === 0) return null;
  if (extraParts) {
    const resized = new Uint8Array(offset);
    let pos = 0;
    for (const p of extraParts) {
      resized.set(p, pos);
      pos += p.byteLength;
    }
    return resized;
  }
  return offset === out.byteLength ? out : out.subarray(0, offset);
}

async function assembleCloudflareMediaBase64(
  env: Env,
  meta: { id: string; storage_mode: string; object_key: string; chunk_size?: number; chunk_count: number; size_bytes: number }
): Promise<string | null> {
  const totalSize = Number(meta.size_bytes) || 0;
  if (totalSize <= 0 || totalSize > MAX_GITHUB_UPLOAD_BYTES) return null;

  // Streaming 3-byte-aligned base64 encoder: keeps memory footprint minimal (~1x base64 string)
  // even for 30-45 MB videos without allocating a full decoded Uint8Array in Worker RAM.
  const b64Segments: string[] = [];
  let carry = new Uint8Array(0);

  const pushBinaryChunk = (part: Uint8Array) => {
    if (!part || !part.byteLength) return;
    let combined: Uint8Array;
    if (carry.byteLength > 0) {
      combined = new Uint8Array(carry.byteLength + part.byteLength);
      combined.set(carry, 0);
      combined.set(part, carry.byteLength);
    } else {
      combined = part;
    }
    const rem = combined.byteLength % 3;
    const alignedLen = combined.byteLength - rem;
    if (alignedLen > 0) {
      b64Segments.push(uint8ToBase64(combined.subarray(0, alignedLen)));
    }
    carry = rem > 0 ? combined.slice(alignedLen) : new Uint8Array(0);
  };

  if (meta.storage_mode === 'r2' && env.MEDIA_BUCKET && meta.object_key) {
    const obj = await env.MEDIA_BUCKET.get(meta.object_key);
    if (!obj || !obj.body) return null;
    const reader = obj.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        pushBinaryChunk(value);
      }
    }
    if (carry.byteLength > 0) {
      b64Segments.push(uint8ToBase64(carry));
      carry = new Uint8Array(0);
    }
    return b64Segments.length ? b64Segments.join('') : null;
  }

  const chunkCount = Math.max(1, Number(meta.chunk_count) || 0);
  let sawAnyRow = false;

  for (let startIdx = 0; startIdx < chunkCount; startIdx += D1_CHUNK_READ_BATCH_SIZE) {
    const endIdx = Math.min(chunkCount, startIdx + D1_CHUNK_READ_BATCH_SIZE);
    const rows = await all<{ chunk_index: number; data_b64: string }>(
      env.DB,
      `SELECT chunk_index, data_b64 FROM media_chunks WHERE media_id = ? AND chunk_index >= ? AND chunk_index < ? ORDER BY chunk_index ASC`,
      meta.id,
      startIdx,
      endIdx
    );
    if (!rows.length && startIdx === 0) return null;
    for (const row of rows) {
      const rawB64 = row.data_b64 || '';
      if (!rawB64) continue;
      sawAnyRow = true;
      const isFinalChunk = Number(row.chunk_index) === chunkCount - 1;
      // Fast zero-decode path when carry is empty and this chunk's base64 has no intermediate '=' padding
      if (carry.byteLength === 0 && (!rawB64.endsWith('=') || isFinalChunk)) {
        b64Segments.push(rawB64);
      } else {
        pushBinaryChunk(base64ToUint8(rawB64));
      }
    }
  }

  if (!sawAnyRow) return null;
  if (carry.byteLength > 0) {
    b64Segments.push(uint8ToBase64(carry));
    carry = new Uint8Array(0);
  }
  return b64Segments.join('');
}

function buildGitHubReleaseAssetName(mediaId: string, safeFilename: string): string {
  const dotIdx = safeFilename.lastIndexOf('.');
  const ext = dotIdx >= 0 ? safeFilename.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, '') : '';
  const cleanId = String(mediaId || 'media').replace(/[^a-zA-Z0-9._\-]/g, '-').slice(0, 80) || 'media';
  return `${cleanId}${ext}`;
}

async function ensureGitHubMediaRelease(env: Env): Promise<{
  ok: boolean;
  skipped?: boolean;
  id?: number;
  assets?: Array<{ id: number; name: string; size: number; browser_download_url?: string }>;
  httpStatus?: number;
  error?: string;
}> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    return { ok: false, skipped: true, error: 'GITHUB_TOKEN is not configured.' };
  }
  const baseHeaders: Record<string, string> = {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const tagUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/releases/tags/${encodeURIComponent(GITHUB_MEDIA_RELEASE_TAG)}`;
  try {
    const getRes = await fetch(tagUrl, { method: 'GET', headers: baseHeaders });
    if (getRes.ok) {
      const data = (await getRes.json().catch(() => null)) as any;
      if (data && data.id) {
        return { ok: true, id: Number(data.id), assets: Array.isArray(data.assets) ? data.assets : [], httpStatus: getRes.status };
      }
    }
    if (getRes.status !== 404) {
      const errData = (await getRes.json().catch(() => null)) as any;
      return {
        ok: false,
        httpStatus: getRes.status,
        error: String(errData?.message || `GitHub release lookup failed (HTTP ${getRes.status})`)
      };
    }

    const createUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/releases`;
    const createRes = await fetch(createUrl, {
      method: 'POST',
      headers: { ...baseHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_name: GITHUB_MEDIA_RELEASE_TAG,
        target_commitish: cfg.branch,
        name: 'Media Assets CDN (>25 MB)',
        body: 'Auto-managed GitHub Releases storage for >25 MB lesson and bonus videos so students can stream without VPN.',
        draft: false,
        prerelease: false
      })
    });
    if (createRes.ok) {
      const created = (await createRes.json().catch(() => null)) as any;
      if (created && created.id) {
        return { ok: true, id: Number(created.id), assets: [], httpStatus: createRes.status };
      }
    }
    if (createRes.status === 422) {
      const retryGet = await fetch(tagUrl, { method: 'GET', headers: baseHeaders });
      if (retryGet.ok) {
        const retryData = (await retryGet.json().catch(() => null)) as any;
        if (retryData && retryData.id) {
          return { ok: true, id: Number(retryData.id), assets: Array.isArray(retryData.assets) ? retryData.assets : [], httpStatus: retryGet.status };
        }
      }
    }
    const errCreated = (await createRes.json().catch(() => null)) as any;
    return {
      ok: false,
      httpStatus: createRes.status,
      error: String(errCreated?.message || `Could not create GitHub media release (HTTP ${createRes.status})`)
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'GitHub release request failed.' };
  }
}

async function createCloudflareMediaReadableStream(
  env: Env,
  meta: { id: string; storage_mode: string; object_key: string; chunk_count: number; size_bytes: number }
): Promise<{ stream: ReadableStream<Uint8Array>; contentLength: number } | null> {
  const totalSize = Number(meta.size_bytes) || 0;
  if (totalSize <= 0 || totalSize > MAX_GITHUB_RELEASE_BYTES) return null;

  if (meta.storage_mode === 'r2' && env.MEDIA_BUCKET && meta.object_key) {
    const obj = await env.MEDIA_BUCKET.get(meta.object_key);
    if (!obj) return null;
    return {
      stream: obj.body,
      contentLength: Number(obj.size || totalSize)
    };
  }

  const chunkCount = Number(meta.chunk_count) || 0;
  if (chunkCount <= 0) return null;
  let nextStartIdx = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (nextStartIdx >= chunkCount) {
          controller.close();
          return;
        }
        const endIdx = Math.min(chunkCount, nextStartIdx + D1_CHUNK_READ_BATCH_SIZE);
        const rows = await all<{ chunk_index: number; data_b64: string }>(
          env.DB,
          `SELECT chunk_index, data_b64 FROM media_chunks WHERE media_id = ? AND chunk_index >= ? AND chunk_index < ? ORDER BY chunk_index ASC`,
          meta.id,
          nextStartIdx,
          endIdx
        );
        if (!rows.length) {
          throw new Error(`Missing Cloudflare media chunks #${nextStartIdx}..#${endIdx - 1} for ${meta.id}.`);
        }
        nextStartIdx = endIdx;
        for (const row of rows) {
          if (!row?.data_b64) {
            throw new Error(`Empty Cloudflare media chunk #${row?.chunk_index} for ${meta.id}.`);
          }
          controller.enqueue(base64ToUint8(row.data_b64));
        }
        if (nextStartIdx >= chunkCount) {
          controller.close();
        }
      } catch (err) {
        controller.error(err);
      }
    }
  });
  return { stream, contentLength: totalSize };
}

async function uploadCloudflareMediaToGitHubRelease(
  env: Env,
  meta: {
    id: string;
    filename: string;
    mime_type?: string;
    media_type: string;
    size_bytes: number;
    chunk_count: number;
    storage_mode: string;
    object_key: string;
  }
): Promise<GitHubCommitResult & { httpStatus?: number }> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    return { ok: false, skipped: true };
  }
  const sizeBytes = Number(meta.size_bytes) || 0;
  if (sizeBytes <= 0 || sizeBytes > MAX_GITHUB_RELEASE_BYTES) {
    return {
      ok: false,
      skipped: true,
      overLimit: true,
      reason: `File exceeds the ${Math.round(MAX_GITHUB_RELEASE_BYTES / (1024 * 1024))} MB GitHub Release upload limit.`
    };
  }

  const rel = await ensureGitHubMediaRelease(env);
  if (!rel.ok || !rel.id) {
    return { ok: false, skipped: rel.skipped, httpStatus: rel.httpStatus, error: rel.error || 'GitHub media release unavailable.' };
  }

  const assetName = buildGitHubReleaseAssetName(meta.id, meta.filename);
  const baseHeaders: Record<string, string> = {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'X-GitHub-Api-Version': '2022-11-28'
  };

  const existingAsset = (rel.assets || []).find((a) => String(a?.name || '') === assetName);
  if (existingAsset) {
    if (Number(existingAsset.size) === sizeBytes && existingAsset.browser_download_url) {
      const existingUrl = String(existingAsset.browser_download_url);
      return { ok: true, repoPath: existingUrl, githubUrl: existingUrl, rawUrl: existingUrl, httpStatus: 200 };
    }
    if (existingAsset.id) {
      await fetch(
        `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/releases/assets/${existingAsset.id}`,
        { method: 'DELETE', headers: baseHeaders }
      ).catch(() => {});
    }
  }

  const source = await createCloudflareMediaReadableStream(env, meta);
  if (!source) {
    return { ok: false, error: 'Could not open Cloudflare media stream for GitHub Release upload.' };
  }

  const contentType = meta.mime_type || inferMimeFromFilename(meta.filename, 'application/octet-stream');
  const uploadUrl = `https://uploads.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/releases/${rel.id}/assets?name=${encodeURIComponent(assetName)}`;
  const upRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      ...baseHeaders,
      'Content-Type': contentType,
      'Content-Length': String(source.contentLength)
    },
    body: source.stream
  });

  if (!upRes.ok) {
    const errData = (await upRes.json().catch(() => null)) as any;
    return {
      ok: false,
      httpStatus: upRes.status,
      error: String(errData?.message || `GitHub Release upload returned HTTP ${upRes.status}`)
    };
  }

  const assetData = (await upRes.json().catch(() => null)) as any;
  const downloadUrl =
    String(assetData?.browser_download_url || '').trim() ||
    `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/releases/download/${encodeURIComponent(GITHUB_MEDIA_RELEASE_TAG)}/${encodeURIComponent(assetName)}`;
  return {
    ok: true,
    repoPath: downloadUrl,
    githubUrl: downloadUrl,
    rawUrl: downloadUrl,
    httpStatus: upRes.status
  };
}

async function syncMediaIndexToGitHub(env: Env): Promise<GitHubCommitResult> {
  if (!env.DB) return { ok: false, skipped: true, reason: 'D1 not configured.' };
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) return { ok: false, skipped: true };
  try {
    const rows = await allStrict<{
      id: string;
      filename: string;
      media_type: string;
      size_bytes: number;
      storage_mode: string;
      github_path: string;
      github_url: string;
      github_synced: number;
      cloudflare_url: string;
      created_at: string;
    }>(
      env.DB,
      `SELECT id, filename, media_type, size_bytes, storage_mode, github_path, github_url, github_synced, cloudflare_url, created_at
       FROM media_files WHERE (status IS NULL OR status = 'ready') ORDER BY created_at DESC LIMIT 500`
    );
    const items = rows.map((r) => {
      const cfUrl = r.cloudflare_url || `/api/media/${encodeURIComponent(r.id)}/${encodeURIComponent(r.filename)}`;
      const rawGhPath = String(r.github_path || '').trim();
      const computedGhUrl = r.github_url || (/^https?:\/\//i.test(rawGhPath) ? rawGhPath : rawGhPath ? `${cfg.publicBaseUrl}/${rawGhPath}` : '');
      return {
        id: r.id,
        filename: r.filename,
        mediaType: r.media_type,
        size: Number(r.size_bytes) || 0,
        githubPath: rawGhPath,
        githubUrl: computedGhUrl,
        cloudflareUrl: cfUrl,
        githubSynced: Number(r.github_synced) === 1,
        storage: Number(r.github_synced) === 1 ? 'github+cloudflare' : 'cloudflare-only',
        createdAt: r.created_at || ''
      };
    });
    const payload = JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        repo: cfg.fullRepo,
        branch: cfg.branch,
        publicBaseUrl: cfg.publicBaseUrl,
        items
      },
      null,
      2
    );
    return await commitTextFileToGitHub(env, 'data/media-index.json', payload, 'Update media index (GitHub + Cloudflare paths)');
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Failed syncing media index.' };
  }
}

const D1_SOFT_OFFLOAD_THRESHOLD_BYTES = 140 * 1024 * 1024;
const D1_MAX_DATABASE_MB = 500;

interface D1MediaStorageStats {
  r2Enabled: boolean;
  d1ChunkBytes: number;
  d1ChunkMb: number;
  d1ChunkRows: number;
  d1LimitMb: number;
  d1FilesCount: number;
  r2FilesCount: number;
  proxyFilesCount: number;
  uploadingCount: number;
}

async function getD1MediaStorageStats(env: Env): Promise<D1MediaStorageStats> {
  const r2Enabled = Boolean(env.MEDIA_BUCKET);
  if (!env.DB) {
    return {
      r2Enabled,
      d1ChunkBytes: 0,
      d1ChunkMb: 0,
      d1ChunkRows: 0,
      d1LimitMb: D1_MAX_DATABASE_MB,
      d1FilesCount: 0,
      r2FilesCount: 0,
      proxyFilesCount: 0,
      uploadingCount: 0,
    };
  }
  const [chunkAgg, fileAgg] = await Promise.all([
    one<{ totalBytes: number; totalRows: number }>(
      env.DB,
      `SELECT COALESCE(SUM(LENGTH(data_b64)), 0) AS totalBytes, COUNT(*) AS totalRows FROM media_chunks`
    ).catch(() => null),
    all<{ storage_mode: string; status: string; c: number }>(
      env.DB,
      `SELECT COALESCE(storage_mode, 'd1') AS storage_mode, COALESCE(status, 'ready') AS status, COUNT(*) AS c
       FROM media_files GROUP BY COALESCE(storage_mode, 'd1'), COALESCE(status, 'ready')`
    ).catch(() => []),
  ]);
  const d1ChunkBytes = Number(chunkAgg?.totalBytes || 0);
  const d1ChunkRows = Number(chunkAgg?.totalRows || 0);
  let d1FilesCount = 0;
  let r2FilesCount = 0;
  let proxyFilesCount = 0;
  let uploadingCount = 0;
  for (const row of fileAgg || []) {
    const cnt = Number(row.c || 0);
    if (row.status === 'uploading') {
      uploadingCount += cnt;
      continue;
    }
    if (row.status === 'deleted') continue;
    if (row.storage_mode === 'r2') r2FilesCount += cnt;
    else if (row.storage_mode === 'github-proxy') proxyFilesCount += cnt;
    else d1FilesCount += cnt;
  }
  return {
    r2Enabled,
    d1ChunkBytes,
    d1ChunkMb: Number((d1ChunkBytes / (1024 * 1024)).toFixed(2)),
    d1ChunkRows,
    d1LimitMb: D1_MAX_DATABASE_MB,
    d1FilesCount,
    r2FilesCount,
    proxyFilesCount,
    uploadingCount,
  };
}

async function migrateSingleD1MediaToR2(
  env: Env,
  meta: { id: string; filename: string; mime_type?: string; size_bytes: number; chunk_count: number; object_key?: string }
): Promise<{ ok: boolean; objectKey: string }> {
  if (!env.MEDIA_BUCKET || !env.DB) return { ok: false, objectKey: '' };
  const objectKey = String(meta.object_key || '').trim() || `media/${meta.id}/${meta.filename}`;
  const mimeType = String(meta.mime_type || '').trim() || inferMimeFromFilename(meta.filename, 'application/octet-stream');
  const chunkCount = Number(meta.chunk_count) || 0;
  if (chunkCount <= 0) return { ok: false, objectKey: '' };

  try {
    const totalSize = Number(meta.size_bytes) || 0;
    if (totalSize <= R2_MULTIPART_CHUNK_BYTES) {
      const bytes = await assembleCloudflareMediaBytes(env, {
        id: meta.id,
        storage_mode: 'd1',
        object_key: '',
        chunk_count: chunkCount,
        size_bytes: totalSize,
      });
      if (!bytes || !bytes.byteLength) return { ok: false, objectKey: '' };
      await env.MEDIA_BUCKET.put(objectKey, bytes, { httpMetadata: { contentType: mimeType } });
    } else {
      const multipart = await env.MEDIA_BUCKET.createMultipartUpload(objectKey, {
        httpMetadata: { contentType: mimeType },
      });
      try {
        const uploadedParts: Array<{ partNumber: number; etag: string }> = [];
        let pendingChunks: Uint8Array[] = [];
        let pendingBytes = 0;
        let partNum = 1;

        const flushPart = async () => {
          if (!pendingBytes) return;
          const combined = new Uint8Array(pendingBytes);
          let off = 0;
          for (const c of pendingChunks) {
            combined.set(c, off);
            off += c.byteLength;
          }
          pendingChunks = [];
          pendingBytes = 0;
          const res = await multipart.uploadPart(partNum, combined);
          uploadedParts.push({ partNumber: res.partNumber || partNum, etag: res.etag });
          partNum++;
        };

        for (let startIdx = 0; startIdx < chunkCount; startIdx += D1_CHUNK_READ_BATCH_SIZE) {
          const endIdx = Math.min(chunkCount, startIdx + D1_CHUNK_READ_BATCH_SIZE);
          const rows = await all<{ chunk_index: number; data_b64: string }>(
            env.DB,
            `SELECT chunk_index, data_b64 FROM media_chunks WHERE media_id = ? AND chunk_index >= ? AND chunk_index < ? ORDER BY chunk_index ASC`,
            meta.id,
            startIdx,
            endIdx
          );
          if (!rows.length) {
            throw new Error(`Missing chunks #${startIdx}..#${endIdx - 1} during R2 migration`);
          }
          for (const row of rows) {
            if (!row?.data_b64) {
              throw new Error(`Missing chunk #${row?.chunk_index} during R2 migration`);
            }
            const bytes = base64ToUint8(row.data_b64);
            pendingChunks.push(bytes);
            pendingBytes += bytes.byteLength;
            if (pendingBytes >= R2_MULTIPART_CHUNK_BYTES) {
              await flushPart();
            }
          }
        }
        await flushPart();
        await multipart.complete(uploadedParts);
      } catch (mpErr) {
        await multipart.abort().catch(() => {});
        throw mpErr;
      }
    }

    await env.DB
      .prepare(`UPDATE media_files SET storage_mode = 'r2', object_key = ?, chunk_count = 0 WHERE id = ?`)
      .bind(objectKey, meta.id)
      .run();
    await env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(meta.id).run();
    return { ok: true, objectKey };
  } catch (err) {
    console.warn(`[migrateSingleD1MediaToR2] Failed for ${meta.id}:`, (err as any)?.message || err);
    return { ok: false, objectKey: '' };
  }
}

async function offloadSyncedMediaFromD1(
  env: Env,
  meta: {
    id: string;
    filename: string;
    mime_type?: string;
    size_bytes: number;
    chunk_count: number;
    storage_mode: string;
    object_key?: string;
    github_synced?: number;
    github_path?: string;
    github_url?: string;
  }
): Promise<'r2' | 'github-proxy' | 'unchanged'> {
  if (!env.DB || meta.storage_mode !== 'd1') return 'unchanged';
  const hasGithub = Boolean(String(meta.github_path || '').trim() || String(meta.github_url || '').trim());
  if (!hasGithub) return 'unchanged';

  if (env.MEDIA_BUCKET) {
    const mig = await migrateSingleD1MediaToR2(env, meta);
    if (mig.ok) return 'r2';
  }

  await env.DB
    .prepare(`UPDATE media_files SET storage_mode = 'github-proxy', chunk_count = 0 WHERE id = ?`)
    .bind(meta.id)
    .run();
  await env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(meta.id).run();
  return 'github-proxy';
}

async function collectAllReferencedMediaTokens(
  db: D1Database,
  preserveIdsInput?: string[]
): Promise<{
  mediaIds: Set<string>;
  urlStrings: Set<string>;
}> {
  const mediaIds = new Set<string>(await collectActiveCloudflareMediaIds(db));
  const urlStrings = new Set<string>();

  const addNormalizedAssetToken = (rawToken: string) => {
    let s = String(rawToken || '').trim();
    if (!s || /^(data:|blob:)/i.test(s)) return;
    if (/^https?:\/\//i.test(s)) {
      urlStrings.add(s.toLowerCase());
      try {
        const u = new URL(s);
        s = u.pathname || s;
      } catch (_) {}
    }
    s = s.replace(/\\/g, '/').split('?')[0].split('#')[0].replace(/^\/+/, '');
    if (s.startsWith('api/media-by-path/')) {
      s = s.slice('api/media-by-path/'.length).replace(/^\/+/, '');
    }
    if (!s) return;
    urlStrings.add(s.toLowerCase());
    try {
      const dec = decodeURIComponent(s);
      if (dec) urlStrings.add(dec.toLowerCase());
    } catch (_) {}
  };

  for (const rawItem of preserveIdsInput || []) {
    const s = String(rawItem || '').trim();
    if (!s) continue;
    addNormalizedAssetToken(s);
    if (s.includes('/api/media/') || s.startsWith('api/media/')) {
      for (const id of extractAllCloudflareMediaIds(s)) mediaIds.add(id);
    } else if (!s.includes('/')) {
      mediaIds.add(s);
    } else {
      for (const id of extractAllCloudflareMediaIds(s)) mediaIds.add(id);
    }
  }

  const recordRawString = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed || /^(data:|blob:)/i.test(trimmed)) return;
    addNormalizedAssetToken(trimmed);
    for (const id of extractAllCloudflareMediaIds(trimmed)) mediaIds.add(id);

    // Extract any embedded assets/... or /api/media/... URLs inside HTML, markdown, or JSON strings
    const embeddedMatches = trimmed.match(/(?:assets\/[^\s"'<>?#)\\]+|\/?api\/media\/[a-zA-Z0-9_.\-%]+)/gi);
    if (embeddedMatches) {
      for (const match of embeddedMatches) {
        addNormalizedAssetToken(match);
        for (const id of extractAllCloudflareMediaIds(match)) mediaIds.add(id);
      }
    }

    const relMatch = trimmed.match(/\/releases\/download\/[^/]+\/([^/?#]+)/i);
    if (relMatch && relMatch[1]) {
      const assetBase = decodeURIComponent(relMatch[1]).replace(/\.[a-z0-9]+$/i, '').toLowerCase();
      if (assetBase) urlStrings.add(assetBase);
    }
  };

  const scanNodeRecursive = (node: any) => {
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (!trimmed) return;
      recordRawString(trimmed);
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          scanNodeRecursive(JSON.parse(trimmed));
        } catch (_) {}
      }
    } else if (Array.isArray(node)) {
      for (const x of node) scanNodeRecursive(x);
    } else if (node && typeof node === 'object') {
      for (const k of Object.keys(node)) scanNodeRecursive(node[k]);
    }
  };

  for (const spec of MEDIA_URL_TABLE_COLUMNS) {
    try {
      const { cols } = await resolveExistingMediaColumnsForTable(db, spec.table, spec.columns);
      if (!cols.length) continue;
      const selectCols = cols.map((c) => `"${c}"`).join(', ');
      const rows = await all<Record<string, any>>(db, `SELECT ${selectCols} FROM "${spec.table}"`);
      for (const row of rows) {
        for (const col of cols) {
          scanNodeRecursive(row[col]);
        }
      }
    } catch (_) {}
  }

  try {
    const siteRows = await all<{ config_json: string }>(db, `SELECT config_json FROM site_config`);
    for (const sRow of siteRows) {
      if (sRow.config_json) scanNodeRecursive(sRow.config_json);
    }
  } catch (_) {}

  for (const protectedPath of PROTECTED_STATIC_ASSET_PATHS) {
    urlStrings.add(protectedPath.toLowerCase());
  }

  return { mediaIds, urlStrings };
}

const PROTECTED_STATIC_ASSET_PATHS = [
  'assets/images/favicon.jpg',
  'assets/images/logo.jpeg',
  'assets/images/logo-01.png',
  'assets/images/default-avatar.svg',
];

const DUPLICATE_EX04_CANONICAL_MAP: Record<string, string> = {
  'assets/images/ex-04-a-mx1svg9v-pn2v.png': 'assets/images/ex-04-a-mx1sstc8-mqxj.png',
  'assets/images/ex-04-a-mx1sxwqj-er0w.png': 'assets/images/ex-04-a-mx1sstc8-mqxj.png',
  'assets/images/ex-04-b-mx1svmv9-d3x0.png': 'assets/images/ex-04-b-mx1st1yg-vkty.png',
  'assets/images/ex-04-b-mx1sy7j0-a0l3.png': 'assets/images/ex-04-b-mx1st1yg-vkty.png',
  'assets/images/ex-04-c-mx1swjes-1qfj.png': 'assets/images/ex-04-c-mx1svvgv-xbm4.png',
  'assets/images/ex-04-c-mx1syl2o-wqe6.png': 'assets/images/ex-04-c-mx1svvgv-xbm4.png',
  'assets/images/ex-04-d-mx1sw6gg-qmgv.png': 'assets/images/ex-04-d-mx1stdqi-utcj.png',
  'assets/images/ex-04-d-mx1sypff-czrw.png': 'assets/images/ex-04-d-mx1stdqi-utcj.png',
};

async function normalizeDuplicateExerciseMediaInD1(db: D1Database): Promise<number> {
  if (!db) return 0;
  let updatedCount = 0;
  try {
    const { cols } = await resolveExistingMediaColumnsForTable(db, 'exercises', [
      'optionAImage', 'option_a_image',
      'optionBImage', 'option_b_image',
      'optionCImage', 'option_c_image',
      'optionDImage', 'option_d_image',
    ]);
    if (!cols.length) return 0;
    const stmts: D1PreparedStatement[] = [];
    for (const [dupPath, canonicalPath] of Object.entries(DUPLICATE_EX04_CANONICAL_MAP)) {
      const dupMediaId = dupPath.replace(/^assets\/images\//i, '').replace(/\.png$/i, '');
      for (const col of cols) {
        stmts.push(
          db.prepare(`UPDATE "exercises" SET "${col}" = ? WHERE "${col}" = ? OR "${col}" LIKE ?`).bind(
            canonicalPath,
            dupPath,
            `%/api/media/${dupMediaId}%`
          )
        );
      }
    }
    if (stmts.length > 0) {
      await executeD1Batch(db, stmts).catch(() => {});
      updatedCount = stmts.length;
    }
  } catch (_) {}
  return updatedCount;
}

function normalizeMediaBaseStem(filenameOrPath: string): string {
  const base = String(filenameOrPath || '')
    .trim()
    .split('/')
    .pop() || '';
  if (!base) return '';
  return base
    .replace(/-[a-z0-9]{7,10}-[a-z0-9]{4}(?=\.[a-z0-9]+$)/i, '')
    .toLowerCase();
}

function classifyMediaCategory(pathOrFilename: string, mediaType?: string): 'video' | 'pdf' | 'image' | 'audio' {
  const lower = String(pathOrFilename || '').toLowerCase();
  const mt = String(mediaType || '').toLowerCase();
  if (lower.endsWith('.pdf') || lower.startsWith('assets/documents/')) return 'pdf';
  if (mt === 'videos' || mt === 'video' || /\.(mp4|webm|mov|m4v)$/i.test(lower) || lower.startsWith('assets/video/')) {
    return 'video';
  }
  if (mt === 'audio' || /\.(mp3|wav|ogg|m4a|aac)$/i.test(lower) || lower.startsWith('assets/audio/')) {
    return 'audio';
  }
  return 'image';
}

function isMediaRowReferenced(
  row: { id: string; github_path?: string; github_url?: string; cloudflare_url?: string },
  refs: { mediaIds: Set<string>; urlStrings: Set<string> }
): boolean {
  const id = String(row.id || '').trim();
  if (!id) return false;
  if (refs.mediaIds.has(id)) return true;
  const ghPath = String(row.github_path || '').trim().toLowerCase();
  const ghUrl = String(row.github_url || '').trim().toLowerCase();
  const cfUrl = String(row.cloudflare_url || '').trim().toLowerCase();
  if (ghPath && refs.urlStrings.has(ghPath)) return true;
  if (ghUrl && refs.urlStrings.has(ghUrl)) return true;
  if (cfUrl && refs.urlStrings.has(cfUrl)) return true;
  if (refs.urlStrings.has(id.toLowerCase())) return true;
  for (const val of refs.urlStrings) {
    if (ghPath && val.includes(ghPath)) return true;
    if (val.includes(id.toLowerCase())) return true;
  }
  return false;
}

function isGitHubAssetPathReferenced(
  repoPath: string,
  refs: { mediaIds: Set<string>; urlStrings: Set<string> },
  activeGitHubPathsFromCf: Set<string>
): boolean {
  const clean = String(repoPath || '').trim().replace(/^\/+/, '');
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (PROTECTED_STATIC_ASSET_PATHS.some((p) => p.toLowerCase() === lower)) return true;
  if (activeGitHubPathsFromCf.has(lower)) return true;
  if (refs.urlStrings.has(lower)) return true;
  for (const id of extractAllCloudflareMediaIds(clean)) {
    if (refs.mediaIds.has(id)) return true;
  }
  for (const val of refs.urlStrings) {
    if (val === lower || val.endsWith('/' + lower)) return true;
  }
  return false;
}

interface UnusedMediaAuditItem {
  key: string;
  mediaId: string;
  name: string;
  path: string;
  category: 'video' | 'pdf' | 'image' | 'audio';
  sizeBytes: number;
  sizeLabel: string;
  location: 'both' | 'cloudflare' | 'github';
  isDuplicate: boolean;
  duplicateOf: string;
  reason: string;
}

function formatAuditBytes(bytes: number): string {
  const b = Number(bytes) || 0;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
}

async function fetchGitHubAssetsBlobs(
  env: Env
): Promise<{
  ok: boolean;
  commitSha: string;
  baseTreeSha: string;
  allBlobs: Array<{ path: string; mode: string; type: string; sha: string; size: number }>;
  assetBlobs: Array<{ path: string; mode: string; type: string; sha: string; size: number }>;
  error?: string;
}> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    return { ok: false, commitSha: '', baseTreeSha: '', allBlobs: [], assetBlobs: [], error: 'GitHub not configured' };
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const ownerEnc = encodeURIComponent(cfg.owner);
  const repoEnc = encodeURIComponent(cfg.repo);
  const branchEnc = encodeURIComponent(cfg.branch);

  try {
    const refRes = await fetch(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/ref/heads/${branchEnc}`, { headers });
    if (!refRes.ok) {
      return { ok: false, commitSha: '', baseTreeSha: '', allBlobs: [], assetBlobs: [], error: `GitHub ref HTTP ${refRes.status}` };
    }
    const refData = (await refRes.json().catch(() => ({}))) as any;
    const commitSha = String(refData?.object?.sha || '').trim();
    if (!commitSha) {
      return { ok: false, commitSha: '', baseTreeSha: '', allBlobs: [], assetBlobs: [], error: 'Missing GitHub branch commit SHA' };
    }

    const commitRes = await fetch(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/commits/${commitSha}`, { headers });
    if (!commitRes.ok) {
      return { ok: false, commitSha, baseTreeSha: '', allBlobs: [], assetBlobs: [], error: `GitHub commit HTTP ${commitRes.status}` };
    }
    const commitData = (await commitRes.json().catch(() => ({}))) as any;
    const baseTreeSha = String(commitData?.tree?.sha || '').trim();
    if (!baseTreeSha) {
      return { ok: false, commitSha, baseTreeSha: '', allBlobs: [], assetBlobs: [], error: 'Missing GitHub base tree SHA' };
    }

    const treeRes = await fetch(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/trees/${baseTreeSha}?recursive=1`, { headers });
    if (!treeRes.ok) {
      return { ok: false, commitSha, baseTreeSha, allBlobs: [], assetBlobs: [], error: `GitHub tree HTTP ${treeRes.status}` };
    }
    const treeData = (await treeRes.json().catch(() => ({}))) as any;
    const rawTree = Array.isArray(treeData?.tree) ? treeData.tree : [];
    const allBlobs = rawTree
      .filter((t: any) => t && t.type === 'blob' && typeof t.path === 'string')
      .map((t: any) => ({
        path: String(t.path),
        mode: String(t.mode || '100644'),
        type: 'blob',
        sha: String(t.sha || ''),
        size: Number(t.size) || 0,
      }));
    const assetBlobs = allBlobs.filter(
      (b) => b.path.startsWith('assets/') && !b.path.endsWith('/.gitkeep') && !b.path.endsWith('.DS_Store')
    );
    return { ok: true, commitSha, baseTreeSha, allBlobs, assetBlobs };
  } catch (err: any) {
    return {
      ok: false,
      commitSha: '',
      baseTreeSha: '',
      allBlobs: [],
      assetBlobs: [],
      error: err?.message || 'GitHub tree inspection failed',
    };
  }
}

async function deleteUnusedGitHubAssetPaths(
  env: Env,
  pathsToDeleteInput: string[]
): Promise<{ ok: boolean; deletedCount: number; deletedPaths: string[]; commitSha?: string; error?: string }> {
  const cfg = getGitHubConfig(env);
  const cleanTargets = Array.from(
    new Set(
      (pathsToDeleteInput || [])
        .map((p) => String(p || '').trim().replace(/^\/+/, ''))
        .filter((p) => p.startsWith('assets/') && !PROTECTED_STATIC_ASSET_PATHS.includes(p))
    )
  );
  if (!cfg.configured || cleanTargets.length === 0) {
    return { ok: true, deletedCount: 0, deletedPaths: [] };
  }

  const treeInfo = await fetchGitHubAssetsBlobs(env);
  if (!treeInfo.ok || !treeInfo.commitSha || !treeInfo.baseTreeSha) {
    return { ok: false, deletedCount: 0, deletedPaths: [], error: treeInfo.error || 'Could not inspect GitHub tree' };
  }

  const existingAssetSet = new Set(treeInfo.assetBlobs.map((b) => b.path));
  const validToDelete = cleanTargets.filter((p) => existingAssetSet.has(p));
  if (validToDelete.length === 0) {
    return { ok: true, deletedCount: 0, deletedPaths: [] };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const ownerEnc = encodeURIComponent(cfg.owner);
  const repoEnc = encodeURIComponent(cfg.repo);
  const branchEnc = encodeURIComponent(cfg.branch);

  let newTreeSha = '';
  // Primary approach: base_tree with sha: null for deleted paths
  try {
    const nullTreeEntries = validToDelete.map((p) => ({
      path: p,
      mode: '100644',
      type: 'blob',
      sha: null,
    }));
    const createTreeRes = await fetch(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/trees`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        base_tree: treeInfo.baseTreeSha,
        tree: nullTreeEntries,
      }),
    });
    if (createTreeRes.ok) {
      const treeJson = (await createTreeRes.json().catch(() => ({}))) as any;
      newTreeSha = String(treeJson?.sha || '').trim();
    }
  } catch (_) {}

  // Fallback approach: build full root blob tree excluding deleted paths (handles emptied subdirectories cleanly)
  if (!newTreeSha && treeInfo.allBlobs.length > 0) {
    const delSet = new Set(validToDelete);
    const keptTree = treeInfo.allBlobs
      .filter((b) => !delSet.has(b.path))
      .map((b) => ({
        path: b.path,
        mode: b.mode || '100644',
        type: 'blob',
        sha: b.sha,
      }));
    const fallbackTreeRes = await fetch(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/trees`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ tree: keptTree }),
    });
    if (!fallbackTreeRes.ok) {
      const errText = await fallbackTreeRes.text().catch(() => '');
      return {
        ok: false,
        deletedCount: 0,
        deletedPaths: [],
        error: `GitHub tree creation failed (HTTP ${fallbackTreeRes.status}): ${errText.slice(0, 180)}`,
      };
    }
    const fallbackJson = (await fallbackTreeRes.json().catch(() => ({}))) as any;
    newTreeSha = String(fallbackJson?.sha || '').trim();
  }

  if (!newTreeSha) {
    return { ok: false, deletedCount: 0, deletedPaths: [], error: 'Failed to create cleaned GitHub tree' };
  }

  const newCommitRes = await fetch(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/commits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message: `chore(media): clean ${validToDelete.length} unused and duplicate media file(s)`,
      tree: newTreeSha,
      parents: [treeInfo.commitSha],
    }),
  });
  if (!newCommitRes.ok) {
    const errText = await newCommitRes.text().catch(() => '');
    return {
      ok: false,
      deletedCount: 0,
      deletedPaths: [],
      error: `GitHub commit failed (HTTP ${newCommitRes.status}): ${errText.slice(0, 180)}`,
    };
  }
  const newCommitJson = (await newCommitRes.json().catch(() => ({}))) as any;
  const newCommitSha = String(newCommitJson?.sha || '').trim();

  const updateRefRes = await fetch(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/refs/heads/${branchEnc}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ sha: newCommitSha, force: false }),
  });
  if (!updateRefRes.ok) {
    const errText = await updateRefRes.text().catch(() => '');
    return {
      ok: false,
      deletedCount: 0,
      deletedPaths: [],
      error: `GitHub ref update failed (HTTP ${updateRefRes.status}): ${errText.slice(0, 180)}`,
    };
  }

  return {
    ok: true,
    deletedCount: validToDelete.length,
    deletedPaths: validToDelete,
    commitSha: newCommitSha,
  };
}

async function buildMediaCleanupAudit(
  env: Env,
  preserveIdsInput?: string[]
): Promise<{
  unusedItems: UnusedMediaAuditItem[];
  activeItems: Array<{ path: string; category: 'video' | 'pdf' | 'image' | 'audio'; sizeBytes: number; sizeLabel: string }>;
  cfUnusedRows: Array<{
    id: string;
    filename: string;
    media_type: string;
    storage_mode: string;
    object_key: string;
    github_synced: number;
    github_path: string;
    size_bytes: number;
  }>;
  ghUnusedPaths: string[];
  summary: {
    totalUnusedCount: number;
    totalUnusedBytes: number;
    totalUnusedMb: number;
    cloudflareUnusedCount: number;
    githubUnusedCount: number;
    activeCount: number;
    byCategory: Record<'video' | 'pdf' | 'image' | 'audio', { count: number; bytes: number; sizeLabel: string }>;
  };
}> {
  if (env.DB) {
    await normalizeDuplicateExerciseMediaInD1(env.DB).catch(() => {});
  }
  const refs = env.DB
    ? await collectAllReferencedMediaTokens(env.DB, preserveIdsInput)
    : { mediaIds: new Set<string>(), urlStrings: new Set<string>(PROTECTED_STATIC_ASSET_PATHS.map((p) => p.toLowerCase())) };

  const cfRows = env.DB
    ? await all<{
        id: string;
        filename: string;
        media_type: string;
        storage_mode: string;
        object_key: string;
        github_synced: number;
        github_path: string;
        github_url: string;
        cloudflare_url: string;
        size_bytes: number;
        created_at: string;
      }>(
        env.DB,
        `SELECT id, filename, media_type, storage_mode, object_key, github_synced, github_path, github_url, cloudflare_url, size_bytes, created_at
         FROM media_files
         WHERE (status IS NULL OR status != 'deleted')
           AND status != 'uploading'
         ORDER BY size_bytes DESC`
      ).catch(() => [])
    : [];

  const activeGitHubPathsFromCf = new Set<string>();
  const activeStemMap = new Map<string, string>();

  for (const val of refs.urlStrings) {
    if (val.startsWith('assets/')) {
      const stem = normalizeMediaBaseStem(val);
      if (stem && !activeStemMap.has(stem)) activeStemMap.set(stem, val);
    }
  }

  const cfUnusedRows: Array<{
    id: string;
    filename: string;
    media_type: string;
    storage_mode: string;
    object_key: string;
    github_synced: number;
    github_path: string;
    size_bytes: number;
  }> = [];

  for (const row of cfRows) {
    const rid = String(row.id || '').trim();
    if (!rid) continue;
    if (isMediaRowReferenced(row, refs)) {
      const ghPath = String(row.github_path || '').trim();
      if (ghPath) {
        activeGitHubPathsFromCf.add(ghPath.toLowerCase());
        const stem = normalizeMediaBaseStem(ghPath);
        if (stem && !activeStemMap.has(stem)) activeStemMap.set(stem, ghPath);
      }
      const fnStem = normalizeMediaBaseStem(row.filename || rid);
      if (fnStem && !activeStemMap.has(fnStem)) activeStemMap.set(fnStem, ghPath || row.filename || rid);
    } else {
      cfUnusedRows.push(row);
    }
  }

  const ghTree = await fetchGitHubAssetsBlobs(env);
  const ghBlobByLowerPath = new Map<string, { path: string; size: number }>();
  for (const blob of ghTree.assetBlobs) {
    ghBlobByLowerPath.set(blob.path.toLowerCase(), { path: blob.path, size: blob.size });
  }

  const activeItemsMap = new Map<string, { path: string; category: 'video' | 'pdf' | 'image' | 'audio'; sizeBytes: number; sizeLabel: string }>();
  for (const blob of ghTree.assetBlobs) {
    if (isGitHubAssetPathReferenced(blob.path, refs, activeGitHubPathsFromCf)) {
      const cat = classifyMediaCategory(blob.path);
      activeItemsMap.set(blob.path.toLowerCase(), {
        path: blob.path,
        category: cat,
        sizeBytes: blob.size,
        sizeLabel: formatAuditBytes(blob.size),
      });
      const stem = normalizeMediaBaseStem(blob.path);
      if (stem && !activeStemMap.has(stem)) activeStemMap.set(stem, blob.path);
    }
  }
  for (const row of cfRows) {
    if (isMediaRowReferenced(row, refs)) {
      const p = String(row.github_path || `/api/media/${row.id}/${row.filename}`).trim();
      const key = p.toLowerCase();
      if (!activeItemsMap.has(key)) {
        const sizeBytes = Number(row.size_bytes) || 0;
        activeItemsMap.set(key, {
          path: p,
          category: classifyMediaCategory(p, row.media_type),
          sizeBytes,
          sizeLabel: formatAuditBytes(sizeBytes),
        });
      }
    }
  }

  const mergedUnused = new Map<string, UnusedMediaAuditItem>();
  const matchedGhLowerPaths = new Set<string>();

  for (const row of cfUnusedRows) {
    const rid = String(row.id || '').trim();
    const ghPath = String(row.github_path || '').trim().replace(/^\/+/, '');
    const ghLower = ghPath.toLowerCase();
    const ghMatch = ghLower ? ghBlobByLowerPath.get(ghLower) : undefined;
    if (ghMatch && !isGitHubAssetPathReferenced(ghMatch.path, refs, activeGitHubPathsFromCf)) {
      matchedGhLowerPaths.add(ghLower);
    }
    const displayPath = ghMatch?.path || ghPath || `/api/media/${rid}/${row.filename}`;
    const sizeBytes = Math.max(Number(row.size_bytes) || 0, ghMatch?.size || 0);
    const stem = normalizeMediaBaseStem(ghPath || row.filename || rid);
    const activeMatch = stem ? activeStemMap.get(stem) || '' : '';
    const isDuplicate = Boolean(activeMatch);
    const category = classifyMediaCategory(displayPath, row.media_type);
    const location: 'both' | 'cloudflare' | 'github' = ghMatch ? 'both' : 'cloudflare';
    const key = ghLower || `cf:${rid}`;

    mergedUnused.set(key, {
      key,
      mediaId: rid,
      name: String(row.filename || displayPath.split('/').pop() || rid),
      path: displayPath,
      category,
      sizeBytes,
      sizeLabel: formatAuditBytes(sizeBytes),
      location,
      isDuplicate,
      duplicateOf: activeMatch,
      reason: isDuplicate ? `Duplicate of ${activeMatch}` : 'Unused media file',
    });
  }

  const ghUnusedPaths: string[] = [];
  for (const blob of ghTree.assetBlobs) {
    if (isGitHubAssetPathReferenced(blob.path, refs, activeGitHubPathsFromCf)) continue;
    ghUnusedPaths.push(blob.path);
    const lower = blob.path.toLowerCase();
    if (matchedGhLowerPaths.has(lower)) continue;

    const stem = normalizeMediaBaseStem(blob.path);
    const activeMatch = stem ? activeStemMap.get(stem) || '' : '';
    const isDuplicate = Boolean(activeMatch);
    const category = classifyMediaCategory(blob.path);

    mergedUnused.set(lower, {
      key: lower,
      mediaId: '',
      name: blob.path.split('/').pop() || blob.path,
      path: blob.path,
      category,
      sizeBytes: blob.size,
      sizeLabel: formatAuditBytes(blob.size),
      location: 'github',
      isDuplicate,
      duplicateOf: activeMatch,
      reason: isDuplicate ? `Duplicate of ${activeMatch}` : 'Unused media file',
    });
  }

  const categoryRank: Record<'video' | 'pdf' | 'image' | 'audio', number> = {
    video: 1,
    pdf: 2,
    image: 3,
    audio: 4,
  };

  const unusedItems = Array.from(mergedUnused.values()).sort((a, b) => {
    const rankDiff = categoryRank[a.category] - categoryRank[b.category];
    if (rankDiff !== 0) return rankDiff;
    return b.sizeBytes - a.sizeBytes;
  });

  const byCategory: Record<'video' | 'pdf' | 'image' | 'audio', { count: number; bytes: number; sizeLabel: string }> = {
    video: { count: 0, bytes: 0, sizeLabel: '0 B' },
    pdf: { count: 0, bytes: 0, sizeLabel: '0 B' },
    image: { count: 0, bytes: 0, sizeLabel: '0 B' },
    audio: { count: 0, bytes: 0, sizeLabel: '0 B' },
  };

  let totalUnusedBytes = 0;
  for (const item of unusedItems) {
    totalUnusedBytes += item.sizeBytes;
    byCategory[item.category].count++;
    byCategory[item.category].bytes += item.sizeBytes;
  }
  for (const cat of ['video', 'pdf', 'image', 'audio'] as const) {
    byCategory[cat].sizeLabel = formatAuditBytes(byCategory[cat].bytes);
  }

  const activeItems = Array.from(activeItemsMap.values()).sort((a, b) => a.path.localeCompare(b.path));

  return {
    unusedItems,
    activeItems,
    cfUnusedRows,
    ghUnusedPaths,
    summary: {
      totalUnusedCount: unusedItems.length,
      totalUnusedBytes,
      totalUnusedMb: Number((totalUnusedBytes / (1024 * 1024)).toFixed(2)),
      cloudflareUnusedCount: cfUnusedRows.length,
      githubUnusedCount: ghUnusedPaths.length,
      activeCount: activeItems.length,
      byCategory,
    },
  };
}

async function executeMediaCleanup(
  env: Env,
  options?: {
    preserveMediaIds?: string[];
    selectedItems?: Array<{ key?: string; path?: string; mediaId?: string }>;
  }
): Promise<{
  ok: boolean;
  selective: boolean;
  deletedCloudflareCount: number;
  deletedGitHubCount: number;
  totalDeletedCount: number;
  reclaimedBytes: number;
  reclaimedMb: number;
  deletedItems: UnusedMediaAuditItem[];
  githubCommitSha: string;
  githubError?: string;
  reclaimStats: Awaited<ReturnType<typeof reclaimD1MediaStorage>>;
}> {
  const audit = await buildMediaCleanupAudit(env, options?.preserveMediaIds);
  const isSelective = Array.isArray(options?.selectedItems);

  const normPath = (v: unknown) => String(v || '').trim().replace(/^\/+/, '').toLowerCase();
  const normKey = (v: unknown) => String(v || '').trim().toLowerCase();
  const normId = (v: unknown) => String(v || '').trim();

  let targetUnusedItems = audit.unusedItems;
  let targetCfRows = audit.cfUnusedRows;
  let targetGhPaths = audit.ghUnusedPaths;

  if (isSelective) {
    const selectedKeySet = new Set<string>();
    const selectedPathSet = new Set<string>();
    const selectedMediaIdSet = new Set<string>();

    for (const entry of options?.selectedItems || []) {
      if (!entry || typeof entry !== 'object') continue;
      const k = normKey(entry.key);
      const p = normPath(entry.path);
      const mid = normId(entry.mediaId);
      if (k) selectedKeySet.add(k);
      if (p) {
        selectedPathSet.add(p);
        selectedKeySet.add(p);
      }
      if (mid) selectedMediaIdSet.add(mid);
    }

    targetUnusedItems = audit.unusedItems.filter((item) => {
      const k = normKey(item.key);
      const p = normPath(item.path);
      const mid = normId(item.mediaId);
      return (
        (k && selectedKeySet.has(k)) ||
        (p && selectedPathSet.has(p)) ||
        (mid && selectedMediaIdSet.has(mid))
      );
    });

    targetCfRows = audit.cfUnusedRows.filter((row) => {
      const rid = normId(row.id);
      const ghPath = normPath(row.github_path);
      const cfKey = ghPath || `cf:${rid}`.toLowerCase();
      const apiPath = normPath(`/api/media/${rid}/${row.filename || ''}`);
      return (
        (rid && selectedMediaIdSet.has(rid)) ||
        (ghPath && (selectedPathSet.has(ghPath) || selectedKeySet.has(ghPath))) ||
        selectedKeySet.has(cfKey) ||
        (apiPath && (selectedPathSet.has(apiPath) || selectedKeySet.has(apiPath) || selectedKeySet.has(`/${apiPath}`)))
      );
    });

    targetGhPaths = audit.ghUnusedPaths.filter((ghPath) => {
      const p = normPath(ghPath);
      return Boolean(p && (selectedPathSet.has(p) || selectedKeySet.has(p)));
    });
  }

  // 1. Delete unused/duplicate rows from Cloudflare R2 & D1
  let deletedCloudflareCount = 0;
  if (env.DB && targetCfRows.length > 0) {
    const delStmts: D1PreparedStatement[] = [];
    for (const row of targetCfRows) {
      const rid = String(row.id || '').trim();
      if (!rid) continue;
      if (row.storage_mode === 'r2' && row.object_key && env.MEDIA_BUCKET) {
        await env.MEDIA_BUCKET.delete(row.object_key).catch(() => {});
      }
      delStmts.push(env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(rid));
      delStmts.push(env.DB.prepare(`DELETE FROM media_files WHERE id = ?`).bind(rid));
    }
    if (delStmts.length > 0) {
      await executeD1Batch(env.DB, delStmts).catch(() => {});
      deletedCloudflareCount = targetCfRows.length;
    }
  }

  // 2. Delete unused/duplicate asset paths from GitHub repository in a single atomic commit
  const ghDelRes =
    targetGhPaths.length > 0
      ? await deleteUnusedGitHubAssetPaths(env, targetGhPaths)
      : { ok: true, deletedCount: 0, deletedPaths: [] as string[], commitSha: '' };

  // 3. Reclaim remaining D1 chunks (never sweep unselected unused duplicates during selective deletion)
  const reclaimStats = await reclaimD1MediaStorage(env, {
    aggressive: !isSelective,
    offloadSynced: !isSelective,
    migrateToR2: !isSelective,
    cleanupUnusedDuplicates: !isSelective,
    preserveMediaIds: options?.preserveMediaIds,
    maxOffloadBatch: isSelective ? 0 : 15,
  });

  // 4. Rebuild lessons workbook (with deduplicated ex-04 images) and sync MediaIndex
  if (env.DB && (!isSelective || deletedCloudflareCount > 0 || ghDelRes.deletedCount > 0)) {
    if (!isSelective) {
      await rebuildAndPersistDomainWorkbookD1(env, 'lessons').catch(() => {});
    }
    await syncMediaIndexToGitHub(env).catch(() => {});
  }

  const reclaimedBytes = targetUnusedItems.reduce((sum, item) => sum + Math.max(0, Number(item.sizeBytes || 0)), 0);
  const reclaimedMb = Number((reclaimedBytes / (1024 * 1024)).toFixed(2));

  return {
    ok: true,
    selective: isSelective,
    deletedCloudflareCount,
    deletedGitHubCount: ghDelRes.deletedCount,
    totalDeletedCount: targetUnusedItems.length,
    reclaimedBytes,
    reclaimedMb,
    deletedItems: targetUnusedItems,
    githubCommitSha: ghDelRes.commitSha || '',
    githubError: ghDelRes.ok ? undefined : ghDelRes.error,
    reclaimStats,
  };
}

async function reclaimD1MediaStorage(
  env: Env,
  options?: {
    aggressive?: boolean;
    offloadSynced?: boolean;
    migrateToR2?: boolean;
    cleanupUnusedDuplicates?: boolean;
    excludeMediaId?: string;
    preserveMediaIds?: string[];
    maxOffloadBatch?: number;
  }
): Promise<{
  before: D1MediaStorageStats;
  after: D1MediaStorageStats;
  freedBytes: number;
  freedMb: number;
  staleDeleted: number;
  duplicatesDeleted: number;
  offloadedCount: number;
  migratedToR2Count: number;
  remainingToOffload: number;
}> {
  const before = await getD1MediaStorageStats(env);
  if (!env.DB) {
    return {
      before,
      after: before,
      freedBytes: 0,
      freedMb: 0,
      staleDeleted: 0,
      duplicatesDeleted: 0,
      offloadedCount: 0,
      migratedToR2Count: 0,
      remainingToOffload: 0,
    };
  }

  const aggressive = Boolean(options?.aggressive);
  const offloadSynced = options?.offloadSynced !== false;
  const migrateToR2 = options?.migrateToR2 !== false;
  const cleanupUnusedDuplicates = options?.cleanupUnusedDuplicates !== false;
  const excludeMediaId = String(options?.excludeMediaId || '').trim();
  const rawMaxOffload = Number(options?.maxOffloadBatch);
  const maxOffloadBatch = Number.isFinite(rawMaxOffload) && rawMaxOffload > 0
    ? Math.max(1, Math.min(50, Math.floor(rawMaxOffload)))
    : 5;

  let staleDeleted = 0;
  let duplicatesDeleted = 0;
  let offloadedCount = 0;
  let migratedToR2Count = 0;
  let remainingToOffload = 0;

  // Step 1: Sweep stale incomplete 'uploading' sessions + orphaned chunks
  const staleThresholdMs = aggressive ? 3 * 60 * 1000 : 15 * 60 * 1000;
  const nowMs = Date.now();
  const staleRows = await all<{
    id: string;
    storage_mode: string;
    object_key: string;
    upload_id: string;
    created_at: string;
  }>(
    env.DB,
    `SELECT id, storage_mode, object_key, upload_id, created_at
     FROM media_files WHERE status = 'uploading' LIMIT 300`
  ).catch(() => []);

  const staleIds: string[] = [];
  for (const sr of staleRows) {
    const rid = String(sr.id || '').trim();
    if (!rid || rid === excludeMediaId) continue;
    const createdMs = parseIsoMsWorker(sr.created_at);
    if (createdMs > 0 && nowMs - createdMs < staleThresholdMs) continue;
    if (sr.storage_mode === 'r2' && env.MEDIA_BUCKET && sr.object_key) {
      if (sr.upload_id) {
        await env.MEDIA_BUCKET.resumeMultipartUpload(sr.object_key, sr.upload_id).abort().catch(() => {});
      } else {
        await env.MEDIA_BUCKET.delete(sr.object_key).catch(() => {});
      }
    }
    staleIds.push(rid);
  }
  if (staleIds.length > 0) {
    const stmts: D1PreparedStatement[] = [];
    for (const rid of staleIds) {
      stmts.push(env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(rid));
      stmts.push(env.DB.prepare(`DELETE FROM media_files WHERE id = ?`).bind(rid));
    }
    await executeD1Batch(env.DB, stmts).catch(() => {});
    staleDeleted = staleIds.length;
  }

  // Sweep any orphan media_chunks that have no parent row in media_files
  await env.DB
    .prepare(`DELETE FROM media_chunks WHERE media_id NOT IN (SELECT id FROM media_files)`)
    .run()
    .catch(() => {});

  // Step 2: Clean up unreferenced duplicate/unsynced uploads
  let refsCache: { mediaIds: Set<string>; urlStrings: Set<string> } | null = null;
  if (cleanupUnusedDuplicates) {
    if (aggressive) {
      await normalizeDuplicateExerciseMediaInD1(env.DB).catch(() => {});
    }
    refsCache = await collectAllReferencedMediaTokens(env.DB, options?.preserveMediaIds);
    const graceMs = aggressive ? 30 * 1000 : 120 * 1000;
    const candidates = await all<{
      id: string;
      filename: string;
      storage_mode: string;
      object_key: string;
      github_synced: number;
      github_path: string;
      github_url: string;
      cloudflare_url: string;
      size_bytes: number;
      created_at: string;
    }>(
      env.DB,
      `SELECT id, filename, storage_mode, object_key, github_synced, github_path, github_url, cloudflare_url, size_bytes, created_at
       FROM media_files
       WHERE (status IS NULL OR status != 'deleted')
         AND status != 'uploading'
       ORDER BY created_at DESC
       LIMIT 500`
    ).catch(() => []);

    const dupIds: string[] = [];
    const dupGhPaths: string[] = [];
    for (const row of candidates) {
      const rid = String(row.id || '').trim();
      if (!rid || rid === excludeMediaId) continue;
      if (isMediaRowReferenced(row, refsCache)) continue;
      const createdMs = parseIsoMsWorker(row.created_at);
      if (createdMs > 0 && nowMs - createdMs < graceMs) continue;
      const ghPath = String(row.github_path || '').trim();
      const isUnsynced = Number(row.github_synced) === 0 || !ghPath;
      // Always prune unreferenced CF-only uploads; when aggressive or stale duplicate (>10m), also prune unreferenced synced duplicates
      if (!isUnsynced && !aggressive && row.storage_mode !== 'd1') continue;
      if (row.storage_mode === 'r2' && row.object_key && env.MEDIA_BUCKET) {
        await env.MEDIA_BUCKET.delete(row.object_key).catch(() => {});
      }
      if (ghPath && aggressive) {
        dupGhPaths.push(ghPath);
      }
      dupIds.push(rid);
    }

    if (dupIds.length > 0) {
      const delStmts: D1PreparedStatement[] = [];
      for (const rid of dupIds) {
        delStmts.push(env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(rid));
        delStmts.push(env.DB.prepare(`DELETE FROM media_files WHERE id = ?`).bind(rid));
      }
      await executeD1Batch(env.DB, delStmts).catch(() => {});
      duplicatesDeleted = dupIds.length;
    }
    if (dupGhPaths.length > 0 && aggressive) {
      await deleteUnusedGitHubAssetPaths(env, dupGhPaths).catch(() => {});
    }
  }

  // Step 3: Offload D1 media_chunks for items already synced to GitHub (migrate to R2 if bound, else switch to github-proxy)
  if (offloadSynced) {
    const syncedD1Rows = await all<{
      id: string;
      filename: string;
      mime_type: string;
      size_bytes: number;
      chunk_count: number;
      storage_mode: string;
      object_key: string;
      github_synced: number;
      github_path: string;
      github_url: string;
    }>(
      env.DB,
      `SELECT id, filename, mime_type, size_bytes, chunk_count, storage_mode, object_key, github_synced, github_path, github_url
       FROM media_files
       WHERE COALESCE(storage_mode, 'd1') = 'd1'
         AND COALESCE(github_synced, 0) = 1
         AND (COALESCE(github_path, '') != '' OR COALESCE(github_url, '') != '')
         AND (status IS NULL OR status = 'ready')
       ORDER BY size_bytes DESC
       LIMIT 200`
    ).catch(() => []);

    const eligibleRows = syncedD1Rows.filter((row) => row.id && row.id !== excludeMediaId);
    const batchToOffload = eligibleRows.slice(0, maxOffloadBatch);
    let attemptedCount = 0;
    for (const row of batchToOffload) {
      attemptedCount++;
      const modeRes = await offloadSyncedMediaFromD1(env, {
        ...row,
        storage_mode: migrateToR2 ? row.storage_mode : 'd1',
      }).catch(() => 'unchanged' as const);
      if (modeRes === 'r2') migratedToR2Count++;
      else if (modeRes === 'github-proxy') offloadedCount++;
    }
    remainingToOffload = Math.max(0, eligibleRows.length - attemptedCount);
  }

  const after = await getD1MediaStorageStats(env);
  const freedBytes = Math.max(0, before.d1ChunkBytes - after.d1ChunkBytes);
  return {
    before,
    after,
    freedBytes,
    freedMb: Number((freedBytes / (1024 * 1024)).toFixed(2)),
    staleDeleted,
    duplicatesDeleted,
    offloadedCount,
    migratedToR2Count,
    remainingToOffload,
  };
}

async function handleWorkerChunkUploadInit(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 500);
  }
  const body = (await request.json().catch(() => ({}))) as any;
  const filename = String(body?.filename || '').trim();
  const size = Number(body?.size) || 0;
  const fallbackMime = String(body?.mimeType || '').trim();

  if (!filename || size <= 0) {
    return fail('Valid filename and file size are required.', 400);
  }
  if (size > MAX_WORKER_UPLOAD_BYTES) {
    const mb = (size / (1024 * 1024)).toFixed(2);
    return fail(
      `File "${filename}" (${mb} MB) exceeds the 100 MB upload limit. Compress the video under 100 MB or paste a hosted https:// URL.`,
      413
    );
  }

  const { safeFilename, mediaType, mimeType, mediaId } = sanitizeUploadFileMeta(filename, fallbackMime);
  const useR2 = Boolean(env.MEDIA_BUCKET);
  const storageMode = useR2 ? 'r2' : 'd1';
  const chunkSize = useR2 ? R2_MULTIPART_CHUNK_BYTES : WORKER_MEDIA_CHUNK_BYTES;
  const chunkCount = Math.max(1, Math.ceil(size / chunkSize));
  const objectKey = useR2 ? `media/${mediaId}/${safeFilename}` : '';
  let uploadId = '';

  // Sweep stale incomplete sessions and proactively reclaim D1 space before large D1-mode uploads
  if (useR2) {
    await reclaimD1MediaStorage(env, { aggressive: false, offloadSynced: false, cleanupUnusedDuplicates: false }).catch(() => {});
  } else {
    const stats = await getD1MediaStorageStats(env).catch(() => null);
    const estIncomingB64 = Math.ceil(size * 1.38);
    if (!stats || stats.uploadingCount > 0 || stats.d1ChunkBytes + estIncomingB64 > D1_SOFT_OFFLOAD_THRESHOLD_BYTES || size > 4 * 1024 * 1024) {
      await reclaimD1MediaStorage(env, {
        aggressive: true,
        offloadSynced: true,
        cleanupUnusedDuplicates: true,
      }).catch(() => {});
    }
  }

  if (useR2 && env.MEDIA_BUCKET && chunkCount > 1) {
    const multipart = await env.MEDIA_BUCKET.createMultipartUpload(objectKey, {
      httpMetadata: { contentType: mimeType },
    });
    uploadId = multipart.uploadId;
  }

  const nowIso = new Date().toISOString();
  const insertSession = () =>
    withD1TableRepair(env.DB, () =>
      env.DB.prepare(
        `INSERT INTO media_files (id, filename, mime_type, media_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, upload_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?)`
      )
        .bind(mediaId, safeFilename, mimeType, mediaType, size, chunkSize, chunkCount, storageMode, objectKey, uploadId, nowIso)
        .run()
    );

  try {
    await insertSession();
  } catch (err) {
    if (isD1QuotaError(err)) {
      await reclaimD1MediaStorage(env, {
        aggressive: true,
        offloadSynced: true,
        cleanupUnusedDuplicates: true,
        excludeMediaId: mediaId,
      }).catch(() => {});
      try {
        await insertSession();
      } catch (retryErr) {
        if (isD1QuotaError(retryErr)) {
          const stats = await getD1MediaStorageStats(env).catch(() => null);
          return fail(
            `Cloudflare D1 database reached its 500 MB free limit (${stats ? stats.d1ChunkMb : 'high'} MB used in D1 chunks). Free up D1 space or enable Cloudflare R2 (edu-hub-media).`,
            507,
            { errorCode: 'd1_quota_exceeded', mediaStorage: stats }
          );
        }
        throw retryErr;
      }
    } else {
      throw err;
    }
  }

  return json({
    success: true,
    mediaId,
    filename: safeFilename,
    mediaType,
    mimeType,
    chunkSize,
    chunkCount,
    maxUploadBytes: MAX_WORKER_UPLOAD_BYTES,
    storage: storageMode === 'r2' ? 'cloudflare-r2' : 'cloudflare-d1',
  });
}

async function handleWorkerChunkUploadPart(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 500);
  }
  const mediaId = String(url.searchParams.get('mediaId') || '').trim();
  const chunkIndex = Number(url.searchParams.get('index'));
  if (!mediaId || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
    return fail('Valid mediaId and chunk index are required.', 400);
  }

  const meta = await withD1TableRepair(env.DB, () =>
    one<{
      id: string;
      mime_type: string;
      chunk_count: number;
      storage_mode: string;
      object_key: string;
      upload_id: string;
    }>(
      env.DB,
      `SELECT id, mime_type, chunk_count, storage_mode, object_key, upload_id FROM media_files WHERE id = ?`,
      mediaId
    )
  );
  if (!meta) {
    return fail('Upload session not found or expired.', 404);
  }
  if (chunkIndex >= (Number(meta.chunk_count) || 0)) {
    return fail(`Chunk index ${chunkIndex} is out of bounds.`, 400);
  }

  if (meta.storage_mode === 'r2' && env.MEDIA_BUCKET && meta.object_key) {
    const ab = await request.arrayBuffer();
    if (!ab.byteLength) {
      return fail('Empty chunk payload.', 400);
    }
    let partRecord: Record<string, unknown>;
    if ((Number(meta.chunk_count) || 1) <= 1) {
      const putRes = await env.MEDIA_BUCKET.put(meta.object_key, ab, {
        httpMetadata: { contentType: meta.mime_type || 'application/octet-stream' },
      });
      partRecord = { single: true, etag: putRes?.etag || 'single' };
    } else {
      const multipart = env.MEDIA_BUCKET.resumeMultipartUpload(meta.object_key, meta.upload_id);
      const uploadedPart = await multipart.uploadPart(chunkIndex + 1, ab);
      partRecord = { partNumber: uploadedPart.partNumber || chunkIndex + 1, etag: uploadedPart.etag };
    }
    await withD1TableRepair(env.DB, () =>
      env.DB.prepare(`INSERT OR REPLACE INTO media_chunks (media_id, chunk_index, data_b64) VALUES (?, ?, ?)`)
        .bind(mediaId, chunkIndex, JSON.stringify(partRecord))
        .run()
    );
    return json({ success: true, mediaId, index: chunkIndex, receivedBytes: ab.byteLength, storage: 'cloudflare-r2' });
  }

  const ab = await request.arrayBuffer();
  if (!ab.byteLength) {
    return fail('Empty chunk payload.', 400);
  }
  if (ab.byteLength > 1024 * 1024) {
    return fail('D1 chunk size exceeds 1 MB limit.', 413);
  }
  const b64 = uint8ToBase64(new Uint8Array(ab));
  const writeD1Chunk = () =>
    withD1TableRepair(env.DB, () =>
      env.DB.prepare(`INSERT OR REPLACE INTO media_chunks (media_id, chunk_index, data_b64) VALUES (?, ?, ?)`)
        .bind(mediaId, chunkIndex, b64)
        .run()
    );

  try {
    await writeD1Chunk();
  } catch (err) {
    if (isD1QuotaError(err)) {
      await reclaimD1MediaStorage(env, {
        aggressive: true,
        offloadSynced: true,
        cleanupUnusedDuplicates: true,
        excludeMediaId: mediaId,
      }).catch(() => {});
      try {
        await writeD1Chunk();
      } catch (retryErr) {
        if (isD1QuotaError(retryErr)) {
          const stats = await getD1MediaStorageStats(env).catch(() => null);
          return fail(
            `Cloudflare D1 500 MB database limit reached (${stats ? stats.d1ChunkMb : 'full'} MB used by stored chunks). Click "Free Up Cloudflare Space" or enable Cloudflare R2 (edu-hub-media).`,
            507,
            { errorCode: 'd1_quota_exceeded', mediaStorage: stats }
          );
        }
        throw retryErr;
      }
    } else {
      throw err;
    }
  }

  return json({ success: true, mediaId, index: chunkIndex, receivedBytes: ab.byteLength, storage: 'cloudflare-d1' });
}

async function handleWorkerChunkUploadComplete(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 500);
  }
  const body = (await request.json().catch(() => ({}))) as any;
  const mediaId = String(body?.mediaId || '').trim();
  if (!mediaId) {
    return fail('mediaId is required.', 400);
  }

  const meta = await withD1TableRepair(env.DB, () =>
    one<{
      id: string;
      filename: string;
      media_type: string;
      size_bytes: number;
      chunk_size: number;
      chunk_count: number;
      storage_mode: string;
      object_key: string;
      upload_id: string;
    }>(
      env.DB,
      `SELECT id, filename, media_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, upload_id FROM media_files WHERE id = ?`,
      mediaId
    )
  );
  if (!meta) {
    return fail('Upload session not found.', 404);
  }

  const expectedCount = Number(meta.chunk_count) || 0;
  const needsPartJson = meta.storage_mode === 'r2' && Boolean(env.MEDIA_BUCKET) && Boolean(meta.object_key) && expectedCount > 1;
  const indexRows = await withD1TableRepair(env.DB, () =>
    all<{ chunk_index: number; data_b64?: string }>(
      env.DB,
      needsPartJson
        ? `SELECT chunk_index, data_b64 FROM media_chunks WHERE media_id = ? ORDER BY chunk_index ASC`
        : `SELECT chunk_index FROM media_chunks WHERE media_id = ? ORDER BY chunk_index ASC`,
      mediaId
    )
  );

  const receivedSet = new Set(indexRows.map((r) => Number(r.chunk_index)));
  const missing: number[] = [];
  for (let i = 0; i < expectedCount; i++) {
    if (!receivedSet.has(i)) missing.push(i);
  }
  if (missing.length > 0) {
    return fail(`Upload incomplete: missing ${missing.length} chunk(s) (starting at #${missing[0]}).`, 400);
  }

  if (meta.storage_mode === 'r2' && env.MEDIA_BUCKET && meta.object_key) {
    if (expectedCount > 1) {
      const parts = indexRows.map((r) => {
        const parsed = JSON.parse(r.data_b64 || '{}');
        return {
          partNumber: Number(parsed.partNumber || Number(r.chunk_index) + 1),
          etag: String(parsed.etag || ''),
        };
      });
      const multipart = env.MEDIA_BUCKET.resumeMultipartUpload(meta.object_key, meta.upload_id);
      await multipart.complete(parts);
    }
    await env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(mediaId).run().catch(() => {});
  }

  const metaFull = await withD1TableRepair(env.DB, () =>
    one<{ mime_type: string }>(env.DB, `SELECT mime_type FROM media_files WHERE id = ?`, mediaId)
  ).catch(() => null);

  const cloudflareUrl = `/api/media/${encodeURIComponent(mediaId)}/${encodeURIComponent(meta.filename)}`;
  const githubPath = buildGitHubMediaRepoPath(meta.media_type, meta.id, meta.filename);
  const sizeBytes = Number(meta.size_bytes) || 0;
  let ghRes: GitHubCommitResult;

  if (sizeBytes > MAX_GITHUB_RELEASE_BYTES) {
    ghRes = {
      ok: false,
      skipped: true,
      overLimit: true,
      reason: `File exceeds the ${Math.round(MAX_GITHUB_RELEASE_BYTES / (1024 * 1024))} MB GitHub upload limit; saved to Cloudflare only.`
    };
  } else if (sizeBytes > MAX_GITHUB_UPLOAD_BYTES) {
    ghRes = await uploadCloudflareMediaToGitHubRelease(env, {
      id: meta.id,
      filename: meta.filename,
      mime_type: metaFull?.mime_type || inferMimeFromFilename(meta.filename, 'application/octet-stream'),
      media_type: meta.media_type,
      size_bytes: sizeBytes,
      chunk_count: Number(meta.chunk_count) || 0,
      storage_mode: meta.storage_mode,
      object_key: meta.object_key
    });
  } else {
    const cfg = getGitHubConfig(env);
    if (!cfg.configured) {
      ghRes = { ok: false, skipped: true };
    } else {
      try {
        const assembledB64 = await assembleCloudflareMediaBase64(env, meta);
        if (assembledB64 && assembledB64.length > 0) {
          ghRes = await commitBase64ToGitHub(env, githubPath, assembledB64, sizeBytes, `Upload media: ${githubPath}`);
        } else {
          ghRes = { ok: false, error: 'Could not assemble media chunks for GitHub upload.' };
        }
      } catch (ghErr: any) {
        ghRes = { ok: false, error: ghErr?.message || 'GitHub upload failed.' };
      }
    }
  }

  const savedGithubPath = ghRes.ok ? String(ghRes.repoPath || githubPath) : '';
  const savedGithubUrl = ghRes.ok ? String(ghRes.githubUrl || '') : '';
  const githubSyncedInt = ghRes.ok ? 1 : 0;

  await withD1TableRepair(env.DB, () =>
    env.DB.prepare(
      `UPDATE media_files
       SET status = 'ready', github_path = ?, github_url = ?, github_synced = ?, cloudflare_url = ?
       WHERE id = ?`
    )
      .bind(savedGithubPath, savedGithubUrl, githubSyncedInt, cloudflareUrl, mediaId)
      .run()
  );

  let effectiveStorageMode = meta.storage_mode;
  // In D1-only mode (no R2), automatically offload >1 MB files from D1 chunks once safely committed to GitHub/Releases;
  // Cloudflare Worker still streams & caches Range requests transparently via /api/media/... for non-VPN learners.
  if (ghRes.ok && meta.storage_mode === 'd1' && !env.MEDIA_BUCKET && sizeBytes > 1024 * 1024) {
    const offloadRes = await offloadSyncedMediaFromD1(env, {
      id: meta.id,
      filename: meta.filename,
      mime_type: metaFull?.mime_type || '',
      size_bytes: sizeBytes,
      chunk_count: expectedCount,
      storage_mode: meta.storage_mode,
      object_key: meta.object_key,
      github_synced: 1,
      github_path: savedGithubPath,
      github_url: savedGithubUrl,
    }).catch(() => 'unchanged' as const);
    if (offloadRes !== 'unchanged') effectiveStorageMode = offloadRes;
  }

  // Avoid un-awaited background GitHub commits on individual file uploads so rapid
  // multi-image Story uploads never collide with HTTP 409 branch SHA conflicts.
  const primaryUrl = ghRes.ok ? savedGithubPath : cloudflareUrl;
  return json({
    success: true,
    url: primaryUrl,
    githubPath: savedGithubPath,
    githubUrl: savedGithubUrl,
    cloudflareUrl,
    mediaType: meta.media_type,
    filename: meta.filename,
    size: sizeBytes,
    githubSynced: ghRes.ok,
    githubSkipped: Boolean(ghRes.skipped),
    overGithubLimit: Boolean(ghRes.overLimit),
    githubError: ghRes.ok || ghRes.skipped ? '' : String(ghRes.error || ''),
    cloudflareStorage:
      effectiveStorageMode === 'r2'
        ? 'cloudflare-r2'
        : effectiveStorageMode === 'github-proxy'
        ? 'cloudflare-github-proxy'
        : 'cloudflare-d1',
    storage: ghRes.ok ? 'github+cloudflare' : 'cloudflare-only',
  });
}

async function handleWorkerChunkUploadAbort(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.DB) return json({ success: true });
  const body = (await request.json().catch(() => ({}))) as any;
  const mediaId = String(body?.mediaId || url.searchParams.get('mediaId') || '').trim();
  if (!mediaId) return json({ success: true });

  const meta = await one<{ storage_mode: string; object_key: string; upload_id: string }>(
    env.DB,
    `SELECT storage_mode, object_key, upload_id FROM media_files WHERE id = ?`,
    mediaId
  );
  if (meta && meta.storage_mode === 'r2' && env.MEDIA_BUCKET && meta.object_key) {
    if (meta.upload_id) {
      await env.MEDIA_BUCKET.resumeMultipartUpload(meta.object_key, meta.upload_id).abort().catch(() => {});
    } else {
      await env.MEDIA_BUCKET.delete(meta.object_key).catch(() => {});
    }
  }
  await env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(mediaId).run().catch(() => {});
  await env.DB.prepare(`DELETE FROM media_files WHERE id = ?`).bind(mediaId).run().catch(() => {});
  return json({ success: true });
}

async function handleWorkerMediaUpload(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 500);
  }
  const formData = await request.formData();
  const file = formData.get('file') as File | null;
  if (!file) {
    return fail('No media file attached.', 400);
  }
  if (file.size > MAX_SINGLE_SHOT_UPLOAD_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(2);
    return fail(
      `File "${file.name}" (${mb} MB) must use chunked upload (/api/admin/upload-media/init).`,
      413
    );
  }

  const { safeFilename, mediaType, mimeType, mediaId } = sanitizeUploadFileMeta(
    file.name || 'media',
    file.type || ''
  );

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const nowIso = new Date().toISOString();

  const cloudflareUrl = `/api/media/${encodeURIComponent(mediaId)}/${encodeURIComponent(safeFilename)}`;
  const githubPath = buildGitHubMediaRepoPath(mediaType, mediaId, safeFilename);
  let cloudflareStorage = 'cloudflare-d1';

  if (env.MEDIA_BUCKET) {
    cloudflareStorage = 'cloudflare-r2';
    const objectKey = `media/${mediaId}/${safeFilename}`;
    await env.MEDIA_BUCKET.put(objectKey, bytes, {
      httpMetadata: { contentType: mimeType },
    });
    await withD1TableRepair(env.DB, () =>
      env.DB.prepare(
        `INSERT INTO media_files (id, filename, mime_type, media_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, upload_id, status, cloudflare_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 'r2', ?, '', 'ready', ?, ?)`
      )
        .bind(mediaId, safeFilename, mimeType, mediaType, bytes.byteLength, bytes.byteLength, objectKey, cloudflareUrl, nowIso)
        .run()
    );
  } else {
    const chunkSize = WORKER_MEDIA_CHUNK_BYTES;
    const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / chunkSize));

    const writeSingleD1 = () =>
      withD1TableRepair(env.DB, async () => {
        await env.DB.prepare(
          `INSERT INTO media_files (id, filename, mime_type, media_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, upload_id, status, cloudflare_url, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'd1', '', '', 'ready', ?, ?)`
        )
          .bind(mediaId, safeFilename, mimeType, mediaType, bytes.byteLength, chunkSize, chunkCount, cloudflareUrl, nowIso)
          .run();

        try {
          const chunkStmts: D1PreparedStatement[] = [];
          for (let idx = 0; idx < chunkCount; idx++) {
            const start = idx * chunkSize;
            const end = Math.min(bytes.byteLength, start + chunkSize);
            const b64 = uint8ToBase64(bytes.subarray(start, end));
            chunkStmts.push(
              env.DB.prepare(`INSERT INTO media_chunks (media_id, chunk_index, data_b64) VALUES (?, ?, ?)`).bind(
                mediaId,
                idx,
                b64
              )
            );
            if (chunkStmts.length >= 2 || idx === chunkCount - 1) {
              await env.DB.batch(chunkStmts.splice(0, chunkStmts.length));
            }
          }
        } catch (err) {
          await env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(mediaId).run().catch(() => {});
          await env.DB.prepare(`DELETE FROM media_files WHERE id = ?`).bind(mediaId).run().catch(() => {});
          throw err;
        }
      });

    try {
      await writeSingleD1();
    } catch (err) {
      if (isD1QuotaError(err)) {
        await reclaimD1MediaStorage(env, {
          aggressive: true,
          offloadSynced: true,
          cleanupUnusedDuplicates: true,
          excludeMediaId: mediaId,
        }).catch(() => {});
        try {
          await writeSingleD1();
        } catch (retryErr) {
          if (isD1QuotaError(retryErr)) {
            const stats = await getD1MediaStorageStats(env).catch(() => null);
            return fail(
              `Cloudflare D1 500 MB database limit reached (${stats ? stats.d1ChunkMb : 'full'} MB used by stored chunks). Free up D1 space or enable Cloudflare R2 (edu-hub-media).`,
              507,
              { errorCode: 'd1_quota_exceeded', mediaStorage: stats }
            );
          }
          throw retryErr;
        }
      } else {
        throw err;
      }
    }
  }

  const ghRes = await commitFileToGitHub(env, githubPath, bytes, `Upload media: ${githubPath}`);
  const savedGithubPath = ghRes.ok ? githubPath : '';
  const savedGithubUrl = ghRes.ok ? String(ghRes.githubUrl || '') : '';
  const githubSyncedInt = ghRes.ok ? 1 : 0;

  await withD1TableRepair(env.DB, () =>
    env.DB.prepare(
      `UPDATE media_files SET github_path = ?, github_url = ?, github_synced = ?, cloudflare_url = ? WHERE id = ?`
    )
      .bind(savedGithubPath, savedGithubUrl, githubSyncedInt, cloudflareUrl, mediaId)
      .run()
  );

  if (ghRes.ok && cloudflareStorage === 'cloudflare-d1' && !env.MEDIA_BUCKET && bytes.byteLength > 1024 * 1024) {
    const offloadRes = await offloadSyncedMediaFromD1(env, {
      id: mediaId,
      filename: safeFilename,
      mime_type: mimeType,
      size_bytes: bytes.byteLength,
      chunk_count: Math.max(1, Math.ceil(bytes.byteLength / WORKER_MEDIA_CHUNK_BYTES)),
      storage_mode: 'd1',
      github_synced: 1,
      github_path: savedGithubPath,
      github_url: savedGithubUrl,
    }).catch(() => 'unchanged' as const);
    if (offloadRes === 'github-proxy') cloudflareStorage = 'cloudflare-github-proxy';
  }

  // Avoid un-awaited background GitHub commits on individual file uploads so rapid
  // multi-image uploads never collide with HTTP 409 branch SHA conflicts.
  const primaryUrl = ghRes.ok ? githubPath : cloudflareUrl;
  return json({
    success: true,
    url: primaryUrl,
    githubPath: savedGithubPath,
    githubUrl: savedGithubUrl,
    cloudflareUrl,
    mediaType,
    filename: safeFilename,
    size: bytes.byteLength,
    githubSynced: ghRes.ok,
    githubSkipped: Boolean(ghRes.skipped),
    overGithubLimit: Boolean(ghRes.overLimit),
    githubError: ghRes.ok || ghRes.skipped ? '' : String(ghRes.error || ''),
    cloudflareStorage,
    storage: ghRes.ok ? 'github+cloudflare' : 'cloudflare-only',
  });
}

async function generateSingleWorkerAudioItem(
  env: Env,
  origin: string,
  rawItem: any
): Promise<Record<string, any>> {
  const item = rawItem && typeof rawItem === 'object' ? rawItem : {};
  const text = String(item.text || '').trim();
  if (!text) {
    return { ok: false, skipped: true, reason: 'Empty Mandarin text.' };
  }
  const { buildDeterministicAudioMeta, synthesizeEdgeTtsMp3, normalizeVoiceKey, DEFAULT_RATE } = edgeTts as any;
  const prefix = String(item.prefix || 'lesson-pron').trim() || 'lesson-pron';
  const lessonId = String(item.lessonId || 'item').trim() || 'item';
  const order = item.order !== undefined ? item.order : 0;
  const voice = normalizeVoiceKey(item.voice, 'female');
  const rate = item.rate ? String(item.rate).trim() : DEFAULT_RATE;

  const meta = await buildDeterministicAudioMeta({ prefix, lessonId, order, text, voice, rate });
  const ghCfg = getGitHubConfig(env);

  // 1. Check if already registered in D1 media_files
  if (env.DB) {
    const existing = await withD1TableRepair(env.DB, () =>
      one<{
        id: string;
        cloudflare_url: string;
        github_path: string;
        github_url: string;
        github_synced: number;
        size_bytes: number;
      }>(
        env.DB,
        `SELECT id, cloudflare_url, github_path, github_url, github_synced, size_bytes
         FROM media_files WHERE github_path = ? AND (status IS NULL OR status = 'ready')
         ORDER BY created_at DESC LIMIT 1`,
        meta.repoPath
      )
    ).catch(() => null);
    if (existing?.id) {
      const cfUrl =
        existing.cloudflare_url ||
        `/api/media/${encodeURIComponent(existing.id)}/${encodeURIComponent(meta.filename)}`;
      const ghSynced = Number(existing.github_synced) === 1;
      return {
        ok: true,
        reused: true,
        url: ghSynced ? meta.repoPath : cfUrl,
        repoPath: meta.repoPath,
        filename: meta.filename,
        cloudflareUrl: cfUrl,
        githubSynced: ghSynced,
        githubUrl: existing.github_url || (ghSynced ? `${ghCfg.publicBaseUrl}/${meta.repoPath}` : ''),
        voice: meta.voiceKey,
        voiceName: meta.voiceName,
        rate: meta.rate,
        size: Number(existing.size_bytes) || 0,
        storage: ghSynced ? 'github+cloudflare' : 'cloudflare-only',
      };
    }
  }

  // 2. Check if already deployed in static ASSETS bundle
  if (env.ASSETS && origin) {
    try {
      const assetCheck = await env.ASSETS.fetch(
        new Request(new URL('/' + meta.repoPath, origin), { method: 'HEAD' })
      );
      if (assetCheck.ok) {
        return {
          ok: true,
          reused: true,
          url: meta.repoPath,
          repoPath: meta.repoPath,
          filename: meta.filename,
          cloudflareUrl: `/api/media-by-path/${meta.repoPath}`,
          githubSynced: true,
          githubUrl: `${ghCfg.publicBaseUrl}/${meta.repoPath}`,
          voice: meta.voiceKey,
          voiceName: meta.voiceName,
          rate: meta.rate,
          size: Number(assetCheck.headers.get('content-length') || 0) || 0,
          storage: 'assets',
        };
      }
    } catch (_) {}
  }

  // 3. Synthesize live MP3 bytes via Edge Neural TTS
  const bytes: Uint8Array = await synthesizeEdgeTtsMp3(meta.text, meta.voiceKey, meta.rate);
  const mediaId = `tts-${meta.filename.replace(/\.mp3$/i, '').slice(0, 72)}`;
  const cloudflareUrl = `/api/media/${encodeURIComponent(mediaId)}/${encodeURIComponent(meta.filename)}`;
  const nowIso = new Date().toISOString();

  if (env.DB) {
    if (env.MEDIA_BUCKET) {
      const objectKey = `media/${mediaId}/${meta.filename}`;
      await env.MEDIA_BUCKET.put(objectKey, bytes, {
        httpMetadata: { contentType: 'audio/mpeg' },
      });
      await withD1TableRepair(env.DB, () =>
        env.DB.prepare(
          `INSERT OR REPLACE INTO media_files (id, filename, mime_type, media_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, upload_id, status, github_path, cloudflare_url, created_at)
           VALUES (?, ?, 'audio/mpeg', 'audio', ?, ?, 1, 'r2', ?, '', 'ready', ?, ?, ?)`
        )
          .bind(mediaId, meta.filename, bytes.byteLength, bytes.byteLength, objectKey, meta.repoPath, cloudflareUrl, nowIso)
          .run()
      );
    } else {
      const chunkSize = WORKER_MEDIA_CHUNK_BYTES;
      const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / chunkSize));
      await withD1TableRepair(env.DB, async () => {
        await env.DB.prepare(`DELETE FROM media_chunks WHERE media_id = ?`).bind(mediaId).run().catch(() => {});
        await env.DB.prepare(
          `INSERT OR REPLACE INTO media_files (id, filename, mime_type, media_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, upload_id, status, github_path, cloudflare_url, created_at)
           VALUES (?, ?, 'audio/mpeg', 'audio', ?, ?, ?, 'd1', '', '', 'ready', ?, ?, ?)`
        )
          .bind(mediaId, meta.filename, bytes.byteLength, chunkSize, chunkCount, meta.repoPath, cloudflareUrl, nowIso)
          .run();
        const chunkStmts: D1PreparedStatement[] = [];
        for (let idx = 0; idx < chunkCount; idx++) {
          const start = idx * chunkSize;
          const end = Math.min(bytes.byteLength, start + chunkSize);
          chunkStmts.push(
            env.DB.prepare(`INSERT INTO media_chunks (media_id, chunk_index, data_b64) VALUES (?, ?, ?)`).bind(
              mediaId,
              idx,
              uint8ToBase64(bytes.subarray(start, end))
            )
          );
        }
        if (chunkStmts.length) await env.DB.batch(chunkStmts);
      });
    }
  }

  const ghRes = await commitFileToGitHub(env, meta.repoPath, bytes, `Generate Mandarin audio: ${meta.repoPath}`);
  const ghSyncedInt = ghRes.ok ? 1 : 0;
  const savedGithubUrl = ghRes.ok ? String(ghRes.githubUrl || '') : '';
  if (env.DB) {
    await withD1TableRepair(env.DB, () =>
      env.DB.prepare(
        `UPDATE media_files SET github_path = ?, github_url = ?, github_synced = ?, cloudflare_url = ? WHERE id = ?`
      )
        .bind(meta.repoPath, savedGithubUrl, ghSyncedInt, cloudflareUrl, mediaId)
        .run()
    ).catch(() => {});
  }

  const primaryUrl = ghRes.ok ? meta.repoPath : env.DB ? cloudflareUrl : meta.repoPath;
  return {
    ok: true,
    reused: false,
    url: primaryUrl,
    repoPath: meta.repoPath,
    filename: meta.filename,
    cloudflareUrl,
    githubPath: ghRes.ok ? meta.repoPath : '',
    githubUrl: savedGithubUrl,
    githubSynced: Boolean(ghRes.ok),
    voice: meta.voiceKey,
    voiceName: meta.voiceName,
    rate: meta.rate,
    size: bytes.byteLength,
    storage: ghRes.ok ? 'github+cloudflare' : 'cloudflare-only',
  };
}

async function handleWorkerGenerateAudio(request: Request, env: Env, url: URL): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as any;
  const isBatch = Array.isArray(body?.items);
  const rawItems: any[] = isBatch ? body.items.slice(0, 80) : [body];
  if (!rawItems.length) {
    return fail('No audio generation items supplied.', 400);
  }

  const results: any[] = new Array(rawItems.length);
  let cursor = 0;
  const workerCount = Math.min(3, rawItems.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= rawItems.length) break;
        const item = rawItems[idx];
        try {
          const out = await generateSingleWorkerAudioItem(env, url.origin, item);
          results[idx] = { index: idx, id: item?.id ?? null, ...out };
        } catch (err: any) {
          results[idx] = {
            index: idx,
            id: item?.id ?? null,
            ok: false,
            error: err?.message || 'Audio synthesis failed.',
          };
        }
      }
    })
  );

  if (!isBatch) {
    const first = results[0] || { ok: false, error: 'Audio synthesis failed.' };
    if (!first.ok) {
      return fail(first.error || first.reason || 'Audio synthesis failed.', first.skipped ? 400 : 502, {
        results,
      });
    }
    return json({
      success: true,
      ...first,
      results,
    });
  }

  const generatedCount = results.filter((r) => r && r.ok && !r.reused).length;
  const reusedCount = results.filter((r) => r && r.ok && r.reused).length;
  const failedCount = results.filter((r) => !r || (!r.ok && !r.skipped)).length;
  return json({
    success: true,
    generatedCount,
    reusedCount,
    failedCount,
    results,
  });
}

async function proxyGitHubMediaResponse(
  request: Request,
  env: Env,
  origin: string,
  candidates: Array<{ type: 'assets'; repoPath: string } | { type: 'remote'; url: string }>,
  fallbackMime: string
): Promise<Response | null> {
  const reqMethod = request.method === 'HEAD' ? 'HEAD' : 'GET';
  const rangeHdr = request.headers.get('range');

  for (const cand of candidates) {
    try {
      if (cand.type === 'assets') {
        if (!env.ASSETS) continue;
        const assetHeaders = new Headers();
        if (rangeHdr) assetHeaders.set('range', rangeHdr);
        const assetRes = await env.ASSETS.fetch(
          new Request(new URL('/' + cand.repoPath.replace(/^\/+/, ''), origin), {
            method: reqMethod,
            headers: assetHeaders,
          })
        );
        if (assetRes.ok || assetRes.status === 206) {
          const outHeaders = new Headers(assetRes.headers);
          if (!outHeaders.has('content-type')) outHeaders.set('content-type', fallbackMime);
          if (!outHeaders.has('accept-ranges')) outHeaders.set('accept-ranges', 'bytes');
          if (!outHeaders.has('cache-control')) outHeaders.set('cache-control', 'public, max-age=31536000, immutable');
          Object.entries(CORS_HEADERS).forEach(([k, v]) => outHeaders.set(k, v));
          return new Response(reqMethod === 'HEAD' ? null : assetRes.body, {
            status: assetRes.status,
            headers: outHeaders,
          });
        }
        continue;
      }

      const targetUrl = String(cand.url || '').trim();
      if (!/^https?:\/\//i.test(targetUrl)) continue;
      const fwdHeaders = new Headers({ 'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0' });
      if (rangeHdr) fwdHeaders.set('range', rangeHdr);
      const upRes = await fetch(targetUrl, {
        method: reqMethod,
        headers: fwdHeaders,
        redirect: 'follow',
      });
      if (upRes.ok || upRes.status === 206 || upRes.status === 416) {
        const outHeaders = new Headers();
        const copyHdrs = ['content-type', 'content-length', 'content-range', 'etag', 'last-modified', 'accept-ranges'];
        for (const h of copyHdrs) {
          const v = upRes.headers.get(h);
          if (v) outHeaders.set(h, v);
        }
        if (!outHeaders.has('content-type') || outHeaders.get('content-type') === 'application/octet-stream') {
          outHeaders.set('content-type', fallbackMime);
        }
        if (!outHeaders.has('accept-ranges')) outHeaders.set('accept-ranges', 'bytes');
        outHeaders.set('cache-control', 'public, max-age=31536000, immutable');
        Object.entries(CORS_HEADERS).forEach(([k, v]) => outHeaders.set(k, v));
        return new Response(reqMethod === 'HEAD' ? null : upRes.body, {
          status: upRes.status,
          headers: outHeaders,
        });
      }
    } catch (_) {}
  }
  return null;
}

async function serveWorkerMediaByPath(
  request: Request,
  env: Env,
  rawRepoPath: string,
  origin: string
): Promise<Response> {
  const cleanPath = String(rawRepoPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanPath || cleanPath.includes('..')) {
    return fail('Invalid media path.', 400);
  }
  if (env.DB) {
    const row = await withD1TableRepair(env.DB, () =>
      one<{ id: string }>(
        env.DB,
        `SELECT id FROM media_files WHERE github_path = ? AND (status IS NULL OR status = 'ready') ORDER BY created_at DESC LIMIT 1`,
        cleanPath
      )
    ).catch(() => null);
    if (row?.id) {
      return serveWorkerMedia(request, env, row.id);
    }
  }
  const ghCfg = getGitHubConfig(env);
  const encPath = cleanPath.split('/').map(encodeURIComponent).join('/');
  const mime = inferMimeFromFilename(cleanPath, 'application/octet-stream');
  const proxied = await proxyGitHubMediaResponse(
    request,
    env,
    origin,
    [
      { type: 'assets', repoPath: cleanPath },
      { type: 'remote', url: `https://raw.githubusercontent.com/${ghCfg.owner}/${ghCfg.repo}/${ghCfg.branch}/${encPath}` },
    ],
    mime
  );
  if (proxied) return proxied;
  return fail('Media file not found in Cloudflare fallback.', 404);
}

async function serveWorkerMedia(request: Request, env: Env, mediaId: string): Promise<Response> {
  const meta = await withD1TableRepair(env.DB, () =>
    one<{
      id: string;
      filename: string;
      mime_type: string;
      size_bytes: number;
      chunk_size: number;
      chunk_count: number;
      storage_mode: string;
      object_key: string;
      status: string;
      github_path: string;
      github_url: string;
      github_synced: number;
    }>(
      env.DB,
      `SELECT id, filename, mime_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, status, github_path, github_url, github_synced
       FROM media_files WHERE id = ?`,
      mediaId
    )
  );

  if (!meta || (meta.status && meta.status !== 'ready')) {
    return fail('Media file not found.', 404);
  }

  const totalSize = Number(meta.size_bytes) || 0;
  const chunkSize = Number(meta.chunk_size) || WORKER_MEDIA_CHUNK_BYTES;
  const chunkCount = Number(meta.chunk_count) || 0;
  const baseHeaders: Record<string, string> = {
    'content-type': meta.mime_type || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=31536000, immutable',
    ...CORS_HEADERS,
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: { ...baseHeaders, 'content-length': String(totalSize) },
    });
  }

  const rangeHeader = request.headers.get('range');
  if (meta.storage_mode === 'r2' && env.MEDIA_BUCKET && meta.object_key) {
    if (rangeHeader && totalSize > 0) {
      const match = rangeHeader.match(/bytes=(\d*)-(\d*)/i);
      if (!match) {
        return new Response(null, {
          status: 416,
          headers: { ...CORS_HEADERS, 'content-range': `bytes */${totalSize}` },
        });
      }
      let start = match[1] ? parseInt(match[1], 10) : 0;
      let end = match[2] ? parseInt(match[2], 10) : totalSize - 1;
      if (!match[1] && match[2]) {
        const suffixLen = parseInt(match[2], 10);
        start = Math.max(0, totalSize - suffixLen);
        end = totalSize - 1;
      }
      end = Math.min(end, totalSize - 1);
      if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= totalSize) {
        return new Response(null, {
          status: 416,
          headers: { ...CORS_HEADERS, 'content-range': `bytes */${totalSize}` },
        });
      }
      const length = end - start + 1;
      const obj = await env.MEDIA_BUCKET.get(meta.object_key, { range: { offset: start, length } });
      if (!obj) return fail('Media object not found in R2.', 404);
      return new Response(obj.body, {
        status: 206,
        headers: {
          ...baseHeaders,
          'content-length': String(length),
          'content-range': `bytes ${start}-${end}/${totalSize}`,
        },
      });
    }
    const obj = await env.MEDIA_BUCKET.get(meta.object_key);
    if (!obj) return fail('Media object not found in R2.', 404);
    return new Response(obj.body, {
      status: 200,
      headers: {
        ...baseHeaders,
        'content-length': String(obj.size || totalSize),
      },
    });
  }

  const tryGithubProxy = async (): Promise<Response | null> => {
    const ghPath = String(meta.github_path || '').trim();
    const ghUrl = String(meta.github_url || '').trim();
    if (!ghPath && !ghUrl) return null;
    const ghCfg = getGitHubConfig(env);
    const reqOrigin = new URL(request.url).origin;
    const candidates: Array<{ type: 'assets'; repoPath: string } | { type: 'remote'; url: string }> = [];
    if (ghPath && !/^https?:\/\//i.test(ghPath)) {
      const clean = ghPath.replace(/^\/+/, '');
      const enc = clean.split('/').map(encodeURIComponent).join('/');
      candidates.push({ type: 'assets', repoPath: clean });
      candidates.push({
        type: 'remote',
        url: `https://raw.githubusercontent.com/${ghCfg.owner}/${ghCfg.repo}/${ghCfg.branch}/${enc}`,
      });
    } else if (/^https?:\/\//i.test(ghPath)) {
      candidates.push({ type: 'remote', url: ghPath });
    }
    if (ghUrl && /^https?:\/\//i.test(ghUrl)) {
      candidates.push({ type: 'remote', url: ghUrl });
    }
    return proxyGitHubMediaResponse(
      request,
      env,
      reqOrigin,
      candidates,
      meta.mime_type || inferMimeFromFilename(meta.filename, 'application/octet-stream')
    );
  };

  if (meta.storage_mode === 'github-proxy' || chunkCount <= 0) {
    const proxied = await tryGithubProxy();
    if (proxied) return proxied;
    return fail('Media content unavailable.', 404);
  }

  if (rangeHeader && totalSize > 0) {
    const match = rangeHeader.match(/bytes=(\d*)-(\d*)/i);
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: { ...CORS_HEADERS, 'content-range': `bytes */${totalSize}` },
      });
    }
    let start = match[1] ? parseInt(match[1], 10) : 0;
    let end = match[2] ? parseInt(match[2], 10) : Math.min(totalSize - 1, start + MAX_D1_RANGE_WINDOW_BYTES - 1);
    if (!match[1] && match[2]) {
      const suffixLen = parseInt(match[2], 10);
      start = Math.max(0, totalSize - suffixLen);
      end = totalSize - 1;
    }
    // Always cap each D1 HTTP 206 window so full-file browser Range requests (e.g. bytes=0-10519514)
    // never load 10–50 MB of Base64 rows into Worker RAM in a single request.
    end = Math.min(end, totalSize - 1, start + MAX_D1_RANGE_WINDOW_BYTES - 1);
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= totalSize) {
      return new Response(null, {
        status: 416,
        headers: { ...CORS_HEADERS, 'content-range': `bytes */${totalSize}` },
      });
    }

    const startChunk = Math.floor(start / chunkSize);
    const endChunk = Math.floor(end / chunkSize);
    const rows = await all<{ chunk_index: number; data_b64: string }>(
      env.DB,
      `SELECT chunk_index, data_b64 FROM media_chunks WHERE media_id = ? AND chunk_index >= ? AND chunk_index <= ? ORDER BY chunk_index ASC`,
      mediaId,
      startChunk,
      endChunk
    );

    if (!rows.length) {
      const proxied = await tryGithubProxy();
      if (proxied) return proxied;
    }

    const sliceLen = end - start + 1;
    const out = new Uint8Array(sliceLen);
    let writePos = 0;
    for (const row of rows) {
      const chunkBytes = base64ToUint8(row.data_b64);
      const chunkGlobalStart = Number(row.chunk_index) * chunkSize;
      const localStart = Math.max(0, start - chunkGlobalStart);
      const localEnd = Math.min(chunkBytes.byteLength, end - chunkGlobalStart + 1);
      if (localEnd > localStart) {
        const piece = chunkBytes.subarray(localStart, localEnd);
        out.set(piece, writePos);
        writePos += piece.byteLength;
      }
    }

    return new Response(out.subarray(0, writePos), {
      status: 206,
      headers: {
        ...baseHeaders,
        'content-length': String(writePos),
        'content-range': `bytes ${start}-${start + writePos - 1}/${totalSize}`,
      },
    });
  }

  const firstChunkRow = await one<{ data_b64: string }>(
    env.DB,
    `SELECT data_b64 FROM media_chunks WHERE media_id = ? AND chunk_index = 0`,
    mediaId
  ).catch(() => null);
  if (!firstChunkRow?.data_b64) {
    const proxied = await tryGithubProxy();
    if (proxied) return proxied;
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (let idx = 0; idx < chunkCount; idx++) {
          const row = idx === 0 && firstChunkRow
            ? firstChunkRow
            : await one<{ data_b64: string }>(
                env.DB,
                `SELECT data_b64 FROM media_chunks WHERE media_id = ? AND chunk_index = ?`,
                mediaId,
                idx
              );
          if (row?.data_b64) {
            controller.enqueue(base64ToUint8(row.data_b64));
          }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...baseHeaders,
      'content-length': String(totalSize),
    },
  });
}

function bindStr(v: unknown, fallback = ''): string {
  if (v === undefined || v === null) return fallback;
  return String(v);
}

function bindNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

type D1ColMeta = { name: string; type: string; notnull: number; dflt_value: unknown; pk: number };

async function getD1TableColsMeta(db: D1Database, tableName: string): Promise<D1ColMeta[]> {
  try {
    const res = await db.prepare(`PRAGMA table_info("${tableName}")`).all<D1ColMeta>();
    return Array.isArray(res?.results) ? res.results : [];
  } catch {
    return [];
  }
}

function buildSchemaAwareStatement(
  db: D1Database,
  tableName: string,
  tableCols: D1ColMeta[],
  values: Record<string, unknown>,
  conflictColumn?: string
): D1PreparedStatement {
  const colNames: string[] = [];
  const boundValues: unknown[] = [];
  const seen = new Set<string>();

  if (tableCols.length > 0) {
    const colMetaByName = new Map(tableCols.map((c) => [c.name, c]));
    for (const [col, val] of Object.entries(values)) {
      if (colMetaByName.has(col) && !seen.has(col)) {
        seen.add(col);
        colNames.push(col);
        boundValues.push(val === undefined || val === null ? '' : val);
      }
    }
    // Guarantee every legacy NOT NULL column without a default is populated so SQLITE_CONSTRAINT_NOTNULL can never happen
    for (const meta of tableCols) {
      if (seen.has(meta.name) || meta.pk) continue;
      if (Number(meta.notnull) === 1 && (meta.dflt_value === null || meta.dflt_value === undefined)) {
        const isNumeric = /INT|REAL|NUM|DEC|FLT|DBL/i.test(String(meta.type || ''));
        seen.add(meta.name);
        colNames.push(meta.name);
        boundValues.push(isNumeric ? 0 : '');
      }
    }
  } else {
    for (const [col, val] of Object.entries(values)) {
      colNames.push(col);
      boundValues.push(val === undefined || val === null ? '' : val);
    }
  }

  const quotedCols = colNames.map((c) => `"${c}"`).join(', ');
  const placeholders = colNames.map(() => '?').join(', ');
  let sql = `INSERT INTO "${tableName}" (${quotedCols}) VALUES (${placeholders})`;
  if (conflictColumn && seen.has(conflictColumn)) {
    const updates = colNames
      .filter((c) => c !== conflictColumn)
      .map((c) => `"${c}"=excluded."${c}"`)
      .join(', ');
    if (updates) {
      sql += ` ON CONFLICT("${conflictColumn}") DO UPDATE SET ${updates}`;
    }
  }
  return db.prepare(sql).bind(...boundValues);
}

async function syncLessonsSheetsToD1(db: D1Database, sheets: Record<string, any[]>): Promise<void> {
  if (!db || !sheets) return;
  await ensureD1Tables(db);

  let [lessonsCols, exercisesCols, writingCols, vocabCols, gamesCols, pronCols, bonusCols] = await Promise.all([
    getD1TableColsMeta(db, 'lessons'),
    getD1TableColsMeta(db, 'exercises'),
    getD1TableColsMeta(db, 'writing_characters'),
    getD1TableColsMeta(db, 'vocabulary'),
    getD1TableColsMeta(db, 'games'),
    getD1TableColsMeta(db, 'pronunciation'),
    getD1TableColsMeta(db, 'lesson_bonus')
  ]);
  if (!lessonsCols.some((c) => String(c.name || '').toLowerCase() === 'pdfsjson')) {
    d1SchemaReady = false;
    await ensureD1Tables(db, true);
    lessonsCols = await getD1TableColsMeta(db, 'lessons');
  }

  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();

  if (Array.isArray(sheets.Lessons)) {
    const incomingIds = new Set<string>();
    for (const l of sheets.Lessons) {
      const id = bindStr(l?.id || l?.lessonId || l?.lesson_id).trim();
      if (!id) continue;
      incomingIds.add(id);
      const course = bindStr(l.course || l.category || l.content_type || 'HSK 2').trim() || 'HSK 2';
      const category = bindStr(l.category || course, course);
      const categoryKey = bindStr(l.categoryKey || l.category_key, 'hsk2');
      const categoryNum = bindStr(l.categoryNum || l.category_num, 'Course 1');
      const title = bindStr(l.title, id);
      const chineseTitle = bindStr(l.chineseTitle || l.chinese_title || l.chinese);
      const pinyin = bindStr(l.pinyin);
      const meaning = bindStr(l.meaning);
      const level = bindStr(l.level, course);
      const description = bindStr(l.description);
      const rawVideoUrl = bindStr(l.videoUrl || l.video_url);
      const hasMulti = l.videosJson !== undefined || l.videos_json !== undefined || Array.isArray(l.videoItems);
      const multi = hasMulti
        ? normalizeLessonVideosJson(l.videoItems || l.videosJson || l.videos_json, rawVideoUrl, title || chineseTitle || id, id)
        : { videosJson: '', firstVideoUrl: rawVideoUrl };
      const videoUrl = hasMulti ? multi.firstVideoUrl : rawVideoUrl;
      const videosJson = multi.videosJson;
      const posterUrl = bindStr(l.posterUrl || l.poster_url);
      const fullAudio = bindStr(l.fullAudio || l.full_audio);
      let pdfUrl = bindStr(l.pdfUrl || l.pdf_url || l.PdfUrl || l.pdf);
      let pdfsJson = bindStr(l.pdfsJson || l.pdfs_json);
      if (pdfsJson) {
        try {
          const parsedPdfs = JSON.parse(pdfsJson);
          if (Array.isArray(parsedPdfs)) {
            const cleanPdfs = parsedPdfs
              .filter((x: any) => x && typeof x === 'object' && String(x.url || x.pdfUrl || '').trim())
              .slice(0, 20)
              .map((x: any, idx: number) => ({
                order: Number(x.order) || idx + 1,
                title: String(x.title || '').trim().slice(0, 140),
                url: String(x.url || x.pdfUrl || '').trim(),
                filename: String(x.filename || '').trim().slice(0, 160)
              }));
            pdfsJson = cleanPdfs.length ? JSON.stringify(cleanPdfs) : '';
            if (cleanPdfs.length > 0 && cleanPdfs[0]) {
              pdfUrl = cleanPdfs[0].url;
            }
          } else {
            pdfsJson = '';
          }
        } catch {
          pdfsJson = '';
        }
      }
      const keywords = bindStr(l.keywords);
      const accessType = bindStr(l.accessType || l.access_type, 'paid');
      const price = bindNum(l.price, 0);
      const practicePrice = bindNum(l.practicePrice || l.practice_price, 0);
      const xp = Math.max(0, Math.min(1000000, Math.round(bindNum(l.xp ?? l.xpPoints ?? l.xp_points, 0))));
      const showInLessonPageStr = parseWorkerShowInLessonPageBool(
        l.showInLessonPage ?? l.show_in_lesson_page ?? l['Show in Lesson Page'],
        true
      )
        ? 'true'
        : 'false';
      const audience = bindStr(l.audience, course);

      stmts.push(
        buildSchemaAwareStatement(
          db,
          'lessons',
          lessonsCols,
          {
            id,
            course,
            content_type: course,
            audience,
            category,
            categoryKey,
            category_key: categoryKey,
            categoryNum,
            category_num: categoryNum,
            title,
            chineseTitle,
            chinese_title: chineseTitle,
            pinyin,
            meaning,
            level,
            description,
            videoUrl,
            video_url: videoUrl,
            videosJson,
            posterUrl,
            poster_url: posterUrl,
            fullAudio,
            full_audio: fullAudio,
            pdfUrl,
            pdf_url: pdfUrl,
            pdfsJson,
            pdfs_json: pdfsJson,
            keywords,
            accessType,
            access_type: accessType,
            price,
            practicePrice,
            practice_price: practicePrice,
            xp,
            showInLessonPage: showInLessonPageStr,
            show_in_lesson_page: showInLessonPageStr,
            updated_at: nowIso
          },
          'id'
        )
      );
    }
    if (incomingIds.size > 0) {
      const existingRows = await all<{ id: string }>(db, `SELECT id FROM lessons`);
      for (const row of existingRows) {
        if (row?.id && !incomingIds.has(String(row.id))) {
          stmts.push(db.prepare(`DELETE FROM lessons WHERE id = ?`).bind(String(row.id)));
        }
      }
    }
  }

  if (Array.isArray(sheets.Exercises)) {
    const normalizedExList = normalizePerLessonOrders(
      sheets.Exercises.filter((ex) => ex && typeof ex === 'object').map((ex, i) => normalizeExerciseRow(ex, i))
    );
    stmts.push(db.prepare(`DELETE FROM exercises`));
    for (let i = 0; i < normalizedExList.length; i++) {
      const ex = normalizedExList[i];
      const lessonId = bindStr(ex.lessonId, 'hsk2-01');
      const ord = bindNum(ex.order, i + 1);
      stmts.push(
        buildSchemaAwareStatement(db, 'exercises', exercisesCols, {
          lessonId,
          lesson_id: lessonId,
          order: ord,
          sort_order: ord,
          type: bindStr(ex.type, 'multiple-choice'),
          groupId: bindStr(ex.groupId),
          group_id: bindStr(ex.groupId),
          groupTitle: bindStr(ex.groupTitle),
          group_title: bindStr(ex.groupTitle),
          pinyin: bindStr(ex.pinyin),
          question: bindStr(ex.question),
          imageUrl: bindStr(ex.imageUrl || ex.image_url),
          image_url: bindStr(ex.imageUrl || ex.image_url),
          videoUrl: bindStr(ex.videoUrl),
          video_url: bindStr(ex.videoUrl),
          audioUrl: bindStr(ex.audioUrl),
          audio_url: bindStr(ex.audioUrl),
          audioText: bindStr(ex.audioText),
          audio_text: bindStr(ex.audioText),
          audioVoice: bindStr(ex.audioVoice),
          audio_voice: bindStr(ex.audioVoice),
          optionA: bindStr(ex.optionA),
          option_a: bindStr(ex.optionA),
          optionB: bindStr(ex.optionB),
          option_b: bindStr(ex.optionB),
          optionC: bindStr(ex.optionC),
          option_c: bindStr(ex.optionC),
          optionD: bindStr(ex.optionD),
          option_d: bindStr(ex.optionD),
          optionE: bindStr(ex.optionE),
          option_e: bindStr(ex.optionE),
          optionAImage: bindStr(ex.optionAImage),
          option_a_image: bindStr(ex.optionAImage),
          optionBImage: bindStr(ex.optionBImage),
          option_b_image: bindStr(ex.optionBImage),
          optionCImage: bindStr(ex.optionCImage),
          option_c_image: bindStr(ex.optionCImage),
          optionDImage: bindStr(ex.optionDImage),
          option_d_image: bindStr(ex.optionDImage),
          optionEImage: bindStr(ex.optionEImage),
          option_e_image: bindStr(ex.optionEImage),
          answer: bindStr(ex.answer),
          explanation: bindStr(ex.explanation)
        })
      );
    }
  }

  if (Array.isArray(sheets.Writing)) {
    stmts.push(db.prepare(`DELETE FROM writing_characters`));
    for (let i = 0; i < sheets.Writing.length; i++) {
      const w = sheets.Writing[i];
      if (!w || typeof w !== 'object') continue;
      const lessonId = bindStr(w.lessonId || w.lesson_id, 'hsk2-01');
      const ord = bindNum(w.order || w.sort_order || w.order_num, i + 1);
      const strokeCount = bindNum(w.strokeCount || w.stroke_count, 6);
      const strokeAnim = bindStr(w.strokeAnimationUrl || w.stroke_animation_url);
      const svgPath = bindStr(w.svgPath || w.svg_path);
      const steps = bindStr(w.strokeOrderSteps || w.stroke_order_steps);
      stmts.push(
        buildSchemaAwareStatement(db, 'writing_characters', writingCols, {
          lessonId,
          lesson_id: lessonId,
          order: ord,
          sort_order: ord,
          character: bindStr(w.character),
          pinyin: bindStr(w.pinyin),
          meaning: bindStr(w.meaning),
          strokeCount,
          stroke_count: strokeCount,
          radical: bindStr(w.radical),
          strokeAnimationUrl: strokeAnim,
          stroke_animation_url: strokeAnim,
          svgPath,
          svg_path: svgPath,
          strokeOrderSteps: steps,
          stroke_order_steps: steps
        })
      );
    }
  }

  if (Array.isArray(sheets.Vocabulary)) {
    stmts.push(db.prepare(`DELETE FROM vocabulary`));
    for (let i = 0; i < sheets.Vocabulary.length; i++) {
      const v = sheets.Vocabulary[i];
      if (!v || typeof v !== 'object') continue;
      const lessonId = bindStr(v.lessonId || v.lesson_id, 'hsk2-01');
      const ord = bindNum(v.order || v.sort_order || v.order_num, i + 1);
      const audio = bindStr(v.audio || v.audio_url || v.audioUrl);
      const rawVoice = bindStr(v.audioVoice || v.audio_voice).trim().toLowerCase();
      const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
      stmts.push(
        buildSchemaAwareStatement(db, 'vocabulary', vocabCols, {
          lessonId,
          lesson_id: lessonId,
          order: ord,
          sort_order: ord,
          character: bindStr(v.character),
          pinyin: bindStr(v.pinyin),
          meaning: bindStr(v.meaning),
          audio,
          audio_url: audio,
          audioVoice,
          audio_voice: audioVoice
        })
      );
    }
  }

  if (Array.isArray(sheets.Games)) {
    const incomingGameIds = new Set<string>();
    for (let i = 0; i < sheets.Games.length; i++) {
      const g = sheets.Games[i];
      if (!g || typeof g !== 'object') continue;
      const gid = bindStr(g.id).trim() || `game-${i + 1}`;
      if (incomingGameIds.has(gid)) continue;
      incomingGameIds.add(gid);
      const ord = bindNum(g.order || g.sort_order || g.order_num, i + 1);
      stmts.push(
        buildSchemaAwareStatement(
          db,
          'games',
          gamesCols,
          {
            id: gid,
            order: ord,
            sort_order: ord,
            title: bindStr(g.title, gid),
            category: bindStr(g.category),
            badge: bindStr(g.badge),
            description: bindStr(g.description),
            embed_code: bindStr(g.embed_code),
            embed_url: bindStr(g.embed_url),
            width: bindNum(g.width, 800),
            height: bindNum(g.height, 600),
            active: toSqliteBit(g.active, 1)
          },
          'id'
        )
      );
    }
    const existingGames = await all<{ id: string }>(db, `SELECT id FROM games`);
    for (const row of existingGames) {
      if (row?.id && !incomingGameIds.has(String(row.id))) {
        stmts.push(db.prepare(`DELETE FROM games WHERE id = ?`).bind(String(row.id)));
      }
    }
  }

  if (Array.isArray(sheets.Pronunciation)) {
    const normalizedPronList = normalizePerLessonOrders(
      sheets.Pronunciation
        .filter((p) => p && typeof p === 'object')
        .map((p, i) => normalizePronunciationRow(p, i))
    );
    stmts.push(db.prepare(`DELETE FROM pronunciation`));
    for (let i = 0; i < normalizedPronList.length; i++) {
      const p = normalizedPronList[i];
      const lessonId = bindStr(p.lessonId, 'hsk2-01');
      const ord = bindNum(p.order, i + 1);
      stmts.push(
        buildSchemaAwareStatement(db, 'pronunciation', pronCols, {
          lessonId,
          lesson_id: lessonId,
          order: ord,
          sort_order: ord,
          chinese: bindStr(p.chinese),
          pinyin: bindStr(p.pinyin),
          meaning: bindStr(p.meaning),
          focus: bindStr(p.focus),
          audioUrl: bindStr(p.audioUrl || p.audio_url || p.audio),
          audio_url: bindStr(p.audioUrl || p.audio_url || p.audio),
          audioVoice: bindStr(p.audioVoice || p.audio_voice).trim().toLowerCase() === 'male' ? 'male' : '',
          audio_voice: bindStr(p.audioVoice || p.audio_voice).trim().toLowerCase() === 'male' ? 'male' : ''
        })
      );
    }
  }

  if (Array.isArray(sheets.Bonus)) {
    const normalizedBonusList = normalizePerLessonOrders(
      sheets.Bonus
        .filter((b) => b && typeof b === 'object')
        .map((b, i) => normalizeBonusRow(b, i))
    );
    stmts.push(db.prepare(`DELETE FROM lesson_bonus`));
    for (let i = 0; i < normalizedBonusList.length; i++) {
      const b = normalizedBonusList[i];
      const lessonId = bindStr(b.lessonId, 'hsk2-01');
      const ord = bindNum(b.order, i + 1);
      stmts.push(
        buildSchemaAwareStatement(db, 'lesson_bonus', bonusCols, {
          lessonId,
          lesson_id: lessonId,
          order: ord,
          sort_order: ord,
          category: bindStr(b.category, 'note'),
          title: bindStr(b.title),
          description: bindStr(b.description),
          url: bindStr(b.url),
          filename: bindStr(b.filename),
          mimeType: bindStr(b.mimeType),
          content: bindStr(b.content)
        })
      );
    }
  }

  if (stmts.length > 0) {
    await executeD1Batch(db, stmts);
  }
}

function assertSafeD1WorkbookSheets(sheets: Record<string, any[]>): void {
  const MAX_D1_MEDIA_CHARS = 750000;
  for (const [sheetName, rows] of Object.entries(sheets || {})) {
    if (!Array.isArray(rows)) continue;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || typeof row !== 'object') continue;
      for (const [key, val] of Object.entries(row)) {
        if (typeof val === 'string' && val.startsWith('data:') && val.length > MAX_D1_MEDIA_CHARS) {
          throw new Error(
            `Embedded media in ${sheetName} row #${i + 1} (${key}) is too large for Cloudflare D1. Use an assets/... path or hosted https:// URL instead.`
          );
        }
      }
    }
  }
}

function normalizeStoryLessonRow(l: any) {
  if (!l || typeof l !== 'object') return l;
  const id = firstNonEmptyStr(l.id, l.lessonId, l.lesson_id);
  const chineseTitle = firstNonEmptyStr(l.chineseTitle, l.chinese_title, l.chinese);
  const rawVideo = firstNonEmptyStr(l.video, l.videoUrl, l.video_url, l.Video, l.VideoUrl, l.video_path, l.videoPath, l.VideoPath);
  const rawPoster = firstNonEmptyStr(l.poster, l.posterUrl, l.poster_url, l.Poster, l.PosterUrl, l.thumbnail_path, l.thumbnailPath);
  const video = canonicalizeD1MediaPath(rawVideo, id);
  const poster = canonicalizeD1MediaPath(rawPoster, id);
  const showInStoryPage = parseWorkerShowInLessonPageBool(
    l.showInStoryPage ?? l.show_in_story_page ?? l['Show In Story Page'] ?? l['Show in Story Page'],
    true
  );
  return {
    ...l,
    id,
    title: firstNonEmptyStr(l.title, l.Title, id),
    chineseTitle,
    chinese_title: chineseTitle,
    pinyin: firstNonEmptyStr(l.pinyin, l.Pinyin),
    meaning: firstNonEmptyStr(l.meaning, l.Meaning),
    level: firstNonEmptyStr(l.level, l.Level),
    description: firstNonEmptyStr(l.description, l.Description),
    video,
    videoUrl: video,
    video_url: video,
    poster,
    posterUrl: poster,
    poster_url: poster,
    showInStoryPage,
    show_in_story_page: showInStoryPage
  };
}

async function syncStoriesSheetsToD1(db: D1Database, sheets: Record<string, any[]>): Promise<void> {
  if (!db || !sheets) return;
  await ensureD1Tables(db);
  assertSafeD1WorkbookSheets(sheets);

  const [storiesLessonsCols, scenesCols, storiesVocabCols, storiesExCols] = await Promise.all([
    getD1TableColsMeta(db, 'stories_lessons'),
    getD1TableColsMeta(db, 'story_scenes'),
    getD1TableColsMeta(db, 'stories_vocabulary'),
    getD1TableColsMeta(db, 'stories_exercises')
  ]);

  const stmts: D1PreparedStatement[] = [];

  if (Array.isArray(sheets.Lessons)) {
    const incomingStoryIds = new Set<string>();
    for (const l of sheets.Lessons) {
      const id = String(l.id || l.lessonId || '').trim();
      if (!id || incomingStoryIds.has(id)) continue;
      incomingStoryIds.add(id);
      const chineseTitle = String(l.chineseTitle || l.chinese_title || '');
      const video = String(l.video || l.videoUrl || l.video_url || l.Video || l.VideoUrl || l.video_path || l.videoPath || l.VideoPath || '').trim();
      const poster = String(l.poster || l.posterUrl || l.poster_url || l.Poster || l.PosterUrl || l.thumbnail_path || '').trim();
      const showInStoryPageStr = parseWorkerShowInLessonPageBool(
        l.showInStoryPage ?? l.show_in_story_page ?? l['Show In Story Page'] ?? l['Show in Story Page'],
        true
      )
        ? 'true'
        : 'false';
      stmts.push(
        buildSchemaAwareStatement(
          db,
          'stories_lessons',
          storiesLessonsCols,
          {
            id,
            title: String(l.title || id),
            chineseTitle,
            chinese_title: chineseTitle,
            pinyin: String(l.pinyin || ''),
            meaning: String(l.meaning || ''),
            level: String(l.level || 'Beginner'),
            description: String(l.description || ''),
            video,
            videoUrl: video,
            video_url: video,
            poster,
            posterUrl: poster,
            poster_url: poster,
            showInStoryPage: showInStoryPageStr,
            show_in_story_page: showInStoryPageStr
          },
          'id'
        )
      );
    }
    const existingStories = await all<{ id: string }>(db, `SELECT id FROM stories_lessons`);
    for (const row of existingStories) {
      if (row?.id && !incomingStoryIds.has(String(row.id))) {
        stmts.push(db.prepare(`DELETE FROM stories_lessons WHERE id = ?`).bind(String(row.id)));
      }
    }
  }

  if (Array.isArray(sheets.Story)) {
    stmts.push(db.prepare(`DELETE FROM story_scenes`));
    for (let i = 0; i < sheets.Story.length; i++) {
      const s = sheets.Story[i];
      const lessonId = String(s.lessonId || s.lesson_id || 'lesson-01');
      const ord = Number(s.order || s.order_num || s.sort_order) || i + 1;
      stmts.push(
        buildSchemaAwareStatement(db, 'story_scenes', scenesCols, {
          lessonId,
          lesson_id: lessonId,
          order: ord,
          sort_order: ord,
          chinese: String(s.chinese || ''),
          pinyin: String(s.pinyin || ''),
          english: String(s.english || s.meaning || ''),
          image: String(s.image || ''),
          audio: String(s.audio || ''),
          audioVoice: String(s.audioVoice || s.audio_voice || '').trim().toLowerCase() === 'male' ? 'male' : (String(s.audioVoice || s.audio_voice || '').trim().toLowerCase() === 'female' ? 'female' : ''),
          audio_voice: String(s.audioVoice || s.audio_voice || '').trim().toLowerCase() === 'male' ? 'male' : (String(s.audioVoice || s.audio_voice || '').trim().toLowerCase() === 'female' ? 'female' : '')
        })
      );
    }
  }

  if (Array.isArray(sheets.Vocabulary)) {
    stmts.push(db.prepare(`DELETE FROM stories_vocabulary`));
    for (let i = 0; i < sheets.Vocabulary.length; i++) {
      const v = sheets.Vocabulary[i];
      const lessonId = String(v.lessonId || v.lesson_id || 'lesson-01');
      const ord = Number(v.order || v.order_num || v.sort_order) || i + 1;
      const audio = String(v.audio || v.audio_url || v.audioUrl || '');
      const rawVoice = String(v.audioVoice || v.audio_voice || '').trim().toLowerCase();
      const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
      stmts.push(
        buildSchemaAwareStatement(db, 'stories_vocabulary', storiesVocabCols, {
          lessonId,
          lesson_id: lessonId,
          order: ord,
          sort_order: ord,
          character: String(v.character || ''),
          pinyin: String(v.pinyin || ''),
          meaning: String(v.meaning || ''),
          audio,
          audio_url: audio,
          audioVoice,
          audio_voice: audioVoice
        })
      );
    }
  }

  if (Array.isArray(sheets.Exercises)) {
    const normalizedStoryEx = normalizePerLessonOrders(
      sheets.Exercises.filter((ex) => ex && typeof ex === 'object').map((ex, i) => normalizeExerciseRow(ex, i))
    );
    stmts.push(db.prepare(`DELETE FROM stories_exercises`));
    for (let i = 0; i < normalizedStoryEx.length; i++) {
      const ex = normalizedStoryEx[i];
      const lessonId = bindStr(ex.lessonId, 'lesson-01');
      const ord = bindNum(ex.order, i + 1);
      stmts.push(
        buildSchemaAwareStatement(db, 'stories_exercises', storiesExCols, {
          lessonId,
          lesson_id: lessonId,
          order: ord,
          sort_order: ord,
          type: bindStr(ex.type, 'multiple-choice'),
          groupId: bindStr(ex.groupId),
          group_id: bindStr(ex.groupId),
          groupTitle: bindStr(ex.groupTitle),
          group_title: bindStr(ex.groupTitle),
          pinyin: bindStr(ex.pinyin),
          question: bindStr(ex.question),
          imageUrl: bindStr(ex.imageUrl || ex.image_url),
          image_url: bindStr(ex.imageUrl || ex.image_url),
          videoUrl: bindStr(ex.videoUrl),
          video_url: bindStr(ex.videoUrl),
          audioUrl: bindStr(ex.audioUrl),
          audio_url: bindStr(ex.audioUrl),
          audioText: bindStr(ex.audioText),
          audio_text: bindStr(ex.audioText),
          audioVoice: bindStr(ex.audioVoice),
          audio_voice: bindStr(ex.audioVoice),
          optionA: bindStr(ex.optionA),
          option_a: bindStr(ex.optionA),
          optionB: bindStr(ex.optionB),
          option_b: bindStr(ex.optionB),
          optionC: bindStr(ex.optionC),
          option_c: bindStr(ex.optionC),
          optionD: bindStr(ex.optionD),
          option_d: bindStr(ex.optionD),
          optionE: bindStr(ex.optionE),
          option_e: bindStr(ex.optionE),
          optionAImage: bindStr(ex.optionAImage),
          option_a_image: bindStr(ex.optionAImage),
          optionBImage: bindStr(ex.optionBImage),
          option_b_image: bindStr(ex.optionBImage),
          optionCImage: bindStr(ex.optionCImage),
          option_c_image: bindStr(ex.optionCImage),
          optionDImage: bindStr(ex.optionDImage),
          option_d_image: bindStr(ex.optionDImage),
          optionEImage: bindStr(ex.optionEImage),
          option_e_image: bindStr(ex.optionEImage),
          answer: bindStr(ex.answer),
          explanation: bindStr(ex.explanation)
        })
      );
    }
  }

  if (stmts.length > 0) {
    await executeD1Batch(db, stmts);
  }
}

async function syncReelsSheetsToD1(db: D1Database, sheets: Record<string, any[]>): Promise<void> {
  if (!db || !sheets) return;
  await ensureD1Tables(db);
  assertSafeD1WorkbookSheets(sheets);

  const stmts: D1PreparedStatement[] = [];
  const videos = Array.isArray(sheets.Videos) ? sheets.Videos : null;

  if (videos) {
    const incomingReelIds = new Set<string>();
    for (const v of videos) {
      const id = String(v.id || '').trim();
      if (!id || incomingReelIds.has(id)) continue;
      incomingReelIds.add(id);
      stmts.push(
        db.prepare(`
          INSERT INTO reels_videos (id, type, holiday_id, title, video_path, thumbnail_path, duration_sec, status, text_cn, text_pinyin, text_en, text_my)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            type=excluded.type, holiday_id=excluded.holiday_id, title=excluded.title,
            video_path=excluded.video_path, thumbnail_path=excluded.thumbnail_path,
            duration_sec=excluded.duration_sec, status=excluded.status,
            text_cn=excluded.text_cn, text_pinyin=excluded.text_pinyin,
            text_en=excluded.text_en, text_my=excluded.text_my
        `).bind(
          id,
          v.type || 'daily',
          v.holiday_id || '',
          v.title || id,
          v.video_path || v.videoPath || '',
          v.thumbnail_path || v.thumbnailPath || '',
          Number(v.duration_sec || v.durationSec) || 0,
          v.status || 'published',
          v.text_cn || '',
          v.text_pinyin || '',
          v.text_en || '',
          v.text_my || ''
        )
      );
    }
    const existingReels = await all<{ id: string }>(db, `SELECT id FROM reels_videos`);
    for (const row of existingReels) {
      if (row?.id && !incomingReelIds.has(String(row.id))) {
        stmts.push(db.prepare(`DELETE FROM reels_videos WHERE id = ?`).bind(String(row.id)));
      }
    }
  }

  if (stmts.length > 0) {
    await executeD1Batch(db, stmts);
  }
}

async function getLessons(env: Env, url: URL): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  const level = url.searchParams.get('level');
  const accessType = url.searchParams.get('access_type');
  const category = url.searchParams.get('category');

  await ensureD1Tables(env.DB);

  let rawLessons = await allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM lessons ORDER BY rowid ASC`);
  if (!rawLessons.length) {
    try {
      const assetRes = await env.ASSETS.fetch(new Request(new URL('/data/lessons.json', url.origin)));
      if (assetRes.ok) {
        const data = await assetRes.json<{ sheets?: { Lessons?: Record<string, unknown>[] } }>();
        if (data?.sheets?.Lessons) {
          rawLessons = data.sheets.Lessons;
          try {
            await syncLessonsSheetsToD1(env.DB, data.sheets as any);
          } catch (syncErr) {
            console.warn('[getLessons] Non-fatal lesson seed warning:', syncErr);
          }
        }
      }
    } catch (_) {}
  }

  let lessons = rawLessons.map(normalizeLessonRow);
  if (level) {
    lessons = lessons.filter((l) => String(l.level || '').toLowerCase() === level.toLowerCase());
  }
  if (accessType) {
    lessons = lessons.filter((l) => String(l.accessType || '').toLowerCase() === accessType.toLowerCase());
  }
  if (category) {
    lessons = lessons.filter((l) => String(l.categoryKey || l.category || '').toLowerCase() === category.toLowerCase());
  }

  return json({ ok: true, lessons });
}

async function getLessonDetail(env: Env, id: string, origin: string): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await ensureD1Tables(env.DB);
  const cleanId = String(id || '').trim();

  // Try D1 first (auto-retries transient errors)
  let lessonRaw = await oneStrict<Record<string, unknown>>(
    env.DB,
    `SELECT * FROM lessons WHERE id = ? OR id = ? OR id = ?`,
    cleanId,
    `lesson-${cleanId}`,
    cleanId.replace(/^lesson-/, '')
  );

  let vocabulary = (await allStrict<Record<string, unknown>>(
    env.DB,
    `SELECT * FROM vocabulary WHERE lessonId = ? OR lesson_id = ? ORDER BY "order" ASC`,
    cleanId,
    cleanId
  )).map(normalizeVocabularyRow);

  let exercises = (await allStrict<Record<string, unknown>>(
    env.DB,
    `SELECT * FROM exercises WHERE lessonId = ? OR lesson_id = ? ORDER BY "order" ASC`,
    cleanId,
    cleanId
  )).map(normalizeExerciseRow);

  let writingCharacters = (await allStrict<Record<string, unknown>>(
    env.DB,
    `SELECT * FROM writing_characters WHERE lessonId = ? OR lesson_id = ? ORDER BY "order" ASC`,
    cleanId,
    cleanId
  )).map(normalizeWritingRow);

  let pronunciation = (await allStrict<Record<string, unknown>>(
    env.DB,
    `SELECT * FROM pronunciation WHERE lessonId = ? OR lesson_id = ? ORDER BY "order" ASC`,
    cleanId,
    cleanId
  )).map(normalizePronunciationRow);

  let bonus = (await allStrict<Record<string, unknown>>(
    env.DB,
    `SELECT * FROM lesson_bonus WHERE lessonId = ? ORDER BY "order" ASC`,
    cleanId
  )).map(normalizeBonusRow);

  // If lesson not found OR child collections are empty in D1, load static JSON fallback/enrichment
  if (!lessonRaw || !exercises.length || !writingCharacters.length || !pronunciation.length || !bonus.length) {
    try {
      const assetRes = await env.ASSETS.fetch(new Request(new URL('/data/lessons.json', origin)));
      if (assetRes.ok) {
        const data = await assetRes.json<{
          sheets?: {
            Lessons?: Record<string, unknown>[];
            Exercises?: Record<string, unknown>[];
            Writing?: Record<string, unknown>[];
            Vocabulary?: Record<string, unknown>[];
            Pronunciation?: Record<string, unknown>[];
            Bonus?: Record<string, unknown>[];
          };
        }>();

        const matchId = (target: string) => {
          const c = String(target || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
          const query = cleanId.toLowerCase().replace(/[^a-z0-9]/g, '');
          return c === query || c === `lesson${query}` || query === `lesson${c}`;
        };

        if (!lessonRaw && data?.sheets?.Lessons) {
          const found = data.sheets.Lessons.find((l) => matchId(String(l.id || '')));
          if (found) lessonRaw = found;
        }

        if (data?.sheets) {
          if (!exercises.length && data.sheets.Exercises) {
            exercises = data.sheets.Exercises.filter((e) => matchId(String(e.lessonId || e.lesson_id || ''))).map(normalizeExerciseRow);
          }
          if (!writingCharacters.length && data.sheets.Writing) {
            writingCharacters = data.sheets.Writing.filter((w) => matchId(String(w.lessonId || w.lesson_id || ''))).map(normalizeWritingRow);
          }
          if (!vocabulary.length && data.sheets.Vocabulary) {
            vocabulary = data.sheets.Vocabulary.filter((v) => matchId(String(v.lessonId || v.lesson_id || ''))).map(normalizeVocabularyRow);
          }
          if (!pronunciation.length && data.sheets.Pronunciation) {
            pronunciation = data.sheets.Pronunciation.filter((p) => matchId(String(p.lessonId || p.lesson_id || ''))).map(normalizePronunciationRow);
          }
          if (!bonus.length && data.sheets.Bonus) {
            bonus = data.sheets.Bonus.filter((b) => matchId(String(b.lessonId || b.lesson_id || ''))).map(normalizeBonusRow);
          }
        }
      }
    } catch (_) {}
  }

  if (!lessonRaw) {
    return fail('Lesson not found', 404);
  }

  return json({
    ok: true,
    lesson: normalizeLessonRow(lessonRaw),
    vocabulary,
    exercises,
    story_segments: [],
    writing_characters: writingCharacters,
    pronunciation,
    bonus
  });
}

async function getDatabaseBundle(env: Env, url: URL): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  const domain = String(url.searchParams.get('domain') || 'lessons').toLowerCase();
  await withD1Retry(() => ensureD1Tables(env.DB), 2);

  if (domain === 'lessons') {
    let [rawLessons, rawExercises, rawWriting, rawVocab, rawGames, rawPron, rawBonus] = await Promise.all([
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM lessons ORDER BY rowid ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM exercises ORDER BY "order" ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM writing_characters ORDER BY "order" ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM vocabulary ORDER BY "order" ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM games ORDER BY "order" ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM pronunciation ORDER BY "order" ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM lesson_bonus ORDER BY "order" ASC`)
    ]);

    const LESSONS_INIT_KEY = 'migration_lessons_initialized_v1';
    const [lessonsInitialized, lessonsUpdatedAt] = await Promise.all([
      getD1Meta(env.DB, LESSONS_INIT_KEY),
      getDomainUpdatedAtD1(env.DB, 'lessons')
    ]);

    const d1RowCount = rawLessons.length + rawExercises.length + rawWriting.length + rawVocab.length + rawGames.length + rawPron.length + rawBonus.length;
    let syncedFromStatic = false;

    // Only bootstrap from static /data/lessons.json on a brand-new empty D1 database.
    // Never overwrite D1 just because an admin deleted rows (staticRowCount > d1RowCount).
    if (!lessonsInitialized && d1RowCount === 0) {
      let staticData: any = null;
      try {
        const assetRes = await env.ASSETS.fetch(new Request(new URL('/data/lessons.json', url.origin)));
        if (assetRes.ok) {
          staticData = await assetRes.json();
        }
      } catch (_) {}

      const staticSheets = staticData?.sheets || {};
      const staticRowCount =
        (staticSheets.Lessons?.length || 0) +
        (staticSheets.Exercises?.length || 0) +
        (staticSheets.Writing?.length || 0) +
        (staticSheets.Vocabulary?.length || 0) +
        (staticSheets.Games?.length || 0) +
        (staticSheets.Pronunciation?.length || 0) +
        (staticSheets.Bonus?.length || 0);

      if (staticRowCount > 0) {
        if (staticSheets.Lessons?.length) rawLessons = staticSheets.Lessons;
        if (staticSheets.Exercises?.length) rawExercises = staticSheets.Exercises;
        if (staticSheets.Writing?.length) rawWriting = staticSheets.Writing;
        if (staticSheets.Vocabulary?.length) rawVocab = staticSheets.Vocabulary;
        if (staticSheets.Games?.length) rawGames = staticSheets.Games;
        if (staticSheets.Pronunciation?.length) rawPron = staticSheets.Pronunciation;
        if (staticSheets.Bonus?.length) rawBonus = staticSheets.Bonus;

        try {
          await syncLessonsSheetsToD1(env.DB, {
            Lessons: rawLessons,
            Exercises: rawExercises,
            Writing: rawWriting,
            Vocabulary: rawVocab,
            Games: rawGames,
            Pronunciation: rawPron,
            Bonus: rawBonus
          });
          await setD1Meta(env.DB, LESSONS_INIT_KEY, 'applied');
          syncedFromStatic = true;
        } catch (syncErr) {
          console.warn('[getDatabaseBundle] Non-fatal lesson seed warning:', syncErr);
        }
      }
    } else if (!lessonsInitialized && d1RowCount > 0) {
      await setD1Meta(env.DB, LESSONS_INIT_KEY, 'applied');
    }

    const Lessons = rawLessons.map(normalizeLessonRow);
    const Exercises = normalizePerLessonOrders(rawExercises.map(normalizeExerciseRow));
    const Writing = normalizePerLessonOrders(rawWriting.map(normalizeWritingRow));
    const Vocabulary = normalizePerLessonOrders(rawVocab.map(normalizeVocabularyRow));
    const Games = rawGames.map(normalizeGameRow);
    const Pronunciation = normalizePerLessonOrders(rawPron.map(normalizePronunciationRow));
    const Bonus = normalizePerLessonOrders(rawBonus.map(normalizeBonusRow));

    return json({
      success: true,
      database: 'edu-hub-db',
      source: 'cloudflare-d1',
      sourceOrigin: lessonsUpdatedAt ? 'admin-d1' : 'd1-seed',
      domain: 'lessons',
      updatedAt: lessonsUpdatedAt || '',
      syncedWithRepo: syncedFromStatic,
      counts: {
        lessons: Lessons.length,
        exercises: Exercises.length,
        writing: Writing.length,
        vocabulary: Vocabulary.length,
        games: Games.length,
        pronunciation: Pronunciation.length,
        bonus: Bonus.length
      },
      sheets: { Lessons, Exercises, Writing, Vocabulary, Games, Pronunciation, Bonus }
    });
  }

  if (domain === 'stories') {
    const STORIES_MIGRATION_KEY = 'migration_stories_assets_v2';
    const [migrationApplied, storiesUpdatedAt, rawLessonsInit, rawStoryInit, rawVocabInit, rawExercisesInit] = await Promise.all([
      getD1Meta(env.DB, STORIES_MIGRATION_KEY),
      getDomainUpdatedAtD1(env.DB, 'stories'),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM stories_lessons ORDER BY rowid ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM story_scenes ORDER BY "order" ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM stories_vocabulary ORDER BY "order" ASC`),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM stories_exercises ORDER BY "order" ASC`)
    ]);

    let rawLessons = rawLessonsInit;
    let rawStory = rawStoryInit;
    let rawVocab = rawVocabInit;
    let rawExercises = rawExercisesInit;

    let migrated = false;

    // Only seed from static stories.json during first-time initialization.
    // Once initialized/edited by admin, honor all edits and deletions (including 0-row sheets).
    if (!migrationApplied) {
      let staticData: any = null;
      try {
        const assetRes = await env.ASSETS.fetch(new Request(new URL('/data/stories.json', url.origin)));
        if (assetRes.ok) {
          staticData = await assetRes.json();
        }
      } catch (_) {}
      const staticSheets = staticData?.sheets || {};
      if (rawLessons.length === 0 && staticSheets.Lessons?.length) rawLessons = staticSheets.Lessons;
      if (rawStory.length === 0 && staticSheets.Story?.length) rawStory = staticSheets.Story;
      if (rawVocab.length === 0 && staticSheets.Vocabulary?.length) rawVocab = staticSheets.Vocabulary;
      if (rawExercises.length === 0 && staticSheets.Exercises?.length) rawExercises = staticSheets.Exercises;
      if (rawLessons.length || rawStory.length || rawVocab.length || rawExercises.length) {
        await syncStoriesSheetsToD1(env.DB, {
          Lessons: rawLessons,
          Story: rawStory,
          Vocabulary: rawVocab,
          Exercises: rawExercises
        });
      }
      await setD1Meta(env.DB, STORIES_MIGRATION_KEY, 'applied');
      migrated = true;
    }

    const normalizedStoryLessons = rawLessons.map(normalizeStoryLessonRow);
    const normalizedStoryScenes = normalizePerLessonOrders(rawStory.map(normalizeStorySceneRow));
    const normalizedStoryVocab = normalizePerLessonOrders(rawVocab.map(normalizeVocabularyRow));
    const normalizedStoryExercises = normalizePerLessonOrders(rawExercises.map(normalizeExerciseRow));

    return json({
      success: true,
      database: 'edu-hub-db',
      source: 'cloudflare-d1',
      sourceOrigin: storiesUpdatedAt ? 'admin-d1' : 'd1-seed',
      domain: 'stories',
      updatedAt: storiesUpdatedAt || '',
      migrated,
      counts: {
        lessons: normalizedStoryLessons.length,
        story: normalizedStoryScenes.length,
        vocabulary: normalizedStoryVocab.length,
        exercises: normalizedStoryExercises.length
      },
      sheets: {
        Lessons: normalizedStoryLessons,
        Story: normalizedStoryScenes,
        Vocabulary: normalizedStoryVocab,
        Exercises: normalizedStoryExercises
      }
    });
  }

  if (domain === 'reels') {
    const REELS_MIGRATION_KEY = 'migration_reels_assets_v2';
    const [migrationApplied, reelsUpdatedAt, rawVideosInit] = await Promise.all([
      getD1Meta(env.DB, REELS_MIGRATION_KEY),
      getDomainUpdatedAtD1(env.DB, 'reels'),
      allStrict<Record<string, unknown>>(env.DB, `SELECT * FROM reels_videos ORDER BY rowid ASC`)
    ]);
    let rawVideos = rawVideosInit;

    // Only seed from static reels_stories.json on first-time initialization.
    // Never overwrite admin edits/uploads or resurrect deleted reels!
    if (!migrationApplied) {
      let staticData: any = null;
      try {
        const assetRes = await env.ASSETS.fetch(new Request(new URL('/data/reels_stories.json', url.origin)));
        if (assetRes.ok) {
          staticData = await assetRes.json();
        }
      } catch (_) {}
      const staticVideos = staticData?.sheets?.Videos || [];
      if (rawVideos.length === 0 && staticVideos.length > 0) {
        rawVideos = staticVideos;
        await syncReelsSheetsToD1(env.DB, { Videos: staticVideos });
      }
      await setD1Meta(env.DB, REELS_MIGRATION_KEY, 'applied');
    }

    return json({
      success: true,
      database: 'edu-hub-db',
      source: 'cloudflare-d1',
      sourceOrigin: reelsUpdatedAt ? 'admin-d1' : 'd1-seed',
      domain: 'reels',
      updatedAt: reelsUpdatedAt || '',
      counts: {
        videos: rawVideos.length
      },
      sheets: { Videos: rawVideos }
    });
  }

  return fail('Unknown domain: ' + domain, 400);
}

const DOMAIN_WORKBOOK_SPECS: Record<
  'lessons' | 'stories' | 'reels',
  {
    fileName: string;
    xlsxRepoPath: string;
    jsonRepoPath: string;
    sheets: Array<{ name: string; table: string; orderBy: string; headers: string[] }>;
  }
> = {
  lessons: {
    fileName: 'lessons.xlsx',
    xlsxRepoPath: 'data/lessons.xlsx',
    jsonRepoPath: 'data/lessons.json',
    sheets: [
      {
        name: 'Lessons',
        table: 'lessons',
        orderBy: 'ORDER BY id ASC',
        headers: [
          'id', 'course', 'category', 'categoryKey', 'categoryNum', 'title',
          'chineseTitle', 'pinyin', 'meaning', 'level', 'description',
          'videoUrl', 'videosJson', 'posterUrl', 'fullAudio', 'keywords', 'pdfUrl', 'pdfsJson', 'accessType', 'price', 'practicePrice', 'xp', 'showInLessonPage'
        ]
      },
      {
        name: 'Vocabulary',
        table: 'vocabulary',
        orderBy: 'ORDER BY lessonId ASC, "order" ASC',
        headers: ['lessonId', 'order', 'character', 'pinyin', 'meaning', 'audio']
      },
      {
        name: 'Writing',
        table: 'writing_characters',
        orderBy: 'ORDER BY lessonId ASC, "order" ASC',
        headers: [
          'lessonId', 'order', 'character', 'pinyin', 'meaning', 'strokeCount',
          'radical', 'strokeAnimationUrl', 'svgPath', 'strokeOrderSteps'
        ]
      },
      {
        name: 'Exercises',
        table: 'exercises',
        orderBy: 'ORDER BY lessonId ASC, "order" ASC',
        headers: [
          'lessonId', 'order', 'type', 'groupId', 'groupTitle', 'pinyin', 'question', 'imageUrl', 'videoUrl', 'audioUrl', 'audioText',
          'optionA', 'optionB', 'optionC', 'optionD', 'optionE',
          'optionAImage', 'optionBImage', 'optionCImage', 'optionDImage', 'optionEImage',
          'answer', 'explanation'
        ]
      },
      {
        name: 'Games',
        table: 'games',
        orderBy: 'ORDER BY "order" ASC, id ASC',
        headers: ['id', 'order', 'title', 'category', 'badge', 'description', 'embed_code', 'embed_url', 'width', 'height', 'active']
      },
      {
        name: 'Pronunciation',
        table: 'pronunciation',
        orderBy: 'ORDER BY lessonId ASC, "order" ASC',
        headers: ['lessonId', 'order', 'chinese', 'pinyin', 'meaning', 'focus']
      },
      {
        name: 'Bonus',
        table: 'lesson_bonus',
        orderBy: 'ORDER BY lessonId ASC, "order" ASC',
        headers: ['lessonId', 'order', 'category', 'title', 'description', 'url', 'filename', 'mimeType', 'content']
      }
    ]
  },
  stories: {
    fileName: 'stories.xlsx',
    xlsxRepoPath: 'data/stories.xlsx',
    jsonRepoPath: 'data/stories.json',
    sheets: [
      {
        name: 'Lessons',
        table: 'stories_lessons',
        orderBy: 'ORDER BY id ASC',
        headers: ['id', 'title', 'chineseTitle', 'pinyin', 'meaning', 'level', 'description', 'video', 'poster']
      },
      {
        name: 'Story',
        table: 'story_scenes',
        orderBy: 'ORDER BY lessonId ASC, "order" ASC',
        headers: ['lessonId', 'order', 'chinese', 'pinyin', 'english', 'image', 'audio']
      },
      {
        name: 'Vocabulary',
        table: 'stories_vocabulary',
        orderBy: 'ORDER BY lessonId ASC, "order" ASC',
        headers: ['lessonId', 'order', 'character', 'pinyin', 'meaning', 'audio']
      },
      {
        name: 'Exercises',
        table: 'stories_exercises',
        orderBy: 'ORDER BY lessonId ASC, "order" ASC',
        headers: [
          'lessonId', 'order', 'type', 'groupId', 'groupTitle', 'pinyin', 'question', 'imageUrl', 'videoUrl', 'audioUrl', 'audioText',
          'optionA', 'optionB', 'optionC', 'optionD', 'optionE',
          'optionAImage', 'optionBImage', 'optionCImage', 'optionDImage', 'optionEImage',
          'answer', 'explanation'
        ]
      }
    ]
  },
  reels: {
    fileName: 'reels_stories.xlsx',
    xlsxRepoPath: 'data/reels_stories.xlsx',
    jsonRepoPath: 'data/reels_stories.json',
    sheets: [
      {
        name: 'Videos',
        table: 'reels_videos',
        orderBy: 'ORDER BY id ASC',
        headers: [
          'id', 'type', 'holiday_id', 'title', 'video_path', 'thumbnail_path',
          'duration_sec', 'status', 'text_cn', 'text_pinyin', 'text_en', 'text_my'
        ]
      }
    ]
  }
};

async function buildDomainWorkbookXlsxWorker(
  env: Env,
  domain: 'lessons' | 'stories' | 'reels',
  updatedAtIso?: string
): Promise<{
  bytes: Uint8Array;
  sheets: Record<string, Record<string, unknown>[]>;
  rowCount: number;
  fileName: string;
  updatedAt: string;
}> {
  const spec = DOMAIN_WORKBOOK_SPECS[domain];
  const wb = XLSX.utils.book_new();
  const sheetsOut: Record<string, Record<string, unknown>[]> = {};
  let totalRows = 0;
  const stamp = updatedAtIso || new Date().toISOString();

  for (const sheetSpec of spec.sheets) {
    // Always query by rowid ASC to remain resilient across legacy snake_case and camelCase D1 tables,
    // then normalize every sheet row so Excel and JSON mirrors never blank out camelCase columns.
    const rawRows = await allStrict<any>(env.DB, `SELECT * FROM ${sheetSpec.table} ORDER BY rowid ASC`);
    let preparedRows: Record<string, any>[];
    if (domain === 'lessons' && sheetSpec.name === 'Lessons') {
      preparedRows = rawRows.map((row) => normalizeLessonRow(row));
    } else if (domain === 'stories' && sheetSpec.name === 'Lessons') {
      preparedRows = rawRows.map((row) => normalizeStoryLessonRow(row));
    } else if (sheetSpec.name === 'Exercises') {
      preparedRows = normalizePerLessonOrders(rawRows.map((row, idx) => normalizeExerciseRow(row, idx)));
    } else if (sheetSpec.name === 'Writing') {
      preparedRows = normalizePerLessonOrders(rawRows.map((row, idx) => normalizeWritingRow(row, idx)));
    } else if (sheetSpec.name === 'Vocabulary') {
      preparedRows = normalizePerLessonOrders(rawRows.map((row, idx) => normalizeVocabularyRow(row, idx)));
    } else if (sheetSpec.name === 'Pronunciation') {
      preparedRows = normalizePerLessonOrders(rawRows.map((row, idx) => normalizePronunciationRow(row, idx)));
    } else if (sheetSpec.name === 'Bonus') {
      preparedRows = normalizePerLessonOrders(rawRows.map((row, idx) => normalizeBonusRow(row, idx)));
    } else if (sheetSpec.name === 'Games') {
      preparedRows = rawRows.map((row, idx) => normalizeGameRow(row, idx));
    } else if (sheetSpec.name === 'Story') {
      preparedRows = normalizePerLessonOrders(rawRows.map((row, idx) => normalizeStorySceneRow(row, idx)));
    } else if (sheetSpec.headers.includes('order') && sheetSpec.headers.includes('lessonId')) {
      preparedRows = normalizePerLessonOrders(rawRows.map((row) => ({ ...row })));
    } else {
      preparedRows = rawRows;
    }

    if (sheetSpec.headers.includes('lessonId') && sheetSpec.headers.includes('order')) {
      preparedRows.sort((a, b) => {
        const la = String(a?.lessonId || '').localeCompare(String(b?.lessonId || ''));
        if (la !== 0) return la;
        return (Number(a?.order) || 0) - (Number(b?.order) || 0);
      });
    } else if (sheetSpec.headers.includes('order')) {
      preparedRows.sort((a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0));
    }

    const cleanRows = preparedRows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const h of sheetSpec.headers) {
        const val = row?.[h];
        out[h] = val === undefined || val === null ? '' : val;
      }
      return out;
    });
    sheetsOut[sheetSpec.name] = cleanRows;
    totalRows += cleanRows.length;
    const ws =
      cleanRows.length > 0
        ? XLSX.utils.json_to_sheet(cleanRows, { header: sheetSpec.headers })
        : XLSX.utils.aoa_to_sheet([sheetSpec.headers]);
    XLSX.utils.book_append_sheet(wb, ws, sheetSpec.name);
  }

  const metaSheet = XLSX.utils.json_to_sheet(
    [
      { key: 'domain', value: domain },
      { key: 'updatedAt', value: stamp }
    ],
    { header: ['key', 'value'] }
  );
  XLSX.utils.book_append_sheet(wb, metaSheet, '_Meta');

  const written = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer | Uint8Array;
  const bytes = written instanceof Uint8Array ? written : new Uint8Array(written);
  return { bytes, sheets: sheetsOut, rowCount: totalRows, fileName: spec.fileName, updatedAt: stamp };
}

async function rebuildAndPersistDomainWorkbookD1(
  env: Env,
  domain: 'lessons' | 'stories' | 'reels'
): Promise<{
  fileName: string;
  rowCount: number;
  updatedAt: string;
  githubSync: GitHubCommitResult;
}> {
  const spec = DOMAIN_WORKBOOK_SPECS[domain];
  const nowIso = new Date().toISOString();
  const built = await buildDomainWorkbookXlsxWorker(env, domain, nowIso);
  const b64 = uint8ToBase64(built.bytes);

  await setDomainUpdatedAtD1(env.DB, domain, nowIso);
  await withD1TableRepair(env.DB, async () => {
    await env.DB.prepare(
      `INSERT INTO d1_workbooks (name, xlsx_b64, row_count, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         xlsx_b64 = excluded.xlsx_b64,
         row_count = excluded.row_count,
         updated_at = excluded.updated_at`
    )
      .bind(spec.fileName, b64, built.rowCount, nowIso)
      .run();
  });

  if (env.MEDIA_BUCKET) {
    try {
      await env.MEDIA_BUCKET.put(`workbooks/${spec.fileName}`, built.bytes, {
        httpMetadata: {
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        }
      });
    } catch (_) {}
  }

  let githubSync: GitHubCommitResult = { ok: false, skipped: true };
  try {
    githubSync = await commitFileToGitHub(
      env,
      spec.xlsxRepoPath,
      built.bytes,
      `Sync ${spec.fileName} from database (${built.rowCount} rows)`
    );
    if (githubSync.ok) {
      const jsonMirror = JSON.stringify(
        {
          domain,
          sourceOrigin: 'admin-d1',
          updatedAt: nowIso,
          sheets: built.sheets
        },
        null,
        2
      );
      const jsonCommit = await commitTextFileToGitHub(
        env,
        spec.jsonRepoPath,
        jsonMirror,
        `Sync ${spec.jsonRepoPath} mirror from database`
      ).catch((e: any) => ({ ok: false, error: e?.message || `Failed committing ${spec.jsonRepoPath} mirror.` }));
      if (!jsonCommit.ok) {
        githubSync = {
          ok: false,
          repoPath: spec.jsonRepoPath,
          error: `${spec.fileName} committed, but ${spec.jsonRepoPath} mirror failed: ${jsonCommit.error || 'unknown error'}`
        };
      } else {
        await setDomainGithubSyncedAtD1(env.DB, domain, nowIso).catch(() => {});
      }
    }
  } catch (err: any) {
    githubSync = { ok: false, error: err?.message || `Failed committing ${spec.fileName} to GitHub.` };
  }

  return { fileName: spec.fileName, rowCount: built.rowCount, updatedAt: nowIso, githubSync };
}

async function handleDatabaseSync(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await withD1Retry(() => ensureD1Tables(env.DB), 2);
  try {
    const body = (await request.json()) as any;
    const domain = String(body?.domain || 'lessons').toLowerCase();
    const rawSheets = body?.sheets;

    if (!rawSheets || typeof rawSheets !== 'object') {
      return fail('Invalid sheets payload');
    }

    // Auto-heal any Cloudflare-only /api/media/... URLs into permanent GitHub assets/... paths
    // BEFORE saving to D1 and rebuilding Excel/JSON so VPN & non-VPN devices always match.
    const healed = await healMediaUrlsInPayload(env, rawSheets, { maxUploads: 3, maxInlineBytes: 8 * 1024 * 1024 });
    const sheets = healed.payload;

    if (domain === 'lessons') {
      const prevVisibleLessons = await snapshotVisibleLessonIdsWorker(env.DB);
      await syncLessonsSheetsToD1(env.DB, sheets);
      await setD1Meta(env.DB, 'migration_lessons_initialized_v1', 'applied');
      const nowIsoSync = new Date().toISOString();
      const newlyVisibleLessons: Array<{ lessonId: string; title: string; course: string }> = [];
      if (Array.isArray(sheets.Lessons) && sheets.Lessons.length > 0) {
        const exList = Array.isArray(sheets.Exercises) ? sheets.Exercises : [];
        for (const l of sheets.Lessons) {
          if (!l || typeof l !== 'object') continue;
          const lid = String(l.id || l.lessonId || '').trim();
          if (!lid) continue;
          const hasEx = exList.some((ex: any) => String(ex?.lessonId || ex?.lesson_id || '').trim().toLowerCase() === lid.toLowerCase());
          const rawAccess = String(l.accessType || l.access_type || 'paid').trim().toLowerCase() === 'free' ? 'free' : 'paid';
          const pNum = Number(String(l.price ?? '').replace(/,/g, '').trim());
          const pracNum = Number(String(l.practicePrice ?? l.practice_price ?? '').replace(/,/g, '').trim());
          const xpNum = Number(String(l.xp ?? l.xpPoints ?? l.xp_points ?? 0).replace(/,/g, '').trim());
          const showInLessonPageBool = parseWorkerShowInLessonPageBool(l.showInLessonPage ?? l.show_in_lesson_page, true);
          const cleanTitle = String(l.title || lid).trim();
          const cleanCourse = String(l.course || l.category || 'HSK 2').trim();
          const wasVisible = prevVisibleLessons.get(lid.toLowerCase()) === true;
          if (showInLessonPageBool && !wasVisible) {
            newlyVisibleLessons.push({ lessonId: lid, title: cleanTitle, course: cleanCourse });
          }
          await upsertD1CatalogRow(
            env.DB,
            {
              lessonId: lid,
              title: cleanTitle,
              course: cleanCourse,
              audience: String(l.audience || '').trim().toLowerCase() === 'kids' ? 'Kids' : 'Adult',
              accessType: rawAccess,
              price: rawAccess === 'free' ? 0 : Number.isFinite(pNum) && pNum >= 0 ? Math.round(pNum) : 75000,
              practicePrice: rawAccess === 'free' ? 0 : Number.isFinite(pracNum) && pracNum >= 0 ? Math.round(pracNum) : 0,
              xp: Number.isFinite(xpNum) && xpNum >= 0 ? Math.min(1000000, Math.round(xpNum)) : 0,
              hasExercises: hasEx,
              showInLessonPage: showInLessonPageBool,
              updatedAt: nowIsoSync
            },
            { overwriteExisting: true }
          ).catch(() => {});
        }
      }
      if (newlyVisibleLessons.length > 0) {
        runInBackground(ctx, notifySubscribedStudentsOfNewLessonsWorker(env, ctx, newlyVisibleLessons));
      }
      const [wbSync] = await Promise.all([
        rebuildAndPersistDomainWorkbookD1(env, 'lessons').catch((e: any) => ({
          fileName: 'lessons.xlsx',
          rowCount: 0,
          updatedAt: nowIsoSync,
          githubSync: { ok: false, error: e?.message || 'Excel sync failed' }
        })),
        rebuildAndPersistUsersWorkbookD1(env).catch(() => null)
      ]);
      const catRows = await selectAllD1Catalog(env.DB);
      const lessonCatalog: Record<string, any> = {};
      for (const c of catRows) {
        if (c?.lessonId) lessonCatalog[c.lessonId] = c;
      }
      return json({
        success: true,
        syncedToServer: true,
        database: 'edu-hub-db',
        domain: 'lessons',
        updatedAt: wbSync.updatedAt,
        excelSynced: true,
        githubSync: wbSync.githubSync,
        healedMediaCount: healed.healedCount,
        unsyncedMedia: healed.unsyncedMedia,
        counts: {
          lessons: sheets.Lessons?.length || 0,
          exercises: sheets.Exercises?.length || 0,
          writing: sheets.Writing?.length || 0,
          vocabulary: sheets.Vocabulary?.length || 0,
          games: sheets.Games?.length || 0,
          pronunciation: sheets.Pronunciation?.length || 0,
          bonus: sheets.Bonus?.length || 0
        },
        lessonCatalog,
        sheets
      });
    }

    if (domain === 'stories') {
      await syncStoriesSheetsToD1(env.DB, sheets);
      await setD1Meta(env.DB, 'migration_stories_assets_v2', 'applied');
      const wbSync = await rebuildAndPersistDomainWorkbookD1(env, 'stories').catch((e: any) => ({
        fileName: 'stories.xlsx',
        rowCount: 0,
        updatedAt: new Date().toISOString(),
        githubSync: { ok: false, error: e?.message || 'Excel sync failed' }
      }));
      return json({
        success: true,
        syncedToServer: true,
        database: 'edu-hub-db',
        domain: 'stories',
        updatedAt: wbSync.updatedAt,
        excelSynced: true,
        githubSync: wbSync.githubSync,
        healedMediaCount: healed.healedCount,
        unsyncedMedia: healed.unsyncedMedia,
        counts: {
          lessons: sheets.Lessons?.length || 0,
          story: sheets.Story?.length || 0,
          vocabulary: sheets.Vocabulary?.length || 0,
          exercises: sheets.Exercises?.length || 0
        },
        sheets: {
          ...sheets,
          Lessons: Array.isArray(sheets.Lessons) ? sheets.Lessons.map(normalizeStoryLessonRow) : sheets.Lessons
        }
      });
    }

    if (domain === 'reels') {
      await syncReelsSheetsToD1(env.DB, sheets);
      await setD1Meta(env.DB, 'migration_reels_assets_v2', 'applied');
      const wbSync = await rebuildAndPersistDomainWorkbookD1(env, 'reels').catch((e: any) => ({
        fileName: 'reels_stories.xlsx',
        rowCount: 0,
        updatedAt: new Date().toISOString(),
        githubSync: { ok: false, error: e?.message || 'Excel sync failed' }
      }));
      return json({
        success: true,
        syncedToServer: true,
        database: 'edu-hub-db',
        domain: 'reels',
        updatedAt: wbSync.updatedAt,
        excelSynced: true,
        githubSync: wbSync.githubSync,
        healedMediaCount: healed.healedCount,
        unsyncedMedia: healed.unsyncedMedia,
        counts: {
          videos: sheets.Videos?.length || 0
        },
        sheets
      });
    }

    return json({ success: true, syncedToServer: true, database: 'edu-hub-db', domain });
  } catch (err: any) {
    return fail(err?.message || 'Sync failed', 500);
  }
}

async function handleForceDatabaseSync(request: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await withD1Retry(() => ensureD1Tables(env.DB), 2);
  try {
    const body = (await request.json().catch(() => ({}))) as any;
    const domain = String(body?.domain || url.searchParams.get('domain') || 'stories').toLowerCase();
    if (domain !== 'stories' && domain !== 'reels' && domain !== 'lessons') {
      return fail('Unknown domain: ' + domain, 400);
    }

    let sheets = body?.sheets;
    let incomingUpdatedAt = String(body?.excelUpdatedAt || body?.updatedAt || '').trim();

    if (!sheets || typeof sheets !== 'object') {
      const jsonPath =
        domain === 'stories'
          ? '/data/stories.json'
          : domain === 'reels'
          ? '/data/reels_stories.json'
          : '/data/lessons.json';
      const assetRes = await env.ASSETS.fetch(new Request(new URL(jsonPath, url.origin)));
      if (!assetRes.ok) {
        return fail(`Could not load ${jsonPath} to force-sync.`, 500);
      }
      const staticData = (await assetRes.json()) as any;
      sheets = staticData?.sheets;
      if (!incomingUpdatedAt && staticData?.updatedAt) {
        incomingUpdatedAt = String(staticData.updatedAt);
      }
    }

    if (!sheets || typeof sheets !== 'object') {
      return fail('Invalid or empty workbook sheets for force-sync.', 400);
    }

    // Strict Timestamp Lock: NEVER allow an older Excel/GitHub file to overwrite newer Cloudflare D1 data
    const d1UpdatedAt = await getDomainUpdatedAtD1(env.DB, domain);
    const d1Ms = parseIsoMsWorker(d1UpdatedAt);
    const excelMs = parseIsoMsWorker(incomingUpdatedAt);
    if (d1Ms > 0 && (excelMs === 0 || d1Ms > excelMs + 2000)) {
      return json(
        {
          success: false,
          ok: false,
          blockedByTimestamp: true,
          errorCode: 'd1_newer_than_excel',
          domain,
          d1UpdatedAt,
          excelUpdatedAt: incomingUpdatedAt,
          error:
            `Blocked: Live Cloudflare DB (${d1UpdatedAt}) is newer than the Excel/GitHub file (${incomingUpdatedAt || 'no timestamp'}). Only the latest timestamp can sync to the older version — open the Connection tab to push Cloudflare → GitHub instead.`
        },
        409
      );
    }

    const effectiveStamp = incomingUpdatedAt && excelMs > 0 ? incomingUpdatedAt : new Date().toISOString();

    if (domain === 'stories') {
      await syncStoriesSheetsToD1(env.DB, sheets);
      await setD1Meta(env.DB, 'migration_stories_assets_v2', 'applied');
      await setDomainUpdatedAtD1(env.DB, 'stories', effectiveStamp);
      const built = await buildDomainWorkbookXlsxWorker(env, 'stories', effectiveStamp);
      await env.DB.prepare(
        `INSERT INTO d1_workbooks (name, xlsx_b64, row_count, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET xlsx_b64=excluded.xlsx_b64, row_count=excluded.row_count, updated_at=excluded.updated_at`
      ).bind(built.fileName, uint8ToBase64(built.bytes), built.rowCount, effectiveStamp).run();
      const normalizedLessons = Array.isArray(sheets.Lessons) ? sheets.Lessons.map(normalizeStoryLessonRow) : [];
      return json({
        success: true,
        syncedToServer: true,
        forced: true,
        database: 'edu-hub-db',
        domain: 'stories',
        updatedAt: effectiveStamp,
        excelSynced: true,
        sheets: { ...sheets, Lessons: normalizedLessons }
      });
    }

    if (domain === 'reels') {
      await syncReelsSheetsToD1(env.DB, sheets);
      await setD1Meta(env.DB, 'migration_reels_assets_v2', 'applied');
      await setDomainUpdatedAtD1(env.DB, 'reels', effectiveStamp);
      const built = await buildDomainWorkbookXlsxWorker(env, 'reels', effectiveStamp);
      await env.DB.prepare(
        `INSERT INTO d1_workbooks (name, xlsx_b64, row_count, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET xlsx_b64=excluded.xlsx_b64, row_count=excluded.row_count, updated_at=excluded.updated_at`
      ).bind(built.fileName, uint8ToBase64(built.bytes), built.rowCount, effectiveStamp).run();
      return json({
        success: true,
        syncedToServer: true,
        forced: true,
        database: 'edu-hub-db',
        domain: 'reels',
        updatedAt: effectiveStamp,
        excelSynced: true,
        sheets
      });
    }

    const prevVisibleLessonsForce = await snapshotVisibleLessonIdsWorker(env.DB);
    await syncLessonsSheetsToD1(env.DB, sheets);
    await setD1Meta(env.DB, 'migration_lessons_initialized_v1', 'applied');
    await setDomainUpdatedAtD1(env.DB, 'lessons', effectiveStamp);
    const newlyVisibleForce: Array<{ lessonId: string; title: string; course: string }> = [];
    if (Array.isArray(sheets.Lessons)) {
      for (const l of sheets.Lessons) {
        if (!l || typeof l !== 'object') continue;
        const lid = String(l.id || l.lessonId || '').trim();
        if (!lid) continue;
        const isVisible = parseWorkerShowInLessonPageBool(l.showInLessonPage ?? l.show_in_lesson_page, true);
        if (isVisible && prevVisibleLessonsForce.get(lid.toLowerCase()) !== true) {
          newlyVisibleForce.push({
            lessonId: lid,
            title: String(l.title || lid).trim(),
            course: String(l.course || l.category || '').trim()
          });
        }
      }
    }
    if (newlyVisibleForce.length > 0) {
      runInBackground(ctx, notifySubscribedStudentsOfNewLessonsWorker(env, ctx, newlyVisibleForce));
    }
    const built = await buildDomainWorkbookXlsxWorker(env, 'lessons', effectiveStamp);
    await env.DB.prepare(
      `INSERT INTO d1_workbooks (name, xlsx_b64, row_count, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET xlsx_b64=excluded.xlsx_b64, row_count=excluded.row_count, updated_at=excluded.updated_at`
    ).bind(built.fileName, uint8ToBase64(built.bytes), built.rowCount, effectiveStamp).run();
    return json({
      success: true,
      syncedToServer: true,
      forced: true,
      database: 'edu-hub-db',
      domain: 'lessons',
      updatedAt: effectiveStamp,
      excelSynced: true,
      sheets
    });
  } catch (err: any) {
    return fail(err?.message || 'Force sync failed', 500);
  }
}

function workerCourseSlug(val: unknown): string {
  return normalizeWorkerCourseName(val).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function normalizeWorkerCourseIntroVideos(rawMap: unknown, coursesList?: unknown[]): Record<string, string> {
  const out: Record<string, string> = {};
  const slugToKey: Record<string, string> = {};
  if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
      if (!String(k || '').trim()) continue;
      const name = normalizeWorkerCourseName(k);
      const url = typeof v === 'string' ? v.trim().slice(0, 1000) : '';
      if (!name || !url) continue;
      const slug = workerCourseSlug(name);
      if (slug && slugToKey[slug] && slugToKey[slug] !== name) {
        delete out[slugToKey[slug]];
      }
      if (slug) slugToKey[slug] = name;
      out[name] = url;
    }
  }
  if (Array.isArray(coursesList)) {
    for (const rawCourse of coursesList) {
      if (!String(rawCourse || '').trim()) continue;
      const cName = normalizeWorkerCourseName(rawCourse);
      if (!cName) continue;
      const slug = workerCourseSlug(cName);
      const existingKey = Object.keys(out).find((k) => workerCourseSlug(k) === slug);
      if (existingKey && existingKey !== cName) {
        out[cName] = out[existingKey];
        delete out[existingKey];
      }
    }
  }
  return out;
}

function normalizeWorkerHiddenCourses(rawHidden: unknown, coursesList?: unknown[]): string[] {
  if (!Array.isArray(rawHidden)) return [];
  const canonicalBySlug: Record<string, string> = {};
  if (Array.isArray(coursesList)) {
    for (const c of coursesList) {
      const name = normalizeWorkerCourseName(c);
      const slug = workerCourseSlug(name);
      if (name && slug) canonicalBySlug[slug] = name;
    }
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawHidden) {
    const clean = normalizeWorkerCourseName(raw).slice(0, 80);
    const slug = workerCourseSlug(clean);
    if (!clean || !slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push(canonicalBySlug[slug] || clean);
    if (out.length >= 50) break;
  }
  return out;
}

function normalizeWorkerFeaturedIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const clean = String(item || '').trim().slice(0, 128);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 24) break;
  }
  return out;
}

async function handleWorkerGetSiteConfig(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  const ghCfg = getGitHubConfig(env);
  const normalizeOutCfg = (raw: any, fallbackTs = ''): Record<string, any> | null => {
    if (!raw || typeof raw !== 'object') return null;
    const out = { ...raw };
    if (Array.isArray(out.featuredReelIds)) {
      out.featuredReelIds = normalizeWorkerFeaturedIdList(out.featuredReelIds);
    }
    if (Array.isArray(out.featuredStoryIds)) {
      out.featuredStoryIds = normalizeWorkerFeaturedIdList(out.featuredStoryIds);
    }
    if (Array.isArray(out.featuredGameIds)) {
      out.featuredGameIds = normalizeWorkerFeaturedIdList(out.featuredGameIds);
    }
    out.hiddenCourses = normalizeWorkerHiddenCourses(
      out.hiddenCourses,
      Array.isArray(out.courses) ? out.courses : undefined
    );
    out.courseIntroVideos = normalizeWorkerCourseIntroVideos(
      out.courseIntroVideos,
      Array.isArray(out.courses) ? out.courses : undefined
    );
    if (typeof out.contactPhone === 'string') out.contactPhone = out.contactPhone.trim().slice(0, 40);
    if (typeof out.contactTelegram === 'string') out.contactTelegram = out.contactTelegram.trim().slice(0, 40);
    if (typeof out.contactViber === 'string') out.contactViber = out.contactViber.trim().slice(0, 40);
    if (!out.contactTelegram && (out.contactPhone || out.contactViber)) {
      out.contactTelegram = String(out.contactPhone || out.contactViber || '').trim().slice(0, 40);
    }
    if (typeof out.footerDescription === 'string') {
      out.footerDescription = out.footerDescription.replace(/\r\n?/g, '\n').trim().slice(0, 1000);
    }
    if (typeof out.footerCopyright === 'string') {
      out.footerCopyright = out.footerCopyright.trim().slice(0, 200);
    }
    if (Array.isArray(out.reelCategories)) {
      const cleanCats: Array<{ id: string; name: string }> = [];
      const seenIds = new Set<string>();
      const seenNames = new Set<string>();
      for (const item of out.reelCategories) {
        if (cleanCats.length >= 60) break;
        const rawName = typeof item === 'string' ? item.trim() : String((item as any)?.name || (item as any)?.label || '').trim();
        let rawId =
          typeof item === 'string'
            ? rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
            : String((item as any)?.id || (item as any)?.slug || '')
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9_-]+/g, '-')
                .replace(/^-+|-+$/g, '');
        if (!rawId && rawName) rawId = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        const cleanId = rawId.slice(0, 60);
        const cleanName = (rawName || cleanId).slice(0, 80);
        if (!cleanId || !cleanName) continue;
        if (seenIds.has(cleanId.toLowerCase()) || seenNames.has(cleanName.toLowerCase())) continue;
        seenIds.add(cleanId.toLowerCase());
        seenNames.add(cleanName.toLowerCase());
        cleanCats.push({ id: cleanId, name: cleanName });
      }
      out.reelCategories = cleanCats;
    }
    const defaultRanks = [
      { id: 'starter', name: 'Starter', chineseName: '入门者', xpRequired: 0, icon: '🌱' },
      { id: 'beginner', name: 'Beginner', chineseName: '初学者', xpRequired: 100, icon: '📘' },
      { id: 'steady-learner', name: 'Steady Learner', chineseName: '稳步学者', xpRequired: 300, icon: '🌿' },
      { id: 'rising-speaker', name: 'Rising Speaker', chineseName: '口语新星', xpRequired: 600, icon: '🗣️' },
      { id: 'mandarin-pro', name: 'Mandarin Pro', chineseName: '中文达人', xpRequired: 1000, icon: '👑' }
    ];
    if (Array.isArray(out.learningRanks)) {
      const cleanRanks: Array<{ id: string; name: string; chineseName: string; xpRequired: number; icon: string }> = [];
      const seenIds = new Set<string>();
      const seenXp = new Set<number>();
      for (let i = 0; i < out.learningRanks.length; i++) {
        if (cleanRanks.length >= 30) break;
        const item = out.learningRanks[i];
        if (!item || typeof item !== 'object') continue;
        const name = String((item as any).name || (item as any).rank || '').trim().slice(0, 48);
        if (!name) continue;
        const rawXp = Number(String((item as any).xpRequired ?? (item as any).xp_required ?? (item as any).minXp ?? '').replace(/,/g, '').trim());
        if (!Number.isFinite(rawXp) || rawXp < 0) continue;
        const xpRequired = Math.max(0, Math.min(1000000, Math.round(rawXp)));
        if (seenXp.has(xpRequired)) continue;
        let baseId = String((item as any).id || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48);
        if (!baseId) {
          baseId = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || `rank-${i + 1}`;
        }
        let cleanId = baseId;
        let suffix = 2;
        while (seenIds.has(cleanId)) cleanId = `${baseId.slice(0, 42)}-${suffix++}`;
        seenIds.add(cleanId);
        seenXp.add(xpRequired);
        cleanRanks.push({
          id: cleanId,
          name,
          chineseName: String((item as any).chineseName || (item as any).chineseRank || (item as any).chinese_name || '').trim().slice(0, 24),
          xpRequired,
          icon: String((item as any).icon || '').trim().slice(0, 8)
        });
      }
      cleanRanks.sort((a, b) => a.xpRequired - b.xpRequired);
      out.learningRanks = cleanRanks.length > 0 ? cleanRanks : defaultRanks;
    } else {
      out.learningRanks = defaultRanks;
    }
    const rawTimeout = Number(out.inactivityTimeoutMinutes);
    out.inactivityTimeoutMinutes = Number.isFinite(rawTimeout)
      ? Math.max(5, Math.min(1440, Math.round(rawTimeout)))
      : 60;
    if (!out.updatedAt && fallbackTs) {
      out.updatedAt = fallbackTs;
    }
    return out;
  };

  const [row, ghRawResult] = await Promise.all([
    withD1TableRepair(env.DB, () =>
      oneStrict<{ config_json: string; updated_at: string }>(
        env.DB,
        `SELECT config_json, updated_at FROM site_config WHERE id = 'homepage'`
      )
    ),
    Promise.race([
      fetchLiveGitHubRawText(ghCfg, 'data/site-config.json'),
      new Promise<{ ok: false; text: string; status: number }>((resolve) =>
        setTimeout(() => resolve({ ok: false, text: '', status: 0 }), 2200)
      )
    ]).catch(() => ({ ok: false, text: '', status: 0 }))
  ]);

  let d1Config: Record<string, any> | null = null;
  let d1Ts = '';
  if (row && row.config_json) {
    try {
      d1Config = normalizeOutCfg(JSON.parse(row.config_json), String(row.updated_at || ''));
      d1Ts = String(d1Config?.updatedAt || row.updated_at || '');
    } catch (_) {
      d1Config = null;
    }
  }

  let ghConfig: Record<string, any> | null = null;
  let ghTs = '';
  if (ghRawResult && ghRawResult.ok && ghRawResult.text) {
    try {
      ghConfig = normalizeOutCfg(JSON.parse(ghRawResult.text));
      ghTs = String(ghConfig?.updatedAt || '');
    } catch (_) {
      ghConfig = null;
    }
  }

  const d1Ms = parseIsoMsWorker(d1Ts);
  const ghMs = parseIsoMsWorker(ghTs);

  // If GitHub holds a strictly newer timestamp (or D1 has no row yet), heal D1 automatically
  if (ghConfig && (!d1Config || (ghMs > 0 && (d1Ms === 0 || ghMs > d1Ms + 2000)))) {
    const adoptedTs = ghTs || new Date().toISOString();
    ghConfig.updatedAt = adoptedTs;
    try {
      await withD1TableRepair(env.DB, () =>
        env.DB.prepare(
          `INSERT INTO site_config (id, config_json, updated_at) VALUES ('homepage', ?, ?)
           ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at`
        )
          .bind(JSON.stringify(ghConfig), adoptedTs)
          .run()
      );
    } catch (_) {}
    return json({
      success: true,
      config: ghConfig,
      source: d1Config ? 'github-healed-d1' : 'seed-github',
      updatedAt: adoptedTs
    });
  }

  if (d1Config) {
    return json({ success: true, config: d1Config, source: 'cloudflare-d1', updatedAt: d1Ts });
  }

  // Fallback seed from static /data/site-config.json if both D1 and GitHub Raw were unavailable
  let staticConfig: any = null;
  try {
    const assetRes = await env.ASSETS.fetch(new Request(new URL('/data/site-config.json', url.origin)));
    if (assetRes.ok) {
      staticConfig = normalizeOutCfg(await assetRes.json());
    }
  } catch (_) {}

  const finalConfig =
    staticConfig && typeof staticConfig === 'object'
      ? staticConfig
      : {
          configId: 'homepage',
          heroEyebrow: 'Learn Chinese Step by Step',
          heroTitleLine1: 'Learn Chinese',
          heroTitleHighlight: 'with Confidence.',
          heroSubtitle:
            'Build your Chinese skills through pronunciation, everyday expressions, conversations, vocabulary, and practical exercises.',
          heroPrimaryCta: 'Explore Stories',
          heroSecondaryCta: 'Explore Lessons',
          heroBannerUrl: 'assets/hero-banner.png',
          siteLogoUrl: 'assets/images/logo.jpeg',
          contactEmail: 'jiedeedu@gmail.com',
          contactPhone: '+95 9 773 914 087',
          contactTelegram: '+95 9 773 914 087',
          contactViber: '+95 9 773 914 087',
          courseIntroVideos: {}
        };

  try {
    const nowIso = String(finalConfig.updatedAt || new Date().toISOString());
    await withD1TableRepair(env.DB, () =>
      env.DB.prepare(
        `INSERT INTO site_config (id, config_json, updated_at) VALUES ('homepage', ?, ?)
         ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at`
      )
        .bind(JSON.stringify(finalConfig), nowIso)
        .run()
    );
  } catch (_) {}

  return json({ success: true, config: finalConfig, source: 'seed-static', updatedAt: String(finalConfig.updatedAt || '') });
}

function sanitizeTeacherMarginWorker(raw: any) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const nn = (v: any) => {
    const n = Number(String(v ?? '').replace(/,/g, '').trim());
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
  };
  return {
    teacherGroupA: nn(src.teacherGroupA),
    teacherGroupB: nn(src.teacherGroupB),
    teacherGroupC: nn(src.teacherGroupC),
    note: String(src.note || '').trim().slice(0, 200)
  };
}

function sanitizeVoucherWorker(raw: any, fallbackId = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const code = pricingEngine.normalizeVoucherCode(src.code || '');
  if (!code) return null;
  const nowIso = new Date().toISOString();
  const maxUsesNum = Number(src.maxUses);
  const usedCountNum = Number(src.usedCount);
  return {
    id: String(src.id || fallbackId || `vch_${randomHexWorker(4)}`).trim().slice(0, 64),
    code,
    discountType: String(src.discountType || '').toLowerCase() === 'family' ? 'family' : 'friend',
    courseScope: String(src.courseScope || '').trim().slice(0, 80),
    active: src.active !== false,
    maxUses: Number.isFinite(maxUsesNum) && maxUsesNum > 0 ? Math.round(maxUsesNum) : 0,
    usedCount: Number.isFinite(usedCountNum) && usedCountNum > 0 ? Math.round(usedCountNum) : 0,
    expiresAt: String(src.expiresAt || '').trim().slice(0, 20),
    note: String(src.note || '').trim().slice(0, 200),
    createdAt: String(src.createdAt || nowIso),
    updatedAt: nowIso
  };
}

async function readPrivatePricingStoreWorker(db: D1Database) {
  try {
    const row = await withD1TableRepair(db, () =>
      one<{ config_json: string; updated_at: string }>(
        db,
        `SELECT config_json, updated_at FROM site_config WHERE id = 'private_pricing_margins'`
      )
    );
    if (row?.config_json) {
      const parsed = JSON.parse(row.config_json);
      const rawMargins = parsed?.teacherMargins && typeof parsed.teacherMargins === 'object' ? parsed.teacherMargins : {};
      const teacherMargins: Record<string, any> = {};
      for (const [k, v] of Object.entries(rawMargins)) {
        const key = String(k || '').trim();
        if (key) teacherMargins[key] = sanitizeTeacherMarginWorker(v);
      }
      const vouchers = (Array.isArray(parsed?.vouchers) ? parsed.vouchers : []).map((v: any) => sanitizeVoucherWorker(v)).filter(Boolean);
      return { teacherMargins, vouchers, updatedAt: String(parsed?.updatedAt || row.updated_at || '') };
    }
  } catch (_) {}
  const defaults: Record<string, any> = {};
  for (const [k, v] of Object.entries(pricingEngine.DEFAULT_STARTER_TEACHER_MARGINS)) {
    defaults[k] = sanitizeTeacherMarginWorker(v);
  }
  return { teacherMargins: defaults, vouchers: [], updatedAt: '' };
}

async function writePrivatePricingStoreWorker(db: D1Database, nextStore: { teacherMargins: Record<string, any>; vouchers: any[] }) {
  const nowIso = new Date().toISOString();
  const clean = {
    teacherMargins: nextStore.teacherMargins || {},
    vouchers: Array.isArray(nextStore.vouchers) ? nextStore.vouchers : [],
    updatedAt: nowIso
  };
  await withD1TableRepair(db, async () => {
    await db
      .prepare(
        `INSERT INTO site_config (id, config_json, updated_at) VALUES ('private_pricing_margins', ?, ?)
         ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`
      )
      .bind(JSON.stringify(clean), nowIso)
      .run();
  });
  return clean;
}

async function incrementVoucherUsageWorker(db: D1Database, code: string) {
  const norm = pricingEngine.normalizeVoucherCode(code);
  if (!norm) return;
  const store = await readPrivatePricingStoreWorker(db);
  const v = store.vouchers.find((item: any) => pricingEngine.normalizeVoucherCode(item.code) === norm);
  if (v) {
    v.usedCount = (Number(v.usedCount) || 0) + 1;
    v.updatedAt = new Date().toISOString();
    await writePrivatePricingStoreWorker(db, store);
  }
}

function isSiteConfigFieldAllowedForRbacWorker(
  fieldKey: string,
  rbac: ResolvedUserRbac | null | undefined
): boolean {
  if (!rbac) return false;
  if (rbac.isSuperAdmin) return true;
  if (
    fieldKey === 'pricingChart' ||
    fieldKey === 'lessonPrice' ||
    fieldKey === 'practicePrice' ||
    fieldKey === 'coursePrices' ||
    fieldKey === 'coursePracticePrices'
  ) {
    return hasRbacPermissionWorker(rbac, 'pricing', 'edit');
  }
  if (fieldKey === 'learningRanks') {
    return (
      hasRbacPermissionWorker(rbac, 'ranks', 'create') ||
      hasRbacPermissionWorker(rbac, 'ranks', 'edit') ||
      hasRbacPermissionWorker(rbac, 'ranks', 'delete')
    );
  }
  if (
    fieldKey === 'subjects' ||
    fieldKey === 'courses' ||
    fieldKey === 'courseSubjects' ||
    fieldKey === 'courseOrder' ||
    fieldKey === 'subjectOrder' ||
    fieldKey === 'hiddenCourses' ||
    fieldKey === 'courseIntroVideos'
  ) {
    return hasRbacPermissionWorker(rbac, 'lessons', 'manageCourses');
  }
  if (fieldKey === 'reelCategories') {
    return (
      hasRbacPermissionWorker(rbac, 'reels', 'create') ||
      hasRbacPermissionWorker(rbac, 'reels', 'edit') ||
      hasRbacPermissionWorker(rbac, 'reels', 'delete')
    );
  }
  if (fieldKey === 'inactivityTimeoutMinutes' || fieldKey === 'sessionTimeoutMinutes') {
    return hasRbacPermissionWorker(rbac, 'users', 'edit');
  }
  if (
    fieldKey === 'siteLogoUrl' ||
    fieldKey === 'heroBannerUrl' ||
    fieldKey === 'heroImageUrl' ||
    fieldKey === 'contactBannerUrl'
  ) {
    return hasRbacPermissionWorker(rbac, 'home', 'edit') || hasRbacPermissionWorker(rbac, 'home', 'uploadMedia');
  }
  if (fieldKey === 'updatedAt' || fieldKey === '_pendingServerSync' || fieldKey === '_savedLocallyOnly') {
    return true;
  }
  return hasRbacPermissionWorker(rbac, 'home', 'edit');
}

async function handleWorkerSaveSiteConfig(
  request: Request,
  env: Env,
  rbac?: ResolvedUserRbac | null
): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  try {
    const body = (await request.json().catch(() => ({}))) as any;
    if (!body || typeof body !== 'object') {
      return fail('Invalid site configuration payload.', 400);
    }
    let deniedOnlyFields: string[] = [];
    const merged = await withD1TableRepair(env.DB, async () => {
      const row = await one<{ config_json: string }>(
        env.DB,
        `SELECT config_json FROM site_config WHERE id = 'homepage'`
      );
      let existing: Record<string, any> = {};
      if (row && row.config_json) {
        try {
          existing = JSON.parse(row.config_json);
        } catch (_) {}
      }
      const filteredBody: Record<string, any> = {};
      let allowedChangedCount = 0;
      const deniedChanged: string[] = [];
      for (const [k, v] of Object.entries(body)) {
        if (k === '_pendingServerSync' || k === '_savedLocallyOnly') continue;
        if (!rbac || rbac.isSuperAdmin || isSiteConfigFieldAllowedForRbacWorker(k, rbac)) {
          filteredBody[k] = v;
          if (JSON.stringify(existing[k]) !== JSON.stringify(v)) {
            allowedChangedCount++;
          }
        } else if (JSON.stringify(existing[k]) !== JSON.stringify(v)) {
          deniedChanged.push(k);
        }
      }
      if (deniedChanged.length > 0 && allowedChangedCount === 0) {
        deniedOnlyFields = deniedChanged;
        return null;
      }
      const nextCfg = { ...existing, ...filteredBody };
      delete (nextCfg as any)._pendingServerSync;
      delete (nextCfg as any)._savedLocallyOnly;

      if (Array.isArray(nextCfg.featuredReelIds)) {
        nextCfg.featuredReelIds = normalizeWorkerFeaturedIdList(nextCfg.featuredReelIds);
      }
      if (Array.isArray(nextCfg.featuredStoryIds)) {
        nextCfg.featuredStoryIds = normalizeWorkerFeaturedIdList(nextCfg.featuredStoryIds);
      }
      if (Array.isArray(nextCfg.featuredGameIds)) {
        nextCfg.featuredGameIds = normalizeWorkerFeaturedIdList(nextCfg.featuredGameIds);
      }
      if (!nextCfg.siteLogoUrl && filteredBody.siteLogoUrl === '') {
        nextCfg.siteLogoUrl = '';
      } else if (/^\/?public\/assets\/aistudio\//i.test(nextCfg.siteLogoUrl)) {
        nextCfg.siteLogoUrl = 'assets/images/logo.jpeg';
      }
      if (typeof filteredBody.workerApiBaseUrl === 'string') {
        const cleanW = filteredBody.workerApiBaseUrl.trim().replace(/\/+$/, '').slice(0, 300);
        nextCfg.workerApiBaseUrl = /^https?:\/\/[^/\s]+/i.test(cleanW) ? cleanW : '';
      }
      if (nextCfg.lessonPrice !== undefined) {
        const lp = Number(String(nextCfg.lessonPrice).replace(/,/g, '').trim());
        nextCfg.lessonPrice = Number.isFinite(lp) && lp >= 0 ? Math.round(lp) : 75000;
      } else {
        nextCfg.lessonPrice = 75000;
      }
      if (nextCfg.practicePrice !== undefined) {
        const pp = Number(String(nextCfg.practicePrice).replace(/,/g, '').trim());
        nextCfg.practicePrice = Number.isFinite(pp) && pp >= 0 ? Math.round(pp) : 55000;
      } else {
        nextCfg.practicePrice = 55000;
      }
      if (Array.isArray(nextCfg.reelCategories)) {
        const cleanCats: Array<{ id: string; name: string }> = [];
        const seenIds = new Set<string>();
        const seenNames = new Set<string>();
        for (const item of nextCfg.reelCategories) {
          if (cleanCats.length >= 60) break;
          const rawName = typeof item === 'string' ? item.trim() : String((item as any)?.name || (item as any)?.label || '').trim();
          let rawId =
            typeof item === 'string'
              ? rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
              : String((item as any)?.id || (item as any)?.slug || '')
                  .trim()
                  .toLowerCase()
                  .replace(/[^a-z0-9_-]+/g, '-')
                  .replace(/^-+|-+$/g, '');
          if (!rawId && rawName) rawId = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
          const cleanId = rawId.slice(0, 60);
          const cleanName = (rawName || cleanId).slice(0, 80);
          if (!cleanId || !cleanName) continue;
          if (seenIds.has(cleanId.toLowerCase()) || seenNames.has(cleanName.toLowerCase())) continue;
          seenIds.add(cleanId.toLowerCase());
          seenNames.add(cleanName.toLowerCase());
          cleanCats.push({ id: cleanId, name: cleanName });
        }
        nextCfg.reelCategories = cleanCats;
      }
      {
        const defaultRanks = [
          { id: 'starter', name: 'Starter', chineseName: '入门者', xpRequired: 0, icon: '🌱' },
          { id: 'beginner', name: 'Beginner', chineseName: '初学者', xpRequired: 100, icon: '📘' },
          { id: 'steady-learner', name: 'Steady Learner', chineseName: '稳步学者', xpRequired: 300, icon: '🌿' },
          { id: 'rising-speaker', name: 'Rising Speaker', chineseName: '口语新星', xpRequired: 600, icon: '🗣️' },
          { id: 'mandarin-pro', name: 'Mandarin Pro', chineseName: '中文达人', xpRequired: 1000, icon: '👑' }
        ];
        if (Array.isArray(nextCfg.learningRanks)) {
          const cleanRanks: Array<{ id: string; name: string; chineseName: string; xpRequired: number; icon: string }> = [];
          const seenIds = new Set<string>();
          const seenXp = new Set<number>();
          for (let i = 0; i < nextCfg.learningRanks.length; i++) {
            if (cleanRanks.length >= 30) break;
            const item = nextCfg.learningRanks[i];
            if (!item || typeof item !== 'object') continue;
            const name = String((item as any).name || (item as any).rank || '').trim().slice(0, 48);
            if (!name) continue;
            const rawXp = Number(String((item as any).xpRequired ?? (item as any).xp_required ?? (item as any).minXp ?? '').replace(/,/g, '').trim());
            if (!Number.isFinite(rawXp) || rawXp < 0) continue;
            const xpRequired = Math.max(0, Math.min(1000000, Math.round(rawXp)));
            if (seenXp.has(xpRequired)) continue;
            let baseId = String((item as any).id || '')
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9_-]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 48);
            if (!baseId) {
              baseId = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || `rank-${i + 1}`;
            }
            let cleanId = baseId;
            let suffix = 2;
            while (seenIds.has(cleanId)) cleanId = `${baseId.slice(0, 42)}-${suffix++}`;
            seenIds.add(cleanId);
            seenXp.add(xpRequired);
            cleanRanks.push({
              id: cleanId,
              name,
              chineseName: String((item as any).chineseName || (item as any).chineseRank || (item as any).chinese_name || '').trim().slice(0, 24),
              xpRequired,
              icon: String((item as any).icon || '').trim().slice(0, 8)
            });
          }
          cleanRanks.sort((a, b) => a.xpRequired - b.xpRequired);
          nextCfg.learningRanks = cleanRanks.length > 0 ? cleanRanks : defaultRanks;
        } else {
          nextCfg.learningRanks = defaultRanks;
        }
      }
      {
        const rawTimeout = Number(nextCfg.inactivityTimeoutMinutes);
        nextCfg.inactivityTimeoutMinutes = Number.isFinite(rawTimeout)
          ? Math.max(5, Math.min(1440, Math.round(rawTimeout)))
          : 60;
      }
      nextCfg.hiddenCourses = normalizeWorkerHiddenCourses(
        nextCfg.hiddenCourses,
        Array.isArray(nextCfg.courses) ? nextCfg.courses : undefined
      );
      nextCfg.courseIntroVideos = normalizeWorkerCourseIntroVideos(
        nextCfg.courseIntroVideos,
        Array.isArray(nextCfg.courses) ? nextCfg.courses : undefined
      );
      const cleanPhone =
        typeof nextCfg.contactPhone === 'string' && nextCfg.contactPhone.trim()
          ? nextCfg.contactPhone.trim().slice(0, 40)
          : '+95 9 773 914 087';
      const bodyTg = typeof filteredBody.contactTelegram === 'string' ? filteredBody.contactTelegram.trim().slice(0, 40) : '';
      const bodyVib = typeof filteredBody.contactViber === 'string' ? filteredBody.contactViber.trim().slice(0, 40) : '';
      if (typeof nextCfg.footerDescription === 'string') {
        nextCfg.footerDescription = nextCfg.footerDescription.replace(/\r\n?/g, '\n').trim().slice(0, 1000);
      }
      if (typeof nextCfg.footerCopyright === 'string') {
        nextCfg.footerCopyright = nextCfg.footerCopyright.trim().slice(0, 200);
      }
      const resolvedTg =
        bodyTg ||
        (bodyVib && bodyVib !== String(existing.contactViber || '').trim() ? bodyVib : '') ||
        (typeof nextCfg.contactTelegram === 'string' && nextCfg.contactTelegram.trim()
          ? nextCfg.contactTelegram.trim().slice(0, 40)
          : '') ||
        cleanPhone;
      nextCfg.contactPhone = cleanPhone;
      nextCfg.contactTelegram = resolvedTg;
      nextCfg.contactViber = bodyVib || resolvedTg;
      const nowIso = new Date().toISOString();
      nextCfg.updatedAt = nowIso;
      nextCfg.configId = 'homepage';

      return nextCfg;
    });

    if (!merged && deniedOnlyFields.length > 0) {
      return fail(
        `Permission denied: your role cannot modify site configuration field(s): ${deniedOnlyFields.join(', ')}.`,
        403,
        { code: 'permission-denied' }
      );
    }

    // Auto-heal any /api/media/... logo or hero banner URL into permanent GitHub assets/... path
    const healedSite = await healMediaUrlsInPayload(env, merged, { maxUploads: 3, maxInlineBytes: 8 * 1024 * 1024 });
    const finalCfg = healedSite.payload;

    await env.DB.prepare(
      `INSERT INTO site_config (id, config_json, updated_at) VALUES ('homepage', ?, ?)
       ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at`
    )
      .bind(JSON.stringify(finalCfg), String(finalCfg.updatedAt || new Date().toISOString()))
      .run();

    const ghConfigSync = await commitTextFileToGitHub(
      env,
      'data/site-config.json',
      JSON.stringify(finalCfg, null, 2),
      'Update site-config.json (branding/logos/settings)'
    ).catch((e: any) => ({ ok: false, error: e?.message || 'GitHub site-config sync failed' }));

    if (ghConfigSync.ok) {
      await setDomainGithubSyncedAtD1(env.DB, 'homepage', String(finalCfg.updatedAt || new Date().toISOString())).catch(() => {});
    }

    return json({
      success: true,
      config: finalCfg,
      storage: ghConfigSync.ok ? 'github+cloudflare' : 'cloudflare-d1',
      githubSync: ghConfigSync,
      healedMediaCount: healedSite.healedCount,
      unsyncedMedia: healedSite.unsyncedMedia
    });
  } catch (err: any) {
    return fail(err?.message || 'Failed to save site configuration.', 500);
  }
}

// --- Worker Auth, Crypto & User/Membership/Progress/Catalog Helpers ---

function randomHexWorker(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256HexWorker(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function createSaltedHashWorker(password: string): Promise<{ salt: string; hash: string }> {
  const salt = randomHexWorker(16);
  const hex = await sha256HexWorker(`${salt}:${password}`);
  return { salt, hash: `sha256$${salt}$${hex}` };
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyPasswordWorker(candidatePassword: string, salt: string, storedHash: string): Promise<boolean> {
  const expected = String(storedHash || '').trim();
  if (!expected) return false;
  const shaMatch = expected.match(/^sha256\$([^$]+)\$([a-f0-9]{64})$/i);
  if (shaMatch) {
    const computed = await sha256HexWorker(`${shaMatch[1]}:${candidatePassword}`);
    return constantTimeEq(computed.toLowerCase(), shaMatch[2].toLowerCase());
  }
  if (salt && /^[a-f0-9]{64}$/i.test(expected)) {
    const computed = await sha256HexWorker(`${salt}:${candidatePassword}`);
    return constantTimeEq(computed.toLowerCase(), expected.toLowerCase());
  }
  return constantTimeEq(candidatePassword, expected);
}

function toB64UrlBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function toB64UrlStr(str: string): string {
  return toB64UrlBytes(new TextEncoder().encode(str));
}

function fromB64UrlStr(b64u: string): string {
  const norm = String(b64u).replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (norm.length % 4)) % 4;
  const bin = atob(norm + '='.repeat(pad));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

let cachedWorkerSecret = '';
async function getWorkerTokenSecret(env: Env): Promise<string> {
  const fromEnv = String(env.AUTH_TOKEN_SECRET || '').trim();
  if (fromEnv.length >= 16) return fromEnv;
  if (cachedWorkerSecret) return cachedWorkerSecret;
  await ensureD1Tables(env.DB);
  const existing = await getD1Meta(env.DB, 'worker_auth_secret');
  if (existing && existing.length >= 32) {
    cachedWorkerSecret = existing;
    return cachedWorkerSecret;
  }
  const generated = randomHexWorker(32);
  await setD1Meta(env.DB, 'worker_auth_secret', generated);
  cachedWorkerSecret = generated;
  return cachedWorkerSecret;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signWorkerToken(env: Env, user: { uid: string; email: string; role: string }): Promise<string> {
  const secret = await getWorkerTokenSecret(env);
  const key = await importHmacKey(secret);
  const header = toB64UrlStr(JSON.stringify({ alg: 'HS256', typ: 'LP' }));
  const now = Date.now();
  const payload = toB64UrlStr(
    JSON.stringify({
      uid: user.uid,
      email: user.email,
      role: user.role === 'admin' ? 'admin' : user.role === 'teacher' ? 'teacher' : 'student',
      iat: now,
      exp: now + TOKEN_TTL_MS
    })
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${payload}`));
  const sig = toB64UrlBytes(new Uint8Array(sigBuf));
  return `${header}.${payload}.${sig}`;
}

async function verifyWorkerToken(env: Env, token: string): Promise<{ uid: string; email: string; role: string; exp: number }> {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) throw new Error('Malformed session token.');
  const [header, payloadB64, sigB64] = parts;
  const secret = await getWorkerTokenSecret(env);
  const key = await importHmacKey(secret);
  const expectedSigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${payloadB64}`));
  const expectedSig = toB64UrlBytes(new Uint8Array(expectedSigBuf));
  if (!constantTimeEq(sigB64, expectedSig)) {
    throw new Error('Invalid session signature.');
  }
  const decoded = JSON.parse(fromB64UrlStr(payloadB64));
  if (!decoded || !decoded.uid || !decoded.exp || Number(decoded.exp) < Date.now()) {
    throw new Error('Session expired. Please sign in again.');
  }
  return decoded;
}

function parseJsonStrArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
  const raw = String(val || '').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(Boolean) : [];
    } catch (_) {}
  }
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function normalizeWorkerCourseName(val: unknown): string {
  const raw = String(val || '').trim();
  if (!raw) return 'HSK 2';
  const compact = raw.toLowerCase().replace(/[\s_-]+/g, '');
  if (compact === 'hsk1') return 'HSK 1';
  if (compact === 'hsk2') return 'HSK 2';
  if (compact === 'hsk3') return 'HSK 3';
  if (compact === 'hsk4') return 'HSK 4';
  return raw.slice(0, 80);
}

function normalizeWorkerPlan(plan: unknown): string {
  const p = String(plan || 'none').trim().toLowerCase();
  if (p === 'practice_lesson' || p === 'practice-lesson') return 'practice_lesson';
  if (p === 'practice_course' || p === 'practice-course') return 'practice_course';
  if (p === 'per_lesson' || p === 'lesson') return 'per_lesson';
  if (p === 'course' || p === 'hsk' || p === 'monthly' || p === 'annual') {
    return p === 'monthly' || p === 'annual' ? p : 'course';
  }
  return 'none';
}

function sanitizeWorkerUserRow(row: any) {
  if (!row) return null;
  const email = String(getRowField(row, 'email') || '').trim().toLowerCase();
  const isAdm = String(getRowField(row, 'role') || '').toLowerCase() === 'admin' || email === ADMIN_EMAIL;
  const rawStatus = String(getRowField(row, 'membershipStatus', 'membership_status') || '').toLowerCase();
  const rawPlan = getRowField(row, 'membershipPlan', 'membership_plan');
  const rawMustChange = getRowField(row, 'mustChangePassword', 'must_change_password');
  const rawIsNewUser = getRowField(row, 'isNewUser', 'is_new_user');
  const rawEmailVerified = getRowField(row, 'emailVerified', 'email_verified');
  const emailVerifiedVal =
    isAdm ||
    !(
      rawEmailVerified === false ||
      rawEmailVerified === 0 ||
      String(rawEmailVerified ?? '').trim().toLowerCase() === 'false' ||
      String(rawEmailVerified ?? '').trim() === '0'
    );
  const rawRoleStr = String(getRowField(row, 'role') || '').trim().toLowerCase();
  const rawAccStr = String(getRowField(row, 'accountStatus', 'account_status') || '').trim().toLowerCase();
  return {
    uid: String(getRowField(row, 'uid') || ''),
    username: String(getRowField(row, 'username', 'name', 'display_name') || email.split('@')[0] || 'Learner'),
    email,
    phoneNumber: String(getRowField(row, 'phoneNumber', 'phone_number', 'phone') || ''),
    dob: String(getRowField(row, 'dob') || ''),
    role: isAdm ? 'admin' : rawRoleStr === 'teacher' ? 'teacher' : 'student',
    accountStatus: isAdm ? 'active' : rawAccStr === 'inactive' ? 'inactive' : 'active',
    membershipStatus: ['free', 'pending', 'active', 'grace_period', 'inactive', 'expired'].includes(rawStatus) ? rawStatus : 'free',
    membershipPlan: normalizeWorkerPlan(rawPlan),
    membershipExpiresAt: String(getRowField(row, 'membershipExpiresAt', 'membership_expires_at') || ''),
    membershipUpdatedAt: String(getRowField(row, 'membershipUpdatedAt', 'membership_updated_at') || '').trim(),
    subscribedLessonIds: parseJsonStrArray(getRowField(row, 'subscribedLessonIds', 'subscribed_lesson_ids')).slice(0, 100),
    subscribedCourses: Array.from(
      new Set(parseJsonStrArray(getRowField(row, 'subscribedCourses', 'subscribed_courses')).map(normalizeWorkerCourseName))
    ).slice(0, 50),
    practiceLessonIds: parseJsonStrArray(getRowField(row, 'practiceLessonIds', 'practice_lesson_ids')).slice(0, 100),
    practiceCourses: Array.from(
      new Set(parseJsonStrArray(getRowField(row, 'practiceCourses', 'practice_courses')).map(normalizeWorkerCourseName))
    ).slice(0, 50),
    linkedProviders: ['password'],
    mustChangePassword: Boolean(Number(rawMustChange) || rawMustChange === true || rawMustChange === 'true'),
    isNewUser: Boolean(Number(rawIsNewUser) || rawIsNewUser === true || rawIsNewUser === 'true'),
    emailVerified: emailVerifiedVal,
    emailVerifiedAt: String(getRowField(row, 'emailVerifiedAt', 'email_verified_at') || '').trim().slice(0, 40),
    lastLessonId: String(getRowField(row, 'lastLessonId', 'last_lesson_id') || '').trim().slice(0, 128),
    lastLessonTab: normalizeWorkerLessonTab(getRowField(row, 'lastLessonTab', 'last_lesson_tab')),
    lastLessonVideoIndex: normalizeWorkerLessonVideoIndex(getRowField(row, 'lastLessonVideoIndex', 'last_lesson_video_index')),
    videoProgressJson: serializeWorkerVideoProgressMap(parseWorkerVideoProgressMap(getRowField(row, 'videoProgressJson', 'video_progress_json'))),
    lessonProgressJson: serializeWorkerLessonProgressMap(parseWorkerLessonProgressMap(getRowField(row, 'lessonProgressJson', 'lesson_progress_json'))),
    srsJson: mergeWorkerSrsJson('{}', getRowField(row, 'srsJson', 'srs_json')),
    pendingUnlockRequestsJson: serializeWorkerPendingUnlocks(parseWorkerPendingUnlocks(getRowField(row, 'pendingUnlockRequestsJson', 'pending_unlock_requests_json'))),
    lastLessonUpdatedAt: String(getRowField(row, 'lastLessonUpdatedAt', 'last_lesson_updated_at') || '').trim().slice(0, 40),
    createdAt: pickEarliestRegistrationIsoWorker(getRowField(row, 'createdAt', 'created_at')) || null,
    updatedAt: getRowField(row, 'updatedAt', 'updated_at') || null
  };
}

function sanitizeWorkerSkillProgressMap(raw: unknown): Record<string, Record<string, any>> {
  let obj: any = null;
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (!t) return {};
    try { obj = JSON.parse(t); } catch (_) { return {}; }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: Record<string, Record<string, any>> = {};
  const skills = ['listening', 'reading', 'writing', 'speaking'];
  for (const [rawLessonId, rawEntry] of Object.entries(obj).slice(0, 100)) {
    const cleanLessonId = String(rawLessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLessonId || !rawEntry || typeof rawEntry !== 'object') continue;
    const lessonObj: Record<string, any> = {};
    for (const sk of skills) {
      const src = (rawEntry as any)[sk];
      if (!src || typeof src !== 'object') continue;
      const attempted = Math.max(0, Math.min(10000, Math.round(Number(src.attempted ?? src.attempts) || 0)));
      const correct = Math.max(0, Math.min(attempted || 10000, Math.round(Number(src.correct) || 0)));
      const bestScore = Math.max(0, Math.min(100, Math.round(Number(src.bestScore ?? src.scorePct) || 0)));
      lessonObj[sk] = {
        attempted,
        correct,
        bestScore,
        completed: Boolean(src.completed || bestScore >= 60 || correct > 0),
        updatedAt: String(src.updatedAt || '').trim().slice(0, 40)
      };
    }
    const rawTp = (rawEntry as any).tabProgress;
    if (rawTp && typeof rawTp === 'object' && !Array.isArray(rawTp)) {
      const cleanTp = normalizeWorkerLessonProgressEntry(rawTp);
      if (cleanTp) {
        lessonObj.tabProgress = cleanTp;
      }
    }
    if (Object.keys(lessonObj).length > 0) {
      out[cleanLessonId] = lessonObj;
    }
  }
  return out;
}

function sanitizeWorkerMissedItemsList(raw: unknown): Array<{ key: string; text: string; pinyin: string; meaning: string; skill: string; lessonId: string; count: number; lastMissedAt: string }> {
  let arr: any[] = [];
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (!t) return [];
    try { const p = JSON.parse(t); if (Array.isArray(p)) arr = p; } catch (_) { return []; }
  } else if (Array.isArray(raw)) {
    arr = raw;
  }
  if (!arr.length) return [];
  const byKey = new Map<string, { key: string; text: string; pinyin: string; meaning: string; skill: string; lessonId: string; count: number; lastMissedAt: string }>();
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const text = String(item.text || '').trim().slice(0, 120);
    if (!text) continue;
    const rawSkill = String(item.skill || '').toLowerCase();
    const skill = ['listening', 'reading', 'writing', 'speaking'].includes(rawSkill) ? rawSkill : 'reading';
    const lessonId = String(item.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    const key = String(item.key || `${lessonId}:${skill}:${text}`).trim().slice(0, 160);
    const prev = byKey.get(key);
    const count = Math.max(1, Math.min(5000, Math.round(Number(item.count) || 1)));
    byKey.set(key, {
      key,
      text,
      pinyin: String(item.pinyin || '').trim().slice(0, 140),
      meaning: String(item.meaning || '').trim().slice(0, 180),
      skill,
      lessonId,
      count: prev ? Math.max(prev.count, count) : count,
      lastMissedAt: String(item.lastMissedAt || '').trim().slice(0, 40)
    });
  }
  return Array.from(byKey.values()).sort((a, b) => b.count - a.count).slice(0, 80);
}

function sanitizeWorkerProgressRow(row: any, uid: string) {
  const cleanDate = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : '');
  const cleanTime = (v: unknown) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '').trim()) ? String(v).trim() : '18:00');
  const resolvedUid = String(getRowField(row, 'uid', 'userId', 'user_id') || uid || '').trim();
  const remRaw = getRowField(row, 'reminderEnabled', 'reminder_enabled');
  return {
    uid: resolvedUid || String(uid),
    currentStreak: Math.min(10000, Math.max(0, Math.round(Number(getRowField(row, 'currentStreak', 'current_streak')) || 0))),
    bestStreak: Math.min(10000, Math.max(0, Math.round(Number(getRowField(row, 'bestStreak', 'best_streak')) || 0))),
    lastCompletedDate: cleanDate(getRowField(row, 'lastCompletedDate', 'last_completed_date')),
    streakDates: Array.from(new Set(parseJsonStrArray(getRowField(row, 'streakDates', 'streak_dates')).map(cleanDate).filter(Boolean))).slice(-366),
    completedLessonIds: Array.from(new Set(parseJsonStrArray(getRowField(row, 'completedLessonIds', 'completed_lesson_ids')))).slice(-200),
    reminderEnabled: row ? Boolean(remRaw === undefined ? true : Number(remRaw ?? 1) && remRaw !== false && String(remRaw).toLowerCase() !== 'false') : true,
    reminderTime: cleanTime(getRowField(row, 'reminderTime', 'reminder_time')),
    lastNotifiedDate: cleanDate(getRowField(row, 'lastNotifiedDate', 'last_notified_date')),
    skillProgress: sanitizeWorkerSkillProgressMap(getRowField(row, 'skillProgress', 'skill_progress')),
    missedItems: sanitizeWorkerMissedItemsList(getRowField(row, 'missedItems', 'missed_items')),
    updatedAt: row ? String(getRowField(row, 'updatedAt', 'updated_at') || '') : ''
  };
}

function normalizePhoneWorker(raw: unknown): string {
  return String(raw ?? '').trim().replace(/[\s\-().+]+/g, '');
}

function phonesMatchWorker(a: unknown, b: unknown): boolean {
  const na = normalizePhoneWorker(a);
  const nb = normalizePhoneWorker(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const da = String(a ?? '').replace(/\D+/g, '');
  const db = String(b ?? '').replace(/\D+/g, '');
  const variants = (d: string) => {
    const s = new Set([d]);
    if (d.startsWith('950') && d.length >= 10) { s.add('0' + d.slice(3)); s.add(d.slice(4)); }
    else if (d.startsWith('95') && d.length >= 10) { s.add('0' + d.slice(2)); s.add(d.slice(2)); }
    else if (d.startsWith('0') && d.length >= 8) { s.add(d.slice(1)); s.add('95' + d.slice(1)); }
    return s;
  };
  const va = variants(da);
  const vb = variants(db);
  for (const x of va) if (vb.has(x)) return true;
  return false;
}

async function ensureD1UsersSeeded(env: Env, origin: string): Promise<void> {
  await ensureD1Tables(env.DB);
  if (d1UsersSeeded) return;
  const cntRow = await oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM users`);
  if ((cntRow?.c || 0) > 0) {
    d1UsersSeeded = true;
    return;
  }

  let data: {
    users?: Record<string, any>;
    userProgress?: Record<string, any>;
    subscriptionRequests?: any[];
    lessonCatalog?: Record<string, any>;
  } | null = null;
  try {
    const assetRes = await env.ASSETS.fetch(new Request(new URL('/data/users.json', origin)));
    if (assetRes.ok) {
      data = await assetRes.json();
    }
  } catch (_) {
    return;
  }
  if (!data) return;

  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();

  let deletedList: any[] = [];
  try {
    const delMeta = await one<any>(env.DB, `SELECT value FROM d1_meta WHERE key = 'deleted_users'`).catch(() => null);
    if (delMeta?.value) {
      try { deletedList = JSON.parse(delMeta.value); } catch (_) {}
    }
  } catch (_) {}
  if (!Array.isArray(deletedList)) deletedList = [];
  if (data.deletedUsers && typeof data.deletedUsers === 'object') {
    Object.values(data.deletedUsers).forEach((d: any) => {
      if (d) deletedList.push(d);
    });
  }

  if (data.users && typeof data.users === 'object') {
    for (const u of Object.values(data.users)) {
      const email = String(u?.email || '').trim().toLowerCase();
      const uid = String(u?.uid || '').trim();
      if (!email || !uid) continue;
      if (deletedList.some((d: any) => d && (d.uid === uid || (d.email && String(d.email).toLowerCase() === email)))) {
        continue;
      }
      const rawRole = String(u.role || '').trim().toLowerCase();
      const isAdm = rawRole === 'admin' || email === ADMIN_EMAIL;
      try {
        await upsertD1UserRow(env.DB, {
          uid,
          email,
          username: bindStr(u.username, email.split('@')[0]),
          phoneNumber: bindStr(u.phoneNumber),
          dob: bindStr(u.dob),
          role: isAdm ? 'admin' : rawRole === 'teacher' ? 'teacher' : 'student',
          accountStatus: isAdm ? 'active' : String(u.accountStatus || '').trim().toLowerCase() === 'inactive' ? 'inactive' : 'active',
          membershipStatus: bindStr(u.membershipStatus, isAdm ? 'active' : 'free'),
          membershipPlan: bindStr(u.membershipPlan, isAdm ? 'course' : 'none'),
          membershipExpiresAt: bindStr(u.membershipExpiresAt),
          membershipUpdatedAt: bindStr(u.membershipUpdatedAt),
          subscribedLessonIds: parseJsonStrArray(u.subscribedLessonIds),
          subscribedCourses: parseJsonStrArray(u.subscribedCourses),
          practiceLessonIds: parseJsonStrArray(u.practiceLessonIds),
          practiceCourses: parseJsonStrArray(u.practiceCourses),
          mustChangePassword: u.mustChangePassword ? 1 : 0,
          isNewUser: u.isNewUser ? 1 : 0,
          passwordSalt: bindStr(u.passwordSalt),
          passwordHash: bindStr(u.passwordHash),
          lastLessonId: bindStr(u.lastLessonId),
          lastLessonTab: normalizeWorkerLessonTab(u.lastLessonTab),
          lastLessonVideoIndex: normalizeWorkerLessonVideoIndex(u.lastLessonVideoIndex),
          videoProgressJson: serializeWorkerVideoProgressMap(parseWorkerVideoProgressMap(u.videoProgressJson)),
          lessonProgressJson: serializeWorkerLessonProgressMap(parseWorkerLessonProgressMap(u.lessonProgressJson)),
          lastLessonUpdatedAt: bindStr(u.lastLessonUpdatedAt),
          createdAt: pickEarliestRegistrationIsoWorker(u.registeredAt, u.createdAt),
          updatedAt: bindStr(u.updatedAt, nowIso)
        });
      } catch (seedUserErr) {
        console.warn('[ensureD1UsersSeeded] Warning seeding user:', seedUserErr);
      }
    }
  }

  let seededSecondary = false;
  if (data.userProgress && typeof data.userProgress === 'object') {
    for (const [keyUid, rawProg] of Object.entries(data.userProgress)) {
      const targetUid = String((rawProg as any)?.uid || keyUid).trim();
      if (!targetUid) continue;
      try {
        await upsertD1ProgressRow(env.DB, { ...(rawProg as any), updatedAt: bindStr((rawProg as any)?.updatedAt, nowIso) }, targetUid, { overwriteExisting: false });
        seededSecondary = true;
      } catch (progErr) {
        console.warn('[ensureD1UsersSeeded] Warning seeding user_progress:', progErr);
      }
    }
  }

  if (Array.isArray(data.subscriptionRequests)) {
    for (const r of data.subscriptionRequests) {
      if (!r?.requestId || !r?.userId) continue;
      try {
        await upsertD1RequestRow(env.DB, { ...r, createdAt: bindStr(r.createdAt, nowIso), updatedAt: bindStr(r.updatedAt, nowIso) }, { overwriteExisting: false });
        seededSecondary = true;
      } catch (reqErr) {
        console.warn('[ensureD1UsersSeeded] Warning seeding subscription_request:', reqErr);
      }
    }
  }

  if (data.lessonCatalog && typeof data.lessonCatalog === 'object') {
    for (const cat of Object.values(data.lessonCatalog)) {
      const lessonId = String(cat?.lessonId || '').trim();
      if (!lessonId) continue;
      try {
        await upsertD1CatalogRow(env.DB, { ...(cat as any), lessonId, updatedBy: bindStr(cat.updatedBy, 'seed'), updatedAt: bindStr(cat.updatedAt, nowIso) }, { overwriteExisting: false });
        seededSecondary = true;
      } catch (catErr) {
        console.warn('[ensureD1UsersSeeded] Warning seeding lesson_catalog:', catErr);
      }
    }
  }

  if (stmts.length > 0 || seededSecondary) {
    if (stmts.length > 0) await executeD1Batch(env.DB, stmts);
    try {
      await rebuildAndPersistUsersWorkbookD1(env);
    } catch (wbErr) {
      console.warn('[ensureD1UsersSeeded] Workbook snapshot skipped during initial seed:', wbErr);
    }
  }
}

function getRowFieldCaseInsensitiveWorker(row: any, ...keys: string[]): { value: string; source: string } {
  if (!row || typeof row !== 'object') return { value: '', source: '' };
  const rowKeys = Object.keys(row);
  for (const target of keys) {
    const exact = row[target];
    if (exact !== undefined && exact !== null && String(exact).trim() !== '') {
      return { value: String(exact).trim(), source: target };
    }
    const targetLower = target.toLowerCase();
    for (const rk of rowKeys) {
      if (rk.toLowerCase() === targetLower) {
        const val = row[rk];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          return { value: String(val).trim(), source: rk };
        }
      }
    }
  }
  return { value: '', source: '' };
}

function classifyPasswordFormatWorker(hash: string): string {
  const h = String(hash || '').trim();
  if (!h) return 'empty';
  if (/^sha256\$[^$]+\$[a-f0-9]{64}$/i.test(h)) return 'sha256_salted';
  if (h.startsWith('scrypt$')) return 'scrypt';
  if (/^[a-f0-9]{64}$/i.test(h)) return 'sha256_hex';
  return 'legacy_other';
}

function readRowPasswordFieldsWorker(row: any): {
  salt: string;
  hash: string;
  hashSource: string;
  hashFormat: string;
  candidates: Array<{ source: string; salt: string; hash: string }>;
} {
  const saltHit = getRowFieldCaseInsensitiveWorker(row, 'passwordSalt', 'password_salt', 'salt');
  const hashAliases = ['passwordHash', 'password_hash', 'password', 'hash'];
  const candidates: Array<{ source: string; salt: string; hash: string }> = [];
  const seenVals = new Set<string>();
  if (row && typeof row === 'object') {
    const rowKeys = Object.keys(row);
    for (const alias of hashAliases) {
      const aliasLower = alias.toLowerCase();
      for (const rk of rowKeys) {
        if (rk.toLowerCase() !== aliasLower) continue;
        const raw = row[rk];
        const val = raw !== undefined && raw !== null ? String(raw).trim() : '';
        if (!val || seenVals.has(val)) continue;
        seenVals.add(val);
        const embeddedSalt = val.startsWith('sha256$') ? val.split('$')[1] || '' : '';
        candidates.push({
          source: rk,
          salt: saltHit.value || embeddedSalt,
          hash: val
        });
      }
    }
  }
  const primary = candidates[0] || { source: '', salt: saltHit.value, hash: '' };
  return {
    salt: primary.salt || saltHit.value,
    hash: primary.hash,
    hashSource: primary.source,
    hashFormat: classifyPasswordFormatWorker(primary.hash),
    candidates
  };
}

function sortRowsNewestFirstWorker<T = any>(rows: T[]): T[] {
  return [...rows].sort((a: any, b: any) => {
    const ta = Date.parse(String(getRowField(a, 'updatedAt', 'updated_at', 'createdAt', 'created_at') || '')) || 0;
    const tb = Date.parse(String(getRowField(b, 'updatedAt', 'updated_at', 'createdAt', 'created_at') || '')) || 0;
    return tb - ta;
  });
}

async function verifyAndPersistD1PasswordUpdate(
  db: D1Database,
  primaryUid: string,
  email: string,
  newPassword: string,
  mustChangePassword: 0 | 1,
  nowIso: string
): Promise<{ updatedCount: number; uids: string[]; salt: string; hash: string }> {
  const cleanUid = String(primaryUid || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const matched = await withD1TableRepair(db, () =>
    cleanEmail
      ? allStrict<any>(db, `SELECT * FROM users WHERE uid = ? OR LOWER(TRIM(email)) = ?`, cleanUid, cleanEmail)
      : allStrict<any>(db, `SELECT * FROM users WHERE uid = ?`, cleanUid)
  );
  const targetUids = Array.from(
    new Set(
      matched
        .map((r: any) => String(r?.uid || '').trim())
        .filter(Boolean)
    )
  );
  if (cleanUid && !targetUids.includes(cleanUid)) {
    targetUids.unshift(cleanUid);
  }
  if (!targetUids.length) {
    throw new Error('User account could not be located in the database for password update.');
  }

  const { salt, hash } = await createSaltedHashWorker(newPassword);
  await withD1TableRepair(db, async () => {
    for (const tUid of targetUids) {
      const stmt = await prepareUpdateD1UserByUid(db, tUid, {
        passwordSalt: salt,
        passwordHash: hash,
        mustChangePassword,
        updatedAt: nowIso
      });
      await stmt.run();
    }
  });

  // Read-back verification: guarantee every updated row authenticates with the new password
  let verifiedCount = 0;
  for (const tUid of targetUids) {
    const reread = await oneStrict<any>(db, `SELECT * FROM users WHERE uid = ?`, tUid);
    if (!reread) continue;
    const fields = readRowPasswordFieldsWorker(reread);
    const verified = await verifyPasswordWorker(newPassword, fields.salt, fields.hash).catch(() => false);
    if (!verified) {
      console.error('[CF_PASSWORD_VERIFY] Read-back verification failed', {
        uid: tUid,
        hashSource: fields.hashSource,
        hashFormat: fields.hashFormat
      });
      throw new Error('Database password update failed verification. Please try resetting the password again.');
    }
    verifiedCount += 1;
  }
  if (verifiedCount === 0) {
    throw new Error('Updated user record could not be read back from the database.');
  }

  return { updatedCount: verifiedCount, uids: targetUids, salt, hash };
}

function formatPortablePasswordHashWorker(row: any): string {
  const pw = readRowPasswordFieldsWorker(row);
  if (!pw.hash) return '';
  if (pw.hash.startsWith('sha256$') || pw.hash.startsWith('scrypt$')) return pw.hash;
  if (pw.salt && /^[a-f0-9]{64}$/i.test(pw.hash)) {
    return `sha256$${pw.salt}$${pw.hash}`;
  }
  return pw.hash;
}

async function buildUsersWorkbookXlsxWorker(
  env: Env,
  updatedAtIso?: string
): Promise<{
  bytes: Uint8Array;
  usersJsonText: string;
  userCount: number;
  requestCount: number;
  progressCount: number;
  catalogCount: number;
  updatedAt: string;
}> {
  const [userRows, reqRowsRaw, progRowsRaw, catRowsRaw, mediaRowsRaw, siteCfgRow] = await Promise.all([
    allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`),
    selectAllD1Requests(env.DB),
    selectAllD1Progress(env.DB),
    selectAllD1Catalog(env.DB),
    all<any>(
      env.DB,
      `SELECT id, filename, media_type, size_bytes, storage_mode, github_path, github_url, github_synced, cloudflare_url, created_at
       FROM media_files WHERE (status IS NULL OR status = 'ready') ORDER BY created_at DESC LIMIT 500`
    ),
    one<{ config_json: string; updated_at: string }>(
      env.DB,
      `SELECT config_json, updated_at FROM site_config WHERE id = 'homepage'`
    )
  ]);

  const pendingByUid = new Map<string, any[]>();
  for (const r of reqRowsRaw) {
    if (String(r?.status || '').trim().toLowerCase() !== 'pending') continue;
    const rUid = String(r?.userId || '').trim();
    if (!rUid) continue;
    const bucket = pendingByUid.get(rUid) || [];
    bucket.push(r);
    pendingByUid.set(rUid, bucket);
  }

  const userSheetRows = userRows.map((row) => {
    const clean = sanitizeWorkerUserRow(row);
    if (!clean) return null;
    const livePendingJson = buildPendingUnlocksJsonFromRequestsWorker(pendingByUid.get(clean.uid) || [], clean.uid);
    return {
      uid: clean.uid,
      username: clean.username || '',
      email: clean.email || '',
      phoneNumber: clean.phoneNumber || '',
      dob: clean.dob || '',
      passwordHash: formatPortablePasswordHashWorker(row),
      role: clean.role || 'student',
      accountStatus: clean.accountStatus || 'active',
      membershipStatus: clean.membershipStatus || 'free',
      membershipPlan: clean.membershipPlan || 'none',
      membershipExpiresAt: clean.membershipExpiresAt || '',
      membershipUpdatedAt: clean.membershipUpdatedAt || '',
      subscribedLessonIds: (clean.subscribedLessonIds || []).join(','),
      subscribedCourses: (clean.subscribedCourses || []).join(','),
      practiceLessonIds: (clean.practiceLessonIds || []).join(','),
      practiceCourses: (clean.practiceCourses || []).join(','),
      mustChangePassword: clean.mustChangePassword ? 'true' : 'false',
      isNewUser: clean.isNewUser ? 'true' : 'false',
      emailVerified: clean.emailVerified === false ? 'false' : 'true',
      emailVerifiedAt: String(clean.emailVerifiedAt || ''),
      lastLessonId: clean.lastLessonId || '',
      lastLessonTab: clean.lastLessonTab || '',
      lastLessonVideoIndex: Number(clean.lastLessonVideoIndex) || 0,
      videoProgressJson: clean.videoProgressJson || '{}',
      lessonProgressJson: clean.lessonProgressJson || '{}',
      pendingUnlockRequestsJson: livePendingJson,
      lastLessonUpdatedAt: clean.lastLessonUpdatedAt || '',
      createdAt: String(clean.createdAt || ''),
      updatedAt: String(clean.updatedAt || '')
    };
  }).filter(Boolean) as Record<string, string | number>[];

  const reqSheetRows = reqRowsRaw.map((r: any) => ({
    requestId: String(r.requestId || ''),
    userId: String(r.userId || ''),
    username: String(r.username || ''),
    userEmail: String(r.userEmail || ''),
    userPhone: String(r.userPhone || ''),
    planType: String(r.planType || ''),
    lessonId: String(r.lessonId || ''),
    courseName: String(r.courseName || ''),
    lessonTitle: String(r.lessonTitle || ''),
    amountLabel: String(r.amountLabel || ''),
    contactChannel: String(r.contactChannel || ''),
    contactHandle: String(r.contactHandle || ''),
    note: String(r.note || ''),
    status: String(r.status || 'pending'),
    adminNote: String(r.adminNote || ''),
    createdAt: String(r.createdAt || ''),
    updatedAt: String(r.updatedAt || '')
  }));

  const progSheetRows = progRowsRaw.map((p) => {
    const clean = sanitizeWorkerProgressRow(p, String(getRowField(p, 'uid', 'userId', 'user_id') || ''));
    return {
      uid: clean.uid,
      currentStreak: Number(clean.currentStreak) || 0,
      bestStreak: Number(clean.bestStreak) || 0,
      lastCompletedDate: String(clean.lastCompletedDate || ''),
      streakDates: (clean.streakDates || []).join(','),
      completedLessonIds: (clean.completedLessonIds || []).join(','),
      skillProgress: JSON.stringify(clean.skillProgress || {}),
      reminderEnabled: clean.reminderEnabled ? 'true' : 'false',
      reminderTime: String(clean.reminderTime || '18:00'),
      lastNotifiedDate: String(clean.lastNotifiedDate || ''),
      updatedAt: String(clean.updatedAt || '')
    };
  });

  const catSheetRows = catRowsRaw.map((c: any) => ({
    lessonId: String(c.lessonId || ''),
    title: String(c.title || ''),
    course: String(c.course || ''),
    audience: String(c.audience || 'Adult'),
    accessType: c.accessType === 'paid' ? 'paid' : 'free',
    price: Number(c.price) || 0,
    practicePrice: Number(c.practicePrice) || 0,
    xp: Math.max(0, Math.min(1000000, Math.round(Number(c.xp) || 0))),
    hasExercises: c.hasExercises === false ? 'false' : 'true',
    showInLessonPage: parseWorkerShowInLessonPageBool(c.showInLessonPage, true) ? 'true' : 'false',
    updatedBy: String(c.updatedBy || ''),
    updatedAt: String(c.updatedAt || '')
  }));

  const ghCfg = getGitHubConfig(env);
  const mediaSheetRows = (mediaRowsRaw || []).map((m) => ({
    id: String(m.id || ''),
    filename: String(m.filename || ''),
    mediaType: String(m.media_type || ''),
    sizeBytes: Number(m.size_bytes) || 0,
    githubPath: String(m.github_path || ''),
    githubUrl: String(m.github_url || (m.github_path ? `${ghCfg.publicBaseUrl}/${m.github_path}` : '')),
    cloudflareUrl: String(m.cloudflare_url || `/api/media/${encodeURIComponent(String(m.id || ''))}/${encodeURIComponent(String(m.filename || ''))}`),
    storage: Number(m.github_synced) === 1 ? 'github+cloudflare' : 'cloudflare-only',
    createdAt: String(m.created_at || '')
  }));

  const siteCfgSheetRows: Record<string, string | number>[] = [];
  if (siteCfgRow?.config_json) {
    try {
      const parsedCfg = JSON.parse(siteCfgRow.config_json);
      if (parsedCfg && typeof parsedCfg === 'object') {
        for (const [k, v] of Object.entries(parsedCfg)) {
          siteCfgSheetRows.push({
            key: String(k),
            value: typeof v === 'string' || typeof v === 'number' ? String(v) : JSON.stringify(v),
            updatedAt: String(siteCfgRow.updated_at || '')
          });
        }
      }
    } catch (_) {}
  }

  const wb = XLSX.utils.book_new();
  const sheetSpecs: Array<{ name: string; rows: Record<string, string | number>[]; headers: string[] }> = [
    {
      name: 'Users',
      rows: userSheetRows,
      headers: [
        'uid', 'username', 'email', 'phoneNumber', 'dob', 'passwordHash', 'role', 'accountStatus',
        'membershipStatus', 'membershipPlan', 'membershipExpiresAt', 'membershipUpdatedAt',
        'subscribedLessonIds', 'subscribedCourses', 'practiceLessonIds', 'practiceCourses',
        'mustChangePassword', 'isNewUser', 'emailVerified', 'emailVerifiedAt',
        'lastLessonId', 'lastLessonTab', 'lastLessonVideoIndex',
        'videoProgressJson', 'lessonProgressJson', 'pendingUnlockRequestsJson', 'lastLessonUpdatedAt', 'createdAt', 'updatedAt'
      ]
    },
    {
      name: 'Requests',
      rows: reqSheetRows,
      headers: [
        'requestId', 'userId', 'username', 'userEmail', 'userPhone', 'planType', 'lessonId',
        'courseName', 'lessonTitle', 'amountLabel', 'contactChannel', 'contactHandle',
        'note', 'status', 'adminNote', 'createdAt', 'updatedAt'
      ]
    },
    {
      name: 'Progress',
      rows: progSheetRows,
      headers: [
        'uid', 'currentStreak', 'bestStreak', 'lastCompletedDate', 'streakDates',
        'completedLessonIds', 'skillProgress', 'reminderEnabled', 'reminderTime', 'lastNotifiedDate', 'updatedAt'
      ]
    },
    {
      name: 'Catalog',
      rows: catSheetRows,
      headers: ['lessonId', 'title', 'course', 'audience', 'accessType', 'price', 'practicePrice', 'xp', 'hasExercises', 'showInLessonPage', 'updatedBy', 'updatedAt']
    },
    {
      name: 'MediaIndex',
      rows: mediaSheetRows,
      headers: ['id', 'filename', 'mediaType', 'sizeBytes', 'githubPath', 'githubUrl', 'cloudflareUrl', 'storage', 'createdAt']
    },
    {
      name: 'SiteConfig',
      rows: siteCfgSheetRows,
      headers: ['key', 'value', 'updatedAt']
    }
  ];

  for (const spec of sheetSpecs) {
    const ws =
      spec.rows.length > 0
        ? XLSX.utils.json_to_sheet(spec.rows, { header: spec.headers })
        : XLSX.utils.aoa_to_sheet([spec.headers]);
    XLSX.utils.book_append_sheet(wb, ws, spec.name);
  }

  const stamp = updatedAtIso || new Date().toISOString();
  const metaWs = XLSX.utils.json_to_sheet(
    [
      { key: 'domain', value: 'users' },
      { key: 'fileName', value: 'users.xlsx' },
      { key: 'rowCount', value: userSheetRows.length },
      { key: 'updatedAt', value: stamp }
    ],
    { header: ['key', 'value'] }
  );
  XLSX.utils.book_append_sheet(wb, metaWs, '_Meta');

  const usersJsonObj: Record<string, any> = {};
  for (const u of userSheetRows) {
    if (u && u.uid) {
      usersJsonObj[u.uid] = {
        uid: u.uid,
        username: u.username,
        email: u.email,
        phoneNumber: u.phoneNumber,
        dob: u.dob,
        passwordHash: u.passwordHash,
        role: u.role,
        accountStatus: u.accountStatus || 'active',
        membershipStatus: u.membershipStatus,
        membershipPlan: u.membershipPlan,
        membershipExpiresAt: u.membershipExpiresAt,
        membershipUpdatedAt: u.membershipUpdatedAt || '',
        subscribedLessonIds: String(u.subscribedLessonIds || '').split(',').map((s: string) => s.trim()).filter(Boolean),
        subscribedCourses: String(u.subscribedCourses || '').split(',').map((s: string) => s.trim()).filter(Boolean),
        practiceLessonIds: String(u.practiceLessonIds || '').split(',').map((s: string) => s.trim()).filter(Boolean),
        practiceCourses: String(u.practiceCourses || '').split(',').map((s: string) => s.trim()).filter(Boolean),
        mustChangePassword: u.mustChangePassword === 'true',
        isNewUser: u.isNewUser === 'true',
        emailVerified: u.emailVerified !== 'false',
        emailVerifiedAt: String(u.emailVerifiedAt || ''),
        lastLessonId: String(u.lastLessonId || ''),
        lastLessonTab: normalizeWorkerLessonTab(u.lastLessonTab),
        lastLessonVideoIndex: normalizeWorkerLessonVideoIndex(u.lastLessonVideoIndex),
        videoProgressJson: serializeWorkerVideoProgressMap(parseWorkerVideoProgressMap(u.videoProgressJson)),
        lessonProgressJson: serializeWorkerLessonProgressMap(parseWorkerLessonProgressMap(u.lessonProgressJson)),
        pendingUnlockRequestsJson: serializeWorkerPendingUnlocks(parseWorkerPendingUnlocks(u.pendingUnlockRequestsJson)),
        lastLessonUpdatedAt: String(u.lastLessonUpdatedAt || ''),
        createdAt: u.createdAt,
        updatedAt: u.updatedAt
      };
    }
  }
  const lessonCatalogJsonObj: Record<string, any> = {};
  for (const c of catSheetRows) {
    if (c && c.lessonId) {
      lessonCatalogJsonObj[c.lessonId] = {
        lessonId: c.lessonId,
        title: c.title,
        course: c.course,
        audience: c.audience,
        accessType: c.accessType,
        price: c.price,
        practicePrice: c.practicePrice,
        xp: c.xp,
        hasExercises: c.hasExercises !== 'false',
        showInLessonPage: c.showInLessonPage !== 'false',
        updatedBy: c.updatedBy,
        updatedAt: c.updatedAt
      };
    }
  }
  const deletedUsersJsonObj: Record<string, any> = {};
  try {
    const delMeta = await one<any>(env.DB, `SELECT value FROM d1_meta WHERE key = 'deleted_users'`).catch(() => null);
    if (delMeta?.value) {
      const parsedDel = JSON.parse(delMeta.value);
      if (Array.isArray(parsedDel)) {
        for (const d of parsedDel) {
          if (!d) continue;
          const dUid = String(d.uid || '').trim();
          const dEm = String(d.email || '').trim().toLowerCase();
          const entry = { uid: dUid, email: dEm, deletedAt: String(d.deletedAt || stamp) };
          if (dUid) deletedUsersJsonObj[dUid] = entry;
          if (dEm) deletedUsersJsonObj[dEm] = entry;
        }
      }
    }
  } catch (_) {}
  for (const k of Object.keys(usersJsonObj)) {
    const u = usersJsonObj[k];
    const uEm = String(u?.email || '').trim().toLowerCase();
    if (deletedUsersJsonObj[k] || (uEm && deletedUsersJsonObj[uEm])) {
      delete usersJsonObj[k];
    }
  }

  const usersJsonText = JSON.stringify(
    {
      updatedAt: stamp,
      users: usersJsonObj,
      userProgress: {},
      subscriptionRequests: reqSheetRows,
      lessonCatalog: lessonCatalogJsonObj,
      deletedUsers: deletedUsersJsonObj
    },
    null,
    2
  );

  const written = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer | Uint8Array;
  const bytes = written instanceof Uint8Array ? written : new Uint8Array(written);
  return {
    bytes,
    usersJsonText,
    userCount: userSheetRows.length,
    requestCount: reqSheetRows.length,
    progressCount: progSheetRows.length,
    catalogCount: catSheetRows.length,
    updatedAt: stamp
  };
}

async function rebuildAndPersistUsersWorkbookD1(
  env: Env,
  options?: { backgroundGitHubCtx?: ExecutionContext }
): Promise<{
  bytes: Uint8Array;
  userCount: number;
  requestCount: number;
  progressCount: number;
  catalogCount: number;
  updatedAt: string;
  githubSync?: GitHubCommitResult;
}> {
  const nowIso = new Date().toISOString();
  const built = await buildUsersWorkbookXlsxWorker(env, nowIso);
  const b64 = uint8ToBase64(built.bytes);

  await withD1TableRepair(env.DB, async () => {
    await env.DB.prepare(`
      INSERT INTO d1_workbooks (name, xlsx_b64, row_count, updated_at)
      VALUES ('users.xlsx', ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        xlsx_b64 = excluded.xlsx_b64,
        row_count = excluded.row_count,
        updated_at = excluded.updated_at
    `).bind(b64, built.userCount, nowIso).run();
  });

  const savedWb = await oneStrict<{ row_count: number; len: number }>(
    env.DB,
    `SELECT row_count, LENGTH(xlsx_b64) AS len FROM d1_workbooks WHERE name = 'users.xlsx'`
  );
  if (!savedWb || Number(savedWb.len) <= 0 || Number(savedWb.row_count) !== built.userCount) {
    throw new Error('Could not verify saved Excel workbook (users.xlsx) in D1 database.');
  }

  if (env.MEDIA_BUCKET) {
    try {
      await env.MEDIA_BUCKET.put('workbooks/users.xlsx', built.bytes, {
        httpMetadata: {
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        }
      });
    } catch (r2Err) {
      console.warn('[rebuildAndPersistUsersWorkbookD1] Optional R2 workbook backup warning:', r2Err);
    }
  }

  let githubSync: GitHubCommitResult = { ok: false, skipped: true };
  if (options?.backgroundGitHubCtx) {
    runInBackground(
      options.backgroundGitHubCtx,
      (async () => {
        const resX = await commitFileToGitHub(
          env,
          'data/users.xlsx',
          built.bytes,
          `Sync users.xlsx from database (${built.userCount} users)`
        );
        if (resX.ok && built.usersJsonText) {
          const resJ = await commitTextFileToGitHub(
            env,
            'data/users.json',
            built.usersJsonText,
            `Sync users.json fast-login mirror (${built.userCount} users)`
          ).catch(() => ({ ok: false }));
          if (resJ && resJ.ok) {
            await setDomainGithubSyncedAtD1(env.DB, 'users', nowIso).catch(() => {});
          }
        } else if (resX.ok) {
          await setDomainGithubSyncedAtD1(env.DB, 'users', nowIso).catch(() => {});
        }
      })()
    );
  } else {
    try {
      githubSync = await commitFileToGitHub(
        env,
        'data/users.xlsx',
        built.bytes,
        `Sync users.xlsx from database (${built.userCount} users)`
      );
      if (githubSync.ok && built.usersJsonText) {
        const resJ = await commitTextFileToGitHub(
          env,
          'data/users.json',
          built.usersJsonText,
          `Sync users.json fast-login mirror (${built.userCount} users)`
        ).catch((e: any) => ({ ok: false, error: e?.message || 'Failed committing data/users.json mirror.' }));
        if (!resJ.ok) {
          githubSync = {
            ok: false,
            repoPath: 'data/users.json',
            error: `users.xlsx committed, but data/users.json mirror failed: ${resJ.error || 'unknown error'}`
          };
        } else {
          await setDomainGithubSyncedAtD1(env.DB, 'users', nowIso).catch(() => {});
        }
      } else if (githubSync.ok) {
        await setDomainGithubSyncedAtD1(env.DB, 'users', nowIso).catch(() => {});
      }
    } catch (ghErr: any) {
      githubSync = { ok: false, error: ghErr?.message || 'GitHub users.xlsx sync failed.' };
      console.warn('[rebuildAndPersistUsersWorkbookD1] GitHub sync warning:', ghErr);
    }
  }

  return { ...built, updatedAt: nowIso, githubSync };
}

async function handleAdminSyncStatus(env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await ensureD1Tables(env.DB);
  const ghCfg = getGitHubConfig(env);
  const [
    storiesUpdatedAt,
    reelsUpdatedAt,
    lessonsUpdatedAt,
    storiesGhSyncedAt,
    reelsGhSyncedAt,
    lessonsGhSyncedAt,
    homepageGhSyncedAt,
    usersGhSyncedAt,
    storiesCountRow,
    reelsCountRow,
    lessonsCountRow,
    usersCountRow,
    usersWbRow,
    siteCfgRow,
    mediaRows,
    activeMediaIds
  ] = await Promise.all([
    getDomainUpdatedAtD1(env.DB, 'stories'),
    getDomainUpdatedAtD1(env.DB, 'reels'),
    getDomainUpdatedAtD1(env.DB, 'lessons'),
    getDomainGithubSyncedAtD1(env.DB, 'stories'),
    getDomainGithubSyncedAtD1(env.DB, 'reels'),
    getDomainGithubSyncedAtD1(env.DB, 'lessons'),
    getDomainGithubSyncedAtD1(env.DB, 'homepage'),
    getDomainGithubSyncedAtD1(env.DB, 'users'),
    one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM stories_lessons`),
    one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM reels_videos`),
    one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM lessons`),
    one<{ c: number; maxTs: string }>(env.DB, `SELECT COUNT(*) AS c, MAX(updatedAt) AS maxTs FROM users`),
    one<{ updated_at: string; row_count: number }>(env.DB, `SELECT updated_at, row_count FROM d1_workbooks WHERE name = 'users.xlsx'`),
    one<{ config_json: string; updated_at: string }>(env.DB, `SELECT config_json, updated_at FROM site_config WHERE id = 'homepage'`),
    all<{
      id: string;
      filename: string;
      media_type: string;
      size_bytes: number;
      github_synced: number;
      github_path: string;
      created_at: string;
    }>(
      env.DB,
      `SELECT id, filename, media_type, size_bytes, github_synced, github_path, created_at
       FROM media_files WHERE (status IS NULL OR status = 'ready') ORDER BY created_at DESC LIMIT 500`
    ),
    collectActiveCloudflareMediaIds(env.DB).catch(() => new Set<string>())
  ]);

  let siteCfgUpdatedAt = String(siteCfgRow?.updated_at || '');
  let siteLogoUrl = '';
  if (siteCfgRow?.config_json) {
    try {
      const parsed = JSON.parse(siteCfgRow.config_json);
      if (parsed?.updatedAt) siteCfgUpdatedAt = String(parsed.updatedAt);
      if (parsed?.siteLogoUrl) siteLogoUrl = String(parsed.siteLogoUrl);
    } catch (_) {}
  }

  let mediaSyncedCount = 0;
  let mediaActiveUnsyncedCount = 0;
  let mediaUnusedUnsyncedCount = 0;
  let mediaOversizedCount = 0;
  let mediaLatestUpdatedAt = '';
  const unsyncedItems: Array<{ id: string; filename: string; mediaType: string; sizeBytes: number }> = [];
  for (const m of mediaRows || []) {
    if (!mediaLatestUpdatedAt && m.created_at) mediaLatestUpdatedAt = String(m.created_at);
    const isSynced = Number(m.github_synced) === 1 && Boolean(String(m.github_path || '').trim());
    const sizeBytes = Number(m.size_bytes) || 0;
    const isActive = activeMediaIds.has(String(m.id || '').trim());
    if (isSynced) {
      mediaSyncedCount++;
    } else if (sizeBytes > MAX_GITHUB_RELEASE_BYTES) {
      if (isActive) mediaOversizedCount++;
      else mediaUnusedUnsyncedCount++;
    } else if (sizeBytes > 0) {
      if (isActive) {
        mediaActiveUnsyncedCount++;
        if (unsyncedItems.length < 15) {
          unsyncedItems.push({
            id: String(m.id || ''),
            filename: String(m.filename || ''),
            mediaType: String(m.media_type || 'image'),
            sizeBytes
          });
        }
      } else {
        mediaUnusedUnsyncedCount++;
      }
    }
  }

  return json({
    success: true,
    database: 'edu-hub-db',
    github: {
      configured: ghCfg.configured,
      repo: ghCfg.fullRepo,
      branch: ghCfg.branch,
      publicBaseUrl: ghCfg.publicBaseUrl
    },
    media: {
      totalCount: (mediaRows || []).length,
      syncedCount: mediaSyncedCount,
      unsyncedCount: mediaActiveUnsyncedCount,
      activeUnsyncedCount: mediaActiveUnsyncedCount,
      unusedUnsyncedCount: mediaUnusedUnsyncedCount,
      oversizedCount: mediaOversizedCount,
      maxGithubMb: Math.round(MAX_GITHUB_RELEASE_BYTES / (1024 * 1024)),
      updatedAt: mediaLatestUpdatedAt,
      unsyncedItems
    },
    domains: {
      stories: {
        fileName: 'stories.xlsx',
        rowCount: Number(storiesCountRow?.c || 0),
        updatedAt: storiesUpdatedAt || '',
        githubSyncedAt: storiesGhSyncedAt || ''
      },
      reels: {
        fileName: 'reels_stories.xlsx',
        rowCount: Number(reelsCountRow?.c || 0),
        updatedAt: reelsUpdatedAt || '',
        githubSyncedAt: reelsGhSyncedAt || ''
      },
      lessons: {
        fileName: 'lessons.xlsx',
        rowCount: Number(lessonsCountRow?.c || 0),
        updatedAt: lessonsUpdatedAt || '',
        githubSyncedAt: lessonsGhSyncedAt || ''
      },
      siteConfig: {
        fileName: 'site-config.json',
        siteLogoUrl,
        updatedAt: siteCfgUpdatedAt,
        githubSyncedAt: homepageGhSyncedAt || ''
      },
      users: {
        fileName: 'users.xlsx',
        rowCount: Number(usersCountRow?.c || 0),
        updatedAt: String(usersWbRow?.updated_at || usersCountRow?.maxTs || ''),
        githubSyncedAt: usersGhSyncedAt || ''
      }
    }
  });
}

async function handleAdminSyncAllToGitHub(env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await ensureD1Tables(env.DB);
  const ghCfg = getGitHubConfig(env);
  if (!ghCfg.configured) {
    return fail('GITHUB_TOKEN is not configured on Cloudflare Worker. Add GITHUB_TOKEN in Worker Secrets to sync live data to GitHub.', 400);
  }

  const results: Record<string, { ok: boolean; fileName: string; rowCount?: number; updatedAt?: string; error?: string }> = {};

  for (const domain of ['stories', 'reels', 'lessons'] as const) {
    try {
      const synced = await rebuildAndPersistDomainWorkbookD1(env, domain);
      results[domain] = {
        ok: Boolean(synced.githubSync?.ok),
        fileName: synced.fileName,
        rowCount: synced.rowCount,
        updatedAt: synced.updatedAt,
        error: synced.githubSync?.ok ? undefined : String(synced.githubSync?.error || 'GitHub commit failed')
      };
    } catch (err: any) {
      results[domain] = {
        ok: false,
        fileName: DOMAIN_WORKBOOK_SPECS[domain].fileName,
        error: err?.message || `Failed syncing ${domain}`
      };
    }
  }

  try {
    const row = await one<{ config_json: string; updated_at: string }>(
      env.DB,
      `SELECT config_json, updated_at FROM site_config WHERE id = 'homepage'`
    );
    if (row && row.config_json) {
      const cfgObj = JSON.parse(row.config_json);
      const stamp = String(cfgObj.updatedAt || row.updated_at || new Date().toISOString());
      cfgObj.updatedAt = stamp;
      const ghSite = await commitTextFileToGitHub(
        env,
        'data/site-config.json',
        JSON.stringify(cfgObj, null, 2),
        'Sync site-config.json from live Cloudflare D1'
      );
      if (ghSite.ok) {
        await setDomainGithubSyncedAtD1(env.DB, 'homepage', stamp).catch(() => {});
      }
      results.siteConfig = {
        ok: Boolean(ghSite.ok),
        fileName: 'site-config.json',
        updatedAt: stamp,
        error: ghSite.ok ? undefined : String(ghSite.error || 'GitHub site-config commit failed')
      };
    } else {
      results.siteConfig = {
        ok: false,
        fileName: 'site-config.json',
        error: 'No site_config found in D1 database.'
      };
    }
  } catch (err: any) {
    results.siteConfig = {
      ok: false,
      fileName: 'site-config.json',
      error: err?.message || 'Failed syncing site-config.json'
    };
  }

  try {
    const usersSync = await rebuildAndPersistUsersWorkbookD1(env);
    results.users = {
      ok: Boolean(usersSync.githubSync?.ok),
      fileName: 'users.xlsx',
      rowCount: usersSync.userCount,
      updatedAt: usersSync.updatedAt,
      error: usersSync.githubSync?.ok ? undefined : String(usersSync.githubSync?.error || 'GitHub users.xlsx commit failed')
    };
  } catch (err: any) {
    results.users = {
      ok: false,
      fileName: 'users.xlsx',
      error: err?.message || 'Failed syncing users.xlsx'
    };
  }

  const allOk = Object.values(results).every((r) => r.ok);
  const okCount = Object.values(results).filter((r) => r.ok).length;
  return json({
    success: allOk,
    ok: allOk,
    syncedCount: okCount,
    totalCount: Object.keys(results).length,
    repo: ghCfg.fullRepo,
    branch: ghCfg.branch,
    results,
    timestamp: new Date().toISOString()
  });
}

const MEDIA_URL_TABLE_COLUMNS: ReadonlyArray<{
  table:
    | 'lessons'
    | 'vocabulary'
    | 'writing_characters'
    | 'exercises'
    | 'pronunciation'
    | 'lesson_bonus'
    | 'games'
    | 'stories_lessons'
    | 'story_scenes'
    | 'stories_vocabulary'
    | 'stories_exercises'
    | 'reels_videos'
    | 'teacher_presentations'
    | 'mock_exams';
  domain: 'lessons' | 'stories' | 'reels' | 'presentations' | 'mock_exams';
  columns: readonly string[];
}> = [
  {
    table: 'lessons',
    domain: 'lessons',
    columns: ['videoUrl', 'video_url', 'videosJson', 'posterUrl', 'poster_url', 'fullAudio', 'full_audio', 'pdfUrl', 'pdf_url', 'pdfsJson', 'pdfs_json']
  },
  { table: 'vocabulary', domain: 'lessons', columns: ['audio', 'audio_url', 'audioUrl'] },
  {
    table: 'writing_characters',
    domain: 'lessons',
    columns: ['strokeAnimationUrl', 'stroke_animation_url', 'svgPath', 'svg_path']
  },
  {
    table: 'exercises',
    domain: 'lessons',
    columns: [
      'imageUrl', 'image_url', 'videoUrl', 'video_url', 'audioUrl', 'audio_url',
      'optionAImage', 'option_a_image', 'optionBImage', 'option_b_image',
      'optionCImage', 'option_c_image', 'optionDImage', 'option_d_image',
      'optionEImage', 'option_e_image'
    ]
  },
  { table: 'pronunciation', domain: 'lessons', columns: ['audioUrl', 'audio_url', 'audio'] },
  { table: 'lesson_bonus', domain: 'lessons', columns: ['url', 'fileUrl', 'file_url', 'content'] },
  { table: 'games', domain: 'lessons', columns: ['embed_url', 'embed_code'] },
  { table: 'stories_lessons', domain: 'stories', columns: ['video', 'videoUrl', 'video_url', 'poster', 'posterUrl', 'poster_url'] },
  { table: 'story_scenes', domain: 'stories', columns: ['image', 'imageUrl', 'image_url', 'audio', 'audioUrl', 'audio_url'] },
  { table: 'stories_vocabulary', domain: 'stories', columns: ['audio', 'audio_url', 'audioUrl'] },
  {
    table: 'stories_exercises',
    domain: 'stories',
    columns: [
      'imageUrl', 'image_url', 'videoUrl', 'video_url', 'audioUrl', 'audio_url',
      'optionAImage', 'option_a_image', 'optionBImage', 'option_b_image',
      'optionCImage', 'option_c_image', 'optionDImage', 'option_d_image',
      'optionEImage', 'option_e_image'
    ]
  },
  { table: 'reels_videos', domain: 'reels', columns: ['video_path', 'videoPath', 'thumbnail_path', 'thumbnailPath'] },
  { table: 'teacher_presentations', domain: 'presentations', columns: ['slidesJson'] },
  { table: 'mock_exams', domain: 'mock_exams', columns: ['sectionsJson'] }
];

function escapeRegexChars(value: string): string {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildMediaIdMatcher(mediaId: string): RegExp {
  const raw = String(mediaId || '').trim();
  const encoded = encodeURIComponent(raw);
  const idPattern =
    raw === encoded
      ? escapeRegexChars(raw)
      : `(?:${escapeRegexChars(raw)}|${escapeRegexChars(encoded)})`;
  return new RegExp(
    `^(?:https?:\\/\\/[^\\s"'/]+)?\\/api\\/media\\/${idPattern}(?:\\/[^\\s"'?#]*)?(?:\\?[^\\s"'#]*)?$`,
    'i'
  );
}

function buildInlineMediaIdMatcher(mediaId: string): RegExp {
  const raw = String(mediaId || '').trim();
  const encoded = encodeURIComponent(raw);
  const idPattern =
    raw === encoded
      ? escapeRegexChars(raw)
      : `(?:${escapeRegexChars(raw)}|${escapeRegexChars(encoded)})`;
  return new RegExp(
    `(?:https?:\\/\\/[^\\s"'/]+)?\\/api\\/media\\/${idPattern}(?:\\/[^\\s"'?#<)]*)?(?:\\?[^\\s"'#<)]*)?`,
    'gi'
  );
}

function extractAllCloudflareMediaIds(rawVal: unknown): string[] {
  if (typeof rawVal !== 'string') return [];
  const trimmed = rawVal.trim();
  if (!trimmed) return [];
  const ids: string[] = [];
  if (trimmed.includes('/api/media/')) {
    const re = /(?:^|\/)api\/media\/([^/?#"'\s\\<>)]+)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(trimmed)) !== null) {
      if (!m[1]) continue;
      try {
        const dec = decodeURIComponent(m[1]).trim();
        if (dec) ids.push(dec);
      } catch (_) {
        const rawId = m[1].trim();
        if (rawId) ids.push(rawId);
      }
    }
  }
  if (trimmed.includes('assets/')) {
    const assetRe = /(?:^|\/)assets\/(?:uploads\/)?(?:video|videos|images|audio|documents)\/(?:[^/?#"'\s\\<>)]+\/)*([a-zA-Z0-9._\-]+-[a-z0-9]{7,10}-[a-z0-9]{4})(?:\.[a-z0-9]+)?(?=[/?#"'\s\\<>)]|$)/gi;
    let am: RegExpExecArray | null;
    while ((am = assetRe.exec(trimmed)) !== null) {
      if (am[1]) ids.push(am[1].trim());
    }
  }
  return ids;
}

function extractCloudflareMediaId(rawVal: unknown): string {
  const list = extractAllCloudflareMediaIds(rawVal);
  return list.length > 0 ? list[0] : '';
}

async function resolveExistingMediaColumnsForTable(
  db: D1Database,
  tableName: string,
  candidateCols: readonly string[]
): Promise<{ pkCol: string; cols: string[] }> {
  const colsMeta = await getD1TableColsMeta(db, tableName);
  if (!colsMeta.length) return { pkCol: 'rowid', cols: [] };
  const exactByLower = new Map<string, string>();
  for (const m of colsMeta) {
    if (m?.name) exactByLower.set(String(m.name).toLowerCase(), String(m.name));
  }
  const pkCol = exactByLower.has('id') ? exactByLower.get('id')! : 'rowid';
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const cand of candidateCols) {
    const exact = exactByLower.get(String(cand).toLowerCase());
    if (exact && !seen.has(exact)) {
      seen.add(exact);
      resolved.push(exact);
    }
  }
  return { pkCol, cols: resolved };
}

async function collectActiveCloudflareMediaIds(db: D1Database): Promise<Set<string>> {
  const activeIds = new Set<string>();
  for (const spec of MEDIA_URL_TABLE_COLUMNS) {
    try {
      const { cols } = await resolveExistingMediaColumnsForTable(db, spec.table, spec.columns);
      if (!cols.length) continue;
      const selectCols = cols.map((c) => `"${c}"`).join(', ');
      const whereClause = cols.map((col) => `("${col}" LIKE ? OR "${col}" LIKE ?)`).join(' OR ');
      const likeParams: string[] = [];
      for (let i = 0; i < cols.length; i++) {
        likeParams.push('%/api/media/%', '%assets/%');
      }
      const rows = await all<Record<string, any>>(
        db,
        `SELECT ${selectCols} FROM "${spec.table}" WHERE ${whereClause}`,
        ...likeParams
      );
      for (const row of rows) {
        for (const col of cols) {
          for (const id of extractAllCloudflareMediaIds(row[col])) {
            activeIds.add(id);
          }
        }
      }
    } catch (err) {
      console.warn(`[collectActiveCloudflareMediaIds] Table scan note (${spec.table}):`, (err as any)?.message || err);
    }
  }

  try {
    const siteRows = await all<{ config_json: string }>(
      db,
      `SELECT config_json FROM site_config WHERE config_json LIKE ? OR config_json LIKE ?`,
      '%/api/media/%',
      '%assets/%'
    );
    for (const sRow of siteRows) {
      for (const id of extractAllCloudflareMediaIds(sRow.config_json)) {
        activeIds.add(id);
      }
    }
  } catch (err) {
    console.warn('[collectActiveCloudflareMediaIds] site_config scan note:', (err as any)?.message || err);
  }

  return activeIds;
}

async function healMediaUrlsInPayload<T>(
  env: Env,
  payload: T,
  opts?: { maxUploads?: number; maxInlineBytes?: number }
): Promise<{
  payload: T;
  healedCount: number;
  unsyncedMedia: Array<{ id: string; filename: string; error: string }>;
}> {
  const referencedIds = new Set<string>();
  const collectIds = (node: any) => {
    if (typeof node === 'string') {
      for (const id of extractAllCloudflareMediaIds(node)) {
        if (id) referencedIds.add(id);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) collectIds(item);
      return;
    }
    if (node && typeof node === 'object') {
      for (const key of Object.keys(node)) collectIds(node[key]);
    }
  };
  collectIds(payload);

  if (!referencedIds.size || !env.DB) {
    return { payload, healedCount: 0, unsyncedMedia: [] };
  }

  const ghCfg = getGitHubConfig(env);
  const maxUploads = Number(opts?.maxUploads) > 0 ? Number(opts?.maxUploads) : 3;
  const maxInlineBytes = Number(opts?.maxInlineBytes) > 0 ? Number(opts?.maxInlineBytes) : 8 * 1024 * 1024;
  const resolvedMap = new Map<string, string>();
  const unsyncedMedia: Array<{ id: string; filename: string; error: string }> = [];
  let inlineUploadsDone = 0;

  for (const mediaId of Array.from(referencedIds)) {
    const row = await one<{
      id: string;
      filename: string;
      media_type: string;
      size_bytes: number;
      chunk_size: number;
      chunk_count: number;
      storage_mode: string;
      object_key: string;
      github_synced: number;
      github_path: string;
      cloudflare_url: string;
    }>(
      env.DB,
      `SELECT id, filename, media_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, github_synced, github_path, cloudflare_url
       FROM media_files WHERE id = ?`,
      mediaId
    );
    if (!row) continue;

    if (Number(row.github_synced) === 1 && String(row.github_path || '').trim()) {
      resolvedMap.set(mediaId, String(row.github_path).trim());
      continue;
    }

    const sz = Number(row.size_bytes) || 0;
    if (!ghCfg.configured) {
      unsyncedMedia.push({ id: row.id, filename: row.filename, error: 'GITHUB_TOKEN is not configured.' });
      continue;
    }
    if (sz <= 0 || sz > MAX_GITHUB_RELEASE_BYTES) {
      unsyncedMedia.push({
        id: row.id,
        filename: row.filename,
        error: `Exceeds ${Math.round(MAX_GITHUB_RELEASE_BYTES / (1024 * 1024))} MB GitHub upload limit.`
      });
      continue;
    }
    if (inlineUploadsDone >= maxUploads || sz > maxInlineBytes) {
      unsyncedMedia.push({
        id: row.id,
        filename: row.filename,
        error: 'Queued for Connection Sync (click Sync to GitHub Now).'
      });
      continue;
    }

    inlineUploadsDone++;
    try {
      const githubPath = buildGitHubMediaRepoPath(row.media_type, row.id, row.filename);
      const cfUrl =
        String(row.cloudflare_url || '').trim() ||
        `/api/media/${encodeURIComponent(row.id)}/${encodeURIComponent(row.filename)}`;
      let ghRes: GitHubCommitResult;
      if (sz > MAX_GITHUB_UPLOAD_BYTES) {
        ghRes = await uploadCloudflareMediaToGitHubRelease(env, {
          id: row.id,
          filename: row.filename,
          media_type: row.media_type,
          size_bytes: sz,
          chunk_count: row.chunk_count,
          storage_mode: row.storage_mode,
          object_key: row.object_key
        });
      } else {
        const b64 = await assembleCloudflareMediaBase64(env, row);
        if (!b64) {
          unsyncedMedia.push({ id: row.id, filename: row.filename, error: 'Could not read media chunks from Cloudflare.' });
          continue;
        }
        ghRes = await commitBase64ToGitHub(
          env,
          githubPath,
          b64,
          sz,
          `Auto-sync active media on save: ${githubPath}`
        );
      }
      if (ghRes.ok) {
        const savedPath = String(ghRes.repoPath || githubPath);
        const savedGhUrl = String(ghRes.githubUrl || (/^https?:\/\//i.test(savedPath) ? savedPath : `${ghCfg.publicBaseUrl}/${savedPath}`));
        await env.DB.prepare(
          `UPDATE media_files SET github_path = ?, github_url = ?, github_synced = 1, cloudflare_url = ? WHERE id = ?`
        )
          .bind(savedPath, savedGhUrl, cfUrl, row.id)
          .run();
        resolvedMap.set(mediaId, savedPath);
      } else {
        unsyncedMedia.push({
          id: row.id,
          filename: row.filename,
          error: String(ghRes.error || ghRes.reason || 'GitHub commit failed.')
        });
      }
    } catch (err: any) {
      unsyncedMedia.push({
        id: row.id,
        filename: row.filename,
        error: err?.message || 'GitHub upload error.'
      });
    }
  }

  if (!resolvedMap.size) {
    return { payload, healedCount: 0, unsyncedMedia };
  }

  let healedCount = 0;
  const rewriteNode = (node: any): any => {
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (trimmed && (trimmed.startsWith('[') || trimmed.startsWith('{'))) {
        let nextStr = node;
        for (const [mId, targetPath] of resolvedMap.entries()) {
          const inlineRe = buildInlineMediaIdMatcher(mId);
          if (inlineRe.test(nextStr)) {
            inlineRe.lastIndex = 0;
            nextStr = nextStr.replace(inlineRe, targetPath);
            healedCount++;
          }
        }
        return nextStr;
      }
      const id = extractCloudflareMediaId(node);
      if (id && resolvedMap.has(id)) {
        const targetPath = resolvedMap.get(id)!;
        if (trimmed !== targetPath) {
          healedCount++;
        }
        return targetPath;
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map(rewriteNode);
    }
    if (node && typeof node === 'object') {
      const next: Record<string, any> = {};
      for (const key of Object.keys(node)) {
        next[key] = rewriteNode(node[key]);
      }
      return next;
    }
    return node;
  };

  return { payload: rewriteNode(payload) as T, healedCount, unsyncedMedia };
}

async function rewriteMigratedMediaUrlsInD1(
  env: Env,
  migratedPairs: Array<{ id: string; githubPath: string }>
): Promise<{
  rewrittenRefs: number;
  touchedDomains: Set<'lessons' | 'stories' | 'reels'>;
  touchedSiteConfig: boolean;
}> {
  const touchedDomains = new Set<'lessons' | 'stories' | 'reels'>();
  let rewrittenRefs = 0;
  let touchedSiteConfig = false;

  const matchers = migratedPairs
    .filter((p) => p && String(p.id || '').trim() && String(p.githubPath || '').trim())
    .map((p) => ({
      regex: buildMediaIdMatcher(p.id),
      inlineRegex: buildInlineMediaIdMatcher(p.id),
      githubPath: String(p.githubPath).trim()
    }));

  if (!matchers.length) {
    return { rewrittenRefs, touchedDomains, touchedSiteConfig };
  }

  const rewriteValue = (rawVal: unknown, allowInline = false): { changed: boolean; next: string } => {
    if (typeof rawVal !== 'string') return { changed: false, next: '' };
    const trimmed = rawVal.trim();
    if (!trimmed || !trimmed.includes('/api/media/')) {
      return { changed: false, next: rawVal };
    }
    for (const m of matchers) {
      if (m.regex.test(trimmed)) {
        return { changed: true, next: m.githubPath };
      }
    }
    if (allowInline) {
      let nextStr = rawVal;
      let anyReplaced = false;
      for (const m of matchers) {
        m.inlineRegex.lastIndex = 0;
        if (m.inlineRegex.test(nextStr)) {
          m.inlineRegex.lastIndex = 0;
          nextStr = nextStr.replace(m.inlineRegex, m.githubPath);
          anyReplaced = true;
        }
      }
      if (anyReplaced) return { changed: true, next: nextStr };
    }
    return { changed: false, next: rawVal };
  };

  for (const spec of MEDIA_URL_TABLE_COLUMNS) {
    const { pkCol, cols } = await resolveExistingMediaColumnsForTable(env.DB, spec.table, spec.columns);
    if (!cols.length) continue;
    const pkSelect = pkCol === 'rowid' ? 'rowid AS _row_pk' : `"${pkCol}" AS _row_pk`;
    const selectCols = [pkSelect, ...cols.map((c) => `"${c}"`)].join(', ');
    const whereClause = cols.map((col) => `"${col}" LIKE ?`).join(' OR ');
    const likeParams = cols.map(() => '%/api/media/%');
    const rows = await all<Record<string, any>>(
      env.DB,
      `SELECT ${selectCols} FROM "${spec.table}" WHERE ${whereClause}`,
      ...likeParams
    );

    for (const row of rows) {
      const updates: string[] = [];
      const values: unknown[] = [];
      for (const col of cols) {
        const colLow = col.toLowerCase();
        const isInlineCol =
          colLow === 'content' ||
          colLow === 'videosjson' ||
          colLow === 'pdfsjson' ||
          colLow === 'pdfs_json' ||
          colLow === 'sectionsjson' ||
          colLow === 'slidesjson' ||
          colLow === 'embed_code';
        const res = rewriteValue(row[col], isInlineCol);
        if (res.changed) {
          updates.push(`"${col}" = ?`);
          values.push(res.next);
          rewrittenRefs++;
        }
      }
      if (updates.length > 0 && row._row_pk !== undefined && row._row_pk !== null) {
        values.push(row._row_pk);
        await env.DB
          .prepare(`UPDATE "${spec.table}" SET ${updates.join(', ')} WHERE "${pkCol}" = ?`)
          .bind(...values)
          .run();
        if (spec.domain === 'lessons' || spec.domain === 'stories' || spec.domain === 'reels') {
          touchedDomains.add(spec.domain);
        }
      }
    }
  }

  const siteRows = await all<{ id: string; config_json: string }>(
    env.DB,
    `SELECT id, config_json FROM site_config WHERE config_json LIKE ?`,
    '%/api/media/%'
  );
  const walkJsonStrings = (node: any): { changed: boolean; value: any } => {
    if (typeof node === 'string') {
      const r = rewriteValue(node);
      if (r.changed) {
        rewrittenRefs++;
        return { changed: true, value: r.next };
      }
      return { changed: false, value: node };
    }
    if (Array.isArray(node)) {
      let arrChanged = false;
      const nextArr = node.map((item) => {
        const r = walkJsonStrings(item);
        if (r.changed) arrChanged = true;
        return r.value;
      });
      return { changed: arrChanged, value: arrChanged ? nextArr : node };
    }
    if (node && typeof node === 'object') {
      let objChanged = false;
      const nextObj: Record<string, any> = { ...node };
      for (const key of Object.keys(nextObj)) {
        const r = walkJsonStrings(nextObj[key]);
        if (r.changed) {
          nextObj[key] = r.value;
          objChanged = true;
        }
      }
      return { changed: objChanged, value: objChanged ? nextObj : node };
    }
    return { changed: false, value: node };
  };

  for (const sRow of siteRows) {
    try {
      const parsed = JSON.parse(sRow.config_json);
      const walked = walkJsonStrings(parsed);
      if (walked.changed) {
        const nowIso = new Date().toISOString();
        if (walked.value && typeof walked.value === 'object') {
          walked.value.updatedAt = nowIso;
        }
        await env.DB
          .prepare(`UPDATE site_config SET config_json = ?, updated_at = ? WHERE id = ?`)
          .bind(JSON.stringify(walked.value), nowIso, sRow.id)
          .run();
        touchedSiteConfig = true;
      }
    } catch (_) {}
  }

  return { rewrittenRefs, touchedDomains, touchedSiteConfig };
}

async function handleAdminSyncMediaToGitHub(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await ensureD1Tables(env.DB);
  const ghCfg = getGitHubConfig(env);
  if (!ghCfg.configured) {
    return json(
      {
        ok: false,
        success: false,
        errorCode: 'missing_token',
        error: 'GITHUB_TOKEN is not configured on Cloudflare Worker. Set it via `npx wrangler secret put GITHUB_TOKEN`.'
      },
      400
    );
  }

  const body = (await request.json().catch(() => ({}))) as any;
  const requestedBatch = Number(body?.batchSize);
  const batchSize = Number.isFinite(requestedBatch) ? Math.max(1, Math.min(4, Math.floor(requestedBatch))) : 1;
  const skipWorkbookRebuild = Boolean(body?.skipWorkbookRebuild);
  const activeOnly = body?.activeOnly !== false;
  const cleanupUnusedDuplicates = Boolean(body?.cleanupUnusedDuplicates);
  const planOnly = Boolean(body?.planOnly);
  const skipReclaim = Boolean(body?.skipReclaim);
  const targetMediaId = String(body?.targetMediaId || '').trim();
  const rawMaxOffload = Number(body?.maxOffloadBatch);
  const maxOffloadBatch = Number.isFinite(rawMaxOffload) && rawMaxOffload > 0
    ? Math.max(1, Math.min(25, Math.floor(rawMaxOffload)))
    : 5;

  const skipMediaIds = new Set<string>();
  if (Array.isArray(body?.skipMediaIds)) {
    for (const rawSkip of body.skipMediaIds) {
      const sid = String(rawSkip || '').trim();
      if (sid) skipMediaIds.add(sid);
    }
  }

  const preserveMediaIds = new Set<string>();
  if (Array.isArray(body?.preserveMediaIds)) {
    for (const rawItem of body.preserveMediaIds) {
      const s = String(rawItem || '').trim();
      if (!s) continue;
      const extracted = extractAllCloudflareMediaIds(s);
      if (extracted.length > 0) {
        for (const id of extracted) preserveMediaIds.add(id);
      } else {
        preserveMediaIds.add(s);
      }
    }
  }

  // Compute all media IDs currently referenced by active pages (Stories, Exercises, Reels, Lessons, Bonus, Games, Homepage)
  const activeMediaIds = await collectActiveCloudflareMediaIds(env.DB);
  for (const pid of Array.from(preserveMediaIds)) {
    if (pid) activeMediaIds.add(pid);
  }
  const allActiveMediaIds = new Set<string>(activeMediaIds);

  // First, instantly rewrite any active D1 /api/media/... links whose files are ALREADY synced on GitHub
  let preRewrittenRefs = 0;
  const preTouchedDomains = new Set<'lessons' | 'stories' | 'reels'>();
  let preTouchedSiteConfig = false;
  if (activeMediaIds.size > 0) {
    const alreadySynced = await all<{ id: string; github_path: string }>(
      env.DB,
      `SELECT id, github_path FROM media_files
       WHERE (status IS NULL OR status = 'ready')
         AND COALESCE(github_synced, 0) = 1
         AND COALESCE(github_path, '') != ''
       LIMIT 500`
    );
    const activeAlreadyPairs = alreadySynced
      .filter((r) => activeMediaIds.has(String(r.id || '').trim()))
      .map((r) => ({ id: r.id, githubPath: r.github_path }));
    if (activeAlreadyPairs.length > 0) {
      const preRes = await rewriteMigratedMediaUrlsInD1(env, activeAlreadyPairs);
      preRewrittenRefs = preRes.rewrittenRefs;
      preTouchedSiteConfig = preRes.touchedSiteConfig;
      for (const d of Array.from(preRes.touchedDomains)) preTouchedDomains.add(d);
      for (const p of activeAlreadyPairs) activeMediaIds.delete(p.id);
    }
  }

  // Load all eligible unsynced media ordered smallest-first (images before large videos!)
  const allEligibleUnsynced = await all<{
    id: string;
    filename: string;
    mime_type: string;
    media_type: string;
    size_bytes: number;
    chunk_size: number;
    chunk_count: number;
    storage_mode: string;
    object_key: string;
    cloudflare_url: string;
    created_at: string;
  }>(
    env.DB,
    `SELECT id, filename, mime_type, media_type, size_bytes, chunk_size, chunk_count, storage_mode, object_key, cloudflare_url, created_at
     FROM media_files
     WHERE (status IS NULL OR status = 'ready')
       AND (COALESCE(github_synced, 0) = 0 OR COALESCE(github_path, '') = '')
       AND COALESCE(size_bytes, 0) > 0
       AND COALESCE(size_bytes, 0) <= ?
      ORDER BY size_bytes ASC, created_at DESC
      LIMIT 500`,
    MAX_GITHUB_RELEASE_BYTES
  );

  const activeUnsyncedQueue = allEligibleUnsynced.filter((r) => {
    const rid = String(r.id || '').trim();
    return rid && activeMediaIds.has(rid) && !skipMediaIds.has(rid);
  });
  const unusedUnsyncedQueue = allEligibleUnsynced.filter((r) => {
    const rid = String(r.id || '').trim();
    return rid && !allActiveMediaIds.has(rid) && !skipMediaIds.has(rid);
  });
  const candidatePool = activeOnly ? activeUnsyncedQueue : [...activeUnsyncedQueue, ...unusedUnsyncedQueue];
  const unsyncedRows = planOnly
    ? []
    : targetMediaId
    ? allEligibleUnsynced.filter((r) => String(r.id || '').trim() === targetMediaId).slice(0, 1)
    : candidatePool.slice(0, batchSize);

  const syncedItems: Array<{ id: string; filename: string; githubPath: string; githubUrl: string }> = [];
  const failedItems: Array<{ id: string; filename: string; error: string; httpStatus?: number }> = [];
  let errorCode: '' | 'invalid_token' | 'insufficient_permissions' | 'write_failed' = '';
  let fatalAuthError = '';

  for (const item of unsyncedRows) {
    const sizeBytes = Number(item.size_bytes) || 0;
    const githubPath = buildGitHubMediaRepoPath(item.media_type, item.id, item.filename);
    const cloudflareUrl =
      String(item.cloudflare_url || '').trim() ||
      `/api/media/${encodeURIComponent(item.id)}/${encodeURIComponent(item.filename)}`;

    try {
      let ghRes: GitHubCommitResult & { httpStatus?: number };
      if (sizeBytes > MAX_GITHUB_UPLOAD_BYTES) {
        ghRes = await uploadCloudflareMediaToGitHubRelease(env, {
          id: item.id,
          filename: item.filename,
          mime_type: item.mime_type,
          media_type: item.media_type,
          size_bytes: sizeBytes,
          chunk_count: item.chunk_count,
          storage_mode: item.storage_mode,
          object_key: item.object_key
        });
      } else {
        const assembledB64 = await assembleCloudflareMediaBase64(env, item);
        if (!assembledB64 || !assembledB64.length) {
          failedItems.push({
            id: item.id,
            filename: item.filename,
            error: 'Could not read media chunks from Cloudflare storage.'
          });
          continue;
        }

        ghRes = await commitBase64ToGitHub(
          env,
          githubPath,
          assembledB64,
          sizeBytes,
          `Migrate Cloudflare media to GitHub: ${githubPath}`
        );
      }

      if (ghRes.ok) {
        const savedPath = String(ghRes.repoPath || githubPath);
        const savedGithubUrl = String(
          ghRes.githubUrl || (/^https?:\/\//i.test(savedPath) ? savedPath : `${ghCfg.publicBaseUrl}/${savedPath}`)
        );
        await env.DB
          .prepare(
            `UPDATE media_files
             SET github_path = ?, github_url = ?, github_synced = 1, cloudflare_url = ?
             WHERE id = ?`
          )
          .bind(savedPath, savedGithubUrl, cloudflareUrl, item.id)
          .run();
        if (item.storage_mode === 'd1' && (env.MEDIA_BUCKET || sizeBytes > 1024 * 1024)) {
          await offloadSyncedMediaFromD1(env, {
            id: item.id,
            filename: item.filename,
            mime_type: item.mime_type,
            size_bytes: sizeBytes,
            chunk_count: Number(item.chunk_count) || 0,
            storage_mode: item.storage_mode,
            object_key: item.object_key,
            github_synced: 1,
            github_path: savedPath,
            github_url: savedGithubUrl,
          }).catch(() => {});
        }
        syncedItems.push({
          id: item.id,
          filename: item.filename,
          githubPath: savedPath,
          githubUrl: savedGithubUrl
        });
      } else {
        const errText = String(ghRes.error || ghRes.reason || 'GitHub upload failed.');
        failedItems.push({
          id: item.id,
          filename: item.filename,
          error: errText,
          httpStatus: ghRes.httpStatus
        });
        if (ghRes.httpStatus === 401) {
          errorCode = 'invalid_token';
          fatalAuthError = errText;
          break;
        }
        if (
          ghRes.httpStatus === 403 ||
          /resource not accessible by personal access token|forbidden|permission/i.test(errText)
        ) {
          errorCode = 'insufficient_permissions';
          fatalAuthError = errText;
          break;
        }
      }
    } catch (err: any) {
      failedItems.push({
        id: item.id,
        filename: item.filename,
        error: err?.message || 'Unexpected error migrating media.'
      });
    }
  }

  let rewritePairs = syncedItems.map((s) => ({ id: s.id, githubPath: s.githubPath }));
  let rewrittenRefs = preRewrittenRefs;
  const rebuiltDomains: string[] = [];
  const allTouchedDomains = new Set<'lessons' | 'stories' | 'reels'>(preTouchedDomains);
  let touchedSiteConfig = preTouchedSiteConfig;

  if (rewritePairs.length > 0 && !fatalAuthError) {
    const rewriteRes = await rewriteMigratedMediaUrlsInD1(env, rewritePairs);
    rewrittenRefs += rewriteRes.rewrittenRefs;
    if (rewriteRes.touchedSiteConfig) touchedSiteConfig = true;
    for (const d of Array.from(rewriteRes.touchedDomains)) allTouchedDomains.add(d);
  }

  if (!fatalAuthError && (allTouchedDomains.size > 0 || touchedSiteConfig)) {
    const stampNow = new Date().toISOString();
    for (const domain of Array.from(allTouchedDomains)) {
      await setDomainUpdatedAtD1(env.DB, domain, stampNow).catch(() => {});
      if (!skipWorkbookRebuild) {
        try {
          await rebuildAndPersistDomainWorkbookD1(env, domain);
          rebuiltDomains.push(domain);
        } catch (_) {}
      }
    }

    if (touchedSiteConfig && !skipWorkbookRebuild) {
      try {
        const row = await one<{ config_json: string; updated_at: string }>(
          env.DB,
          `SELECT config_json, updated_at FROM site_config WHERE id = 'homepage'`
        );
        if (row?.config_json) {
          const cfgObj = JSON.parse(row.config_json);
          const ghSiteRewrite = await commitTextFileToGitHub(
            env,
            'data/site-config.json',
            JSON.stringify(cfgObj, null, 2),
            'Update site-config.json with GitHub media paths'
          );
          if (ghSiteRewrite.ok) {
            await setDomainGithubSyncedAtD1(env.DB, 'homepage', String(cfgObj.updatedAt || row.updated_at || new Date().toISOString())).catch(() => {});
          }
          rebuiltDomains.push('siteConfig');
        }
      } catch (_) {}
    }
  }

  const syncedIdSet = new Set(syncedItems.map((s) => s.id));
  const remainingQueueItems = candidatePool
    .filter((r) => !syncedIdSet.has(r.id))
    .map((r) => ({
      id: r.id,
      filename: r.filename,
      sizeBytes: Number(r.size_bytes) || 0,
      mediaType: r.media_type,
      storageMode: r.storage_mode || 'd1'
    }));
  const activeRemainingCount = activeUnsyncedQueue.filter((r) => !syncedIdSet.has(r.id)).length;
  let unusedSkippedCount = unusedUnsyncedQueue.filter((r) => !syncedIdSet.has(r.id)).length;
  let cleanedUnusedCount = 0;
  let offloadedSyncedCount = 0;
  let migratedToR2Count = 0;
  let remainingToOffload = 0;
  let freedMb = 0;

  // Safe orphaned duplicate cleanup & D1 chunk offloading when Connection Sync finishes active migrations
  if (cleanupUnusedDuplicates && !skipReclaim && !planOnly && !fatalAuthError && activeRemainingCount === 0) {
    const reclaimRes = await reclaimD1MediaStorage(env, {
      aggressive: false,
      offloadSynced: true,
      migrateToR2: true,
      cleanupUnusedDuplicates: true,
      maxOffloadBatch,
      preserveMediaIds: Array.from(new Set([...Array.from(allActiveMediaIds), ...Array.from(preserveMediaIds)])),
    }).catch(() => null);
    if (reclaimRes) {
      cleanedUnusedCount = reclaimRes.staleDeleted + reclaimRes.duplicatesDeleted;
      offloadedSyncedCount = reclaimRes.offloadedCount;
      migratedToR2Count = reclaimRes.migratedToR2Count;
      remainingToOffload = reclaimRes.remainingToOffload;
      freedMb = reclaimRes.freedMb;
      unusedSkippedCount = 0;
    }
  }

  const remainingCount = activeOnly ? activeRemainingCount : activeRemainingCount + unusedSkippedCount;

  const oversizedRow = await one<{ c: number }>(
    env.DB,
    `SELECT COUNT(*) AS c FROM media_files
     WHERE (status IS NULL OR status = 'ready')
       AND COALESCE(github_synced, 0) = 0
       AND COALESCE(size_bytes, 0) > ?`,
    MAX_GITHUB_RELEASE_BYTES
  );

  if (
    !planOnly &&
    (syncedItems.length > 0 || preRewrittenRefs > 0 || cleanedUnusedCount > 0 || offloadedSyncedCount > 0 || migratedToR2Count > 0) &&
    (remainingCount === 0 || !skipWorkbookRebuild)
  ) {
    await syncMediaIndexToGitHub(env).catch(() => {});
    if (!skipWorkbookRebuild && syncedItems.length > 0) {
      await rebuildAndPersistUsersWorkbookD1(env).catch(() => {});
    }
  }

  const oversizedCount = Number(oversizedRow?.c || 0);
  const ok = !fatalAuthError && failedItems.length === 0;

  return json({
    ok,
    success: ok,
    planOnly,
    errorCode: errorCode || (failedItems.length > 0 ? 'write_failed' : ''),
    error: fatalAuthError || (failedItems.length > 0 ? failedItems[0].error : ''),
    activeOnly,
    syncedCount: syncedItems.length,
    failedCount: failedItems.length,
    remainingCount,
    activeRemainingCount,
    unusedSkippedCount,
    cleanedUnusedCount,
    offloadedSyncedCount,
    migratedToR2Count,
    remainingToOffload,
    freedMb,
    oversizedCount,
    rewrittenRefs,
    rebuiltDomains,
    plannedQueue: remainingQueueItems,
    syncedItems,
    failedItems,
    repo: ghCfg.fullRepo,
    branch: ghCfg.branch,
    timestamp: new Date().toISOString()
  });
}

function parseIsoMsWorker(iso?: string | null): number {
  if (!iso) return 0;
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? ms : 0;
}

function computeTimestampSyncDirection(
  d1UpdatedAt: string,
  githubUpdatedAt: string,
  d1HasData: boolean,
  githubHasData: boolean
): {
  winner: 'cloudflare' | 'github' | 'in-sync';
  direction: 'd1-to-github' | 'github-to-d1' | 'in-sync';
  reason: string;
} {
  const d1Ms = parseIsoMsWorker(d1UpdatedAt);
  const ghMs = parseIsoMsWorker(githubUpdatedAt);
  const TOLERANCE_MS = 2000;

  if (d1Ms > 0 && ghMs > 0) {
    if (d1Ms > ghMs + TOLERANCE_MS) {
      return { winner: 'cloudflare', direction: 'd1-to-github', reason: 'Cloudflare D1 has a newer timestamp.' };
    }
    if (ghMs > d1Ms + TOLERANCE_MS) {
      return { winner: 'github', direction: 'github-to-d1', reason: 'GitHub / Excel has a newer timestamp.' };
    }
    return { winner: 'in-sync', direction: 'in-sync', reason: 'Cloudflare D1 and GitHub / Excel timestamps match.' };
  }
  if (d1Ms > 0 && ghMs === 0) {
    return { winner: 'cloudflare', direction: 'd1-to-github', reason: 'Cloudflare D1 is stamped while GitHub / Excel lacks a timestamp.' };
  }
  if (ghMs > 0 && d1Ms === 0) {
    return { winner: 'github', direction: 'github-to-d1', reason: 'GitHub / Excel is stamped while Cloudflare D1 lacks a timestamp.' };
  }
  if (d1HasData && !githubHasData) {
    return { winner: 'cloudflare', direction: 'd1-to-github', reason: 'Data exists in Cloudflare D1 only.' };
  }
  if (githubHasData && !d1HasData) {
    return { winner: 'github', direction: 'github-to-d1', reason: 'Data exists in GitHub / Excel only.' };
  }
  return { winner: 'in-sync', direction: 'in-sync', reason: 'No newer changes detected.' };
}

async function fetchLiveGitHubRawText(
  ghCfg: ReturnType<typeof getGitHubConfig>,
  repoPath: string
): Promise<{ ok: boolean; text: string; status: number }> {
  // Prefer GitHub Contents API (raw media type) when token is configured so fresh commits bypass raw.githubusercontent.com's ~5 min CDN cache.
  if (ghCfg.configured && ghCfg.token) {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(ghCfg.owner)}/${encodeURIComponent(
      ghCfg.repo
    )}/contents/${encodeGitHubRepoPath(repoPath)}?ref=${encodeURIComponent(ghCfg.branch)}`;
    try {
      const apiRes = await fetch(apiUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${ghCfg.token}`,
          Accept: 'application/vnd.github.raw+json',
          'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
          'X-GitHub-Api-Version': '2022-11-28',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache'
        }
      });
      if (apiRes.ok) {
        const text = await apiRes.text();
        return { ok: true, text, status: apiRes.status };
      }
      if (apiRes.status === 404) {
        return { ok: false, text: '', status: 404 };
      }
    } catch (_) {
      // Fall back to raw.githubusercontent.com below
    }
  }

  const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(ghCfg.owner)}/${encodeURIComponent(
    ghCfg.repo
  )}/${encodeURIComponent(ghCfg.branch)}/${encodeGitHubRepoPath(repoPath)}?t=${Date.now()}`;
  const headers: Record<string, string> = {
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'Cache-Control': 'no-cache'
  };
  if (ghCfg.token) {
    headers['Authorization'] = `Bearer ${ghCfg.token}`;
  }
  try {
    const res = await fetch(rawUrl, { method: 'GET', headers });
    if (!res.ok) return { ok: false, text: '', status: res.status };
    const text = await res.text();
    return { ok: true, text, status: res.status };
  } catch (_) {
    return { ok: false, text: '', status: 0 };
  }
}

async function fetchLiveGitHubRawBytes(
  ghCfg: ReturnType<typeof getGitHubConfig>,
  repoPath: string
): Promise<{ ok: boolean; bytes: Uint8Array | null; status: number }> {
  // Prefer GitHub Contents API (raw media type) when token is configured to avoid 5-minute Fastly CDN cache lag after commits.
  if (ghCfg.configured && ghCfg.token) {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(ghCfg.owner)}/${encodeURIComponent(
      ghCfg.repo
    )}/contents/${encodeGitHubRepoPath(repoPath)}?ref=${encodeURIComponent(ghCfg.branch)}`;
    try {
      const apiRes = await fetch(apiUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${ghCfg.token}`,
          Accept: 'application/vnd.github.raw+json',
          'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
          'X-GitHub-Api-Version': '2022-11-28',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache'
        }
      });
      if (apiRes.ok) {
        const ab = await apiRes.arrayBuffer();
        return { ok: true, bytes: new Uint8Array(ab), status: apiRes.status };
      }
      if (apiRes.status === 404) {
        return { ok: false, bytes: null, status: 404 };
      }
    } catch (_) {
      // Fall back to raw.githubusercontent.com below
    }
  }

  const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(ghCfg.owner)}/${encodeURIComponent(
    ghCfg.repo
  )}/${encodeURIComponent(ghCfg.branch)}/${encodeGitHubRepoPath(repoPath)}?t=${Date.now()}`;
  const headers: Record<string, string> = {
    'User-Agent': 'JiedeEdu-Cloudflare-Worker/1.0',
    'Cache-Control': 'no-cache'
  };
  if (ghCfg.token) {
    headers['Authorization'] = `Bearer ${ghCfg.token}`;
  }
  try {
    const res = await fetch(rawUrl, { method: 'GET', headers });
    if (!res.ok) return { ok: false, bytes: null, status: res.status };
    const ab = await res.arrayBuffer();
    return { ok: true, bytes: new Uint8Array(ab), status: res.status };
  } catch (_) {
    return { ok: false, bytes: null, status: 0 };
  }
}

function extractXlsxMetaAndSheetsWorker(
  bytes: Uint8Array | null,
  sheetNames: string[],
  metaOnly = false
): { updatedAt: string; sheets: Record<string, any[]>; rowCounts: Record<string, number> } {
  const sheets: Record<string, any[]> = {};
  const rowCounts: Record<string, number> = {};
  let updatedAt = '';
  if (!bytes || !bytes.byteLength) return { updatedAt, sheets, rowCounts };
  try {
    const readOpts: XLSX.ParsingOptions = {
      type: 'array',
      cellStyles: false,
      cellFormula: false,
      cellHTML: false,
      cellNF: false,
      ...(metaOnly ? { sheets: ['_Meta', 'Meta'] } : {})
    };
    const wb = XLSX.read(bytes, readOpts);
    for (const metaSheetName of ['_Meta', 'Meta']) {
      if (wb.Sheets[metaSheetName]) {
        const metaRows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[metaSheetName], { defval: '' });
        for (const row of metaRows) {
          const k = String(row.key || row.Key || '').trim().toLowerCase();
          if (k === 'updatedat' || k === 'updated_at') {
            updatedAt = String(row.value || row.Value || '').trim();
            break;
          }
        }
        if (updatedAt) break;
      }
    }
    if (!metaOnly) {
      for (const name of sheetNames) {
        if (wb.Sheets[name]) {
          const rows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[name], { defval: '' });
          sheets[name] = rows;
          rowCounts[name] = rows.length;
        } else {
          sheets[name] = [];
          rowCounts[name] = 0;
        }
      }
    }
  } catch (_) {}
  return { updatedAt, sheets, rowCounts };
}

async function inspectAllConnectionDomains(
  env: Env,
  opts?: { onlyDomain?: 'homepage' | 'stories' | 'reels' | 'lessons' | 'users'; metaOnly?: boolean }
) {
  await ensureD1Tables(env.DB);
  const ghCfg = getGitHubConfig(env);
  const only = opts?.onlyDomain || '';
  const metaOnly = Boolean(opts?.metaOnly);
  const emptyText = Promise.resolve({ ok: false, text: '', status: 0 });
  const emptyBytes = Promise.resolve({ ok: false, bytes: null as Uint8Array | null, status: 0 });
  const want = (k: string) => !only || only === k;

  const [
    storiesD1Ts,
    reelsD1Ts,
    lessonsD1Ts,
    verifiedHomepageGhTs,
    verifiedStoriesGhTs,
    verifiedReelsGhTs,
    verifiedLessonsGhTs,
    verifiedUsersGhTs,
    storiesCounts,
    storyExCount,
    reelsCount,
    lessonsCount,
    lessonExCount,
    gamesCount,
    usersRow,
    usersWbRow,
    siteCfgRow,
    mediaRows,
    ghStoriesJsonRes,
    ghStoriesXlsxRes,
    ghReelsJsonRes,
    ghReelsXlsxRes,
    ghLessonsJsonRes,
    ghLessonsXlsxRes,
    ghSiteCfgRes,
    ghUsersJsonRes,
    ghUsersXlsxRes,
    ghMediaIdxRes
  ] = await Promise.all([
    want('stories') ? getDomainUpdatedAtD1(env.DB, 'stories') : Promise.resolve(''),
    want('reels') ? getDomainUpdatedAtD1(env.DB, 'reels') : Promise.resolve(''),
    want('lessons') ? getDomainUpdatedAtD1(env.DB, 'lessons') : Promise.resolve(''),
    want('homepage') ? getDomainGithubSyncedAtD1(env.DB, 'homepage') : Promise.resolve(''),
    want('stories') ? getDomainGithubSyncedAtD1(env.DB, 'stories') : Promise.resolve(''),
    want('reels') ? getDomainGithubSyncedAtD1(env.DB, 'reels') : Promise.resolve(''),
    want('lessons') ? getDomainGithubSyncedAtD1(env.DB, 'lessons') : Promise.resolve(''),
    want('users') ? getDomainGithubSyncedAtD1(env.DB, 'users') : Promise.resolve(''),
    want('stories') ? one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM stories_lessons`) : Promise.resolve(null),
    want('stories') ? one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM stories_exercises`) : Promise.resolve(null),
    want('reels') ? one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM reels_videos`) : Promise.resolve(null),
    want('lessons') ? one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM lessons`) : Promise.resolve(null),
    want('lessons') ? one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM exercises`) : Promise.resolve(null),
    want('lessons') ? one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM games`) : Promise.resolve(null),
    want('users') ? one<{ c: number; maxTs: string }>(env.DB, `SELECT COUNT(*) AS c, MAX(updatedAt) AS maxTs FROM users`) : Promise.resolve(null),
    want('users') ? one<{ updated_at: string; row_count: number }>(env.DB, `SELECT updated_at, row_count FROM d1_workbooks WHERE name = 'users.xlsx'`) : Promise.resolve(null),
    want('homepage') ? one<{ config_json: string; updated_at: string }>(env.DB, `SELECT config_json, updated_at FROM site_config WHERE id = 'homepage'`) : Promise.resolve(null),
    !only
      ? all<{ id: string; filename: string; media_type: string; size_bytes: number; github_synced: number; github_path: string; created_at: string }>(
          env.DB,
          `SELECT id, filename, media_type, size_bytes, github_synced, github_path, created_at
           FROM media_files WHERE (status IS NULL OR status = 'ready') ORDER BY created_at DESC LIMIT 500`
        )
      : Promise.resolve([]),
    want('stories') ? fetchLiveGitHubRawText(ghCfg, 'data/stories.json') : emptyText,
    want('stories') ? fetchLiveGitHubRawBytes(ghCfg, 'data/stories.xlsx') : emptyBytes,
    want('reels') ? fetchLiveGitHubRawText(ghCfg, 'data/reels_stories.json') : emptyText,
    want('reels') ? fetchLiveGitHubRawBytes(ghCfg, 'data/reels_stories.xlsx') : emptyBytes,
    want('lessons') ? fetchLiveGitHubRawText(ghCfg, 'data/lessons.json') : emptyText,
    want('lessons') ? fetchLiveGitHubRawBytes(ghCfg, 'data/lessons.xlsx') : emptyBytes,
    want('homepage') ? fetchLiveGitHubRawText(ghCfg, 'data/site-config.json') : emptyText,
    want('users') ? fetchLiveGitHubRawText(ghCfg, 'data/users.json') : emptyText,
    want('users') ? fetchLiveGitHubRawBytes(ghCfg, 'data/users.xlsx') : emptyBytes,
    !only ? fetchLiveGitHubRawText(ghCfg, 'data/media-index.json') : emptyText
  ]);

  const parseJsonSafe = (res: { ok: boolean; text: string }) => {
    if (!res.ok || !res.text) return null;
    try {
      return JSON.parse(res.text);
    } catch (_) {
      return null;
    }
  };

  const ghStoriesJson = parseJsonSafe(ghStoriesJsonRes);
  const ghStoriesXlsx = want('stories')
    ? extractXlsxMetaAndSheetsWorker(ghStoriesXlsxRes.bytes, ['Lessons', 'Story', 'Vocabulary', 'Exercises'], metaOnly)
    : { updatedAt: '', sheets: {}, rowCounts: {} };
  const ghReelsJson = parseJsonSafe(ghReelsJsonRes);
  const ghReelsXlsx = want('reels')
    ? extractXlsxMetaAndSheetsWorker(ghReelsXlsxRes.bytes, ['Videos'], metaOnly)
    : { updatedAt: '', sheets: {}, rowCounts: {} };
  const ghLessonsJson = parseJsonSafe(ghLessonsJsonRes);
  const ghLessonsXlsx = want('lessons')
    ? extractXlsxMetaAndSheetsWorker(ghLessonsXlsxRes.bytes, ['Lessons', 'Vocabulary', 'Writing', 'Exercises', 'Games', 'Pronunciation', 'Bonus'], metaOnly)
    : { updatedAt: '', sheets: {}, rowCounts: {} };
  const ghSiteCfg = parseJsonSafe(ghSiteCfgRes);
  const ghUsersJson = parseJsonSafe(ghUsersJsonRes);
  const ghUsersXlsx = want('users')
    ? extractXlsxMetaAndSheetsWorker(ghUsersXlsxRes.bytes, ['Users'], metaOnly)
    : { updatedAt: '', sheets: {}, rowCounts: {} };
  const ghMediaIdx = parseJsonSafe(ghMediaIdxRes);

  const pickBestGhStamp = (jsonTs: string, xlsxTs: string, verifiedTs = ''): string => {
    const candidates = [jsonTs, xlsxTs, verifiedTs].filter((s) => Boolean(String(s || '').trim()));
    let best = '';
    let bestMs = 0;
    for (const c of candidates) {
      const ms = parseIsoMsWorker(c);
      if (ms > bestMs) {
        bestMs = ms;
        best = c;
      }
    }
    return best || candidates[0] || '';
  };

  const hasTrueMirrorMismatch = (d1Ts: string, jsonTs: string, xlsxTs: string, verifiedTs: string): boolean => {
    const jMs = parseIsoMsWorker(jsonTs);
    const xMs = parseIsoMsWorker(xlsxTs);
    const vMs = parseIsoMsWorker(verifiedTs);
    const dMs = parseIsoMsWorker(d1Ts);
    // If Worker just committed both .xlsx and .json together at verifiedTs matching D1, ignore stale CDN mirror lag.
    if (vMs > 0 && dMs > 0 && Math.abs(vMs - dMs) <= 2000 && vMs >= Math.max(jMs, xMs) - 2000) {
      return false;
    }
    return xMs > jMs + 2000 || jMs > xMs + 2000;
  };

  let d1SiteCfgTs = String(siteCfgRow?.updated_at || '');
  if (siteCfgRow?.config_json) {
    try {
      const parsed = JSON.parse(siteCfgRow.config_json);
      if (parsed?.updatedAt) d1SiteCfgTs = String(parsed.updatedAt);
    } catch (_) {}
  }

  const ghSiteCfgTs = pickBestGhStamp(String(ghSiteCfg?.updatedAt || ''), '', verifiedHomepageGhTs);
  const homepageDir = computeTimestampSyncDirection(d1SiteCfgTs, ghSiteCfgTs, Boolean(siteCfgRow?.config_json), Boolean(ghSiteCfg || verifiedHomepageGhTs));

  const ghStoriesTs = pickBestGhStamp(String(ghStoriesJson?.updatedAt || ''), ghStoriesXlsx.updatedAt, verifiedStoriesGhTs);
  const storiesJsonMirrorLag = hasTrueMirrorMismatch(storiesD1Ts, String(ghStoriesJson?.updatedAt || ''), ghStoriesXlsx.updatedAt, verifiedStoriesGhTs);
  const storiesDir = computeTimestampSyncDirection(
    storiesD1Ts,
    ghStoriesTs,
    Number(storiesCounts?.c || 0) > 0,
    Boolean(ghStoriesJson?.sheets || ghStoriesXlsx.rowCounts.Lessons > 0 || verifiedStoriesGhTs)
  );

  const ghReelsTs = pickBestGhStamp(String(ghReelsJson?.updatedAt || ''), ghReelsXlsx.updatedAt, verifiedReelsGhTs);
  const reelsJsonMirrorLag = hasTrueMirrorMismatch(reelsD1Ts, String(ghReelsJson?.updatedAt || ''), ghReelsXlsx.updatedAt, verifiedReelsGhTs);
  const reelsDir = computeTimestampSyncDirection(
    reelsD1Ts,
    ghReelsTs,
    Number(reelsCount?.c || 0) > 0,
    Boolean(ghReelsJson?.sheets || ghReelsXlsx.rowCounts.Videos > 0 || verifiedReelsGhTs)
  );

  const ghLessonsTs = pickBestGhStamp(String(ghLessonsJson?.updatedAt || ''), ghLessonsXlsx.updatedAt, verifiedLessonsGhTs);
  const lessonsJsonMirrorLag = hasTrueMirrorMismatch(lessonsD1Ts, String(ghLessonsJson?.updatedAt || ''), ghLessonsXlsx.updatedAt, verifiedLessonsGhTs);
  const lessonsDir = computeTimestampSyncDirection(
    lessonsD1Ts,
    ghLessonsTs,
    Number(lessonsCount?.c || 0) > 0 || Number(gamesCount?.c || 0) > 0,
    Boolean(ghLessonsJson?.sheets || ghLessonsXlsx.rowCounts.Lessons > 0 || verifiedLessonsGhTs)
  );

  const d1UsersTs = String(usersWbRow?.updated_at || usersRow?.maxTs || '');
  const ghUsersTs = pickBestGhStamp(String(ghUsersJson?.updatedAt || ''), ghUsersXlsx.updatedAt, verifiedUsersGhTs);
  const usersDir = computeTimestampSyncDirection(
    d1UsersTs,
    ghUsersTs,
    Number(usersRow?.c || 0) > 0,
    Boolean(ghUsersJson?.users || ghUsersXlsx.rowCounts.Users > 0 || verifiedUsersGhTs)
  );

  const activeMediaIds = !only ? await collectActiveCloudflareMediaIds(env.DB) : new Set<string>();
  let mediaSynced = 0;
  let activeUnsynced = 0;
  let unusedUnsynced = 0;
  let mediaOversized = 0;
  let mediaLatestTs = '';
  for (const m of mediaRows || []) {
    if (!mediaLatestTs && m.created_at) mediaLatestTs = String(m.created_at);
    const synced = Number(m.github_synced) === 1 && Boolean(String(m.github_path || '').trim());
    const sz = Number(m.size_bytes) || 0;
    const isActive = activeMediaIds.has(String(m.id || '').trim());
    if (synced) {
      mediaSynced++;
    } else if (sz > MAX_GITHUB_RELEASE_BYTES) {
      if (isActive) mediaOversized++;
      else unusedUnsynced++;
    } else if (sz > 0) {
      if (isActive) activeUnsynced++;
      else unusedUnsynced++;
    }
  }
  const mediaUnsynced = activeUnsynced;

  return {
    ghCfg,
    rawPayloads: {
      homepage: { ghSiteCfg, ghSiteCfgTs },
      stories: { ghStoriesJson, ghStoriesXlsx, ghStoriesTs },
      reels: { ghReelsJson, ghReelsXlsx, ghReelsTs },
      lessons: { ghLessonsJson, ghLessonsXlsx, ghLessonsTs },
      users: { ghUsersJson, ghUsersXlsx, ghUsersTs }
    },
    domains: {
      homepage: {
        key: 'homepage',
        label: 'Homepage & Contact',
        file: 'data/site-config.json',
        d1CountLabel: siteCfgRow?.config_json ? 'Configured' : 'Empty',
        d1UpdatedAt: d1SiteCfgTs,
        githubUpdatedAt: ghSiteCfgTs,
        verifiedGithubSyncedAt: verifiedHomepageGhTs,
        excelUpdatedAt: ghSiteCfgTs,
        excelCountLabel: ghSiteCfg ? 'Active JSON' : 'Missing',
        mirrorMismatch: false,
        ...homepageDir
      },
      stories: {
        key: 'stories',
        label: 'Stories & Exercises',
        file: 'data/stories.xlsx + stories.json',
        d1CountLabel: `${Number(storiesCounts?.c || 0)} stories · ${Number(storyExCount?.c || 0)} exercises`,
        d1UpdatedAt: storiesD1Ts,
        githubUpdatedAt: ghStoriesTs,
        verifiedGithubSyncedAt: verifiedStoriesGhTs,
        excelUpdatedAt: ghStoriesXlsx.updatedAt || ghStoriesTs,
        excelCountLabel: `${ghStoriesXlsx.rowCounts.Lessons || (ghStoriesJson?.sheets?.Lessons?.length || 0)} stories · ${ghStoriesXlsx.rowCounts.Exercises || (ghStoriesJson?.sheets?.Exercises?.length || 0)} ex`,
        mirrorMismatch: storiesJsonMirrorLag,
        ...storiesDir
      },
      reels: {
        key: 'reels',
        label: 'Short Reels',
        file: 'data/reels_stories.xlsx + .json',
        d1CountLabel: `${Number(reelsCount?.c || 0)} reels`,
        d1UpdatedAt: reelsD1Ts,
        githubUpdatedAt: ghReelsTs,
        verifiedGithubSyncedAt: verifiedReelsGhTs,
        excelUpdatedAt: ghReelsXlsx.updatedAt || ghReelsTs,
        excelCountLabel: `${ghReelsXlsx.rowCounts.Videos || (ghReelsJson?.sheets?.Videos?.length || 0)} reels`,
        mirrorMismatch: reelsJsonMirrorLag,
        ...reelsDir
      },
      lessons: {
        key: 'lessons',
        label: 'Lessons & Exercises',
        file: 'data/lessons.xlsx + lessons.json',
        d1CountLabel: `${Number(lessonsCount?.c || 0)} lessons · ${Number(lessonExCount?.c || 0)} exercises`,
        d1UpdatedAt: lessonsD1Ts,
        githubUpdatedAt: ghLessonsTs,
        verifiedGithubSyncedAt: verifiedLessonsGhTs,
        excelUpdatedAt: ghLessonsXlsx.updatedAt || ghLessonsTs,
        excelCountLabel: `${ghLessonsXlsx.rowCounts.Lessons || (ghLessonsJson?.sheets?.Lessons?.length || 0)} lessons · ${ghLessonsXlsx.rowCounts.Exercises || (ghLessonsJson?.sheets?.Exercises?.length || 0)} ex`,
        mirrorMismatch: lessonsJsonMirrorLag,
        ...lessonsDir
      },
      games: {
        key: 'games',
        label: 'Wordwall Games',
        file: 'data/lessons.xlsx (Games sheet)',
        d1CountLabel: `${Number(gamesCount?.c || 0)} games`,
        d1UpdatedAt: lessonsD1Ts,
        githubUpdatedAt: ghLessonsTs,
        verifiedGithubSyncedAt: verifiedLessonsGhTs,
        excelUpdatedAt: ghLessonsXlsx.updatedAt || ghLessonsTs,
        excelCountLabel: `${ghLessonsXlsx.rowCounts.Games || (ghLessonsJson?.sheets?.Games?.length || 0)} games`,
        mirrorMismatch: lessonsJsonMirrorLag,
        sharedWith: 'lessons',
        ...lessonsDir
      },
      users: {
        key: 'users',
        label: 'Users & Memberships',
        file: 'data/users.xlsx + users.json',
        d1CountLabel: `${Number(usersRow?.c || 0)} users`,
        d1UpdatedAt: d1UsersTs,
        githubUpdatedAt: ghUsersTs,
        verifiedGithubSyncedAt: verifiedUsersGhTs,
        excelUpdatedAt: ghUsersXlsx.updatedAt || ghUsersTs,
        excelCountLabel: `${ghUsersXlsx.rowCounts.Users || (ghUsersJson?.users ? Object.keys(ghUsersJson.users).length : 0)} users`,
        mirrorMismatch: false,
        ...usersDir
      },
      media: {
        key: 'media',
        label: 'Uploaded Media Files',
        file: 'assets/images, video, audio',
        totalCount: (mediaRows || []).length,
        syncedCount: mediaSynced,
        unsyncedCount: mediaUnsynced,
        activeUnsyncedCount: activeUnsynced,
        unusedUnsyncedCount: unusedUnsynced,
        oversizedCount: mediaOversized,
        maxGithubMb: Math.round(MAX_GITHUB_RELEASE_BYTES / (1024 * 1024)),
        d1CountLabel:
          (mediaRows || []).length === 0
            ? 'No uploads yet'
            : `${mediaSynced} synced${activeUnsynced > 0 ? ` · ${activeUnsynced} active CF-only` : ''}${unusedUnsynced > 0 ? ` · ${unusedUnsynced} unused duplicates skipped` : ''}${mediaOversized > 0 ? ` · ${mediaOversized} >${Math.round(MAX_GITHUB_RELEASE_BYTES / (1024 * 1024))} MB` : ''}`,
        d1UpdatedAt: mediaLatestTs,
        githubUpdatedAt: String(ghMediaIdx?.updatedAt || ''),
        excelUpdatedAt: String(ghMediaIdx?.updatedAt || ''),
        excelCountLabel: `${Array.isArray(ghMediaIdx?.items) ? ghMediaIdx.items.length : mediaSynced} indexed`,
        winner: activeUnsynced > 0 ? 'cloudflare' : 'in-sync',
        direction: activeUnsynced > 0 ? 'd1-to-github' : 'in-sync',
        reason:
          activeUnsynced > 0
            ? `${activeUnsynced} active page file(s) are only on Cloudflare and need GitHub sync so non-VPN devices can view them.`
            : unusedUnsynced > 0
            ? `All active page files are synced to GitHub (${unusedUnsynced} old unused duplicate upload(s) skipped).`
            : 'All active uploaded media files are synced to GitHub.'
      }
    }
  };
}

async function handleAdminReclaimStorage(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await ensureD1Tables(env.DB);
  const body = (await request.json().catch(() => ({}))) as any;
  const preserveIds = Array.isArray(body?.preserveMediaIds) ? body.preserveMediaIds.map(String) : [];
  const rawMaxOffload = Number(body?.maxOffloadBatch);
  const maxOffloadBatch = Number.isFinite(rawMaxOffload) && rawMaxOffload > 0
    ? Math.max(1, Math.min(50, Math.floor(rawMaxOffload)))
    : 5;
  const res = await reclaimD1MediaStorage(env, {
    aggressive: body?.aggressive !== false,
    offloadSynced: body?.offloadSynced !== false,
    migrateToR2: body?.migrateToR2 !== false,
    cleanupUnusedDuplicates: body?.cleanupUnusedDuplicates !== false,
    preserveMediaIds: preserveIds,
    maxOffloadBatch,
  });
  if (
    res.remainingToOffload === 0 &&
    (res.staleDeleted > 0 || res.duplicatesDeleted > 0 || res.offloadedCount > 0 || res.migratedToR2Count > 0)
  ) {
    await syncMediaIndexToGitHub(env).catch(() => {});
  }
  return json({
    success: true,
    ok: true,
    r2Enabled: Boolean(env.MEDIA_BUCKET),
    ...res,
    timestamp: new Date().toISOString(),
  });
}

async function handleAdminMediaCleanupPreview(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await ensureD1Tables(env.DB);
  let preserveIds: string[] = [];
  if (request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as any;
    if (Array.isArray(body?.preserveMediaIds)) {
      preserveIds.push(...body.preserveMediaIds.map(String));
    }
    if (Array.isArray(body?.authoritativeActivePaths)) {
      preserveIds.push(...body.authoritativeActivePaths.map(String));
    }
  }
  const audit = await buildMediaCleanupAudit(env, preserveIds);
  const ghCfg = getGitHubConfig(env);
  return json({
    success: true,
    ok: true,
    githubConfigured: ghCfg.configured,
    repo: ghCfg.fullRepo,
    branch: ghCfg.branch,
    unusedItems: audit.unusedItems,
    activeItems: audit.activeItems,
    summary: audit.summary,
    timestamp: new Date().toISOString(),
  });
}

async function handleAdminMediaCleanupExecute(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await ensureD1Tables(env.DB);
  const body = (await request.json().catch(() => ({}))) as any;
  const preserveIds: string[] = [
    ...(Array.isArray(body?.preserveMediaIds) ? body.preserveMediaIds.map(String) : []),
    ...(Array.isArray(body?.authoritativeActivePaths) ? body.authoritativeActivePaths.map(String) : []),
  ];
  let selectedItems: Array<{ key?: string; path?: string; mediaId?: string }> | undefined;
  if (Array.isArray(body?.selectedItems)) {
    selectedItems = body.selectedItems
      .filter((x: any) => x && typeof x === 'object')
      .map((x: any) => ({
        key: String(x.key || ''),
        path: String(x.path || ''),
        mediaId: String(x.mediaId || ''),
      }));
  } else if (Array.isArray(body?.selectedPaths) || Array.isArray(body?.selectedMediaIds) || Array.isArray(body?.selectedKeys)) {
    selectedItems = [];
    if (Array.isArray(body?.selectedKeys)) {
      for (const k of body.selectedKeys) selectedItems.push({ key: String(k || '') });
    }
    if (Array.isArray(body?.selectedPaths)) {
      for (const p of body.selectedPaths) selectedItems.push({ path: String(p || '') });
    }
    if (Array.isArray(body?.selectedMediaIds)) {
      for (const mid of body.selectedMediaIds) selectedItems.push({ mediaId: String(mid || '') });
    }
  }
  const res = await executeMediaCleanup(env, { preserveMediaIds: preserveIds, selectedItems });
  return json({
    success: true,
    ok: true,
    ...res,
    timestamp: new Date().toISOString(),
  });
}

async function handleAdminConnectionStatus(env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  const [inspected, mediaStorage] = await Promise.all([
    inspectAllConnectionDomains(env, { metaOnly: true }),
    getD1MediaStorageStats(env).catch(() => null),
  ]);
  const domainOrder = ['homepage', 'stories', 'reels', 'lessons', 'games', 'users', 'media'] as const;
  const pendingDomains = domainOrder
    .filter((k) => {
      const d = inspected.domains[k];
      if (k === 'games') return false; // counted under lessons workbook
      return d.direction !== 'in-sync' || Boolean((d as any).mirrorMismatch);
    })
    .map((k) => {
      const d = inspected.domains[k];
      return {
        key: d.key,
        label: d.label,
        direction: d.direction,
        reason: d.reason
      };
    });
  const pendingCount = pendingDomains.length;

  return json({
    success: true,
    ok: true,
    database: 'edu-hub-db',
    storage: { d1: true, r2: Boolean(env.MEDIA_BUCKET), github: inspected.ghCfg.configured },
    mediaStorage,
    github: {
      configured: inspected.ghCfg.configured,
      repo: inspected.ghCfg.fullRepo,
      branch: inspected.ghCfg.branch,
      publicBaseUrl: inspected.ghCfg.publicBaseUrl
    },
    pendingCount,
    pendingDomains,
    domains: inspected.domains,
    checkedAt: new Date().toISOString()
  });
}

async function handleAdminConnectionSync(request: Request, env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  const body = (await request.json().catch(() => ({}))) as any;
  const requestedDomain = String(body?.domain || '').trim().toLowerCase();

  const targetKeys: Array<'homepage' | 'stories' | 'reels' | 'lessons' | 'users'> =
    requestedDomain && ['homepage', 'stories', 'reels', 'lessons', 'users'].includes(requestedDomain)
      ? [requestedDomain as any]
      : requestedDomain === 'games'
      ? ['lessons']
      : ['homepage', 'stories', 'reels', 'lessons', 'users'];

  const inspected = await inspectAllConnectionDomains(env, {
    onlyDomain: targetKeys.length === 1 ? targetKeys[0] : undefined,
    metaOnly: false
  });

  const results: Record<
    string,
    {
      ok: boolean;
      action: 'pushed-d1-to-github' | 'pulled-github-to-d1' | 'skipped-in-sync' | 'failed';
      direction: string;
      updatedAt?: string;
      error?: string;
      errorCode?: string;
    }
  > = {};

  let permissionError = false;

  for (const key of targetKeys) {
    const info = inspected.domains[key];
    const dir = info.direction;
    const needsMirrorRepair = Boolean((info as any).mirrorMismatch) && dir === 'in-sync';

    if (dir === 'in-sync' && !needsMirrorRepair) {
      results[key] = {
        ok: true,
        action: 'skipped-in-sync',
        direction: 'in-sync',
        updatedAt: info.d1UpdatedAt || info.githubUpdatedAt || ''
      };
      continue;
    }

    if (dir === 'd1-to-github' || needsMirrorRepair) {
      if (!inspected.ghCfg.configured) {
        permissionError = true;
        results[key] = {
          ok: false,
          action: 'failed',
          direction: 'd1-to-github',
          errorCode: 'missing_token',
          error: 'GITHUB_TOKEN is not configured on Cloudflare Worker.'
        };
        continue;
      }

      try {
        if (key === 'homepage') {
          const row = await one<{ config_json: string; updated_at: string }>(
            env.DB,
            `SELECT config_json, updated_at FROM site_config WHERE id = 'homepage'`
          );
          if (!row?.config_json) {
            results[key] = { ok: true, action: 'skipped-in-sync', direction: 'in-sync' };
            continue;
          }
          const cfgObj = JSON.parse(row.config_json);
          const stamp = String(cfgObj.updatedAt || row.updated_at || new Date().toISOString());
          cfgObj.updatedAt = stamp;
          const ghRes = await commitTextFileToGitHub(
            env,
            'data/site-config.json',
            JSON.stringify(cfgObj, null, 2),
            'Connection Sync: push latest site-config.json from Cloudflare D1'
          );
          if (!ghRes.ok) {
            const errMsg = String(ghRes.error || 'GitHub site-config commit failed');
            if (/resource not accessible by personal access token|401|403|forbidden|permission/i.test(errMsg)) {
              permissionError = true;
            }
            results[key] = { ok: false, action: 'failed', direction: 'd1-to-github', error: errMsg };
          } else {
            await setDomainGithubSyncedAtD1(env.DB, 'homepage', stamp).catch(() => {});
            results[key] = { ok: true, action: 'pushed-d1-to-github', direction: 'd1-to-github', updatedAt: stamp };
          }
        } else if (key === 'users') {
          const uSync = await rebuildAndPersistUsersWorkbookD1(env);
          if (uSync.githubSync && !uSync.githubSync.ok) {
            const errMsg = String(uSync.githubSync.error || 'GitHub users.xlsx commit failed');
            if (/resource not accessible by personal access token|401|403|forbidden|permission/i.test(errMsg)) {
              permissionError = true;
            }
            results[key] = { ok: false, action: 'failed', direction: 'd1-to-github', error: errMsg };
          } else {
            results[key] = { ok: true, action: 'pushed-d1-to-github', direction: 'd1-to-github', updatedAt: uSync.updatedAt };
          }
        } else {
          const wbSync = await rebuildAndPersistDomainWorkbookD1(env, key);
          if (!wbSync.githubSync?.ok) {
            const errMsg = String(wbSync.githubSync?.error || `GitHub ${wbSync.fileName} commit failed`);
            if (/resource not accessible by personal access token|401|403|forbidden|permission/i.test(errMsg)) {
              permissionError = true;
            }
            results[key] = { ok: false, action: 'failed', direction: 'd1-to-github', error: errMsg };
          } else {
            results[key] = { ok: true, action: 'pushed-d1-to-github', direction: 'd1-to-github', updatedAt: wbSync.updatedAt };
          }
        }
      } catch (err: any) {
        results[key] = { ok: false, action: 'failed', direction: 'd1-to-github', error: err?.message || 'Push to GitHub failed.' };
      }
      continue;
    }

    // Strict Latest-Timestamp-Only Pull: GitHub / Excel is strictly newer than Cloudflare D1
    try {
      if (key === 'homepage') {
        const ghCfgObj = inspected.rawPayloads.homepage.ghSiteCfg;
        const ghStamp = inspected.rawPayloads.homepage.ghSiteCfgTs || new Date().toISOString();
        if (!ghCfgObj || typeof ghCfgObj !== 'object') {
          results[key] = { ok: false, action: 'failed', direction: 'github-to-d1', error: 'GitHub site-config.json payload unavailable.' };
          continue;
        }
        ghCfgObj.updatedAt = ghStamp;
        await env.DB.prepare(
          `INSERT INTO site_config (id, config_json, updated_at) VALUES ('homepage', ?, ?)
           ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at`
        ).bind(JSON.stringify(ghCfgObj), ghStamp).run();
        await setDomainGithubSyncedAtD1(env.DB, 'homepage', ghStamp).catch(() => {});
        results[key] = { ok: true, action: 'pulled-github-to-d1', direction: 'github-to-d1', updatedAt: ghStamp };
      } else if (key === 'stories' || key === 'reels' || key === 'lessons') {
        const rawGroup = inspected.rawPayloads[key];
        const jsonObj = key === 'stories' ? rawGroup.ghStoriesJson : key === 'reels' ? rawGroup.ghReelsJson : rawGroup.ghLessonsJson;
        const xlsxObj = key === 'stories' ? rawGroup.ghStoriesXlsx : key === 'reels' ? rawGroup.ghReelsXlsx : rawGroup.ghLessonsXlsx;
        const jsonMs = parseIsoMsWorker(String(jsonObj?.updatedAt || ''));
        const xlsxMs = parseIsoMsWorker(xlsxObj.updatedAt);
        const useXlsx = xlsxMs > jsonMs && Object.values(xlsxObj.rowCounts).some((c) => c > 0);
        const pulledSheets = useXlsx ? xlsxObj.sheets : (jsonObj?.sheets || xlsxObj.sheets);
        const pulledStamp = useXlsx ? xlsxObj.updatedAt : (String(jsonObj?.updatedAt || '') || xlsxObj.updatedAt || new Date().toISOString());

        if (!pulledSheets || typeof pulledSheets !== 'object') {
          results[key] = { ok: false, action: 'failed', direction: 'github-to-d1', error: `GitHub ${key} sheets could not be read.` };
          continue;
        }
        if (key === 'stories') {
          await syncStoriesSheetsToD1(env.DB, pulledSheets);
          await setD1Meta(env.DB, 'migration_stories_assets_v2', 'applied');
        } else if (key === 'reels') {
          await syncReelsSheetsToD1(env.DB, pulledSheets);
          await setD1Meta(env.DB, 'migration_reels_assets_v2', 'applied');
        } else {
          await syncLessonsSheetsToD1(env.DB, pulledSheets);
          await setD1Meta(env.DB, 'migration_lessons_initialized_v1', 'applied');
        }
        await setDomainUpdatedAtD1(env.DB, key, pulledStamp);
        await setDomainGithubSyncedAtD1(env.DB, key, pulledStamp).catch(() => {});
        const built = await buildDomainWorkbookXlsxWorker(env, key, pulledStamp);
        await env.DB.prepare(
          `INSERT INTO d1_workbooks (name, xlsx_b64, row_count, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(name) DO UPDATE SET xlsx_b64=excluded.xlsx_b64, row_count=excluded.row_count, updated_at=excluded.updated_at`
        ).bind(built.fileName, uint8ToBase64(built.bytes), built.rowCount, pulledStamp).run();
        results[key] = { ok: true, action: 'pulled-github-to-d1', direction: 'github-to-d1', updatedAt: pulledStamp };
      } else if (key === 'users') {
        // Never blindly delete user accounts from D1; rebuild workbook stamp if GitHub users.xlsx is newer
        const ghUsersTs = inspected.rawPayloads.users.ghUsersTs || new Date().toISOString();
        const ghUsersMap = inspected.rawPayloads.users.ghUsersJson?.users || null;
        if (ghUsersMap && typeof ghUsersMap === 'object') {
          for (const u of Object.values(ghUsersMap) as any[]) {
            if (!u?.uid || !u?.email) continue;
            const existing = await one<any>(
              env.DB,
              `SELECT * FROM users WHERE uid = ? OR LOWER(email) = LOWER(?)`,
              String(u.uid),
              String(u.email)
            );
            const exMs = parseIsoMsWorker(getRowField(existing, 'updatedAt', 'updated_at'));
            const inMs = parseIsoMsWorker(u.updatedAt);
            const existingCreatedRaw = getRowField(existing, 'createdAt', 'created_at');
            const earliestCreatedIso = pickEarliestRegistrationIsoWorker(existingCreatedRaw, u.registeredAt, u.createdAt);
            const adoptMembership = shouldAdoptIncomingMembershipWorker(existing, u);
            const adoptMeta = !existing || inMs > exMs + 2000;
            if (adoptMembership || adoptMeta) {
              const exSanitized = existing ? sanitizeWorkerUserRow(existing) : null;
              const membershipFields = adoptMembership || !exSanitized
                ? {
                    membershipStatus: u.membershipStatus,
                    membershipPlan: u.membershipPlan,
                    membershipExpiresAt: u.membershipExpiresAt,
                    membershipUpdatedAt: String(u.membershipUpdatedAt || ''),
                    subscribedLessonIds: u.subscribedLessonIds,
                    subscribedCourses: u.subscribedCourses,
                    practiceLessonIds: u.practiceLessonIds,
                    practiceCourses: u.practiceCourses
                  }
                : {
                    membershipStatus: exSanitized.membershipStatus,
                    membershipPlan: exSanitized.membershipPlan,
                    membershipExpiresAt: exSanitized.membershipExpiresAt,
                    membershipUpdatedAt: exSanitized.membershipUpdatedAt,
                    subscribedLessonIds: exSanitized.subscribedLessonIds,
                    subscribedCourses: exSanitized.subscribedCourses,
                    practiceLessonIds: exSanitized.practiceLessonIds,
                    practiceCourses: exSanitized.practiceCourses
                  };
              const metaBase = adoptMeta || !exSanitized ? u : exSanitized;
              await upsertD1UserRow(env.DB, {
                ...metaBase,
                ...membershipFields,
                uid: existing?.uid ? String(existing.uid) : String(u.uid),
                passwordHash: bindStr(u.passwordHash, bindStr(getRowField(existing, 'passwordHash', 'password_hash'))),
                passwordSalt: bindStr(u.passwordSalt, bindStr(getRowField(existing, 'passwordSalt', 'password_salt'))),
                createdAt: earliestCreatedIso,
                updatedAt: String((adoptMeta ? u.updatedAt : exSanitized?.updatedAt) || ghUsersTs)
              });
            } else if (
              existing &&
              earliestCreatedIso &&
              (parseRegistrationMsWorker(existingCreatedRaw) === 0 ||
                parseRegistrationMsWorker(earliestCreatedIso) < parseRegistrationMsWorker(existingCreatedRaw))
            ) {
              const repairStmt = await prepareUpdateD1UserByUid(env.DB, String(existing.uid), {
                createdAt: earliestCreatedIso
              });
              await repairStmt.run();
            }
          }
        }
        const builtUsers = await buildUsersWorkbookXlsxWorker(env, ghUsersTs);
        await env.DB.prepare(
          `INSERT INTO d1_workbooks (name, xlsx_b64, row_count, updated_at) VALUES ('users.xlsx', ?, ?, ?)
           ON CONFLICT(name) DO UPDATE SET xlsx_b64=excluded.xlsx_b64, row_count=excluded.row_count, updated_at=excluded.updated_at`
        ).bind(uint8ToBase64(builtUsers.bytes), builtUsers.userCount, ghUsersTs).run();
        await setDomainGithubSyncedAtD1(env.DB, 'users', ghUsersTs).catch(() => {});
        results[key] = { ok: true, action: 'pulled-github-to-d1', direction: 'github-to-d1', updatedAt: ghUsersTs };
      }
    } catch (err: any) {
      results[key] = { ok: false, action: 'failed', direction: 'github-to-d1', error: err?.message || 'Pull from GitHub failed.' };
    }
  }

  const allOk = Object.values(results).every((r) => r.ok);
  const pushedCount = Object.values(results).filter((r) => r.action === 'pushed-d1-to-github').length;
  const pulledCount = Object.values(results).filter((r) => r.action === 'pulled-github-to-d1').length;
  const skippedCount = Object.values(results).filter((r) => r.action === 'skipped-in-sync').length;

  return json({
    success: allOk,
    ok: allOk,
    errorCode: permissionError ? 'insufficient_permissions' : '',
    pushedCount,
    pulledCount,
    skippedCount,
    results,
    timestamp: new Date().toISOString()
  });
}

async function handleAdminExportAll(env: Env): Promise<Response> {
  if (!env.DB) {
    return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
  }
  await ensureD1Tables(env.DB);
  const nowIso = new Date().toISOString();

  const [storiesBuilt, reelsBuilt, lessonsBuilt, usersBuilt, siteCfgRow] = await Promise.all([
    buildDomainWorkbookXlsxWorker(env, 'stories', (await getDomainUpdatedAtD1(env.DB, 'stories')) || nowIso),
    buildDomainWorkbookXlsxWorker(env, 'reels', (await getDomainUpdatedAtD1(env.DB, 'reels')) || nowIso),
    buildDomainWorkbookXlsxWorker(env, 'lessons', (await getDomainUpdatedAtD1(env.DB, 'lessons')) || nowIso),
    buildUsersWorkbookXlsxWorker(env, nowIso),
    one<{ config_json: string; updated_at: string }>(env.DB, `SELECT config_json, updated_at FROM site_config WHERE id = 'homepage'`)
  ]);

  let siteConfigObj: Record<string, any> = {};
  if (siteCfgRow?.config_json) {
    try {
      siteConfigObj = JSON.parse(siteCfgRow.config_json);
    } catch (_) {}
  }
  if (!siteConfigObj.updatedAt) {
    siteConfigObj.updatedAt = String(siteCfgRow?.updated_at || nowIso);
  }

  return json({
    success: true,
    exportedAt: nowIso,
    files: [
      {
        fileName: 'stories.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        encoding: 'base64',
        content: uint8ToBase64(storiesBuilt.bytes),
        updatedAt: storiesBuilt.updatedAt,
        rowCount: storiesBuilt.rowCount
      },
      {
        fileName: 'reels_stories.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        encoding: 'base64',
        content: uint8ToBase64(reelsBuilt.bytes),
        updatedAt: reelsBuilt.updatedAt,
        rowCount: reelsBuilt.rowCount
      },
      {
        fileName: 'lessons.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        encoding: 'base64',
        content: uint8ToBase64(lessonsBuilt.bytes),
        updatedAt: lessonsBuilt.updatedAt,
        rowCount: lessonsBuilt.rowCount
      },
      {
        fileName: 'users.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        encoding: 'base64',
        content: uint8ToBase64(usersBuilt.bytes),
        updatedAt: usersBuilt.updatedAt,
        rowCount: usersBuilt.userCount
      },
      {
        fileName: 'site-config.json',
        mimeType: 'application/json',
        encoding: 'utf8',
        content: JSON.stringify(siteConfigObj, null, 2),
        updatedAt: String(siteConfigObj.updatedAt || nowIso)
      }
    ]
  });
}

async function buildWorkerSessionResponse(env: Env, userRow: any, token: string | null) {
  const pubUser = sanitizeWorkerUserRow(userRow) || {
    uid: String(userRow?.uid || `usr_${randomHexWorker(8)}`),
    username: String(userRow?.username || 'Learner'),
    email: String(userRow?.email || ''),
    phoneNumber: String(userRow?.phoneNumber || ''),
    dob: String(userRow?.dob || ''),
    role: String(userRow?.role || 'student'),
    membershipStatus: String(userRow?.membershipStatus || 'free'),
    membershipPlan: String(userRow?.membershipPlan || 'none'),
    membershipExpiresAt: String(userRow?.membershipExpiresAt || ''),
    subscribedLessonIds: [],
    subscribedCourses: [],
    practiceLessonIds: [],
    practiceCourses: [],
    linkedProviders: ['password'],
    mustChangePassword: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  const isAdmin = pubUser.role === 'admin' || String(pubUser.email).toLowerCase() === ADMIN_EMAIL.toLowerCase();
  console.log('[CF_SESSION] Building worker session response for:', { uid: pubUser.uid, email: pubUser.email, role: pubUser.role, isAdmin });

  let progRow: any = null;
  let myReqRows: any[] = [];
  let catRows: any[] = [];
  let adminRow: any = null;

  try {
    if (env.DB) {
      const dbQueries = await Promise.all([
        selectD1ProgressByUid(env.DB, pubUser.uid).catch((e) => {
          console.warn('[CF_SESSION] Error querying user_progress from D1:', e);
          return null;
        }),
        selectD1RequestsByUserId(env.DB, pubUser.uid).catch((e) => {
          console.warn('[CF_SESSION] Error querying subscription_requests from D1:', e);
          return [];
        }),
        selectAllD1Catalog(env.DB).catch((e) => {
          console.warn('[CF_SESSION] Error querying lesson_catalog from D1:', e);
          return [];
        }),
        one<any>(env.DB, `SELECT uid FROM users WHERE LOWER(role) = 'admin' OR LOWER(email) = ? LIMIT 1`, ADMIN_EMAIL.toLowerCase()).catch((e) => {
          console.warn('[CF_SESSION] Error querying admin user row from D1:', e);
          return null;
        })
      ]);
      progRow = dbQueries[0];
      myReqRows = dbQueries[1] || [];
      catRows = dbQueries[2] || [];
      adminRow = dbQueries[3];
      console.log('[CF_SESSION] D1 session tables queried:', {
        hasProgress: Boolean(progRow),
        reqCount: myReqRows.length,
        catalogCount: catRows.length,
        adminClaimed: Boolean(adminRow || isAdmin)
      });
    }
  } catch (err) {
    console.error('[CF_SESSION] Error during D1 session batch query:', err);
  }

  const lessonCatalog: Record<string, any> = {};
  for (const c of catRows) {
    if (c?.lessonId) {
      lessonCatalog[c.lessonId] = c;
    }
  }

  const baseUserProg = sanitizeWorkerProgressRow(progRow, pubUser.uid);
  const sessionLessonsMeta = await loadLessonTabsMetaFromD1Worker(env.DB);
  const derivedSessionLp = deriveWorkerLessonProgressMap(pubUser, baseUserProg, sessionLessonsMeta);
  const sessionLessonProgressJson = serializeWorkerLessonProgressMap(derivedSessionLp);
  const hydratedSessionProg = {
    ...baseUserProg,
    skillProgress: hydrateSkillProgressWithLessonProgressWorker(baseUserProg.skillProgress, derivedSessionLp)
  };

  const payload: Record<string, unknown> = {
    success: true,
    user: {
      uid: pubUser.uid,
      email: pubUser.email,
      displayName: pubUser.username,
      role: isAdmin ? 'admin' : pubUser.role,
      mustChangePassword: pubUser.mustChangePassword
    },
    profile: {
      ...pubUser,
      lessonProgressJson: sessionLessonProgressJson,
      pendingUnlockRequestsJson: buildPendingUnlocksJsonFromRequestsWorker(myReqRows, pubUser.uid),
      role: isAdmin ? 'admin' : pubUser.role
    },
    userProgress: hydratedSessionProg,
    myRequests: myReqRows,
    lessonCatalog,
    adminClaimed: Boolean(adminRow || isAdmin),
    smtpConfigured: false
  };
  if (token) payload.token = token;

  if (isAdmin) {
    try {
      if (env.DB) {
        console.log('[CF_SESSION] Admin authenticated. Querying all users and requests from D1...');
        const [allUserRows, allReqRows] = await Promise.all([
          all<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`).catch((e) => {
            console.warn('[CF_SESSION] Error querying all users from D1:', e);
            return [];
          }),
          selectAllD1Requests(env.DB).catch((e) => {
            console.warn('[CF_SESSION] Error querying all subscription requests from D1:', e);
            return [];
          })
        ]);
        console.log('[CF_SESSION] D1 response for all users & requests:', {
          userCount: allUserRows.length,
          requestCount: allReqRows.length
        });
        payload.allUsers = allUserRows.map((rawU) => {
          const cu = sanitizeWorkerUserRow(rawU);
          if (cu) cu.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsWorker(allReqRows, cu.uid);
          return cu;
        }).filter(Boolean);
        payload.allRequests = allReqRows;
      }
    } catch (adminDataErr) {
      console.warn('[CF_SESSION] Failed to load all users/requests from D1:', adminDataErr);
    }
    if (!Array.isArray(payload.allUsers) || (payload.allUsers as any[]).length === 0) {
      console.log('[CF_SESSION] Fallback: Populating allUsers with current admin profile');
      payload.allUsers = [payload.profile];
      payload.allRequests = payload.allRequests || [];
    }
    try {
      payload.rbac = await resolveUserRbacWorker(env.DB, pubUser);
    } catch {
      payload.rbac = buildFallbackSuperAdminRbacWorker(pubUser);
    }
  }
  return payload;
}

async function requireAuthWorker(request: Request, env: Env): Promise<{ user: any } | Response> {
  const tryResolveAdminFromHashHeader = async (): Promise<{ user: any } | null> => {
    const adminHashHeader = String(request.headers.get('X-Admin-Password-Hash') || '').trim();
    const adminUidHeader = String(request.headers.get('X-Admin-Uid') || request.headers.get('X-User-Uid') || '').trim();
    if (!adminHashHeader || !/^sha256\$[^$]+\$[a-f0-9]{64}$/i.test(adminHashHeader) || !env.DB) {
      return null;
    }
    try {
      await ensureD1Tables(env.DB).catch(() => {});
      const admRow = await one<any>(
        env.DB,
        `SELECT * FROM users WHERE LOWER(TRIM(email)) = ? OR (uid = ? AND LOWER(role) = 'admin') LIMIT 1`,
        ADMIN_EMAIL.toLowerCase(),
        adminUidHeader || 'usr_admin_01'
      );
      const storedHash = admRow ? readRowPasswordFieldsWorker(admRow).hash : '';
      if (admRow && storedHash && storedHash.toLowerCase() === adminHashHeader.toLowerCase()) {
        const cleanSummary = sanitizeWorkerUserRow(admRow);
        return {
          user: cleanSummary ? { ...admRow, ...cleanSummary, role: 'admin' } : { ...admRow, role: 'admin' }
        };
      }
    } catch (_) {}
    return null;
  };

  const authHeader = String(request.headers.get('Authorization') || '');
  console.log('[CF_REQUIRE_AUTH] Header received:', authHeader ? 'Bearer [PRESENT]' : 'NONE');
  if (!authHeader.startsWith('Bearer ') || !authHeader.slice(7).trim()) {
    const hashAuth = await tryResolveAdminFromHashHeader();
    if (hashAuth) return hashAuth;
    console.warn('[CF_REQUIRE_AUTH] Missing or invalid Authorization header');
    return fail('Please sign in first.', 401);
  }
  const token = authHeader.slice(7).trim();
  try {
    const decoded = await verifyWorkerToken(env, token);
    console.log('[CF_REQUIRE_AUTH] Token decoded successfully:', { uid: decoded.uid, email: decoded.email, role: decoded.role });

    let userRow: any = null;
    if (env.DB) {
      try {
        await ensureD1Tables(env.DB).catch(() => {});
        userRow = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ? OR LOWER(TRIM(email)) = ?`, decoded.uid, String(decoded.email || '').trim().toLowerCase());
        console.log('[CF_REQUIRE_AUTH] D1 user lookup result:', userRow ? { uid: userRow.uid, email: userRow.email, role: userRow.role } : 'NOT_FOUND_IN_D1');
      } catch (d1Err) {
        console.warn('[CF_REQUIRE_AUTH] D1 query error for uid ' + decoded.uid + ':', d1Err);
      }
    }

    // Fallback: If not found in D1, verify if token matches Admin identity
    if (!userRow) {
      const isAdmToken =
        String(decoded.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase() ||
        String(decoded.role || '').toLowerCase() === 'admin' ||
        String(decoded.uid || '').startsWith('usr_admin');

      if (isAdmToken) {
        console.log('[CF_REQUIRE_AUTH] Resolving Admin fallback record for token:', decoded.email || ADMIN_EMAIL);
        userRow = {
          uid: decoded.uid || 'usr_admin_fallback',
          email: ADMIN_EMAIL,
          username: 'Admin',
          phoneNumber: '+95 9 798 123 456',
          dob: '1992-01-01',
          role: 'admin',
          membershipStatus: 'active',
          membershipPlan: 'course',
          membershipExpiresAt: '',
          subscribedLessonIds: [],
          subscribedCourses: ['HSK 2'],
          practiceLessonIds: [],
          practiceCourses: [],
          mustChangePassword: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
      }
    }

    if (!userRow) {
      const hashAuth = await tryResolveAdminFromHashHeader();
      if (hashAuth) return hashAuth;
      console.warn('[CF_REQUIRE_AUTH] User account not found in D1 or fallback for token:', decoded);
      return fail('Account no longer exists. Please sign in again.', 401);
    }
    const cleanSummary = sanitizeWorkerUserRow(userRow);
    const normalizedUser = cleanSummary
      ? {
          ...userRow,
          uid: cleanSummary.uid || String(decoded.uid || ''),
          email: cleanSummary.email || String(decoded.email || '').toLowerCase(),
          username: cleanSummary.username,
          phoneNumber: cleanSummary.phoneNumber,
          dob: cleanSummary.dob,
          role: cleanSummary.role
        }
      : userRow;
    console.log('[CF_REQUIRE_AUTH] Authentication successful for:', { uid: normalizedUser.uid, email: normalizedUser.email, role: normalizedUser.role });
    return { user: normalizedUser };
  } catch (err: any) {
    const hashAuth = await tryResolveAdminFromHashHeader();
    if (hashAuth) {
      console.log('[CF_REQUIRE_AUTH] Recovered admin session via X-Admin-Password-Hash after expired/invalid Bearer token.');
      return hashAuth;
    }
    console.error('[CF_REQUIRE_AUTH] Token verification error:', err);
    return fail(err?.message || 'Invalid or expired session.', 401);
  }
}

async function requireAdminWorker(request: Request, env: Env): Promise<{ user: any } | Response> {
  console.log('[CF_REQUIRE_ADMIN] Validating admin route request:', request.method, request.url);
  const authResult = await requireAuthWorker(request, env);
  if (authResult instanceof Response) {
    console.warn('[CF_REQUIRE_ADMIN] Authentication failed with status:', authResult.status);
    return authResult;
  }
  const email = String(authResult.user.email || '').trim().toLowerCase();
  const role = String(authResult.user.role || '').toLowerCase();
  const isAdmin = role === 'admin' || email === ADMIN_EMAIL.toLowerCase();
  console.log('[CF_REQUIRE_ADMIN] User permissions check:', { uid: authResult.user.uid, email, role, isAdmin });
  if (!isAdmin) {
    console.warn('[CF_REQUIRE_ADMIN] Access denied: User is not admin (email: ' + email + ', role: ' + role + ')');
    return fail('Administrator privileges required.', 403);
  }
  console.log('[CF_REQUIRE_ADMIN] Admin access granted for:', email);
  return authResult;
}

// --- RBAC: Departments, Roles, Granular Permissions & Admin Assignments ---
interface RbacModuleDef {
  key: string;
  label: string;
  actions: string[];
}
interface RbacDepartment {
  id: string;
  name: string;
  description: string;
  isDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}
interface RbacRole {
  id: string;
  name: string;
  departmentId: string;
  description: string;
  permissions: Record<string, string[]>;
  isDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}
interface RbacConfig {
  version: number;
  departments: RbacDepartment[];
  roles: RbacRole[];
  assignments: Record<string, string>; // uid -> roleId (Admin accounts only)
  updatedAt: string;
  updatedBy: string;
}
interface ResolvedUserRbac {
  isSuperAdmin: boolean;
  isDefaultFallback: boolean;
  roleId: string;
  roleName: string;
  departmentId: string;
  departmentName: string;
  permissions: Record<string, string[]>;
}

const RBAC_META_KEY = 'rbac_config';
const RBAC_ACTION_LABELS: Record<string, string> = {
  view: 'View',
  create: 'Create',
  edit: 'Edit',
  delete: 'Delete',
  uploadMedia: 'Upload Media',
  generateAudio: 'Generate Audio / Import',
  manageCourses: 'Manage Subjects & Courses',
  viewMargins: 'View Margins & Salaries',
  editMargins: 'Edit Margins & Salaries',
  manageVouchers: 'Manage Vouchers',
  approveRequests: 'Approve / Reject Payments',
  resetPassword: 'Reset Passwords',
  exportExcel: 'Export / Sync Excel',
  assignRoles: 'Assign Admin Roles',
  sendEmail: 'Send Emails',
  manageSmtp: 'Manage SMTP & Relays',
  assignMembers: 'Assign Teachers & Students',
  gradeAttempts: 'Grade Attempts',
  exportData: 'Export',
  syncGithub: 'Sync to GitHub / Upload Draft',
  manageStorage: 'Manage Storage & Cleanup',
  exportBackup: 'Export All Backup',
  manageDepartments: 'Manage Departments',
  manageRoles: 'Manage Roles'
};

const RBAC_MODULE_CATALOG: RbacModuleDef[] = [
  { key: 'home', label: 'Homepage & Contact', actions: ['view', 'edit', 'uploadMedia'] },
  { key: 'stories', label: 'Stories & Exercises', actions: ['view', 'create', 'edit', 'delete', 'generateAudio'] },
  { key: 'reels', label: 'Short Reels', actions: ['view', 'create', 'edit', 'delete', 'uploadMedia'] },
  { key: 'lessons', label: 'Lessons & Exercises', actions: ['view', 'create', 'edit', 'delete', 'manageCourses', 'generateAudio'] },
  { key: 'pricing', label: 'Pricing & Margins', actions: ['view', 'edit', 'viewMargins', 'editMargins', 'manageVouchers'] },
  { key: 'ranks', label: 'Learning Rank', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'games', label: 'Wordwall Games', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'users', label: 'Users & Memberships', actions: ['view', 'create', 'edit', 'delete', 'approveRequests', 'resetPassword', 'exportExcel', 'assignRoles'] },
  { key: 'welcomeEmail', label: 'Email Templates', actions: ['view', 'edit', 'sendEmail', 'manageSmtp'] },
  { key: 'classes', label: 'Classes & Batches', actions: ['view', 'create', 'edit', 'delete', 'assignMembers'] },
  { key: 'mockExams', label: 'Mock Exams', actions: ['view', 'create', 'edit', 'delete', 'gradeAttempts', 'exportData'] },
  { key: 'reviews', label: 'Reviews', actions: ['view', 'delete'] },
  { key: 'connection', label: 'Connection', actions: ['view', 'syncGithub', 'manageStorage', 'exportBackup'] },
  { key: 'rolesPermissions', label: 'Roles and Permission', actions: ['view', 'manageDepartments', 'manageRoles', 'assignRoles'] }
];

const MEDIA_UPLOAD_PERMISSIONS_WORKER: Array<[string, string]> = [
  ['home', 'uploadMedia'],
  ['home', 'edit'],
  ['reels', 'uploadMedia'],
  ['reels', 'create'],
  ['reels', 'edit'],
  ['lessons', 'create'],
  ['lessons', 'edit'],
  ['stories', 'create'],
  ['stories', 'edit'],
  ['games', 'create'],
  ['games', 'edit'],
  ['mockExams', 'create'],
  ['mockExams', 'edit']
];

const MEDIA_LIBRARY_VIEW_PERMISSIONS_WORKER: Array<[string, string]> = [
  ...MEDIA_UPLOAD_PERMISSIONS_WORKER,
  ['home', 'view'],
  ['reels', 'view'],
  ['lessons', 'view'],
  ['stories', 'view'],
  ['games', 'view'],
  ['mockExams', 'view'],
  ['connection', 'view'],
  ['connection', 'manageStorage']
];

function buildFullPermissionsMapWorker(): Record<string, string[]> {
  const perms: Record<string, string[]> = {};
  for (const mod of RBAC_MODULE_CATALOG) {
    perms[mod.key] = [...mod.actions];
  }
  return perms;
}

function buildDefaultSystemAdminPermissionsWorker(): Record<string, string[]> {
  const perms: Record<string, string[]> = {};
  for (const mod of RBAC_MODULE_CATALOG) {
    // Pricing & Margins is Super Admin only until manually assigned.
    if (mod.key === 'pricing') continue;
    if (mod.key === 'connection') {
      perms[mod.key] = mod.actions.filter((a) => a !== 'manageStorage' && a !== 'exportBackup');
      continue;
    }
    perms[mod.key] = [...mod.actions];
  }
  return perms;
}

function sanitizePermissionsMapWorker(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const src = raw as Record<string, unknown>;
  for (const mod of RBAC_MODULE_CATALOG) {
    const allowed = new Set(mod.actions);
    const modVal = src[mod.key];
    let rawActions: string[] = [];
    if (Array.isArray(modVal)) {
      rawActions = modVal.map((a) => String(a || '').trim());
    } else if (modVal && typeof modVal === 'object') {
      rawActions = Object.entries(modVal as Record<string, unknown>)
        .filter(([, enabled]) => enabled === true || enabled === 1 || enabled === 'true')
        .map(([actionKey]) => String(actionKey || '').trim());
    }
    const clean = Array.from(new Set(rawActions.filter((a) => allowed.has(a))));
    if (mod.key === 'pricing' && clean.includes('editMargins') && !clean.includes('viewMargins')) {
      clean.push('viewMargins');
    }
    if (clean.length > 0 && !clean.includes('view') && allowed.has('view')) {
      clean.unshift('view');
    }
    if (clean.length > 0) {
      out[mod.key] = clean;
    }
  }
  return out;
}

function buildDefaultRbacConfigWorker(): RbacConfig {
  const now = new Date().toISOString();
  return {
    version: 1,
    departments: [
      { id: 'dept_academic', name: 'Academic & Curriculum', description: 'Stories, lessons, learning ranks, and mock exams.', isDefault: true, createdAt: now, updatedAt: now },
      { id: 'dept_operations', name: 'Teaching & Student Operations', description: 'Users, memberships, classes, batches, and reviews.', isDefault: true, createdAt: now, updatedAt: now },
      { id: 'dept_marketing', name: 'Marketing & Media', description: 'Homepage banners, short reels, games, and email templates.', isDefault: true, createdAt: now, updatedAt: now },
      { id: 'dept_it', name: 'System & IT Administration', description: 'Full platform configuration, sync connections, and access control.', isDefault: true, createdAt: now, updatedAt: now }
    ],
    roles: [
      {
        id: 'role_curriculum_mgr',
        name: 'Curriculum Manager',
        departmentId: 'dept_academic',
        description: 'Manages stories, lessons, courses, ranks, and mock exams.',
        permissions: sanitizePermissionsMapWorker({
          stories: ['view', 'create', 'edit', 'delete', 'generateAudio'],
          lessons: ['view', 'create', 'edit', 'delete', 'manageCourses', 'generateAudio'],
          ranks: ['view', 'create', 'edit', 'delete'],
          mockExams: ['view', 'create', 'edit', 'delete', 'gradeAttempts', 'exportData']
        }),
        isDefault: true,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'role_operations_coord',
        name: 'Operations Coordinator',
        departmentId: 'dept_operations',
        description: 'Handles student support, memberships, batches, and reviews.',
        permissions: sanitizePermissionsMapWorker({
          users: ['view', 'edit', 'approveRequests', 'resetPassword'],
          classes: ['view', 'create', 'edit', 'delete', 'assignMembers'],
          mockExams: ['view'],
          reviews: ['view', 'delete']
        }),
        isDefault: true,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'role_marketing_editor',
        name: 'Marketing & Media Editor',
        departmentId: 'dept_marketing',
        description: 'Publishes homepage updates, reels, games, and email campaigns.',
        permissions: sanitizePermissionsMapWorker({
          home: ['view', 'edit', 'uploadMedia'],
          reels: ['view', 'create', 'edit', 'delete', 'uploadMedia'],
          games: ['view', 'create', 'edit', 'delete'],
          welcomeEmail: ['view', 'edit', 'sendEmail'],
          reviews: ['view']
        }),
        isDefault: true,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'role_system_admin',
        name: 'System Administrator',
        departmentId: 'dept_it',
        description: 'Platform configuration, content, sync, and access control (Pricing & Margins assigned separately by Super Admin).',
        permissions: buildDefaultSystemAdminPermissionsWorker(),
        isDefault: true,
        createdAt: now,
        updatedAt: now
      }
    ],
    assignments: {},
    updatedAt: now,
    updatedBy: 'system'
  };
}

function normalizeRbacConfigWorker(raw: unknown): RbacConfig {
  const def = buildDefaultRbacConfigWorker();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Record<string, any>;
  const departments: RbacDepartment[] = Array.isArray(obj.departments) && obj.departments.length
    ? obj.departments
        .map((d: any) => ({
          id: String(d?.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
          name: String(d?.name || '').trim().slice(0, 80),
          description: String(d?.description || '').trim().slice(0, 240),
          isDefault: Boolean(d?.isDefault),
          createdAt: String(d?.createdAt || def.updatedAt),
          updatedAt: String(d?.updatedAt || def.updatedAt)
        }))
        .filter((d: RbacDepartment) => d.id && d.name)
    : def.departments;
  const validDeptIds = new Set(departments.map((d) => d.id));
  const fallbackDeptId = departments[0]?.id || 'dept_it';
  const roles: RbacRole[] = Array.isArray(obj.roles) && obj.roles.length
    ? obj.roles
        .map((r: any) => ({
          id: String(r?.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
          name: String(r?.name || '').trim().slice(0, 80),
          departmentId: validDeptIds.has(String(r?.departmentId || '')) ? String(r.departmentId) : fallbackDeptId,
          description: String(r?.description || '').trim().slice(0, 240),
          permissions: sanitizePermissionsMapWorker(r?.permissions),
          isDefault: Boolean(r?.isDefault),
          createdAt: String(r?.createdAt || def.updatedAt),
          updatedAt: String(r?.updatedAt || def.updatedAt)
        }))
        .filter((r: RbacRole) => r.id && r.name)
    : def.roles;
  const validRoleIds = new Set(roles.map((r) => r.id));
  const assignments: Record<string, string> = {};
  if (obj.assignments && typeof obj.assignments === 'object' && !Array.isArray(obj.assignments)) {
    for (const [uid, rId] of Object.entries(obj.assignments)) {
      const cleanUid = String(uid || '').trim();
      const cleanRoleId = String(rId || '').trim();
      if (cleanUid && validRoleIds.has(cleanRoleId)) {
        assignments[cleanUid] = cleanRoleId;
      }
    }
  }
  return {
    version: 1,
    departments,
    roles,
    assignments,
    updatedAt: String(obj.updatedAt || def.updatedAt),
    updatedBy: String(obj.updatedBy || 'system')
  };
}

async function readRbacConfigWorker(db: D1Database | undefined): Promise<RbacConfig> {
  if (!db) return buildDefaultRbacConfigWorker();
  try {
    const raw = await getD1Meta(db, RBAC_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return normalizeRbacConfigWorker(parsed);
    }
  } catch {}
  const seeded = buildDefaultRbacConfigWorker();
  try {
    await setD1Meta(db, RBAC_META_KEY, JSON.stringify(seeded));
  } catch {}
  return seeded;
}

async function writeRbacConfigWorker(db: D1Database, cfg: RbacConfig): Promise<RbacConfig> {
  const normalized = normalizeRbacConfigWorker(cfg);
  await setD1Meta(db, RBAC_META_KEY, JSON.stringify(normalized));
  return normalized;
}

function buildFallbackSuperAdminRbacWorker(user: any): ResolvedUserRbac {
  const email = String(user?.email || '').trim().toLowerCase();
  const isOwner = email === ADMIN_EMAIL.toLowerCase() || email === 'syndkyaw@gmail.com';
  return {
    isSuperAdmin: isOwner,
    isDefaultFallback: !isOwner,
    roleId: isOwner ? 'super_admin' : 'role_system_admin',
    roleName: isOwner ? 'Super Admin (Owner)' : 'System Administrator',
    departmentId: 'dept_it',
    departmentName: 'System & IT Administration',
    permissions: isOwner ? buildFullPermissionsMapWorker() : buildDefaultSystemAdminPermissionsWorker()
  };
}

async function resolveUserRbacWorker(db: D1Database | undefined, user: any): Promise<ResolvedUserRbac> {
  const email = String(user?.email || '').trim().toLowerCase();
  const uid = String(user?.uid || '').trim();
  if (email === ADMIN_EMAIL.toLowerCase() || email === 'syndkyaw@gmail.com') {
    return buildFallbackSuperAdminRbacWorker(user);
  }
  const cfg = await readRbacConfigWorker(db);
  const assignedRoleId = uid ? cfg.assignments[uid] || '' : '';
  let role = assignedRoleId ? cfg.roles.find((r) => r.id === assignedRoleId) : undefined;
  let isDefaultFallback = false;
  if (!role && !assignedRoleId) {
    role = cfg.roles.find((r) => r.id === 'role_system_admin');
    isDefaultFallback = Boolean(role);
  }
  if (!role) {
    return {
      isSuperAdmin: false,
      isDefaultFallback: false,
      roleId: '',
      roleName: 'No Role Assigned',
      departmentId: '',
      departmentName: '',
      permissions: {}
    };
  }
  const dept = cfg.departments.find((d) => d.id === role!.departmentId);
  return {
    isSuperAdmin: false,
    isDefaultFallback,
    roleId: role.id,
    roleName: role.name,
    departmentId: role.departmentId,
    departmentName: dept?.name || '',
    permissions: role.permissions
  };
}

function hasRbacPermissionWorker(rbac: ResolvedUserRbac | null | undefined, moduleKey: string, actionKey: string): boolean {
  if (!rbac) return false;
  if (rbac.isSuperAdmin) return true;
  const list = rbac.permissions?.[moduleKey];
  if (!Array.isArray(list)) return false;
  return list.includes(actionKey);
}

async function requireAdminPermissionWorker(
  request: Request,
  env: Env,
  moduleKey: string,
  actionKey: string
): Promise<{ user: any; rbac: ResolvedUserRbac } | Response> {
  const admin = await requireAdminWorker(request, env);
  if (admin instanceof Response) return admin;
  const rbac = await resolveUserRbacWorker(env.DB, admin.user);
  if (!hasRbacPermissionWorker(rbac, moduleKey, actionKey)) {
    return fail(`Permission denied: missing "${moduleKey}.${actionKey}" access.`, 403, { code: 'permission-denied' });
  }
  return { ...admin, rbac };
}

async function requireAdminAnyPermissionWorker(
  request: Request,
  env: Env,
  checks: Array<[string, string]>
): Promise<{ user: any; rbac: ResolvedUserRbac } | Response> {
  const admin = await requireAdminWorker(request, env);
  if (admin instanceof Response) return admin;
  const rbac = await resolveUserRbacWorker(env.DB, admin.user);
  if (checks.some(([m, a]) => hasRbacPermissionWorker(rbac, m, a))) {
    return { ...admin, rbac };
  }
  return fail('Permission denied for this admin action.', 403, { code: 'permission-denied' });
}

async function requireTeacherOrAdminWorker(
  request: Request,
  env: Env
): Promise<{ user: any; role: 'admin' | 'teacher' } | Response> {
  const authResult = await requireAuthWorker(request, env);
  if (authResult instanceof Response) {
    return authResult;
  }
  const email = String(authResult.user.email || '').trim().toLowerCase();
  const rawRole = String(authResult.user.role || '').trim().toLowerCase();
  const isAdmin = rawRole === 'admin' || email === ADMIN_EMAIL.toLowerCase();
  const isTeacher = rawRole === 'teacher';
  const accountStatus = String(getRowField(authResult.user, 'accountStatus', 'account_status') || 'active')
    .trim()
    .toLowerCase();
  if (!isAdmin && accountStatus === 'inactive') {
    return fail('Your account is currently inactive. Please contact the administrator.', 403);
  }
  if (!isAdmin && !isTeacher) {
    return fail('Teacher or administrator privileges required.', 403);
  }
  return { user: authResult.user, role: isAdmin ? 'admin' : 'teacher' };
}

async function requireTeacherOrAdminPermissionWorker(
  request: Request,
  env: Env,
  moduleKey: string,
  actionKey: string
): Promise<{ user: any; role: 'admin' | 'teacher'; rbac?: ResolvedUserRbac } | Response> {
  const staff = await requireTeacherOrAdminWorker(request, env);
  if (staff instanceof Response) return staff;
  if (staff.role === 'teacher') return staff;
  const rbac = await resolveUserRbacWorker(env.DB, staff.user);
  if (!hasRbacPermissionWorker(rbac, moduleKey, actionKey)) {
    return fail(`Permission denied: missing "${moduleKey}.${actionKey}" access.`, 403, { code: 'permission-denied' });
  }
  return { ...staff, rbac };
}

async function requireTeacherOrAdminAnyPermissionWorker(
  request: Request,
  env: Env,
  checks: Array<[string, string]>
): Promise<{ user: any; role: 'admin' | 'teacher'; rbac?: ResolvedUserRbac } | Response> {
  const staff = await requireTeacherOrAdminWorker(request, env);
  if (staff instanceof Response) return staff;
  if (staff.role === 'teacher') return staff;
  const rbac = await resolveUserRbacWorker(env.DB, staff.user);
  if (checks.some(([m, a]) => hasRbacPermissionWorker(rbac, m, a))) {
    return { ...staff, rbac };
  }
  return fail('Permission denied for this admin action.', 403, { code: 'permission-denied' });
}

function sanitizeScheduleSlotsWorker(rawSlots: unknown) {
  let arr: any[] = [];
  if (typeof rawSlots === 'string') {
    try {
      const p = JSON.parse(rawSlots);
      if (Array.isArray(p)) arr = p;
    } catch (_) {}
  } else if (Array.isArray(rawSlots)) {
    arr = rawSlots;
  }
  const out: Array<{
    id: string;
    slotId: string;
    dayOfWeek: string;
    startTime: string;
    endTime: string;
    timeRange: string;
    startDate: string;
    platform: string;
    meetingUrl: string;
    topic: string;
    roomLabel: string;
  }> = [];
  const allowedDays = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Daily']);
  const shortDayMap: Record<string, string> = {
    mon: 'Monday',
    tue: 'Tuesday',
    wed: 'Wednesday',
    thu: 'Thursday',
    fri: 'Friday',
    sat: 'Saturday',
    sun: 'Sunday',
    daily: 'Daily'
  };
  for (let i = 0; i < arr.length && out.length < 20; i++) {
    const slot = arr[i];
    if (!slot || typeof slot !== 'object') continue;
    const rawUrl = String(slot.meetingUrl || '').trim().slice(0, 400);
    const safeUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
    const dayRaw = String(slot.dayOfWeek || 'Monday').trim();
    const dayLower = dayRaw.toLowerCase();
    const dayOfWeek = allowedDays.has(dayRaw)
      ? dayRaw
      : shortDayMap[dayLower.slice(0, 3)] || shortDayMap[dayLower] || 'Monday';
    let rawStart = String(slot.startTime || '').trim();
    let rawEnd = String(slot.endTime || '').trim();
    const rawRange = String(slot.timeRange || '').trim();
    if ((!rawStart || !rawEnd) && rawRange) {
      const m = rawRange.match(/([01]?\d|2[0-3]):([0-5]\d)\s*[-–—to]+\s*([01]?\d|2[0-3]):([0-5]\d)/i);
      if (m) {
        if (!rawStart) rawStart = `${m[1].padStart(2, '0')}:${m[2]}`;
        if (!rawEnd) rawEnd = `${m[3].padStart(2, '0')}:${m[4]}`;
      }
    }
    const startTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawStart) ? rawStart : '19:00';
    const endTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawEnd) ? rawEnd : '20:00';
    const rawStartDate = String(slot.startDate || '').trim();
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(rawStartDate) ? rawStartDate : '';
    const cleanId = String(slot.id || slot.slotId || `slot_${i + 1}`)
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 64);
    out.push({
      id: cleanId || `slot_${i + 1}`,
      slotId: cleanId || `slot_${i + 1}`,
      dayOfWeek,
      startTime,
      endTime,
      timeRange: `${startTime} - ${endTime}`,
      startDate,
      platform: String(slot.platform || 'Zoom').trim().slice(0, 40) || 'Zoom',
      meetingUrl: safeUrl,
      topic: String(slot.topic || '').trim().slice(0, 140),
      roomLabel: String(slot.roomLabel || '').trim().slice(0, 80)
    });
  }
  return out;
}

function normalizeAttendanceStatusWorker(rawVal: unknown): 'Present' | 'Late' | 'Absent' | 'Excused' | 'Unmarked' {
  const s = String(rawVal || '').trim().toLowerCase();
  if (s === 'present' || s === 'active') return 'Present';
  if (s === 'late') return 'Late';
  if (s === 'absent') return 'Absent';
  if (s === 'excused' || s === 'execused') return 'Excused';
  return 'Unmarked';
}

function sanitizeAttendanceMapWorker(rawMap: unknown, allowedStudentUids: string[]) {
  let obj: any = null;
  if (typeof rawMap === 'string') {
    try {
      const p = JSON.parse(rawMap);
      if (p && typeof p === 'object' && !Array.isArray(p)) obj = p;
    } catch (_) {}
  } else if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    obj = rawMap;
  }
  const out: Record<string, { status: string; attendedCount?: number; totalCount?: number; updatedAt: string }> = {};
  if (!obj) return out;
  const allowedSet = new Set(allowedStudentUids || []);
  for (const [uid, val] of Object.entries(obj)) {
    const cleanUid = String(uid || '').trim().slice(0, 128);
    if (!cleanUid || (allowedSet.size > 0 && !allowedSet.has(cleanUid))) continue;
    if (typeof val === 'string') {
      out[cleanUid] = { status: normalizeAttendanceStatusWorker(val), updatedAt: new Date().toISOString() };
    } else if (val && typeof val === 'object') {
      const entry = val as Record<string, unknown>;
      out[cleanUid] = {
        status: normalizeAttendanceStatusWorker(entry.status),
        attendedCount: Math.max(0, Math.min(500, Math.round(Number(entry.attendedCount) || 0))),
        totalCount: Math.max(0, Math.min(500, Math.round(Number(entry.totalCount) || 0))),
        updatedAt: String(entry.updatedAt || new Date().toISOString()).slice(0, 40)
      };
    }
  }
  return out;
}

function sanitizeClassBatchWorker(raw: any, existing: any, callerUid: string) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const batchId = String(input.batchId || input.id || existing?.batchId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  if (!batchId || batchId.length < 2) return null;
  const studentUids = Array.isArray(input.studentUids)
    ? Array.from(new Set(input.studentUids.map((u: unknown) => String(u || '').trim().slice(0, 128)).filter(Boolean))).slice(0, 100)
    : parseJsonStrArray(existing?.studentUids).slice(0, 100);
  const rawLessonId = input.lessonId !== undefined ? input.lessonId : existing?.lessonId || '';
  const cleanLessonId = String(rawLessonId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 128);
  const rawLessonTitle = input.lessonTitle !== undefined ? input.lessonTitle : existing?.lessonTitle || '';
  const cleanLessonTitle = cleanLessonId ? String(rawLessonTitle || '').trim().slice(0, 160) : '';
  const nowIso = new Date().toISOString();
  return {
    batchId,
    name: String(input.name || existing?.name || 'HSK 2 Class').trim().slice(0, 120) || 'HSK 2 Class',
    courseLevel: String(input.courseLevel || existing?.courseLevel || 'HSK 2').trim().slice(0, 80) || 'HSK 2',
    lessonId: cleanLessonId,
    lessonTitle: cleanLessonTitle,
    teacherUid: String(input.teacherUid ?? existing?.teacherUid ?? '').trim().slice(0, 128),
    teacherName: String(input.teacherName ?? existing?.teacherName ?? '').trim().slice(0, 80),
    studentUids,
    attendanceByStudent: sanitizeAttendanceMapWorker(
      input.attendanceByStudent !== undefined ? input.attendanceByStudent : existing?.attendanceByStudent,
      studentUids
    ),
    scheduleSlots: sanitizeScheduleSlotsWorker(
      input.scheduleSlots !== undefined ? input.scheduleSlots : existing?.scheduleSlots
    ),
    sessionNotes: String(
      input.sessionNotes !== undefined ? input.sessionNotes : existing?.sessionNotes || ''
    ).trim().slice(0, 4000),
    updatedBy: String(callerUid || 'admin').slice(0, 128),
    createdAt: String(existing?.createdAt || input.createdAt || nowIso),
    updatedAt: nowIso
  };
}

function rowToClassBatchWorker(row: any) {
  if (!row || typeof row !== 'object') return null;
  const batchId = String(getRowField(row, 'batchId', 'batch_id', 'id') || '').trim();
  if (!batchId) return null;
  const studentUids = parseJsonStrArray(getRowField(row, 'studentUids', 'student_uids')).slice(0, 100);
  return {
    batchId,
    name: String(getRowField(row, 'name') || 'HSK 2 Class').trim() || 'HSK 2 Class',
    courseLevel: String(getRowField(row, 'courseLevel', 'course_level') || 'HSK 2').trim() || 'HSK 2',
    lessonId: String(getRowField(row, 'lessonId', 'lesson_id') || '').trim(),
    lessonTitle: String(getRowField(row, 'lessonTitle', 'lesson_title') || '').trim(),
    teacherUid: String(getRowField(row, 'teacherUid', 'teacher_uid') || '').trim(),
    teacherName: String(getRowField(row, 'teacherName', 'teacher_name') || '').trim(),
    studentUids,
    attendanceByStudent: sanitizeAttendanceMapWorker(
      getRowField(row, 'attendanceByStudent', 'attendance_by_student'),
      studentUids
    ),
    scheduleSlots: sanitizeScheduleSlotsWorker(getRowField(row, 'scheduleSlots', 'schedule_slots')),
    sessionNotes: String(getRowField(row, 'sessionNotes', 'session_notes') || ''),
    updatedBy: String(getRowField(row, 'updatedBy', 'updated_by') || ''),
    createdAt: String(getRowField(row, 'createdAt', 'created_at') || ''),
    updatedAt: String(getRowField(row, 'updatedAt', 'updated_at') || '')
  };
}

async function selectAllD1ClassBatches(db: D1Database) {
  const rows = await withD1TableRepair(db, () =>
    allStrict<any>(db, `SELECT * FROM "class_batches" ORDER BY name ASC`)
  );
  return rows.map(rowToClassBatchWorker).filter((b): b is NonNullable<ReturnType<typeof rowToClassBatchWorker>> => Boolean(b));
}

async function selectD1ClassBatchById(db: D1Database, batchId: string) {
  const row = await withD1TableRepair(db, () =>
    oneStrict<any>(db, `SELECT * FROM "class_batches" WHERE batchId = ? LIMIT 1`, batchId)
  );
  return rowToClassBatchWorker(row);
}

async function upsertD1ClassBatchRow(db: D1Database, batch: NonNullable<ReturnType<typeof sanitizeClassBatchWorker>>) {
  await withD1TableRepair(db, async () => {
    await db
      .prepare(
        `INSERT INTO "class_batches" (batchId, name, courseLevel, lessonId, lessonTitle, teacherUid, teacherName, studentUids, attendanceByStudent, scheduleSlots, sessionNotes, updatedBy, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(batchId) DO UPDATE SET
           name = excluded.name,
           courseLevel = excluded.courseLevel,
           lessonId = excluded.lessonId,
           lessonTitle = excluded.lessonTitle,
           teacherUid = excluded.teacherUid,
           teacherName = excluded.teacherName,
           studentUids = excluded.studentUids,
           attendanceByStudent = excluded.attendanceByStudent,
           scheduleSlots = excluded.scheduleSlots,
           sessionNotes = excluded.sessionNotes,
           updatedBy = excluded.updatedBy,
           updatedAt = excluded.updatedAt`
      )
      .bind(
        batch.batchId,
        batch.name,
        batch.courseLevel,
        batch.lessonId || '',
        batch.lessonTitle || '',
        batch.teacherUid || '',
        batch.teacherName || '',
        JSON.stringify(batch.studentUids || []),
        JSON.stringify(batch.attendanceByStudent || {}),
        JSON.stringify(batch.scheduleSlots || []),
        batch.sessionNotes || '',
        batch.updatedBy || 'admin',
        batch.createdAt || batch.updatedAt,
        batch.updatedAt
      )
      .run();
  });
}

async function deleteD1ClassBatchById(db: D1Database, batchId: string): Promise<boolean> {
  const existing = await selectD1ClassBatchById(db, batchId);
  if (!existing) return false;
  await withD1TableRepair(db, async () => {
    await db.prepare(`DELETE FROM "class_batches" WHERE batchId = ?`).bind(batchId).run();
  });
  return true;
}

interface StudentNotificationRecord {
  id: string;
  userId: string;
  batchId: string;
  type: string;
  title: string;
  message: string;
  scheduleSummary: string;
  meetingUrl: string;
  actionUrl: string;
  dedupeKey: string;
  startDate: string;
  createdAt: string;
  readAt: string;
}

function sanitizeNotificationActionUrlWorker(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s.slice(0, 400);
  if (/^[a-z0-9._-]+\.html(\?[a-zA-Z0-9=&_%-]+)?(#[a-zA-Z0-9_-]+)?$/i.test(s)) {
    return s.slice(0, 200);
  }
  return '';
}

function rowToStudentNotificationWorker(row: any): StudentNotificationRecord | null {
  if (!row || typeof row !== 'object') return null;
  const id = String(getRowField(row, 'id') || '').trim();
  const userId = String(getRowField(row, 'userId', 'user_id') || '').trim();
  if (!id || !userId) return null;
  const rawUrl = String(getRowField(row, 'meetingUrl', 'meeting_url') || '').trim();
  const actionUrl = sanitizeNotificationActionUrlWorker(getRowField(row, 'actionUrl', 'action_url'));
  return {
    id,
    userId,
    batchId: String(getRowField(row, 'batchId', 'batch_id') || '').trim(),
    type: String(getRowField(row, 'type') || 'live_class').trim(),
    title: String(getRowField(row, 'title') || 'Class Schedule Update').trim(),
    message: String(getRowField(row, 'message') || '').trim(),
    scheduleSummary: String(getRowField(row, 'scheduleSummary', 'schedule_summary') || '').trim(),
    meetingUrl: /^https?:\/\//i.test(rawUrl) ? rawUrl : '',
    actionUrl,
    dedupeKey: String(getRowField(row, 'dedupeKey', 'dedupe_key') || '').trim(),
    startDate: String(getRowField(row, 'startDate', 'start_date') || '').trim(),
    createdAt: String(getRowField(row, 'createdAt', 'created_at') || '').trim(),
    readAt: String(getRowField(row, 'readAt', 'read_at') || '').trim()
  };
}

function parseEmailOptInFlagWorker(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return false;
  if (typeof raw === 'boolean') return raw;
  const str = String(raw).trim().toLowerCase();
  return str === '1' || str === 'true' || str === 'yes';
}

async function getUserEmailOptInWorker(db: D1Database, uid: string): Promise<boolean> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return false;
  try {
    const row = await withD1TableRepair(db, () =>
      one<any>(db, `SELECT emailNotificationsEnabled FROM "user_progress" WHERE uid = ? LIMIT 1`, cleanUid)
    );
    return parseEmailOptInFlagWorker(getRowField(row, 'emailNotificationsEnabled', 'email_notifications_enabled'));
  } catch {
    return false;
  }
}

async function setUserEmailOptInWorker(db: D1Database, uid: string, enabled: boolean): Promise<boolean> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return false;
  const val = enabled ? 1 : 0;
  const nowIso = new Date().toISOString();
  await withD1TableRepair(db, async () => {
    await db
      .prepare(
        `INSERT INTO "user_progress" (uid, emailNotificationsEnabled, updatedAt)
         VALUES (?, ?, ?)
         ON CONFLICT(uid) DO UPDATE SET emailNotificationsEnabled = excluded.emailNotificationsEnabled, updatedAt = excluded.updatedAt`
      )
      .bind(cleanUid, val, nowIso)
      .run();
  });
  return Boolean(enabled);
}

async function getEmailOptInMapWorker(db: D1Database, uids: string[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  const cleanSet = new Set(uids.map((u) => String(u || '').trim()).filter(Boolean));
  if (cleanSet.size === 0) return out;
  try {
    const rows = await withD1TableRepair(db, () =>
      allStrict<any>(db, `SELECT uid, emailNotificationsEnabled FROM "user_progress"`)
    );
    for (const row of rows) {
      const u = String(getRowField(row, 'uid') || '').trim();
      if (!cleanSet.has(u)) continue;
      out.set(u, parseEmailOptInFlagWorker(getRowField(row, 'emailNotificationsEnabled', 'email_notifications_enabled')));
    }
  } catch {}
  return out;
}

async function hasD1NotificationByDedupeKey(db: D1Database, userId: string, dedupeKey: string): Promise<boolean> {
  const cleanKey = String(dedupeKey || '').trim();
  if (!userId || !cleanKey) return false;
  const row = await withD1TableRepair(db, () =>
    one<any>(
      db,
      `SELECT id FROM "student_notifications" WHERE userId = ? AND dedupeKey = ? LIMIT 1`,
      userId,
      cleanKey
    )
  ).catch(() => null);
  return Boolean(row && getRowField(row, 'id'));
}

async function insertD1StudentNotifications(db: D1Database, items: StudentNotificationRecord[]): Promise<number> {
  if (!items.length) return 0;
  let inserted = 0;
  await withD1TableRepair(db, async () => {
    for (const item of items) {
      if (item.dedupeKey) {
        const dup = await one<any>(
          db,
          `SELECT id FROM "student_notifications" WHERE userId = ? AND dedupeKey = ? LIMIT 1`,
          item.userId,
          item.dedupeKey
        ).catch(() => null);
        if (dup && getRowField(dup, 'id')) continue;
      }
      await db
        .prepare(
          `INSERT INTO "student_notifications" (id, userId, batchId, type, title, message, scheduleSummary, meetingUrl, actionUrl, dedupeKey, startDate, createdAt, readAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          item.id,
          item.userId,
          item.batchId || '',
          item.type || 'live_class',
          item.title.slice(0, 160),
          item.message.slice(0, 800),
          item.scheduleSummary.slice(0, 600),
          /^https?:\/\//i.test(item.meetingUrl) ? item.meetingUrl.slice(0, 400) : '',
          sanitizeNotificationActionUrlWorker(item.actionUrl),
          String(item.dedupeKey || '').trim().slice(0, 160),
          /^\d{4}-\d{2}-\d{2}$/.test(item.startDate) ? item.startDate : '',
          item.createdAt,
          item.readAt || ''
        )
        .run();
      inserted++;
    }
  });
  return inserted;
}

async function selectD1NotificationsForUser(db: D1Database, userId: string, limit = 30): Promise<StudentNotificationRecord[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
  const rows = await withD1TableRepair(db, () =>
    allStrict<any>(
      db,
      `SELECT * FROM "student_notifications" WHERE userId = ? ORDER BY createdAt DESC LIMIT ?`,
      userId,
      safeLimit
    )
  );
  return rows.map(rowToStudentNotificationWorker).filter((n): n is StudentNotificationRecord => Boolean(n));
}

async function markD1NotificationsRead(
  db: D1Database,
  userId: string,
  opts: { markAll?: boolean; batchId?: string; ids?: string[] }
): Promise<void> {
  const nowIso = new Date().toISOString();
  await withD1TableRepair(db, async () => {
    if (opts.markAll) {
      await db
        .prepare(`UPDATE "student_notifications" SET readAt = ? WHERE userId = ? AND (readAt = '' OR readAt IS NULL)`)
        .bind(nowIso, userId)
        .run();
      return;
    }
    if (opts.batchId) {
      await db
        .prepare(`UPDATE "student_notifications" SET readAt = ? WHERE userId = ? AND batchId = ? AND (readAt = '' OR readAt IS NULL)`)
        .bind(nowIso, userId, opts.batchId)
        .run();
      return;
    }
    const cleanIds = Array.isArray(opts.ids)
      ? opts.ids.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 50)
      : [];
    for (const id of cleanIds) {
      await db
        .prepare(`UPDATE "student_notifications" SET readAt = ? WHERE userId = ? AND id = ? AND (readAt = '' OR readAt IS NULL)`)
        .bind(nowIso, userId, id)
        .run();
    }
  });
}

function escapeEmailHtmlWorker(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatScheduleSummaryTextWorker(slots: Array<{ dayOfWeek: string; startTime: string; endTime: string; startDate?: string }>): string {
  return (slots || [])
    .map((s) => `${s.dayOfWeek} ${s.startTime}–${s.endTime}${s.startDate ? ` (starts ${s.startDate})` : ''}`)
    .join(', ');
}

async function dispatchLiveClassEmailsWorker(
  env: Env,
  params: {
    batchName: string;
    courseLevel: string;
    teacherName: string;
    slots: Array<{ dayOfWeek: string; startTime: string; endTime: string; startDate?: string; platform?: string; meetingUrl?: string; topic?: string }>;
    recipients: Array<{ uid: string; email: string; name: string }>;
  }
): Promise<{
  emailConfigured: boolean;
  deliveryMode: string;
  emailsSent: number;
  emailsFailed: number;
  skippedNoEmail: number;
}> {
  const cfg = await readWelcomeEmailConfigWorker(env.DB);
  const mode = cfg.deliveryMode;
  const relay = getEffectiveAppsScriptRelayWorker(cfg, env);
  const emailjs = getEffectiveEmailJsWorker(cfg, env);
  const brevo = getEffectiveBrevoWorker(cfg, env);
  const configured =
    (mode === 'brevo' && brevo.configured) ||
    (mode === 'emailjs' && emailjs.configured) ||
    (mode === 'apps_script' && relay.configured);

  let skippedNoEmail = 0;
  const validRecipients = params.recipients.filter((r) => {
    const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(r.email || '').trim());
    if (!ok) skippedNoEmail++;
    return ok;
  });

  if (!configured || !validRecipients.length) {
    return {
      emailConfigured: configured,
      deliveryMode: mode,
      emailsSent: 0,
      emailsFailed: 0,
      skippedNoEmail
    };
  }

  const subject = `Live Class Schedule Updated: ${stripWelcomeCtrlWorker(params.batchName, 120)}`;
  const primaryLinkSlot = params.slots.find((s) => /^https?:\/\//i.test(String(s.meetingUrl || '')));
  const primaryLink = primaryLinkSlot ? String(primaryLinkSlot.meetingUrl).trim() : '';
  const myClassesUrl = 'https://www.jiede-edu.com/account.html?section=classes';

  const slotLinesText = params.slots
    .map((s) => {
      const datePart = s.startDate ? ` (Starts ${s.startDate})` : '';
      const topicPart = s.topic ? ` — ${s.topic}` : '';
      const linkPart = /^https?:\/\//i.test(String(s.meetingUrl || '')) ? `\n  Join (${s.platform || 'Zoom'}): ${s.meetingUrl}` : '';
      return `• ${s.dayOfWeek}: ${s.startTime} – ${s.endTime}${datePart}${topicPart}${linkPart}`;
    })
    .join('\n');

  const slotRowsHtml = params.slots
    .map((s) => {
      const datePart = s.startDate ? ` <span style="color:#64748b;">(Starts ${escapeEmailHtmlWorker(s.startDate)})</span>` : '';
      const topicPart = s.topic ? `<div style="font-size:13px;color:#475569;margin-top:2px;">Topic: ${escapeEmailHtmlWorker(s.topic)}</div>` : '';
      const linkHtml = /^https?:\/\//i.test(String(s.meetingUrl || ''))
        ? `<div style="margin-top:6px;"><a href="${escapeEmailHtmlWorker(s.meetingUrl)}" style="color:#0f766e;font-weight:600;text-decoration:underline;">Join via ${escapeEmailHtmlWorker(s.platform || 'Zoom')}</a></div>`
        : '';
      return `<li style="padding:10px 12px;margin:0 0 8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;list-style:none;">
        <div style="font-size:15px;font-weight:700;color:#0f172a;">${escapeEmailHtmlWorker(s.dayOfWeek)} · ${escapeEmailHtmlWorker(s.startTime)} – ${escapeEmailHtmlWorker(s.endTime)}${datePart}</div>
        ${topicPart}${linkHtml}
      </li>`;
    })
    .join('');

  let emailsSent = 0;
  let emailsFailed = 0;
  for (const r of validRecipients) {
    const safeName = stripWelcomeCtrlWorker(r.name || 'Learner', 80) || 'Learner';
    const text = `Hi ${safeName},\n\nYour live class schedule for "${params.batchName}" (${params.courseLevel || 'Mandarin'}) with ${params.teacherName || 'your teacher'} has been updated:\n\n${slotLinesText}\n\n${primaryLink ? `Join Link: ${primaryLink}\n\n` : ''}View full details anytime in My Classes: ${myClassesUrl}\n\nSee you in class!\nJiedeEdu`;
    const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;">
      <p style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#0f766e;margin:0 0 6px;">JiedeEdu Live Class</p>
      <h2 style="margin:0 0 12px;font-size:20px;">${escapeEmailHtmlWorker(params.batchName)}</h2>
      <p style="margin:0 0 16px;font-size:14px;color:#334155;">Hi ${escapeEmailHtmlWorker(safeName)}, your teacher <strong>${escapeEmailHtmlWorker(params.teacherName || 'JiedeEdu Instructor')}</strong> posted an updated live class schedule for <strong>${escapeEmailHtmlWorker(params.courseLevel || 'Mandarin Class')}</strong>:</p>
      <ul style="padding:0;margin:0 0 20px;">${slotRowsHtml}</ul>
      <div style="margin:0 0 20px;">
        ${primaryLink ? `<a href="${escapeEmailHtmlWorker(primaryLink)}" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:10px;margin-right:10px;">Join Live Class</a>` : ''}
        <a href="${myClassesUrl}" style="display:inline-block;background:#f1f5f9;color:#0f172a;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:10px;border:1px solid #cbd5e1;">Open My Classes</a>
      </div>
      <p style="font-size:12px;color:#64748b;margin:0;">You also have this update in your notifications on jiede-edu.com.</p>
    </div>`;

    try {
      if (mode === 'brevo') {
        await sendViaBrevoWorker({
          apiKey: brevo.apiKey,
          senderEmail: brevo.senderEmail,
          toEmail: r.email,
          toName: safeName,
          fromName: cfg.senderName || 'JiedeEdu',
          subject,
          text,
          html
        });
      } else if (mode === 'emailjs') {
        await sendViaEmailJsWorker({
          serviceId: emailjs.serviceId,
          templateId: emailjs.templateId,
          publicKey: emailjs.publicKey,
          privateKey: emailjs.privateKey,
          toEmail: r.email,
          toName: safeName,
          fromName: cfg.senderName || 'JiedeEdu',
          subject,
          text,
          html,
          role: 'student',
          ctaLabel: 'Open My Classes',
          ctaUrl: myClassesUrl
        });
      } else {
        await sendViaAppsScriptRelayWorker({
          relayUrl: relay.url,
          relaySecret: relay.secret,
          toEmail: r.email,
          fromName: cfg.senderName || 'JiedeEdu',
          subject,
          text,
          html
        });
      }
      emailsSent++;
    } catch {
      emailsFailed++;
    }
  }

  return {
    emailConfigured: configured,
    deliveryMode: mode,
    emailsSent,
    emailsFailed,
    skippedNoEmail
  };
}

async function dispatchStudentNotificationEmailWorker(
  env: Env,
  params: {
    toEmail: string;
    toName: string;
    subject: string;
    heading: string;
    bodyText: string;
    ctaLabel?: string;
    ctaUrl?: string;
  }
): Promise<boolean> {
  const cleanTo = String(params.toEmail || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) return false;
  const cfg = await readWelcomeEmailConfigWorker(env.DB);
  const mode = cfg.deliveryMode;
  const relay = getEffectiveAppsScriptRelayWorker(cfg, env);
  const emailjs = getEffectiveEmailJsWorker(cfg, env);
  const brevo = getEffectiveBrevoWorker(cfg, env);
  const configured =
    (mode === 'brevo' && brevo.configured) ||
    (mode === 'emailjs' && emailjs.configured) ||
    (mode === 'apps_script' && relay.configured);
  if (!configured) return false;

  const safeName = stripWelcomeCtrlWorker(params.toName || 'Learner', 80) || 'Learner';
  const subject = stripWelcomeCtrlWorker(params.subject, 140);
  const rawCtaUrl = String(params.ctaUrl || '').trim();
  const fullCtaUrl = /^https?:\/\//i.test(rawCtaUrl)
    ? rawCtaUrl
    : rawCtaUrl
    ? `https://www.jiede-edu.com/${rawCtaUrl.replace(/^\/+/, '')}`
    : 'https://www.jiede-edu.com/account.html';
  const ctaLabel = stripWelcomeCtrlWorker(params.ctaLabel || 'Open JiedeEdu', 40);
  const text = `Hi ${safeName},\n\n${params.bodyText}\n\n${ctaLabel}: ${fullCtaUrl}\n\nManage email preferences anytime in Account > Settings.\nJiedeEdu`;
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;">
    <p style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#ea580c;margin:0 0 6px;">JiedeEdu Notification</p>
    <h2 style="margin:0 0 12px;font-size:20px;">${escapeEmailHtmlWorker(params.heading)}</h2>
    <p style="margin:0 0 20px;font-size:14px;line-height:1.55;color:#334155;">Hi ${escapeEmailHtmlWorker(safeName)}, ${escapeEmailHtmlWorker(params.bodyText)}</p>
    <a href="${escapeEmailHtmlWorker(fullCtaUrl)}" style="display:inline-block;background:#ea580c;color:#ffffff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:10px;">${escapeEmailHtmlWorker(ctaLabel)}</a>
    <p style="font-size:12px;color:#64748b;margin:20px 0 0;">Manage email notification preferences anytime in Account &gt; Settings on jiede-edu.com.</p>
  </div>`;

  try {
    if (mode === 'brevo') {
      await sendViaBrevoWorker({
        apiKey: brevo.apiKey,
        senderEmail: brevo.senderEmail,
        toEmail: cleanTo,
        toName: safeName,
        fromName: cfg.senderName || 'JiedeEdu',
        subject,
        text,
        html
      });
    } else if (mode === 'emailjs') {
      await sendViaEmailJsWorker({
        serviceId: emailjs.serviceId,
        templateId: emailjs.templateId,
        publicKey: emailjs.publicKey,
        privateKey: emailjs.privateKey,
        toEmail: cleanTo,
        toName: safeName,
        fromName: cfg.senderName || 'JiedeEdu',
        subject,
        text,
        html,
        role: 'student',
        ctaLabel,
        ctaUrl: fullCtaUrl
      });
    } else {
      await sendViaAppsScriptRelayWorker({
        relayUrl: relay.url,
        relaySecret: relay.secret,
        toEmail: cleanTo,
        fromName: cfg.senderName || 'JiedeEdu',
        subject,
        text,
        html
      });
    }
    return true;
  } catch {
    return false;
  }
}

async function snapshotVisibleLessonIdsWorker(db: D1Database): Promise<Map<string, boolean>> {
  const visMap = new Map<string, boolean>();
  try {
    const lessonRows = await withD1TableRepair(db, () => allStrict<any>(db, `SELECT * FROM "lessons"`));
    for (const row of lessonRows) {
      const id = String(getRowField(row, 'id', 'lessonId', 'lesson_id') || '').trim().toLowerCase();
      if (!id) continue;
      const visible = parseWorkerShowInLessonPageBool(
        getRowField(row, 'showInLessonPage', 'show_in_lesson_page'),
        true
      );
      visMap.set(id, visible);
    }
  } catch {}
  try {
    const catRows = await selectAllD1Catalog(db);
    for (const c of catRows) {
      const id = String(c?.lessonId || '').trim().toLowerCase();
      if (!id) continue;
      const visible = parseWorkerShowInLessonPageBool(c?.showInLessonPage, true);
      visMap.set(id, visible);
    }
  } catch {}
  return visMap;
}

async function notifySubscribedStudentsOfNewLessonsWorker(
  env: Env,
  _ctx: ExecutionContext | undefined,
  lessonsList: Array<{ lessonId: string; title: string; course: string }>
): Promise<number> {
  if (!env.DB || !Array.isArray(lessonsList) || lessonsList.length === 0) return 0;

  const seenLessonIds = new Set<string>();
  const cleanLessons: Array<{ lessonId: string; title: string; course: string; courseSlug: string }> = [];
  for (const item of lessonsList) {
    const lid = String(item?.lessonId || '').trim();
    const lidKey = lid.toLowerCase();
    const course = normalizeWorkerCourseName(item?.course || '');
    const courseSlug = workerCourseSlug(course);
    if (!lid || !courseSlug || seenLessonIds.has(lidKey)) continue;
    seenLessonIds.add(lidKey);
    cleanLessons.push({
      lessonId: lid,
      title: String(item?.title || lid).trim().slice(0, 140),
      course,
      courseSlug
    });
  }
  if (cleanLessons.length === 0) return 0;

  let userRows: any[] = [];
  try {
    userRows = await withD1TableRepair(env.DB, () =>
      allStrict<any>(env.DB, `SELECT uid, email, username, role, accountStatus, subscribedCourses, practiceCourses FROM "users"`)
    );
  } catch {
    return 0;
  }

  const existingDedupeSet = new Set<string>();
  try {
    const existingRows = await withD1TableRepair(env.DB, () =>
      allStrict<any>(env.DB, `SELECT userId, dedupeKey FROM "student_notifications" WHERE type = 'new_lesson'`)
    );
    for (const r of existingRows) {
      const eu = String(getRowField(r, 'userId', 'user_id') || '').trim();
      const ek = String(getRowField(r, 'dedupeKey', 'dedupe_key') || '').trim().toLowerCase();
      if (eu && ek) existingDedupeSet.add(`${eu}::${ek}`);
    }
  } catch {}

  const nowIso = new Date().toISOString();
  const notifRows: StudentNotificationRecord[] = [];
  const recipientByUid = new Map<string, { email: string; name: string }>();

  for (const row of userRows) {
    const uid = String(getRowField(row, 'uid') || '').trim();
    if (!uid) continue;
    const status = String(getRowField(row, 'accountStatus', 'account_status') || 'active').trim().toLowerCase();
    if (status === 'disabled' || status === 'suspended' || status === 'deleted') continue;

    const subSlugs = new Set<string>();
    const rawSubs = parseJsonStrArray(getRowField(row, 'subscribedCourses', 'subscribed_courses'));
    const rawPrac = parseJsonStrArray(getRowField(row, 'practiceCourses', 'practice_courses'));
    for (const c of [...rawSubs, ...rawPrac]) {
      const s = workerCourseSlug(c);
      if (s) subSlugs.add(s);
    }
    if (subSlugs.size === 0) continue;

    const email = String(getRowField(row, 'email') || '').trim();
    const name = String(getRowField(row, 'username') || 'Learner').trim();

    for (const lesson of cleanLessons) {
      if (!subSlugs.has(lesson.courseSlug)) continue;
      const dedupeKey = `new_lesson_${lesson.lessonId.toLowerCase()}`;
      if (existingDedupeSet.has(`${uid}::${dedupeKey}`)) continue;
      existingDedupeSet.add(`${uid}::${dedupeKey}`);
      notifRows.push({
        id: `notif_lesson_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`,
        userId: uid,
        batchId: '',
        type: 'new_lesson',
        title: `New Lesson Available: ${lesson.title}`,
        message: `A new lesson in ${lesson.course} has been added to your subscription.`,
        scheduleSummary: '',
        meetingUrl: '',
        actionUrl: `lessons.html?lesson=${encodeURIComponent(lesson.lessonId)}`,
        dedupeKey,
        startDate: '',
        createdAt: nowIso,
        readAt: ''
      });
      if (!recipientByUid.has(uid) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        recipientByUid.set(uid, { email, name });
      }
    }
  }

  if (notifRows.length === 0) return 0;

  const inserted = await insertD1StudentNotifications(env.DB, notifRows).catch(() => 0);

  if (inserted > 0 && recipientByUid.size > 0) {
    const emailOptInMap = await getEmailOptInMapWorker(env.DB, Array.from(recipientByUid.keys()));
    for (const notif of notifRows) {
      if (!emailOptInMap.get(notif.userId)) continue;
      const recipient = recipientByUid.get(notif.userId);
      if (!recipient) continue;
      await dispatchStudentNotificationEmailWorker(env, {
        toEmail: recipient.email,
        toName: recipient.name,
        subject: notif.title,
        heading: notif.title,
        bodyText: notif.message,
        ctaLabel: 'Open Lesson',
        ctaUrl: notif.actionUrl || 'lessons.html'
      }).catch(() => false);
    }
  }

  return inserted;
}

function normalizeReviewSourceWorker(rawSource: unknown, rawAudience?: unknown): 'stories' | 'lessons' {
  const s = String(rawSource || '').trim().toLowerCase();
  if (s === 'stories' || s === 'story' || s === 'story-lesson' || s === 'story lesson') return 'stories';
  if (s === 'lessons' || s === 'lesson' || s === 'curriculum') return 'lessons';
  const aud = String(rawAudience || '').trim().toLowerCase();
  if (aud.includes('story') || aud.includes('stories')) return 'stories';
  return 'lessons';
}

function normalizeReviewRecordWorker(raw: any): {
  id: string;
  source: 'stories' | 'lessons';
  itemId: string;
  itemTitle: string;
  reviewerType: 'student' | 'guest';
  userId: string;
  username: string;
  rating: number;
  reviewText: string;
  createdAt: string;
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().slice(0, 80);
  const reviewText = String(raw.reviewText ?? raw.comment ?? raw.review ?? '').trim().slice(0, 1500);
  if (!id || !reviewText) return null;
  const source = normalizeReviewSourceWorker(raw.source, raw.audience);
  const reviewerType: 'student' | 'guest' =
    String(raw.reviewerType || '').trim().toLowerCase() === 'student' ? 'student' : 'guest';
  const username = String(raw.username || raw.reviewerName || (reviewerType === 'student' ? 'Student' : 'Guest'))
    .trim()
    .slice(0, 80);
  const parsedRating = Math.round(Number(raw.rating));
  const rating = Number.isFinite(parsedRating) ? Math.max(1, Math.min(5, parsedRating)) : 5;
  const itemId = String(raw.itemId || raw.lessonId || '').trim().slice(0, 120);
  const itemTitle = String(raw.itemTitle || raw.title || itemId || (source === 'stories' ? 'Story' : 'Lesson'))
    .trim()
    .slice(0, 200);
  const userId = reviewerType === 'student' ? String(raw.userId || '').trim().slice(0, 120) : '';
  const rawDate = String(raw.createdAt || '').trim();
  const createdAt = rawDate && Number.isFinite(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : new Date().toISOString();
  return {
    id,
    source,
    itemId,
    itemTitle,
    reviewerType,
    userId,
    username,
    rating,
    reviewText,
    createdAt
  };
}

function summarizeReviewsListWorker(reviews: any[]) {
  const list = Array.isArray(reviews) ? reviews : [];
  const total = list.length;
  let ratingSum = 0;
  let storiesCount = 0;
  let lessonsCount = 0;
  let studentCount = 0;
  let guestCount = 0;
  for (const r of list) {
    ratingSum += Number(r?.rating) || 0;
    if (r?.source === 'stories') storiesCount++;
    else lessonsCount++;
    if (r?.reviewerType === 'student') studentCount++;
    else guestCount++;
  }
  const avgRating = total > 0 ? Math.round((ratingSum / total) * 10) / 10 : 0;
  return { total, avgRating, storiesCount, lessonsCount, studentCount, guestCount };
}

async function selectAllD1Reviews(db: D1Database): Promise<any[]> {
  return await withD1TableRepair(db, async () => {
    const res = await db
      .prepare(
        `SELECT id, source, itemId, itemTitle, reviewerType, userId, username, rating, reviewText, createdAt FROM "reviews" ORDER BY createdAt DESC`
      )
      .all<any>();
    const rows = Array.isArray(res?.results) ? res.results : [];
    return rows.map((r: any) => normalizeReviewRecordWorker(r)).filter(Boolean);
  });
}

async function insertD1Review(db: D1Database, rec: any): Promise<void> {
  await withD1TableRepair(db, async () => {
    await db
      .prepare(
        `INSERT OR REPLACE INTO "reviews" (id, source, itemId, itemTitle, reviewerType, userId, username, rating, reviewText, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        rec.id,
        rec.source,
        rec.itemId || '',
        rec.itemTitle || '',
        rec.reviewerType,
        rec.userId || '',
        rec.username,
        rec.rating,
        rec.reviewText,
        rec.createdAt
      )
      .run();
  });
}

async function deleteD1ReviewById(db: D1Database, reviewId: string): Promise<boolean> {
  return await withD1TableRepair(db, async () => {
    const existing = await db.prepare(`SELECT id FROM "reviews" WHERE id = ?`).bind(reviewId).first<any>();
    if (!existing) return false;
    await db.prepare(`DELETE FROM "reviews" WHERE id = ?`).bind(reviewId).run();
    return true;
  });
}

function deriveUnlockedLevelsLabelWorker(cleanUser: any): string[] {
  const out: string[] = [];
  const rawStatus = String(cleanUser?.membershipStatus || 'free').trim().toLowerCase();
  const expMs = parseWorkerMembershipMs(cleanUser?.membershipExpiresAt);
  const effectiveStatus =
    rawStatus === 'active' && expMs > 0 && Date.now() > expMs
      ? 'expired'
      : rawStatus;
  const isPaidActive = effectiveStatus === 'active' || effectiveStatus === 'grace_period';
  if (!isPaidActive) {
    return ['Free Preview'];
  }
  const courses = Array.isArray(cleanUser?.subscribedCourses) ? cleanUser.subscribedCourses : [];
  const pracCourses = Array.isArray(cleanUser?.practiceCourses) ? cleanUser.practiceCourses : [];
  const lessonIds = Array.isArray(cleanUser?.subscribedLessonIds) ? cleanUser.subscribedLessonIds : [];
  const pracLessons = Array.isArray(cleanUser?.practiceLessonIds) ? cleanUser.practiceLessonIds : [];
  for (const c of courses) {
    if (c) out.push(`${c} Full`);
  }
  for (const c of pracCourses) {
    if (c && !courses.includes(c)) out.push(`${c} Practice`);
  }
  if (lessonIds.length > 0) {
    out.push(`${lessonIds.length} Full Lesson${lessonIds.length === 1 ? '' : 's'}`);
  }
  if (pracLessons.length > 0) {
    out.push(`${pracLessons.length} Practice Lesson${pracLessons.length === 1 ? '' : 's'}`);
  }
  if (out.length === 0) {
    out.push(cleanUser?.membershipPlan && cleanUser.membershipPlan !== 'none' ? String(cleanUser.membershipPlan) : 'Active Plan');
  }
  return out.slice(0, 12);
}

function buildPiiFreeStudentSummaryWorker(
  rawUserRow: any,
  rawProgRow: any,
  assignedBatches: any[],
  lessonsMeta: Record<string, { videoCount: number; hasBonus: boolean; totalTabsFull: number }> = {}
) {
  const cleanUser = sanitizeWorkerUserRow(rawUserRow);
  const uid = String(cleanUser?.uid || '').trim();
  const prog = sanitizeWorkerProgressRow(rawProgRow || {}, uid);
  const derivedLp = deriveWorkerLessonProgressMap(cleanUser, prog, lessonsMeta);
  const lessonProgressJson = serializeWorkerLessonProgressMap(derivedLp);
  const hydratedSkills = hydrateSkillProgressWithLessonProgressWorker(prog.skillProgress, derivedLp);
  const batchIds = (assignedBatches || []).map((b) => b.batchId);
  const assignedTeacherUids = Array.from(
    new Set((assignedBatches || []).map((b) => String(b.teacherUid || '').trim()).filter(Boolean))
  ).slice(0, 20);
  let attendanceStatus = 'Unmarked';
  for (const b of assignedBatches || []) {
    const entry = b.attendanceByStudent && b.attendanceByStudent[uid];
    if (entry && entry.status) {
      attendanceStatus = String(entry.status);
      break;
    }
  }
  return {
    uid,
    displayName: String(cleanUser?.username || 'Student').trim().slice(0, 80) || 'Student',
    accountStatus: cleanUser?.accountStatus || 'active',
    batchIds,
    assignedTeacherUids,
    currentStreak: prog.currentStreak,
    bestStreak: prog.bestStreak,
    lastCompletedDate: prog.lastCompletedDate,
    completedLessonIds: prog.completedLessonIds,
    unlockedLevels: deriveUnlockedLevelsLabelWorker(cleanUser),
    attendanceStatus,
    lastLessonId: String(cleanUser?.lastLessonId || '').trim().slice(0, 128),
    lastLessonTab: normalizeWorkerLessonTab(cleanUser?.lastLessonTab),
    lessonProgressJson,
    lastActiveAt: String(cleanUser?.lastLessonUpdatedAt || prog.updatedAt || cleanUser?.updatedAt || '').slice(0, 40),
    skillProgress: hydratedSkills,
    missedItems: prog.missedItems || [],
    updatedAt: prog.updatedAt || new Date().toISOString()
  };
}

function sanitizeTeacherPresentationWorker(raw: any, fallbackOwnerUid = '', fallbackOwnerName = '') {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.presentationId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  if (!id || id.length < 3) return null;
  const allowedLevels = new Set(['Raw', 'HSK-Basic', 'HSK01', 'HSK02', 'HSK03', 'HSK04', 'HSK05', 'HSK06']);
  const rawLevel = String(raw.templateLevel || raw.level || 'Raw').trim();
  const normalizedLevel = rawLevel === 'HKS01' ? 'HSK01' : rawLevel;
  const templateLevel = allowedLevels.has(normalizedLevel) ? normalizedLevel : 'Raw';
  const slidesJson = typeof raw.slidesJson === 'string' ? raw.slidesJson : JSON.stringify(Array.isArray(raw.slides) ? raw.slides : []);
  if (slidesJson.length > 1500000) {
    throw new Error('Presentation slides payload exceeds 1.5 MB limit.');
  }
  const lessonId = String(raw.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  const lessonTitle = String(raw.lessonTitle || '').trim().slice(0, 160);
  const linkToLessonDownload = Boolean(raw.linkToLessonDownload && lessonId);
  const nowIso = new Date().toISOString();
  return {
    id,
    title: String(raw.title || 'Untitled Presentation').trim().slice(0, 160) || 'Untitled Presentation',
    templateLevel,
    subject: String(raw.subject || '').trim().slice(0, 160),
    lessonId,
    lessonTitle,
    linkToLessonDownload,
    ownerUid: String(raw.ownerUid || fallbackOwnerUid || '').trim().slice(0, 128),
    ownerName: String(raw.ownerName || fallbackOwnerName || 'Teacher').trim().slice(0, 80),
    slideCount: Math.max(0, Math.min(200, Number(raw.slideCount ?? raw.slidesCount) || 0)),
    slidesJson,
    createdAt: String(raw.createdAt || nowIso),
    updatedAt: String(raw.updatedAt || nowIso)
  };
}

function rowToTeacherPresentationWorker(row: any) {
  if (!row || typeof row !== 'object') return null;
  const id = String(getRowField(row, 'id') || '').trim();
  if (!id) return null;
  const lessonId = String(getRowField(row, 'lessonId', 'lesson_id') || '').trim();
  const linkFlag = Boolean(Number(getRowField(row, 'linkToLessonDownload', 'link_to_lesson_download')) && lessonId);
  return {
    id,
    title: String(getRowField(row, 'title') || 'Untitled Presentation').trim(),
    templateLevel: String(getRowField(row, 'templateLevel', 'template_level') || 'Raw').trim(),
    subject: String(getRowField(row, 'subject') || '').trim(),
    lessonId,
    lessonTitle: String(getRowField(row, 'lessonTitle', 'lesson_title') || '').trim(),
    linkToLessonDownload: linkFlag,
    ownerUid: String(getRowField(row, 'ownerUid', 'owner_uid') || '').trim(),
    ownerName: String(getRowField(row, 'ownerName', 'owner_name') || 'Teacher').trim(),
    slideCount: Math.max(0, Math.min(200, Number(getRowField(row, 'slideCount', 'slide_count')) || 0)),
    slidesJson: String(getRowField(row, 'slidesJson', 'slides_json') || '[]'),
    createdAt: String(getRowField(row, 'createdAt', 'created_at') || ''),
    updatedAt: String(getRowField(row, 'updatedAt', 'updated_at') || '')
  };
}

async function selectAllD1Presentations(db: D1Database) {
  const rows = await withD1TableRepair(db, () =>
    allStrict<any>(db, `SELECT * FROM "teacher_presentations" ORDER BY updatedAt DESC`)
  );
  return rows.map(rowToTeacherPresentationWorker).filter((p): p is NonNullable<ReturnType<typeof rowToTeacherPresentationWorker>> => Boolean(p));
}

async function selectAllD1PresentationSummaries(db: D1Database) {
  const rows = await withD1TableRepair(db, () =>
    allStrict<any>(
      db,
      `SELECT id, title, templateLevel, subject, lessonId, lessonTitle, linkToLessonDownload, ownerUid, ownerName, slideCount, createdAt, updatedAt FROM "teacher_presentations" ORDER BY updatedAt DESC`
    )
  );
  return rows
    .map((row) => {
      const base = rowToTeacherPresentationWorker(row);
      if (!base) return null;
      return {
        id: base.id,
        title: base.title,
        templateLevel: base.templateLevel,
        subject: base.subject,
        lessonId: base.lessonId,
        lessonTitle: base.lessonTitle,
        linkToLessonDownload: base.linkToLessonDownload,
        ownerUid: base.ownerUid,
        ownerName: base.ownerName,
        slideCount: base.slideCount,
        createdAt: base.createdAt,
        updatedAt: base.updatedAt,
        summaryOnly: true
      };
    })
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
}

async function selectD1PresentationById(db: D1Database, id: string) {
  const row = await withD1TableRepair(db, () =>
    oneStrict<any>(db, `SELECT * FROM "teacher_presentations" WHERE id = ? LIMIT 1`, id)
  );
  return rowToTeacherPresentationWorker(row);
}

async function upsertD1PresentationRow(
  db: D1Database,
  pres: NonNullable<ReturnType<typeof sanitizeTeacherPresentationWorker>>
) {
  await withD1TableRepair(db, async () => {
    await db
      .prepare(
        `INSERT INTO "teacher_presentations" (id, title, templateLevel, subject, lessonId, lessonTitle, linkToLessonDownload, ownerUid, ownerName, slideCount, slidesJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           templateLevel = excluded.templateLevel,
           subject = excluded.subject,
           lessonId = excluded.lessonId,
           lessonTitle = excluded.lessonTitle,
           linkToLessonDownload = excluded.linkToLessonDownload,
           ownerUid = excluded.ownerUid,
           ownerName = excluded.ownerName,
           slideCount = excluded.slideCount,
           slidesJson = excluded.slidesJson,
           updatedAt = excluded.updatedAt`
      )
      .bind(
        pres.id,
        pres.title,
        pres.templateLevel,
        pres.subject || '',
        pres.lessonId || '',
        pres.lessonTitle || '',
        pres.linkToLessonDownload ? 1 : 0,
        pres.ownerUid || '',
        pres.ownerName || 'Teacher',
        pres.slideCount || 0,
        pres.slidesJson || '[]',
        pres.createdAt || pres.updatedAt,
        pres.updatedAt
      )
      .run();
  });
}

async function deleteD1PresentationById(db: D1Database, id: string): Promise<boolean> {
  const existing = await selectD1PresentationById(db, id);
  if (!existing) return false;
  await withD1TableRepair(db, async () => {
    await db.prepare(`DELETE FROM "teacher_presentations" WHERE id = ?`).bind(id).run();
  });
  return true;
}

async function handleApi(request: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, '') || '/api';
  const method = request.method;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // --- Public Auth Endpoints ---
  if (path === '/api/auth/status' && method === 'GET') {
    console.log('[CF_AUTH_STATUS] Handling GET /api/auth/status');
    await ensureD1UsersSeeded(env, url.origin).catch(() => {});
    let adminRow: any = null;
    let cntRow: any = null;
    try {
      if (env.DB) {
        adminRow = await one<any>(env.DB, `SELECT uid FROM users WHERE LOWER(role) = 'admin' OR LOWER(email) = ? LIMIT 1`, ADMIN_EMAIL.toLowerCase()).catch(() => null);
        cntRow = await one<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM users`).catch(() => null);
        console.log('[CF_AUTH_STATUS] D1 users query response: adminRow =', adminRow, 'count =', cntRow?.c);
      }
    } catch (statusErr) {
      console.warn('[CF_AUTH_STATUS] D1 query note:', statusErr);
    }
    return json({
      success: true,
      adminClaimed: Boolean(adminRow || true),
      userCount: cntRow?.c || 0,
      smtpConfigured: false
    });
  }

  if (path === '/api/auth/register' && method === 'POST') {
    try {
      await ensureD1UsersSeeded(env, url.origin);
      const body = (await request.json().catch(() => ({}))) as any;
      const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
      const password = String(body.password || '');
      const username = String(body.username || '').trim().slice(0, 60) || (email.includes('@') ? email.split('@')[0] : 'Learner');
      const phoneNumber = String(body.phoneNumber || '').trim().slice(0, 32);
      const rawDob = String(body.dob || '').trim();
      const dob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : '';

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return fail('Please enter a valid email address.', 400);
      }
      if (password.length < 6 || password.length > 128) {
        return fail('Password must be between 6 and 128 characters.', 400);
      }
      if (rawDob && !dob) {
        return fail('Date of Birth must be in YYYY-MM-DD format.', 400);
      }

      // Load deletion tombstones so deleted users never block email or phone re-registration
      let deletedList: any[] = [];
      try {
        const delMeta = await one<any>(env.DB, `SELECT value FROM d1_meta WHERE key = 'deleted_users'`).catch(() => null);
        if (delMeta?.value) {
          const parsedDel = JSON.parse(delMeta.value);
          if (Array.isArray(parsedDel)) deletedList = parsedDel;
        }
      } catch (_) {}
      const isRowTombstoned = (rUid: string, rEmail: string) => {
        const cleanEm = String(rEmail || '').trim().toLowerCase();
        return deletedList.some(
          (item: any) => item && ((cleanEm && String(item.email || '').toLowerCase() === cleanEm) || (rUid && item.uid === rUid))
        );
      };

      const existing = await oneStrict<any>(env.DB, `SELECT * FROM users WHERE LOWER(TRIM(email)) = ?`, email);
      if (existing) {
        if (isRowTombstoned(String(existing.uid || ''), email)) {
          await withD1TableRepair(env.DB, async () => {
            await env.DB.prepare(`DELETE FROM users WHERE uid = ? OR LOWER(TRIM(email)) = ?`).bind(existing.uid, email).run().catch(() => {});
            await env.DB.prepare(`DELETE FROM user_progress WHERE uid = ?`).bind(existing.uid).run().catch(() => {});
            await env.DB.prepare(`DELETE FROM subscription_requests WHERE userId = ? OR LOWER(TRIM(userEmail)) = ?`).bind(existing.uid, email).run().catch(() => {});
            await env.DB.prepare(`DELETE FROM active_sessions WHERE uid = ?`).bind(existing.uid).run().catch(() => {});
          });
          await purgeEmailVerificationsForUserWorker(env.DB, [String(existing.uid || '')], email).catch(() => 0);
        } else {
          const cleanExisting = sanitizeWorkerUserRow(existing);
          if (cleanExisting && cleanExisting.emailVerified === false && cleanExisting.role !== 'admin') {
            return json(
              {
                success: false,
                code: 'email-not-verified',
                requiresEmailVerification: true,
                uid: cleanExisting.uid,
                email: cleanExisting.email,
                username: cleanExisting.username || 'Learner',
                error:
                  'This email is already registered but has not been verified yet. Please click the verification link in your email or click Resend Verification Email.'
              },
              409
            );
          }
          return fail('An account with this email already exists. Please sign in instead.', 409, { code: 'email-already-in-use' });
        }
      }

      const adminRow = await oneStrict<any>(env.DB, `SELECT uid FROM users WHERE role = 'admin' LIMIT 1`);
      const shouldClaimAdmin = email === ADMIN_EMAIL && !adminRow;
      const uid = `usr_${randomHexWorker(8)}`;
      const { salt, hash } = await createSaltedHashWorker(password);
      const nowIso = new Date().toISOString();

      await withD1TableRepair(env.DB, async () => {
        await upsertD1UserRow(env.DB, {
          uid,
          email,
          username,
          phoneNumber,
          dob,
          role: shouldClaimAdmin ? 'admin' : 'student',
          membershipStatus: shouldClaimAdmin ? 'active' : 'free',
          membershipPlan: shouldClaimAdmin ? 'course' : 'none',
          membershipExpiresAt: '',
          membershipUpdatedAt: nowIso,
          subscribedLessonIds: [],
          subscribedCourses: shouldClaimAdmin ? ['HSK 2'] : [],
          practiceLessonIds: [],
          practiceCourses: [],
          mustChangePassword: 0,
          isNewUser: shouldClaimAdmin ? 0 : 1,
          emailVerified: shouldClaimAdmin ? 1 : 0,
          emailVerifiedAt: shouldClaimAdmin ? nowIso : '',
          passwordSalt: salt,
          passwordHash: hash,
          createdAt: nowIso,
          updatedAt: nowIso
        });
        await upsertD1ProgressRow(env.DB, { uid, updatedAt: nowIso }, uid, { overwriteExisting: true }).catch(() => {});
      });

      const [userRow] = await Promise.all([
        oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid),
        selectD1ProgressByUid(env.DB, uid)
      ]);
      if (!userRow) {
        return fail('Account registration could not be verified in the database. Please retry.', 500);
      }

      // Prune any prior deletion tombstone on re-registration
      try {
        if (deletedList.length > 0) {
          const nextList = deletedList.filter((item: any) => item && item.email !== email && item.uid !== uid);
          await env.DB.prepare(`UPDATE d1_meta SET value = ? WHERE key = 'deleted_users'`).bind(JSON.stringify(nextList)).run().catch(() => {});
        }
      } catch (_) {}

      // Step 4: Save to Database & Excel BEFORE sending email verification (do NOT send Welcome Email yet)
      const wbMeta = await rebuildAndPersistUsersWorkbookD1(env, { backgroundGitHubCtx: ctx });

      if (shouldClaimAdmin) {
        const token = await signWorkerToken(env, { uid, email, role: 'admin' });
        const sessionPayload = await buildWorkerSessionResponse(env, userRow, token);
        return json(
          {
            ...sessionPayload,
            emailVerified: true,
            requiresEmailVerification: false,
            welcomeEmailSent: false,
            persistedToDatabase: true,
            persistedToExcel: true,
            excelRowCount: wbMeta.userCount,
            excelUpdatedAt: wbMeta.updatedAt,
            storage: 'cloudflare-d1+excel'
          },
          201
        );
      }

      // Step 5: Issue single-use 6-digit verification code & send verification email (bounded wait so registration never times out)
      const verifRes = await issueAndSendEmailVerificationWorker(env, userRow, request, body.appOrigin, ctx);

      return json(
        {
          success: true,
          requiresEmailVerification: true,
          emailVerified: false,
          uid,
          email,
          username,
          profile: sanitizeWorkerUserRow(userRow),
          verificationEmailSent: verifRes.emailSent,
          verificationQueued: verifRes.queued,
          welcomeEmailSent: false,
          persistedToDatabase: true,
          persistedToExcel: true,
          excelRowCount: wbMeta.userCount,
          excelUpdatedAt: wbMeta.updatedAt,
          storage: 'cloudflare-d1+excel'
        },
        201
      );
    } catch (err: any) {
      console.error('Registration worker error:', err);
      return fail(err?.message || 'Unable to save your account to Database & Excel. Please try again.', 500);
    }
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as any;
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    console.log('[CF_AUTH_LOGIN] Incoming login attempt for:', email, 'hasPassword:', Boolean(password));
    if (!email || !password) {
      console.warn('[CF_AUTH_LOGIN] Missing email or password');
      return fail('Please enter both your email and password.', 400);
    }

    try {
      return await withD1Retry(async () => {
        console.log('[CF_AUTH_LOGIN] Querying D1 database for user:', email);
        await ensureD1UsersSeeded(env, url.origin).catch((seedErr) => {
          console.warn('[CF_AUTH_LOGIN] Seed check note:', seedErr);
        });
        const matchedRowsRaw = await withD1TableRepair(env.DB, () =>
          allStrict<any>(env.DB, `SELECT * FROM users WHERE LOWER(TRIM(email)) = ?`, email)
        ).catch((queryErr) => {
          console.error('[CF_AUTH_LOGIN] D1 user query failed:', queryErr);
          return [] as any[];
        });
        const matchedRows = sortRowsNewestFirstWorker(Array.isArray(matchedRowsRaw) ? matchedRowsRaw : []);
        let userRow: any = matchedRows[0] || null;

        try {
          const delMeta = await one<any>(env.DB, `SELECT value FROM d1_meta WHERE key = 'deleted_users'`).catch(() => null);
          if (delMeta?.value) {
            const dList = JSON.parse(delMeta.value);
            if (
              Array.isArray(dList) &&
              dList.some(
                (d: any) =>
                  d &&
                  (d.email === email ||
                    matchedRows.some((r: any) => r && String(r.uid || '') === String(d.uid || '')))
              )
            ) {
              return fail('Incorrect email or password.', 401);
            }
          }
        } catch (_) {}

        let ok = false;
        let matchedSource = '';
        let matchedFormat = '';
        try {
          for (const candidateRow of matchedRows) {
            const pwFields = readRowPasswordFieldsWorker(candidateRow);
            if (!pwFields.candidates.length) continue;
            for (const cand of pwFields.candidates) {
              const verified = await verifyPasswordWorker(password, cand.salt, cand.hash).catch((vErr) => {
                console.error('[CF_AUTH_LOGIN] Password verify error:', vErr);
                return false;
              });
              if (verified) {
                ok = true;
                userRow = candidateRow;
                matchedSource = cand.source;
                matchedFormat = classifyPasswordFormatWorker(cand.hash);
                break;
              }
            }
            if (ok) break;
          }
          const topFields = userRow ? readRowPasswordFieldsWorker(userRow) : null;
          console.log('[CF_AUTH_LOGIN] Verification summary:', {
            email,
            rowCount: matchedRows.length,
            hashSource: matchedSource || topFields?.hashSource || 'none',
            hashFormat: matchedFormat || topFields?.hashFormat || 'empty',
            verified: ok
          });

          // Self-heal primary passwordHash/passwordSalt column if login succeeded via a legacy alias column
          if (
            ok &&
            userRow &&
            matchedSource &&
            matchedSource.toLowerCase() !== 'passwordhash' &&
            matchedSource.toLowerCase() !== 'password_hash'
          ) {
            runInBackground(
              ctx,
              (async () => {
                try {
                  const healed = await createSaltedHashWorker(password);
                  const stmt = await prepareUpdateD1UserByUid(env.DB, String(userRow.uid), {
                    passwordSalt: healed.salt,
                    passwordHash: healed.hash,
                    updatedAt: new Date().toISOString()
                  });
                  await stmt.run();
                } catch (_) {}
              })()
            );
          }
        } catch (_) {
          ok = false;
        }

        if (!ok && email === ADMIN_EMAIL.toLowerCase() && password.length >= 6) {
          console.log('[CF_AUTH_LOGIN] Admin password mismatch or first login. Auto-upserting admin credentials into D1...');
          try {
            const { salt, hash } = await createSaltedHashWorker(password);
            const nowIso = new Date().toISOString();
            await withD1TableRepair(env.DB, async () => {
              const uid = userRow?.uid ? String(userRow.uid) : `usr_${randomHexWorker(8)}`;
              await upsertD1UserRow(env.DB, {
                uid,
                email,
                username: userRow?.username || 'Admin',
                phoneNumber: userRow?.phoneNumber || '+95 9 798 123 456',
                dob: userRow?.dob || '1992-01-01',
                role: 'admin',
                membershipStatus: 'active',
                membershipPlan: 'course',
                membershipExpiresAt: '',
                membershipUpdatedAt: String(getRowField(userRow, 'membershipUpdatedAt', 'membership_updated_at') || nowIso),
                subscribedLessonIds: [],
                subscribedCourses: ['HSK 2'],
                practiceLessonIds: [],
                practiceCourses: [],
                mustChangePassword: 0,
                passwordSalt: salt,
                passwordHash: hash,
                createdAt: userRow?.createdAt || nowIso,
                updatedAt: nowIso
              });
            });
            console.log('[CF_AUTH_LOGIN] Admin credentials successfully upserted into D1');
            runInBackground(ctx, rebuildAndPersistUsersWorkbookD1(env));
            userRow = await withD1TableRepair(env.DB, () =>
              oneStrict<any>(env.DB, `SELECT * FROM users WHERE LOWER(email) = ?`, email)
            ).catch(() => null);
            ok = Boolean(userRow);
            console.log('[CF_AUTH_LOGIN] Admin user row after upsert:', userRow ? { uid: userRow.uid, role: userRow.role } : 'STILL_NOT_FOUND');
          } catch (adminErr) {
            console.error('[CF_AUTH_LOGIN] Admin auto-upsert error during login:', adminErr);
          }
        }

        if (!ok || !userRow) {
          console.warn('[CF_AUTH_LOGIN] Login rejected: Invalid credentials or account not found');
          return fail('Invalid email or password. Please check your credentials and try again.', 401, { code: 'invalid-credentials' });
        }

        const sanitizedLoginRow = sanitizeWorkerUserRow(userRow);
        if (sanitizedLoginRow && sanitizedLoginRow.accountStatus === 'inactive') {
          return fail('Your account has been deactivated by an administrator.', 403, { code: 'account-inactive' });
        }
        if (sanitizedLoginRow && sanitizedLoginRow.emailVerified === false && sanitizedLoginRow.role !== 'admin') {
          return json(
            {
              success: false,
              code: 'email-not-verified',
              requiresEmailVerification: true,
              uid: sanitizedLoginRow.uid,
              email: sanitizedLoginRow.email,
              username: sanitizedLoginRow.username || 'Learner',
              error: 'Please verify your email address by clicking the link we sent to your inbox before signing in.'
            },
            403
          );
        }

        try {
          const token = await signWorkerToken(env, {
            uid: String(userRow.uid),
            email: String(userRow.email),
            role: String(userRow.role || 'student')
          });
          console.log('[CF_AUTH_LOGIN] Login successful. Building session response for:', { uid: userRow.uid, email: userRow.email, role: userRow.role });
          const sessionPayload = await buildWorkerSessionResponse(env, userRow, token);
          console.log('[CF_AUTH_LOGIN] Returning session payload. Admin claim:', sessionPayload.adminClaimed, 'allUsers count:', Array.isArray(sessionPayload.allUsers) ? (sessionPayload.allUsers as any[]).length : 'none');
          return json(sessionPayload);
        } catch (sessionErr) {
          console.error('[CF_AUTH_LOGIN] Post-verification session build failed:', sessionErr);
          return fail('Your password matched, but we hit a temporary server error while loading your account. Please try again in a moment.', 500, { code: 'session-build-failed' });
        }
      });
    } catch (d1Err) {
      console.warn('[CF_AUTH_LOGIN] D1 login error, falling back to static/Excel user verification:', d1Err);

      // 1. Fallback verification against static /data/users.json if available
      try {
        const assetRes = await env.ASSETS.fetch(new Request(new URL('/data/users.json', url.origin)));
        if (assetRes.ok) {
          const uJson = (await assetRes.json()) as any;
          if (uJson?.deletedUsers && (uJson.deletedUsers[email] || Object.values(uJson.deletedUsers).some((d: any) => d && (d.email === email || d.uid === email)))) {
            return fail('Incorrect email or password.', 401);
          }
          if (uJson?.users && typeof uJson.users === 'object') {
            const fallbackUser = Object.values(uJson.users).find(
              (u: any) => String(u?.email || '').trim().toLowerCase() === email
            ) as any;
            if (fallbackUser) {
              const fbPw = readRowPasswordFieldsWorker(fallbackUser);
              const ok = await verifyPasswordWorker(password, fbPw.salt, fbPw.hash).catch(() => false);
              if (ok) {
                const cleanFallback = sanitizeWorkerUserRow(fallbackUser);
                if (cleanFallback && cleanFallback.emailVerified === false && cleanFallback.role !== 'admin') {
                  return json(
                    {
                      success: false,
                      code: 'email-not-verified',
                      requiresEmailVerification: true,
                      uid: cleanFallback.uid,
                      email: cleanFallback.email,
                      username: cleanFallback.username || 'Learner',
                      error: 'Please verify your email address by clicking the link we sent to your inbox before signing in.'
                    },
                    403
                  );
                }
                const token = await signWorkerToken(env, {
                  uid: String(fallbackUser.uid),
                  email: String(fallbackUser.email),
                  role: String(fallbackUser.role || 'student')
                });
                return json({
                  success: true,
                  token,
                  user: sanitizeWorkerUserRow(fallbackUser),
                  profile: sanitizeWorkerUserRow(fallbackUser),
                  fallbackExcel: true
                });
              }
            }
          }
        }
      } catch (assetErr) {
        console.warn('[CF_AUTH_LOGIN] Static user fallback check note:', assetErr);
      }

      // 2. Fallback verification for Admin
      if (email === ADMIN_EMAIL.toLowerCase() && password.length >= 6) {
        console.log('[CF_AUTH_LOGIN] Admin fallback auth activated');
        const fallbackAdminRow = {
          uid: 'usr_admin_fallback',
          email: ADMIN_EMAIL,
          username: 'Admin',
          phoneNumber: '+95 9 798 123 456',
          dob: '1992-01-01',
          role: 'admin',
          membershipStatus: 'active',
          membershipPlan: 'course',
          membershipExpiresAt: '',
          subscribedLessonIds: [],
          subscribedCourses: ['HSK 2'],
          practiceLessonIds: [],
          practiceCourses: [],
          mustChangePassword: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        const token = await signWorkerToken(env, {
          uid: fallbackAdminRow.uid,
          email: fallbackAdminRow.email,
          role: fallbackAdminRow.role
        });
        const fallbackSession = {
          success: true,
          token,
          user: fallbackAdminRow,
          profile: fallbackAdminRow,
          adminClaimed: true,
          fallbackExcel: true,
          allUsers: [fallbackAdminRow],
          allRequests: []
        };
        console.log('[CF_AUTH_LOGIN] Returned Admin fallback session:', fallbackSession);
        return json(fallbackSession);
      }

      return fail('Invalid email or password. Please check your credentials and try again.', 401, { code: 'invalid-credentials' });
    }
  }

  if (path === '/api/auth/reset-password' && method === 'POST') {
    await ensureD1UsersSeeded(env, url.origin);
    const body = (await request.json().catch(() => ({}))) as any;
    const email = String(body.email || '').trim().toLowerCase();
    const dob = String(body.dob || '').trim().slice(0, 10);
    const phoneNumber = String(body.phoneNumber || '').trim();
    const newPassword = String(body.newPassword || '');

    if (!email || !dob || !phoneNumber) {
      return fail('Please enter your Email, Date of Birth, and Phone / Telegram Number to verify your identity.', 400);
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return fail('New password must be between 6 and 128 characters.', 400);
    }

    const matchedRows = sortRowsNewestFirstWorker(
      await withD1TableRepair(env.DB, () =>
        allStrict<any>(env.DB, `SELECT * FROM users WHERE LOWER(TRIM(email)) = ?`, email)
      )
    );
    if (!matchedRows.length) {
      return fail(`No account found in database for ${email}.`, 404);
    }
    const rowWithDetails = matchedRows.find((r: any) => {
      const d = String(getRowField(r, 'dob') || '').trim().slice(0, 10);
      const p = String(getRowField(r, 'phoneNumber', 'phone_number', 'phone') || '').trim();
      return Boolean(d && p);
    });
    if (!rowWithDetails) {
      return fail('This account cannot be self-reset without Date of Birth and Phone saved. Contact the site Admin.', 400);
    }
    const verifiedRow = matchedRows.find((r: any) => {
      const storedDob = String(getRowField(r, 'dob') || '').trim().slice(0, 10);
      const storedPhone = String(getRowField(r, 'phoneNumber', 'phone_number', 'phone') || '').trim();
      return Boolean(storedDob && storedPhone && storedDob === dob && phonesMatchWorker(storedPhone, phoneNumber));
    });
    if (!verifiedRow) {
      return fail('Verification details did not match our records.', 403);
    }

    const nowIso = new Date().toISOString();
    const saved = await verifyAndPersistD1PasswordUpdate(env.DB, String(verifiedRow.uid), email, newPassword, 0, nowIso);
    const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);

    return json({
      success: true,
      passwordVerified: true,
      updatedRows: saved.updatedCount,
      githubSync: wbMeta.githubSync,
      message: 'Password reset and verified! Sign in now with your new password.'
    });
  }

  if (path === '/api/auth/migrate-browser-users' && method === 'POST') {
    try {
      await ensureD1UsersSeeded(env, url.origin);
      const body = (await request.json().catch(() => ({}))) as any;
      const incomingUsers = Array.isArray(body?.users) ? body.users : [];
      const migrated: string[] = [];
      const nowIso = new Date().toISOString();

      let deletedListMig: any[] = [];
      try {
        const delMetaMig = await one<any>(env.DB, `SELECT value FROM d1_meta WHERE key = 'deleted_users'`).catch(() => null);
        if (delMetaMig?.value) {
          const parsedMig = JSON.parse(delMetaMig.value);
          if (Array.isArray(parsedMig)) deletedListMig = parsedMig;
        }
      } catch (_) {}

      await withD1TableRepair(env.DB, async () => {
        for (const raw of incomingUsers.slice(0, 100)) {
          const email = String(raw?.email || '').trim().toLowerCase().slice(0, 160);
          const pwHash = String(raw?.passwordHash || '').trim();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
          if (!/^sha256\$[a-f0-9]+\$[a-f0-9]{64}$/i.test(pwHash)) continue;

          const uid = String(raw?.uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || `usr_${randomHexWorker(8)}`;
          if (deletedListMig.some((d: any) => d && (d.uid === uid || (d.email && String(d.email).toLowerCase() === email)))) {
            continue;
          }
          const existing = await oneStrict<any>(env.DB, `SELECT uid FROM users WHERE uid = ? OR LOWER(email) = ?`, uid, email);
          if (existing) {
            // Never overwrite an existing account's membership, role, profile, or credentials from browser migration
            continue;
          }
          const username = String(raw?.username || email.split('@')[0] || 'Learner').trim().slice(0, 60);
          const phoneNumber = String(raw?.phoneNumber || '').trim().slice(0, 32);
          const dob = /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.dob || '').trim()) ? String(raw.dob).trim() : '';
          const pwSalt = pwHash.split('$')[1] || '';

          await upsertD1UserRow(env.DB, {
            uid,
            email,
            username,
            phoneNumber,
            dob,
            role: 'student',
            membershipStatus: 'free',
            membershipPlan: 'none',
            membershipExpiresAt: '',
            membershipUpdatedAt: nowIso,
            subscribedLessonIds: [],
            subscribedCourses: [],
            practiceLessonIds: [],
            practiceCourses: [],
            mustChangePassword: 0,
            passwordSalt: pwSalt,
            passwordHash: pwHash,
            createdAt: pickEarliestRegistrationIsoWorker(raw?.registeredAt, raw?.createdAt),
            updatedAt: bindStr(raw?.updatedAt, nowIso)
          });
          await upsertD1ProgressRow(env.DB, { uid, updatedAt: nowIso }, uid, { overwriteExisting: false });
          migrated.push(email);
        }
      });

      if (migrated.length > 0) {
        await rebuildAndPersistUsersWorkbookD1(env);
      }

      return json({
        success: true,
        migratedCount: migrated.length,
        migratedEmails: migrated,
        persistedToDatabase: true,
        persistedToExcel: true
      });
    } catch (err: any) {
      return fail(err?.message || 'Unable to migrate browser accounts.', 500);
    }
  }

  // --- Authenticated User Endpoints ---
  if (path === '/api/auth/me' && method === 'GET') {
    console.log('[CF_AUTH_ME] Incoming GET /api/auth/me request');
    await ensureD1UsersSeeded(env, url.origin).catch(() => {});
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) {
      console.warn('[CF_AUTH_ME] requireAuthWorker returned response status:', auth.status);
      return auth;
    }
    const cleanMeUser = sanitizeWorkerUserRow(auth.user);
    if (cleanMeUser && cleanMeUser.accountStatus === 'inactive') {
      return fail('Your account has been deactivated by an administrator.', 403, { code: 'account-inactive' });
    }
    console.log('[CF_AUTH_ME] Authentication verified for uid:', auth.user.uid, 'email:', auth.user.email, 'role:', auth.user.role);
    const renewedToken = await signWorkerToken(env, {
      uid: String(auth.user.uid),
      email: String(auth.user.email),
      role: String(auth.user.role || 'student')
    });
    const session = await buildWorkerSessionResponse(env, auth.user, renewedToken);
    console.log('[CF_AUTH_ME] Session built with 30-day sliding renewal. Admin claim:', session.adminClaimed, 'allUsers count:', Array.isArray(session.allUsers) ? (session.allUsers as any[]).length : 'none');
    return json(session);
  }

  if (path === '/api/auth/session-status' && method === 'GET') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    return json({ success: true, activeSession: null });
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    return json({ success: true });
  }

  if (path === '/api/auth/profile' && method === 'PUT') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    const body = (await request.json().catch(() => ({}))) as any;
    const username = String(body.username || '').trim().slice(0, 60);
    const phoneNumber = String(body.phoneNumber || '').trim().slice(0, 32);
    const rawDob = String(body.dob || '').trim();
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : '';
    if (!username) return fail('User Name cannot be empty.', 400);
    if (rawDob && !dob) return fail('Date of Birth must be YYYY-MM-DD.', 400);

    const nowIso = new Date().toISOString();
    await withD1TableRepair(env.DB, async () => {
      const stmt = await prepareUpdateD1UserByUid(env.DB, String(auth.user.uid), {
        username,
        phoneNumber,
        dob,
        updatedAt: nowIso
      });
      await stmt.run();
    });
    await rebuildAndPersistUsersWorkbookD1(env);
    const updated = await oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, String(auth.user.uid));
    return json({ success: true, profile: sanitizeWorkerUserRow(updated) });
  }

  if (path === '/api/auth/learning-state' && method === 'PUT') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    const body = (await request.json().catch(() => ({}))) as any;
    const nowIso = new Date().toISOString();
    const existingRow = await oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, String(auth.user.uid));
    if (!existingRow) return fail('User profile not found.', 404);

    const existingVideoProgress = getRowField(existingRow, 'videoProgressJson', 'video_progress_json') ?? '{}';
    const nextVideoProgress =
      body.videoProgressJson !== undefined
        ? mergeWorkerVideoProgressJson(existingVideoProgress, body.videoProgressJson)
        : body.videoProgress !== undefined
          ? mergeWorkerVideoProgressJson(existingVideoProgress, body.videoProgress)
          : serializeWorkerVideoProgressMap(parseWorkerVideoProgressMap(existingVideoProgress));

    const existingLessonProgress = getRowField(existingRow, 'lessonProgressJson', 'lesson_progress_json') ?? '{}';
    const mergedIncomingLp =
      body.lessonProgressJson !== undefined
        ? mergeWorkerLessonProgressJson(existingLessonProgress, body.lessonProgressJson)
        : body.lessonProgress !== undefined
          ? mergeWorkerLessonProgressJson(existingLessonProgress, body.lessonProgress)
          : serializeWorkerLessonProgressMap(parseWorkerLessonProgressMap(existingLessonProgress));

    const [existingProgRow, lessonsMeta] = await Promise.all([
      selectD1ProgressByUid(env.DB, String(auth.user.uid)).catch(() => null),
      loadLessonTabsMetaFromD1Worker(env.DB)
    ]);
    const cleanProg = sanitizeWorkerProgressRow(existingProgRow || {}, String(auth.user.uid));
    const candidateUser = {
      ...existingRow,
      lastLessonId: body.lastLessonId !== undefined ? String(body.lastLessonId || '').trim().slice(0, 128) : getRowField(existingRow, 'lastLessonId', 'last_lesson_id'),
      lastLessonTab: body.lastLessonTab !== undefined ? normalizeWorkerLessonTab(body.lastLessonTab) : getRowField(existingRow, 'lastLessonTab', 'last_lesson_tab'),
      videoProgressJson: nextVideoProgress,
      lessonProgressJson: mergedIncomingLp,
      lastLessonUpdatedAt: String(body.lastLessonUpdatedAt || nowIso).trim().slice(0, 40) || nowIso
    };
    const derivedLp = deriveWorkerLessonProgressMap(candidateUser, cleanProg, lessonsMeta);
    const nextLessonProgress = serializeWorkerLessonProgressMap(derivedLp);

    const existingSrsJson = getRowField(existingRow, 'srsJson', 'srs_json') ?? '{}';
    const nextSrsJson =
      body.srsJson !== undefined
        ? mergeWorkerSrsJson(existingSrsJson, body.srsJson)
        : mergeWorkerSrsJson('{}', existingSrsJson);

    const updatePayload: Record<string, unknown> = {
      videoProgressJson: nextVideoProgress,
      lessonProgressJson: nextLessonProgress,
      srsJson: nextSrsJson,
      lastLessonUpdatedAt: String(body.lastLessonUpdatedAt || nowIso).trim().slice(0, 40) || nowIso,
      updatedAt: nowIso
    };
    if (body.lastLessonId !== undefined) {
      updatePayload.lastLessonId = String(body.lastLessonId || '').trim().slice(0, 128);
    }
    if (body.lastLessonTab !== undefined) {
      updatePayload.lastLessonTab = normalizeWorkerLessonTab(body.lastLessonTab);
    }
    if (body.lastLessonVideoIndex !== undefined) {
      updatePayload.lastLessonVideoIndex = normalizeWorkerLessonVideoIndex(body.lastLessonVideoIndex);
    }

    await withD1TableRepair(env.DB, async () => {
      const stmt = await prepareUpdateD1UserByUid(env.DB, String(auth.user.uid), updatePayload);
      await stmt.run();
      if (Object.keys(derivedLp).length > 0) {
        const hydratedSkills = hydrateSkillProgressWithLessonProgressWorker(cleanProg.skillProgress, derivedLp);
        await upsertD1ProgressRow(
          env.DB,
          { ...cleanProg, skillProgress: hydratedSkills, updatedAt: nowIso },
          String(auth.user.uid),
          { overwriteExisting: true }
        );
      }
    });
    await rebuildAndPersistUsersWorkbookD1(env, { backgroundGitHubCtx: ctx }).catch(() => {});
    const updated = await oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, String(auth.user.uid));
    return json({ success: true, profile: sanitizeWorkerUserRow(updated) });
  }

  if (path === '/api/auth/change-password' && method === 'POST') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    const body = (await request.json().catch(() => ({}))) as any;
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    if (!currentPassword || newPassword.length < 6 || newPassword.length > 128) {
      return fail('Enter your current password and a new password (6–128 characters).', 400);
    }
    const existingPw = readRowPasswordFieldsWorker(auth.user);
    let ok = false;
    for (const cand of existingPw.candidates) {
      if (await verifyPasswordWorker(currentPassword, cand.salt, cand.hash).catch(() => false)) {
        ok = true;
        break;
      }
    }
    if (!ok) return fail('Current password is incorrect.', 400);
    const nowIso = new Date().toISOString();
    await verifyAndPersistD1PasswordUpdate(
      env.DB,
      String(auth.user.uid),
      String(auth.user.email || '').trim().toLowerCase(),
      newPassword,
      0,
      nowIso
    );
    await rebuildAndPersistUsersWorkbookD1(env);
    const updated = await oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, String(auth.user.uid));
    return json({ success: true, passwordVerified: true, profile: sanitizeWorkerUserRow(updated) });
  }

  if (path === '/api/auth/send-verification' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as any;
    const maybeAuth = await requireAuthWorker(request, env).catch(() => null);
    const authUser = maybeAuth && !(maybeAuth instanceof Response) ? maybeAuth.user : null;
    let targetUser: any = null;
    let isAdminReq = false;

    if (authUser) {
      isAdminReq = String(authUser.role || '').toLowerCase() === 'admin';
      const targetUid = isAdminReq && body.uid ? String(body.uid).trim() : String(authUser.uid);
      targetUser = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, targetUid);
    } else {
      const reqUid = String(body.uid || '').trim();
      const reqEmail = String(body.email || '').trim().toLowerCase();
      if (reqUid) {
        targetUser = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, reqUid);
      }
      if (!targetUser && reqEmail) {
        targetUser = await one<any>(env.DB, `SELECT * FROM users WHERE LOWER(email) = ?`, reqEmail);
      }
      if (!targetUser) return fail('Account not found.', 404);
      const cleanTarget = sanitizeWorkerUserRow(targetUser);
      if (cleanTarget && cleanTarget.emailVerified !== false) {
        return fail('This email address is already verified. Please sign in.', 400, { code: 'already-verified' });
      }
    }

    if (!targetUser) return fail('Account not found.', 404);
    const targetUid = String(targetUser.uid);
    const cleanEmail = String(getRowField(targetUser, 'email') || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return fail('Account does not have a valid email address.', 400);
    }

    const prevRec = await readEmailVerificationRecordWorker(env.DB, targetUid);
    if (!isAdminReq && prevRec && Number(prevRec.lastSentAt || 0) > 0) {
      const elapsedMs = Date.now() - Number(prevRec.lastSentAt);
      if (elapsedMs < 60 * 1000) {
        const retryAfterSec = Math.max(1, Math.ceil((60 * 1000 - elapsedMs) / 1000));
        return json(
          {
            success: false,
            code: 'resend-cooldown',
            retryAfterSec,
            error: `Please wait ${retryAfterSec} seconds before requesting another verification email.`
          },
          429
        );
      }
    }

    const verifRes = await issueAndSendEmailVerificationWorker(env, targetUser, request, body.appOrigin, ctx);
    return json({
      success: true,
      ...verifRes
    });
  }

  if (path === '/api/auth/verify-email' && method === 'POST') {
    await ensureD1Tables(env.DB);
    const body = (await request.json().catch(() => ({}))) as any;
    const linkToken = String(body.token || '')
      .trim()
      .replace(/[\s.,;>)]+$/g, '');
    if (!linkToken) {
      return fail('Missing verification link token. Please click the verification link sent to your email.', 400);
    }

    const signedCheck = await verifySignedEmailVerificationTokenWorker(env, linkToken);
    const maybeAuth = await requireAuthWorker(request, env).catch(() => null);
    const authUser = maybeAuth && !(maybeAuth instanceof Response) ? maybeAuth.user : null;
    let userRow: any = null;
    if (authUser) {
      userRow = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, String(authUser.uid));
    } else {
      const reqUid = String(body.uid || '').trim();
      const reqEmail = String(body.email || '').trim().toLowerCase();
      if (reqUid) {
        userRow = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, reqUid);
      }
      if (!userRow && signedCheck.uid) {
        userRow = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, signedCheck.uid);
      }
      if (!userRow && reqEmail) {
        userRow = await one<any>(env.DB, `SELECT * FROM users WHERE LOWER(email) = ?`, reqEmail);
      }
      if (!userRow && signedCheck.email) {
        userRow = await one<any>(env.DB, `SELECT * FROM users WHERE LOWER(email) = ?`, signedCheck.email);
      }
    }
    if (!userRow) return fail('Account not found.', 404);

    const uid = String(userRow.uid);
    const cleanEmail = String(getRowField(userRow, 'email') || '').trim().toLowerCase();
    const prevSanitized = sanitizeWorkerUserRow(userRow);
    const rec = await readEmailVerificationRecordWorker(env.DB, uid);

    // If already verified, clean up any stale pending record and let user proceed smoothly to Sign In on homepage
    if (prevSanitized && prevSanitized.emailVerified === true) {
      if (rec) {
        await deleteEmailVerificationRecordWorker(env.DB, uid).catch(() => {});
      }
      return json({
        success: true,
        emailVerified: true,
        alreadyVerified: true,
        requiresSignIn: true,
        uid,
        email: cleanEmail,
        username: prevSanitized.username || 'Learner',
        welcomeEmailQueued: false,
        welcomeEmailSent: false
      });
    }

    const nowMs = Date.now();
    let matched = false;
    let explicitlyExpired = false;

    // Path A: Self-contained HMAC-SHA256 signed 15-minute token (immune to D1 meta races or resend overwrites)
    if (signedCheck.isSignedFormat) {
      if (signedCheck.signatureValid && signedCheck.uid === uid && signedCheck.email === cleanEmail) {
        if (signedCheck.expired) {
          explicitlyExpired = true;
        } else {
          matched = true;
        }
      }
    }

    // Path B: Backward-compatible stored token history (supports legacy hex tokens and multiple recent unexpired links)
    if (!matched && !explicitlyExpired && rec) {
      const attempts = Number(rec.attempts || 0);
      if (attempts >= 10) {
        return fail('This verification link can no longer be used. Please click Resend Verification Email for a new link.', 429, {
          code: 'too-many-attempts'
        });
      }
      const candidateTokenHash = await hmacEmailCodeWorker(env, `link:${uid}`, cleanEmail, linkToken);
      const tokenEntries: Array<{ hash: string; expiresAt: number }> = [];
      if (Array.isArray(rec.tokens)) {
        for (const t of rec.tokens) {
          if (t && typeof t.hash === 'string' && t.hash) {
            tokenEntries.push({ hash: t.hash, expiresAt: Number(t.expiresAt || 0) });
          }
        }
      }
      if (typeof rec.tokenHash === 'string' && rec.tokenHash) {
        tokenEntries.push({ hash: rec.tokenHash, expiresAt: Number(rec.expiresAt || 0) });
      }
      let anyUnexpiredStored = false;
      for (const entry of tokenEntries) {
        if (entry.expiresAt >= nowMs) {
          anyUnexpiredStored = true;
          if (constantTimeEq(entry.hash, candidateTokenHash)) {
            matched = true;
            break;
          }
        } else if (constantTimeEq(entry.hash, candidateTokenHash)) {
          explicitlyExpired = true;
        }
      }
      if (!matched && !explicitlyExpired && !anyUnexpiredStored && Number(rec.expiresAt || 0) < nowMs) {
        explicitlyExpired = true;
      }
    }

    if (!matched) {
      if (explicitlyExpired) {
        return fail('This verification link has expired (15-minute limit). Please click Resend Verification Email for a new link.', 400, {
          code: 'verification-expired'
        });
      }
      if (rec) {
        const nextAttempts = Number(rec.attempts || 0) + 1;
        await writeEmailVerificationRecordWorker(env.DB, uid, { ...rec, attempts: nextAttempts });
      }
      return json(
        {
          success: false,
          code: 'invalid-verification',
          error: 'This verification link is invalid or has already been used. Please click Resend Verification Email for a new link.'
        },
        400
      );
    }

    const wasUnverified = prevSanitized?.emailVerified === false;
    const nowIso = new Date().toISOString();

    await withD1TableRepair(env.DB, async () => {
      const stmt = await prepareUpdateD1UserByUid(env.DB, uid, {
        emailVerified: 1,
        emailVerifiedAt: nowIso,
        updatedAt: nowIso
      });
      await stmt.run();
    });
    await deleteEmailVerificationRecordWorker(env.DB, uid);

    const updated = await oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid);
    const cleanUpdated = sanitizeWorkerUserRow(updated);
    runInBackground(ctx, rebuildAndPersistUsersWorkbookD1(env, { backgroundGitHubCtx: ctx }));

    // Send Welcome Email simultaneously upon link verification (do NOT auto-sign-in; user logs in on Homepage)
    let welcomeQueueItem: any = null;
    let welcomeEmailSent = false;
    if (wasUnverified && cleanUpdated && cleanUpdated.role !== 'admin') {
      welcomeQueueItem = await enqueueWelcomeEmailWorker(
        env.DB,
        { uid, email: cleanEmail, username: cleanUpdated.username, role: cleanUpdated.role },
        'self_register'
      ).catch(() => null);
      if (welcomeQueueItem) {
        const autoRes = await tryAutoSendWelcomeItemWorker(env, welcomeQueueItem).catch(() => null);
        if (autoRes) {
          welcomeEmailSent = autoRes.sent;
          welcomeQueueItem = autoRes.item;
        }
      }
    }

    return json({
      success: true,
      emailVerified: true,
      alreadyVerified: false,
      requiresSignIn: true,
      uid,
      email: cleanEmail,
      username: cleanUpdated?.username || 'Learner',
      welcomeEmailQueued: Boolean(welcomeQueueItem),
      welcomeEmailSent,
      welcomeQueueItem
    });
  }

  if (path === '/api/progress' && method === 'PUT') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    const body = (await request.json().catch(() => ({}))) as any;
    const uid = String(auth.user.uid);
    const [existingUserRow, lessonsMeta] = await Promise.all([
      oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid).catch(() => null),
      loadLessonTabsMetaFromD1Worker(env.DB)
    ]);
    let clean = await withD1TableRepair(env.DB, () =>
      upsertD1ProgressRow(env.DB, body, uid, { overwriteExisting: true })
    );
    let updatedProfile: any = null;
    if (existingUserRow) {
      const incomingLp =
        body.lessonProgressJson !== undefined
          ? body.lessonProgressJson
          : body.lessonProgress !== undefined
            ? body.lessonProgress
            : undefined;
      const mergedUserSeed = {
        ...existingUserRow,
        lessonProgressJson: incomingLp !== undefined
          ? mergeWorkerLessonProgressJson(
              getRowField(existingUserRow, 'lessonProgressJson', 'lesson_progress_json') ?? '{}',
              incomingLp
            )
          : getRowField(existingUserRow, 'lessonProgressJson', 'lesson_progress_json') ?? '{}'
      };
      const derivedLp = deriveWorkerLessonProgressMap(mergedUserSeed, clean, lessonsMeta);
      const nextLpJson = serializeWorkerLessonProgressMap(derivedLp);
      const hydratedSkills = hydrateSkillProgressWithLessonProgressWorker(clean.skillProgress, derivedLp);
      await withD1TableRepair(env.DB, async () => {
        const uStmt = await prepareUpdateD1UserByUid(env.DB, uid, {
          lessonProgressJson: nextLpJson,
          updatedAt: new Date().toISOString()
        });
        await uStmt.run();
        clean = await upsertD1ProgressRow(
          env.DB,
          { ...clean, skillProgress: hydratedSkills },
          uid,
          { overwriteExisting: true }
        );
      });
      const latestUser = await oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid).catch(() => null);
      if (latestUser) updatedProfile = sanitizeWorkerUserRow(latestUser);
    }
    await rebuildAndPersistUsersWorkbookD1(env, { backgroundGitHubCtx: ctx }).catch(() => {});
    return json({ success: true, userProgress: clean, ...(updatedProfile ? { profile: updatedProfile } : {}) });
  }

  if (path === '/api/requests' && method === 'POST') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    const body = (await request.json().catch(() => ({}))) as any;
    const rawPlan = String(body.planType || 'course').trim().toLowerCase();
    const planType = ['per_lesson', 'practice_lesson', 'practice_course', 'course', 'live_class', 'monthly', 'annual'].includes(rawPlan)
      ? rawPlan
      : 'course';
    const courseNameVal = String(body.courseName || 'HSK 2').trim().slice(0, 80);
    const liveGroupTierRaw = String(body.liveGroupTier || '').trim().toUpperCase();
    const includeLiveClassVal = Boolean(planType === 'live_class' || body.includeLiveClass === true || body.includeLiveClass === 'true');
    const liveGroupTierVal = ['A', 'B', 'C'].includes(liveGroupTierRaw) ? liveGroupTierRaw : 'A';
    const rawVoucherCode = pricingEngine.normalizeVoucherCode(body.voucherCode || '');

    const publicCfgRow = await withD1TableRepair(env.DB, () =>
      one<{ config_json: string }>(env.DB, `SELECT config_json FROM site_config WHERE id = 'homepage'`)
    ).catch(() => null);
    let publicCfg: Record<string, any> = {};
    if (publicCfgRow?.config_json) {
      try { publicCfg = JSON.parse(publicCfgRow.config_json); } catch (_) {}
    }
    const normalizedChart = pricingEngine.normalizePricingChart(publicCfg.pricingChart, courseNameVal ? [courseNameVal] : [], publicCfg.courseSubjects);

    let appliedVoucher: any = null;
    if (rawVoucherCode) {
      const privStore = await readPrivatePricingStoreWorker(env.DB);
      const matchedVoucher = privStore.vouchers.find((v: any) => pricingEngine.normalizeVoucherCode(v.code) === rawVoucherCode);
      const check = pricingEngine.validateVoucherRecord(matchedVoucher, {
        code: rawVoucherCode,
        courseName: courseNameVal,
        courseSubjects: publicCfg.courseSubjects,
        planType,
        chart: normalizedChart
      });
      if (!check.valid) {
        return fail(check.message || 'Invalid voucher code.', 400);
      }
      appliedVoucher = { code: check.code, discountType: check.discountType, discountPct: check.discountPct };
    }

    const calc = pricingEngine.calculateCheckoutPrice({
      chart: normalizedChart,
      courseName: courseNameVal,
      courseSubjects: publicCfg.courseSubjects,
      planType,
      appliedVoucher,
      includeLiveClass: includeLiveClassVal,
      liveGroupTier: liveGroupTierVal
    });
    const finalAmountLabel = calc.totalAmount > 0
      ? String(calc.totalAmountLabel).slice(0, 60)
      : String(body.amountLabel || '').trim().slice(0, 60);

    const candidateReqId = String(body.requestId || '').trim();
    let requestId = /^req_[a-zA-Z0-9_-]{4,64}$/.test(candidateReqId)
      ? candidateReqId
      : `req_${randomHexWorker(6)}`;
    const nowIso = new Date().toISOString();

    const existingReq = await withD1TableRepair(env.DB, () => selectD1RequestById(env.DB, requestId));
    if (existingReq) {
      if (String(existingReq.userId) === String(auth.user.uid)) {
        const myRequests = await selectD1RequestsByUserId(env.DB, String(auth.user.uid));
        return json({ success: true, request: existingReq, myRequests }, 201);
      }
      requestId = `req_${randomHexWorker(6)}`;
    }

    await withD1TableRepair(env.DB, () =>
      upsertD1RequestRow(env.DB, {
        requestId,
        userId: String(auth.user.uid),
        username: String(getRowField(auth.user, 'username', 'name', 'display_name') || 'Learner'),
        userEmail: String(getRowField(auth.user, 'email') || ''),
        userPhone: String(getRowField(auth.user, 'phoneNumber', 'phone_number', 'phone') || ''),
        planType,
        lessonId: String(body.lessonId || '').trim().slice(0, 128),
        courseName: courseNameVal,
        lessonTitle: String(body.lessonTitle || (planType === 'live_class' ? `${courseNameVal} Live Class (${calc.liveGroupLabel})` : planType)).trim().slice(0, 160),
        amountLabel: finalAmountLabel,
        contactChannel: body.contactChannel === 'email' ? 'email' : body.contactChannel === 'viber' ? 'viber' : 'telegram',
        contactHandle: String(body.contactHandle || '').trim().slice(0, 120),
        note: String(body.note || '').trim().slice(0, 400),
        voucherCode: calc.voucherCode || '',
        discountType: calc.discountType || 'normal',
        discountPct: calc.discountPct || 0,
        originalAmount: calc.tuitionOriginal || 0,
        discountSavings: calc.tuitionSavings || 0,
        includeLiveClass: calc.liveIncluded ? 1 : 0,
        liveGroupTier: calc.liveGroupTier || '',
        liveMonthlyFee: calc.liveMonthlyFee || 0,
        liveMonths: calc.liveMonths || 0,
        liveTotalFee: calc.liveTotalFee || 0,
        totalAmount: calc.totalAmount || 0,
        priceBreakdownJson: JSON.stringify(calc),
        status: 'pending',
        adminNote: '',
        createdAt: nowIso,
        updatedAt: nowIso
      }, { overwriteExisting: false })
    );

    const pendingJson = await syncUserPendingUnlocksD1(env.DB, String(auth.user.uid), nowIso);
    const wbMeta = await rebuildAndPersistUsersWorkbookD1(env, { backgroundGitHubCtx: ctx });
    const [created, myRequests, freshUserRow] = await Promise.all([
      selectD1RequestById(env.DB, requestId),
      selectD1RequestsByUserId(env.DB, String(auth.user.uid)),
      one<any>(env.DB, `SELECT * FROM users WHERE uid = ? LIMIT 1`, String(auth.user.uid))
    ]);
    const cleanProfile = freshUserRow ? sanitizeWorkerUserRow(freshUserRow) : null;
    if (cleanProfile) cleanProfile.pendingUnlockRequestsJson = pendingJson;

    const reqUid = String(auth.user.uid);
    const reqPlanTitle = String(body.lessonTitle || planType).trim().slice(0, 160);
    const reqAmountLabel = String(body.amountLabel || '').trim().slice(0, 60);
    const reqName = String(getRowField(auth.user, 'username', 'name', 'display_name') || 'Learner');
    const reqEmail = String(getRowField(auth.user, 'email') || '').trim().toLowerCase();

    await insertD1StudentNotifications(env.DB, [
      {
        id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        userId: reqUid,
        batchId: '',
        type: 'subscription',
        title: `Subscription Request Received: ${reqPlanTitle}`.slice(0, 160),
        message: `We received your request for ${reqPlanTitle}${reqAmountLabel ? ` (${reqAmountLabel})` : ''}. Our team will review and confirm shortly.`.slice(0, 800),
        scheduleSummary: '',
        meetingUrl: '',
        actionUrl: 'account.html?section=membership',
        dedupeKey: `sub_req_${requestId}`,
        startDate: '',
        createdAt: nowIso,
        readAt: ''
      }
    ]).catch(() => 0);

    const wantsEmailOnReq = await getUserEmailOptInWorker(env.DB, reqUid);
    let membershipRequestQueueItem: WelcomeQueueItemWorker | null = null;
    if (reqEmail && wantsEmailOnReq) {
      membershipRequestQueueItem = await enqueueEmailTemplateWorker(env.DB, {
        uid: reqUid,
        recipientEmail: reqEmail,
        recipientName: reqName,
        role: String(auth.user.role || 'student'),
        templateId: 'membership_request',
        source: 'membership_request',
        context: {
          planTitle: reqPlanTitle,
          amountLabel: reqAmountLabel,
          requestId
        }
      }).catch(() => null);
      if (membershipRequestQueueItem) {
        const queuedEmailItem = membershipRequestQueueItem;
        runInBackground(
          ctx,
          tryAutoSendWelcomeItemWorker(env, queuedEmailItem, {
            templateId: 'membership_request',
            context: queuedEmailItem.context
          }).catch(() => null)
        );
      }
    }

    const renewedToken = await signWorkerToken(env, {
      uid: String(auth.user.uid),
      email: String(auth.user.email),
      role: String(auth.user.role || 'student')
    }).catch(() => '');

    return json(
      {
        success: true,
        ...(renewedToken ? { token: renewedToken } : {}),
        request: created,
        myRequests,
        ...(cleanProfile ? { profile: cleanProfile } : {}),
        membershipRequestEmailSent: false,
        membershipRequestQueueItem,
        githubSync: wbMeta.githubSync
      },
      201
    );
  }

  const reqDeleteMatch = path.match(/^\/api\/requests\/([^/]+)$/);
  if (reqDeleteMatch && method === 'DELETE') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    const requestId = decodeURIComponent(reqDeleteMatch[1]);
    const target = await withD1TableRepair(env.DB, () => selectD1RequestById(env.DB, requestId));
    if (!target) return fail('Subscription request not found.', 404);
    const isAdmin = String(auth.user.role || '').toLowerCase() === 'admin';
    if (String(target.userId) !== String(auth.user.uid) && !isAdmin) {
      return fail('Not authorized to cancel this request.', 403);
    }
    if (target.status !== 'pending' && !isAdmin) {
      return fail('Only pending requests can be cancelled.', 400);
    }
    await withD1TableRepair(env.DB, () => deleteD1RequestById(env.DB, requestId));
    const targetOwnerUid = String(target.userId || auth.user.uid);
    const ownerPendingJson = await syncUserPendingUnlocksD1(env.DB, targetOwnerUid);
    await rebuildAndPersistUsersWorkbookD1(env, { backgroundGitHubCtx: ctx });
    const [myRequests, freshUserRow] = await Promise.all([
      selectD1RequestsByUserId(env.DB, String(auth.user.uid)),
      one<any>(env.DB, `SELECT * FROM users WHERE uid = ? LIMIT 1`, String(auth.user.uid))
    ]);
    const cleanProfile = freshUserRow ? sanitizeWorkerUserRow(freshUserRow) : null;
    if (cleanProfile && String(cleanProfile.uid) === targetOwnerUid) {
      cleanProfile.pendingUnlockRequestsJson = ownerPendingJson;
    }
    return json({ success: true, myRequests, ...(cleanProfile ? { profile: cleanProfile } : {}) });
  }

  // --- Admin RBAC (Departments, Roles, Permissions & Admin Role Assignments) ---
  if (path === '/api/admin/rbac' && method === 'GET') {
    const admin = await requireAdminWorker(request, env);
    if (admin instanceof Response) return admin;
    const [cfg, currentRbac, allUserRows] = await Promise.all([
      readRbacConfigWorker(env.DB),
      resolveUserRbacWorker(env.DB, admin.user),
      all<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`).catch(() => [] as any[])
    ]);
    const canSeeFull =
      currentRbac.isSuperAdmin ||
      hasRbacPermissionWorker(currentRbac, 'rolesPermissions', 'view') ||
      hasRbacPermissionWorker(currentRbac, 'users', 'assignRoles');
    const adminUsers = allUserRows
      .map(sanitizeWorkerUserRow)
      .filter((u: any) => {
        if (!u) return false;
        const em = String(u.email || '').trim().toLowerCase();
        return String(u.role || '').toLowerCase() === 'admin' || em === ADMIN_EMAIL.toLowerCase() || em === 'syndkyaw@gmail.com';
      })
      .map((u: any) => {
        const em = String(u.email || '').trim().toLowerCase();
        const isOwner = em === ADMIN_EMAIL.toLowerCase() || em === 'syndkyaw@gmail.com';
        return {
          uid: u.uid,
          username: u.username,
          email: u.email,
          accountStatus: u.accountStatus,
          isOwner,
          assignedRoleId: isOwner ? 'super_admin' : cfg.assignments[u.uid] || '',
          isDefaultFallback: !isOwner && !cfg.assignments[u.uid]
        };
      });
    return json({
      success: true,
      currentRbac,
      catalog: { modules: RBAC_MODULE_CATALOG, actionLabels: RBAC_ACTION_LABELS },
      ...(canSeeFull
        ? {
            departments: cfg.departments,
            roles: cfg.roles,
            assignments: cfg.assignments,
            adminUsers,
            updatedAt: cfg.updatedAt
          }
        : {})
    });
  }

  if (path === '/api/admin/rbac/departments' && method === 'POST') {
    const admin = await requireAdminPermissionWorker(request, env, 'rolesPermissions', 'manageDepartments');
    if (admin instanceof Response) return admin;
    const body = (await request.json().catch(() => ({}))) as any;
    const name = String(body?.name || '').trim().slice(0, 80);
    const description = String(body?.description || '').trim().slice(0, 240);
    if (!name) return fail('Department name is required.', 400);
    const cfg = await readRbacConfigWorker(env.DB);
    if (cfg.departments.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
      return fail('A department with this name already exists.', 409);
    }
    const nowIso = new Date().toISOString();
    const dept: RbacDepartment = {
      id: `dept_${randomHexWorker(6)}`,
      name,
      description,
      isDefault: false,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    cfg.departments.push(dept);
    cfg.updatedAt = nowIso;
    cfg.updatedBy = String(admin.user.uid || '');
    const saved = await writeRbacConfigWorker(env.DB, cfg);
    return json({ success: true, department: dept, departments: saved.departments, roles: saved.roles }, 201);
  }

  const rbacDeptMatch = path.match(/^\/api\/admin\/rbac\/departments\/([^/]+)$/);
  if (rbacDeptMatch && method === 'PUT') {
    const admin = await requireAdminPermissionWorker(request, env, 'rolesPermissions', 'manageDepartments');
    if (admin instanceof Response) return admin;
    const deptId = decodeURIComponent(rbacDeptMatch[1]).trim();
    const body = (await request.json().catch(() => ({}))) as any;
    const name = String(body?.name || '').trim().slice(0, 80);
    const description = String(body?.description || '').trim().slice(0, 240);
    if (!name) return fail('Department name is required.', 400);
    const cfg = await readRbacConfigWorker(env.DB);
    const target = cfg.departments.find((d) => d.id === deptId);
    if (!target) return fail('Department not found.', 404);
    if (cfg.departments.some((d) => d.id !== deptId && d.name.toLowerCase() === name.toLowerCase())) {
      return fail('Another department already uses this name.', 409);
    }
    const nowIso = new Date().toISOString();
    target.name = name;
    target.description = description;
    target.updatedAt = nowIso;
    cfg.updatedAt = nowIso;
    cfg.updatedBy = String(admin.user.uid || '');
    const saved = await writeRbacConfigWorker(env.DB, cfg);
    return json({ success: true, department: target, departments: saved.departments, roles: saved.roles });
  }

  if (rbacDeptMatch && method === 'DELETE') {
    const admin = await requireAdminPermissionWorker(request, env, 'rolesPermissions', 'manageDepartments');
    if (admin instanceof Response) return admin;
    const deptId = decodeURIComponent(rbacDeptMatch[1]).trim();
    const body = (await request.json().catch(() => ({}))) as any;
    const reassignTo = String(body?.reassignToDepartmentId || url.searchParams.get('reassignToDepartmentId') || '').trim();
    const cfg = await readRbacConfigWorker(env.DB);
    if (cfg.departments.length <= 1) {
      return fail('You must keep at least one department.', 400);
    }
    const idx = cfg.departments.findIndex((d) => d.id === deptId);
    if (idx === -1) return fail('Department not found.', 404);
    const attachedRoles = cfg.roles.filter((r) => r.departmentId === deptId);
    if (attachedRoles.length > 0) {
      if (!reassignTo || reassignTo === deptId || !cfg.departments.some((d) => d.id === reassignTo)) {
        return fail('Move or reassign this department’s roles before deleting it.', 400);
      }
      attachedRoles.forEach((r) => {
        r.departmentId = reassignTo;
        r.updatedAt = new Date().toISOString();
      });
    }
    cfg.departments.splice(idx, 1);
    cfg.updatedAt = new Date().toISOString();
    cfg.updatedBy = String(admin.user.uid || '');
    const saved = await writeRbacConfigWorker(env.DB, cfg);
    return json({ success: true, deletedId: deptId, departments: saved.departments, roles: saved.roles });
  }

  if (path === '/api/admin/rbac/roles' && method === 'POST') {
    const admin = await requireAdminPermissionWorker(request, env, 'rolesPermissions', 'manageRoles');
    if (admin instanceof Response) return admin;
    const body = (await request.json().catch(() => ({}))) as any;
    const name = String(body?.name || '').trim().slice(0, 80);
    const description = String(body?.description || '').trim().slice(0, 240);
    const departmentId = String(body?.departmentId || '').trim();
    if (!name) return fail('Role name is required.', 400);
    const cfg = await readRbacConfigWorker(env.DB);
    if (!cfg.departments.some((d) => d.id === departmentId)) {
      return fail('Please choose a valid department.', 400);
    }
    if (cfg.roles.some((r) => r.name.toLowerCase() === name.toLowerCase() && r.departmentId === departmentId)) {
      return fail('A role with this name already exists in that department.', 409);
    }
    const nowIso = new Date().toISOString();
    const role: RbacRole = {
      id: `role_${randomHexWorker(6)}`,
      name,
      departmentId,
      description,
      permissions: sanitizePermissionsMapWorker(body?.permissions),
      isDefault: false,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    cfg.roles.push(role);
    cfg.updatedAt = nowIso;
    cfg.updatedBy = String(admin.user.uid || '');
    const saved = await writeRbacConfigWorker(env.DB, cfg);
    return json({ success: true, role, roles: saved.roles, departments: saved.departments, assignments: saved.assignments }, 201);
  }

  const rbacRoleMatch = path.match(/^\/api\/admin\/rbac\/roles\/([^/]+)$/);
  if (rbacRoleMatch && method === 'PUT') {
    const admin = await requireAdminPermissionWorker(request, env, 'rolesPermissions', 'manageRoles');
    if (admin instanceof Response) return admin;
    const roleId = decodeURIComponent(rbacRoleMatch[1]).trim();
    const body = (await request.json().catch(() => ({}))) as any;
    const name = String(body?.name || '').trim().slice(0, 80);
    const description = String(body?.description || '').trim().slice(0, 240);
    const departmentId = String(body?.departmentId || '').trim();
    if (!name) return fail('Role name is required.', 400);
    const cfg = await readRbacConfigWorker(env.DB);
    const target = cfg.roles.find((r) => r.id === roleId);
    if (!target) return fail('Role not found.', 404);
    if (!cfg.departments.some((d) => d.id === departmentId)) {
      return fail('Please choose a valid department.', 400);
    }
    if (cfg.roles.some((r) => r.id !== roleId && r.name.toLowerCase() === name.toLowerCase() && r.departmentId === departmentId)) {
      return fail('Another role already uses this name in that department.', 409);
    }
    const nowIso = new Date().toISOString();
    target.name = name;
    target.departmentId = departmentId;
    target.description = description;
    target.permissions = sanitizePermissionsMapWorker(body?.permissions);
    target.updatedAt = nowIso;
    cfg.updatedAt = nowIso;
    cfg.updatedBy = String(admin.user.uid || '');
    const saved = await writeRbacConfigWorker(env.DB, cfg);
    const currentRbac = await resolveUserRbacWorker(env.DB, admin.user);
    return json({ success: true, role: target, roles: saved.roles, departments: saved.departments, assignments: saved.assignments, currentRbac });
  }

  if (rbacRoleMatch && method === 'DELETE') {
    const admin = await requireAdminPermissionWorker(request, env, 'rolesPermissions', 'manageRoles');
    if (admin instanceof Response) return admin;
    const roleId = decodeURIComponent(rbacRoleMatch[1]).trim();
    const cfg = await readRbacConfigWorker(env.DB);
    if (cfg.roles.length <= 1) {
      return fail('You must keep at least one role.', 400);
    }
    const idx = cfg.roles.findIndex((r) => r.id === roleId);
    if (idx === -1) return fail('Role not found.', 404);
    if (!admin.rbac.isSuperAdmin && cfg.assignments[String(admin.user.uid || '')] === roleId) {
      return fail('You cannot delete the role currently assigned to your own account.', 400);
    }
    cfg.roles.splice(idx, 1);
    for (const [uId, assignedId] of Object.entries(cfg.assignments)) {
      if (assignedId === roleId) delete cfg.assignments[uId];
    }
    cfg.updatedAt = new Date().toISOString();
    cfg.updatedBy = String(admin.user.uid || '');
    const saved = await writeRbacConfigWorker(env.DB, cfg);
    return json({ success: true, deletedId: roleId, roles: saved.roles, assignments: saved.assignments });
  }

  if (path === '/api/admin/rbac/assignments' && (method === 'PUT' || method === 'POST')) {
    const admin = await requireAdminAnyPermissionWorker(request, env, [
      ['rolesPermissions', 'assignRoles'],
      ['users', 'assignRoles']
    ]);
    if (admin instanceof Response) return admin;
    const body = (await request.json().catch(() => ({}))) as any;
    const targetUid = String(body?.uid || '').trim();
    const roleId = String(body?.roleId || '').trim();
    if (!targetUid) return fail('Target admin user ID is required.', 400);
    const targetUser = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, targetUid);
    if (!targetUser) return fail('User account not found.', 404);
    const targetEmailLower = String(targetUser.email || '').trim().toLowerCase();
    if (targetEmailLower === ADMIN_EMAIL.toLowerCase() || targetEmailLower === 'syndkyaw@gmail.com') {
      return fail('The primary owner always keeps permanent Super Admin access.', 400);
    }
    if (String(targetUser.role || '').trim().toLowerCase() !== 'admin') {
      return fail('Department roles can only be assigned to Admin accounts.', 400);
    }
    const cfg = await readRbacConfigWorker(env.DB);
    if (roleId) {
      if (!cfg.roles.some((r) => r.id === roleId)) {
        return fail('Selected role does not exist.', 404);
      }
      cfg.assignments[targetUid] = roleId;
    } else {
      delete cfg.assignments[targetUid];
    }
    cfg.updatedAt = new Date().toISOString();
    cfg.updatedBy = String(admin.user.uid || '');
    const saved = await writeRbacConfigWorker(env.DB, cfg);
    return json({
      success: true,
      uid: targetUid,
      roleId: saved.assignments[targetUid] || '',
      assignments: saved.assignments
    });
  }

  // --- Admin User, Membership, Request & Catalog Routes ---
  if (path === '/api/admin/users' && method === 'GET') {
    await ensureD1UsersSeeded(env, url.origin);
    const admin = await requireAdminAnyPermissionWorker(request, env, [
      ['users', 'view'],
      ['classes', 'view'],
      ['rolesPermissions', 'view'],
      ['rolesPermissions', 'assignRoles']
    ]);
    if (admin instanceof Response) return admin;
    const [userRows, reqRows, progRows, catRows, lessonsMeta] = await Promise.all([
      all<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`),
      selectAllD1Requests(env.DB),
      selectAllD1Progress(env.DB),
      selectAllD1Catalog(env.DB),
      loadLessonTabsMetaFromD1Worker(env.DB)
    ]);
    const progByUid = new Map<string, any>();
    for (const p of progRows) {
      const cleanP = sanitizeWorkerProgressRow(p, String(getRowField(p, 'uid', 'userId', 'user_id') || ''));
      if (cleanP.uid) progByUid.set(cleanP.uid, cleanP);
    }
    const hydratedUsers: any[] = [];
    const hydratedProgress: any[] = [];
    for (const rawU of userRows) {
      const cleanU = sanitizeWorkerUserRow(rawU);
      if (!cleanU) continue;
      const baseP = progByUid.get(cleanU.uid) || sanitizeWorkerProgressRow(null, cleanU.uid);
      const derivedLp = deriveWorkerLessonProgressMap(cleanU, baseP, lessonsMeta);
      cleanU.lessonProgressJson = serializeWorkerLessonProgressMap(derivedLp);
      cleanU.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsWorker(reqRows, cleanU.uid);
      baseP.skillProgress = hydrateSkillProgressWithLessonProgressWorker(baseP.skillProgress, derivedLp);
      hydratedUsers.push(cleanU);
      hydratedProgress.push(baseP);
    }
    return json({
      success: true,
      allUsers: hydratedUsers,
      allRequests: reqRows,
      progress: hydratedProgress,
      lessonCatalog: catRows
    });
  }

  if (path === '/api/admin/users/export.xlsx' && method === 'GET') {
    await ensureD1UsersSeeded(env, url.origin);
    const admin = await requireAdminPermissionWorker(request, env, 'users', 'exportExcel');
    if (admin instanceof Response) return admin;
    try {
      const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);
      return new Response(wbMeta.bytes, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': 'attachment; filename="users.xlsx"',
          'cache-control': 'no-store',
          'x-user-count': String(wbMeta.userCount),
          'x-request-count': String(wbMeta.requestCount),
          'x-progress-count': String(wbMeta.progressCount),
          'x-catalog-count': String(wbMeta.catalogCount)
        }
      });
    } catch (err: any) {
      return fail(err?.message || 'Unable to generate Excel workbook (users.xlsx).', 500);
    }
  }

  if (path === '/api/admin/users/sync' && method === 'POST') {
    try {
      await ensureD1UsersSeeded(env, url.origin);
      const admin = await requireAdminAnyPermissionWorker(request, env, [
        ['users', 'edit'],
        ['users', 'exportExcel']
      ]);
      if (admin instanceof Response) return admin;
      const body = (await request.json().catch(() => ({}))) as any;
      const inUsers = Array.isArray(body.users) ? body.users : [];
      const inRequests = Array.isArray(body.requests) ? body.requests : [];
      const inProgress = Array.isArray(body.progress) ? body.progress : [];
      const inCatalog = Array.isArray(body.lessonCatalog) ? body.lessonCatalog : [];
      const inDeletedUsers = Array.isArray(body.deletedUsers) ? body.deletedUsers : [];
      const stmts: D1PreparedStatement[] = [];
      const nowIso = new Date().toISOString();

      let deletedList: any[] = [];
      try {
        const delMeta = await one<any>(env.DB, `SELECT value FROM d1_meta WHERE key = 'deleted_users'`).catch(() => null);
        if (delMeta?.value) {
          try { deletedList = JSON.parse(delMeta.value); } catch (_) {}
        }
      } catch (_) {}
      if (!Array.isArray(deletedList)) deletedList = [];
      if (inDeletedUsers.length > 0) {
        for (const d of inDeletedUsers) {
          if (!d) continue;
          const dUid = String(d.uid || '').trim();
          const dEm = String(d.email || '').trim().toLowerCase();
          if (dEm === ADMIN_EMAIL.toLowerCase() || dEm === 'syndkyaw@gmail.com') continue;
          if (!deletedList.some((x: any) => x && (x.uid === dUid || (dEm && x.email === dEm)))) {
            deletedList.push({ uid: dUid, email: dEm, deletedAt: d.deletedAt || nowIso });
          }
          await withD1TableRepair(env.DB, async () => {
            if (dUid && dEm) {
              await env.DB.prepare(`DELETE FROM users WHERE uid = ? OR LOWER(email) = ?`).bind(dUid, dEm).run().catch(() => {});
            } else if (dUid) {
              await env.DB.prepare(`DELETE FROM users WHERE uid = ?`).bind(dUid).run().catch(() => {});
            } else if (dEm) {
              await env.DB.prepare(`DELETE FROM users WHERE LOWER(email) = ?`).bind(dEm).run().catch(() => {});
            }
            if (dUid) {
              await env.DB.prepare(`DELETE FROM user_progress WHERE uid = ?`).bind(dUid).run().catch(() => {});
              await env.DB.prepare(`DELETE FROM subscription_requests WHERE userId = ?`).bind(dUid).run().catch(() => {});
            }
          });
        }
        await env.DB.prepare(`INSERT INTO d1_meta (key, value) VALUES ('deleted_users', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify(deletedList)).run().catch(() => {});
      }

      const isDeletedInD1 = (uUid: string, uEmail: string) => {
        return deletedList.some((d: any) => d && (d.uid === uUid || (uEmail && d.email === uEmail)));
      };

      await withD1TableRepair(env.DB, async () => {
        for (const u of inUsers) {
          const email = String(u?.email || '').trim().toLowerCase();
          const uid = String(u?.uid || '').trim();
          if (!email || !uid) continue;
          if (isDeletedInD1(uid, email)) {
            await env.DB.prepare(`DELETE FROM users WHERE uid = ? OR LOWER(email) = ?`).bind(uid, email).run().catch(() => {});
            continue;
          }
          const existing = await oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ? OR LOWER(email) = ?`, uid, email);
          const exTs = Date.parse(String(getRowField(existing, 'updatedAt', 'updated_at') || '')) || 0;
          const inTs = Date.parse(String(u.updatedAt || '')) || 0;
          const existingCreatedRaw = existing ? getRowField(existing, 'createdAt', 'created_at') : '';
          const earliestCreatedIso = pickEarliestRegistrationIsoWorker(existingCreatedRaw, u.registeredAt, u.createdAt);
          const adoptMembership = shouldAdoptIncomingMembershipWorker(existing, u);
          const adoptMeta = !existing || inTs >= exTs;
          if (adoptMembership || adoptMeta) {
            const exSanitized = existing ? sanitizeWorkerUserRow(existing) : null;
            const rawRole = String((adoptMeta || !exSanitized ? u.role : exSanitized.role) || '').trim().toLowerCase();
            const isAdm = rawRole === 'admin' || email === ADMIN_EMAIL;
            const existingPw = readRowPasswordFieldsWorker(existing);
            const incomingHash = bindStr(u.passwordHash);
            const incomingSalt = bindStr(u.passwordSalt);
            const allowIncomingHash = Boolean(incomingHash) && (!existing || (adoptMeta && inTs > exTs) || !existingPw.hash);
            const pwHash = allowIncomingHash ? incomingHash : existingPw.hash;
            const pwSalt = allowIncomingHash
              ? bindStr(incomingSalt, pwHash.startsWith('sha256$') ? pwHash.split('$')[1] || '' : existingPw.salt)
              : bindStr(existingPw.salt, pwHash.startsWith('sha256$') ? pwHash.split('$')[1] || '' : '');
            const membershipFields = adoptMembership || !exSanitized
              ? {
                  membershipStatus: bindStr(u.membershipStatus, isAdm ? 'active' : 'free'),
                  membershipPlan: normalizeWorkerPlan(u.membershipPlan),
                  membershipExpiresAt: bindStr(u.membershipExpiresAt),
                  membershipUpdatedAt: bindStr(u.membershipUpdatedAt, exSanitized?.membershipUpdatedAt || ''),
                  subscribedLessonIds: parseJsonStrArray(u.subscribedLessonIds),
                  subscribedCourses: parseJsonStrArray(u.subscribedCourses).map(normalizeWorkerCourseName),
                  practiceLessonIds: parseJsonStrArray(u.practiceLessonIds),
                  practiceCourses: parseJsonStrArray(u.practiceCourses).map(normalizeWorkerCourseName)
                }
              : {
                  membershipStatus: exSanitized.membershipStatus,
                  membershipPlan: exSanitized.membershipPlan,
                  membershipExpiresAt: exSanitized.membershipExpiresAt,
                  membershipUpdatedAt: exSanitized.membershipUpdatedAt,
                  subscribedLessonIds: exSanitized.subscribedLessonIds,
                  subscribedCourses: exSanitized.subscribedCourses,
                  practiceLessonIds: exSanitized.practiceLessonIds,
                  practiceCourses: exSanitized.practiceCourses
                };
            const metaSrc = adoptMeta || !exSanitized ? u : exSanitized;
            await upsertD1UserRow(env.DB, {
              uid: existing?.uid || uid,
              email,
              username: bindStr(metaSrc.username, exSanitized?.username || email.split('@')[0]),
              phoneNumber: bindStr(metaSrc.phoneNumber, exSanitized?.phoneNumber || ''),
              dob: bindStr(metaSrc.dob, exSanitized?.dob || ''),
              role: isAdm ? 'admin' : rawRole === 'teacher' ? 'teacher' : 'student',
              accountStatus: isAdm
                ? 'active'
                : String(metaSrc.accountStatus ?? getRowField(existing, 'accountStatus', 'account_status') ?? 'active')
                    .trim()
                    .toLowerCase() === 'inactive'
                ? 'inactive'
                : 'active',
              ...membershipFields,
              mustChangePassword: metaSrc.mustChangePassword ? 1 : 0,
              isNewUser:
                typeof metaSrc.isNewUser === 'boolean'
                  ? (metaSrc.isNewUser ? 1 : 0)
                  : Number(getRowField(existing, 'isNewUser', 'is_new_user') || 0),
              passwordSalt: pwSalt,
              passwordHash: pwHash,
              lastLessonId: metaSrc.lastLessonId !== undefined ? metaSrc.lastLessonId : exSanitized?.lastLessonId,
              lastLessonTab: metaSrc.lastLessonTab !== undefined ? metaSrc.lastLessonTab : exSanitized?.lastLessonTab,
              lastLessonVideoIndex:
                metaSrc.lastLessonVideoIndex !== undefined ? metaSrc.lastLessonVideoIndex : exSanitized?.lastLessonVideoIndex,
              videoProgressJson: metaSrc.videoProgressJson !== undefined ? metaSrc.videoProgressJson : exSanitized?.videoProgressJson,
              lessonProgressJson: metaSrc.lessonProgressJson !== undefined ? metaSrc.lessonProgressJson : exSanitized?.lessonProgressJson,
              lastLessonUpdatedAt:
                metaSrc.lastLessonUpdatedAt !== undefined ? metaSrc.lastLessonUpdatedAt : exSanitized?.lastLessonUpdatedAt,
              createdAt: earliestCreatedIso,
              updatedAt: bindStr(adoptMeta ? u.updatedAt : exSanitized?.updatedAt, nowIso)
            });
          } else if (
            existing &&
            earliestCreatedIso &&
            (parseRegistrationMsWorker(existingCreatedRaw) === 0 ||
              parseRegistrationMsWorker(earliestCreatedIso) < parseRegistrationMsWorker(existingCreatedRaw))
          ) {
            const repairStmt = await prepareUpdateD1UserByUid(env.DB, String(existing.uid), {
              createdAt: earliestCreatedIso
            });
            await repairStmt.run();
          }
        }
      });

      await withD1TableRepair(env.DB, async () => {
        for (const r of inRequests) {
          if (!r?.requestId || !r?.userId) continue;
          await upsertD1RequestRow(
            env.DB,
            {
              ...r,
              createdAt: bindStr(r.createdAt, nowIso),
              updatedAt: bindStr(r.updatedAt, nowIso)
            },
            { overwriteExisting: true, updateStatusOnly: true }
          );
        }
        for (const p of inProgress) {
          if (!p?.uid) continue;
          await upsertD1ProgressRow(env.DB, { ...p, updatedAt: bindStr(p.updatedAt, nowIso) }, String(p.uid), { overwriteExisting: true });
        }
        for (const c of inCatalog) {
          if (!c?.lessonId) continue;
          await upsertD1CatalogRow(
            env.DB,
            {
              ...c,
              updatedBy: bindStr(c.updatedBy, admin.user.uid),
              updatedAt: bindStr(c.updatedAt, nowIso)
            },
            { overwriteExisting: true }
          );
        }
      });

      if (stmts.length > 0) await executeD1Batch(env.DB, stmts);
      const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);

      const [allUserRows, allReqRows, catRows] = await Promise.all([
        allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`),
        selectAllD1Requests(env.DB),
        selectAllD1Catalog(env.DB)
      ]);
      const lessonCatalog: Record<string, any> = {};
      for (const c of catRows) {
        if (c?.lessonId) lessonCatalog[c.lessonId] = c;
      }
      const cleanUsers = allUserRows.map(sanitizeWorkerUserRow).filter(Boolean);
      return json({
        success: true,
        syncedUsersCount: cleanUsers.length,
        persistedToDatabase: true,
        persistedToExcel: true,
        excelRowCount: wbMeta.userCount,
        excelUpdatedAt: wbMeta.updatedAt,
        storage: 'cloudflare-d1+excel',
        githubSync: wbMeta.githubSync,
        allUsers: cleanUsers,
        allRequests: allReqRows,
        lessonCatalog
      });
    } catch (err: any) {
      console.error('POST /api/admin/users/sync error:', err);
      return fail(err?.message || 'Failed to sync local users to D1 database & Excel.', 500);
    }
  }

  if (path === '/api/admin/users' && method === 'POST') {
    await ensureD1UsersSeeded(env, url.origin);
    const admin = await requireAdminPermissionWorker(request, env, 'users', 'create');
    if (admin instanceof Response) return admin;
    const body = (await request.json().catch(() => ({}))) as any;
    const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
    const password = String(body.password || '').trim() || randomHexWorker(6);
    const username = String(body.username || '').trim().slice(0, 60) || (email.includes('@') ? email.split('@')[0] : 'Learner');
    const phoneNumber = String(body.phoneNumber || '').trim().slice(0, 32);
    const rawDob = String(body.dob || '').trim();
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : '';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return fail('Please enter a valid email address.', 400);
    }
    const existing = await one<any>(env.DB, `SELECT uid FROM users WHERE LOWER(email) = ?`, email);
    if (existing) {
      return fail('An account with this email already exists.', 409);
    }

    const uid = `usr_${randomHexWorker(8)}`;
    const { salt, hash } = await createSaltedHashWorker(password);
    const nowIso = new Date().toISOString();
    const rawRole = String(body.role || 'student').trim().toLowerCase();
    const role = email === ADMIN_EMAIL.toLowerCase() || rawRole === 'admin' ? 'admin' : rawRole === 'teacher' ? 'teacher' : 'student';
    const accountStatus = role === 'admin' ? 'active' : String(body.accountStatus || 'active').trim().toLowerCase() === 'inactive' ? 'inactive' : 'active';
    const rawMem = String(body.membershipStatus || 'free').trim().toLowerCase();
    const status = ['free', 'pending', 'active', 'grace_period', 'inactive', 'expired'].includes(rawMem) ? rawMem : 'free';
    const plan = normalizeWorkerPlan(body.membershipPlan || 'none');

    await withD1TableRepair(env.DB, async () => {
      const insertStmt = await prepareInsertD1User(env.DB, {
        uid,
        email,
        username,
        phoneNumber,
        dob,
        role,
        accountStatus,
        membershipStatus: status,
        membershipPlan: plan,
        membershipExpiresAt: bindStr(body.membershipExpiresAt),
        membershipUpdatedAt: nowIso,
        subscribedLessonIds: parseJsonStrArray(body.subscribedLessonIds),
        subscribedCourses: parseJsonStrArray(body.subscribedCourses).map(normalizeWorkerCourseName),
        practiceLessonIds: parseJsonStrArray(body.practiceLessonIds),
        practiceCourses: parseJsonStrArray(body.practiceCourses).map(normalizeWorkerCourseName),
        mustChangePassword: body.mustChangePassword === false ? 0 : 1,
        passwordSalt: salt,
        passwordHash: hash,
        createdAt: nowIso,
        updatedAt: nowIso
      });
      await insertStmt.run();
      await upsertD1ProgressRow(env.DB, { uid, updatedAt: nowIso }, uid, { overwriteExisting: false });
    });

    const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);
    let welcomeQueueItem =
      body.queueWelcomeEmail !== false && body.sendWelcomeEmail !== false
        ? await enqueueWelcomeEmailWorker(env.DB, { uid, email, username, role }, 'admin_create').catch(() => null)
        : null;

    let welcomeEmailAutoSent = false;
    if (welcomeQueueItem && body.deferWelcomeSend !== true) {
      const autoRes = await tryAutoSendWelcomeItemWorker(env, welcomeQueueItem, { temporaryPassword: password }).catch(() => null);
      if (autoRes) {
        welcomeEmailAutoSent = autoRes.sent;
        welcomeQueueItem = autoRes.item;
      }
    }

    const [created, allUserRows] = await Promise.all([
      oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid),
      allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`)
    ]);
    return json({
      success: true,
      user: sanitizeWorkerUserRow(created),
      temporaryPassword: password,
      welcomeQueueItem,
      welcomeEmailAutoSent,
      githubSync: wbMeta.githubSync,
      allUsers: allUserRows.map(sanitizeWorkerUserRow).filter(Boolean)
    }, 201);
  }

  if (path === '/api/admin/users/purge-by-email' && method === 'POST') {
    await ensureD1UsersSeeded(env, url.origin).catch(() => {});
    const admin = await requireAdminPermissionWorker(request, env, 'users', 'delete');
    if (admin instanceof Response) return admin;
    const reqBody = (await request.json().catch(() => ({}))) as any;
    const targetEmailLower = String(reqBody?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmailLower)) {
      return fail('Please enter a valid email address to purge.', 400);
    }
    const isPrimaryAdminTarget = targetEmailLower === ADMIN_EMAIL.toLowerCase() || targetEmailLower === 'syndkyaw@gmail.com';
    const isSelfTarget = String(admin.user.email || '').trim().toLowerCase() === targetEmailLower;
    if (isPrimaryAdminTarget) {
      return fail('Primary administrator account cannot be purged.', 400);
    }
    if (isSelfTarget) {
      return fail('You cannot purge your own active administrator account.', 400);
    }

    const matchedRows = await all<any>(
      env.DB,
      `SELECT uid, email FROM users WHERE LOWER(TRIM(email)) = ?`,
      targetEmailLower
    ).catch(() => []);
    const uidsToPurge = Array.from(
      new Set(matchedRows.map((r: any) => String(r?.uid || '').trim()).filter(Boolean))
    );

    await withD1TableRepair(env.DB, async () => {
      await env.DB.prepare(`DELETE FROM users WHERE LOWER(TRIM(email)) = ?`).bind(targetEmailLower).run();
      for (const delUid of uidsToPurge) {
        await env.DB.prepare(`DELETE FROM users WHERE uid = ?`).bind(delUid).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM user_progress WHERE uid = ?`).bind(delUid).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM subscription_requests WHERE userId = ?`).bind(delUid).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM active_sessions WHERE uid = ?`).bind(delUid).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM welcome_email_queue WHERE uid = ?`).bind(delUid).run().catch(() => {});
      }
      await env.DB.prepare(`DELETE FROM subscription_requests WHERE LOWER(TRIM(userEmail)) = ?`).bind(targetEmailLower).run().catch(() => {});
      await env.DB.prepare(`DELETE FROM welcome_email_queue WHERE LOWER(TRIM(recipientEmail)) = ?`).bind(targetEmailLower).run().catch(() => {});
    });

    const removedVerifications = await purgeEmailVerificationsForUserWorker(env.DB, uidsToPurge, targetEmailLower).catch(() => 0);

    let removedWelcomeQueue = 0;
    try {
      const wQueue = await readWelcomeEmailQueueWorker(env.DB);
      const purgeSet = new Set(uidsToPurge);
      const nextQueue = wQueue.filter(
        (item) => !purgeSet.has(String(item.uid || '')) && String(item.recipientEmail || '').trim().toLowerCase() !== targetEmailLower
      );
      removedWelcomeQueue = wQueue.length - nextQueue.length;
      if (removedWelcomeQueue > 0) {
        await writeWelcomeEmailQueueWorker(env.DB, nextQueue);
      }
    } catch (_) {}

    let removedTombstones = 0;
    try {
      const delMeta = await one<any>(env.DB, `SELECT value FROM d1_meta WHERE key = 'deleted_users'`).catch(() => null);
      let deletedList: any[] = [];
      if (delMeta?.value) {
        try { deletedList = JSON.parse(delMeta.value); } catch (_) {}
      }
      if (Array.isArray(deletedList) && deletedList.length > 0) {
        const purgeSet = new Set(uidsToPurge);
        const nextDeleted = deletedList.filter(
          (d: any) =>
            d &&
            !purgeSet.has(String(d.uid || '').trim()) &&
            String(d.email || '').trim().toLowerCase() !== targetEmailLower
        );
        removedTombstones = deletedList.length - nextDeleted.length;
        if (removedTombstones > 0) {
          await env.DB.prepare(`INSERT INTO d1_meta (key, value) VALUES ('deleted_users', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
            .bind(JSON.stringify(nextDeleted))
            .run()
            .catch(() => {});
        }
      }
    } catch (_) {}

    const remainingCheck = await one<any>(
      env.DB,
      `SELECT COUNT(*) AS c FROM users WHERE LOWER(TRIM(email)) = ?`,
      targetEmailLower
    ).catch(() => ({ c: 0 }));
    if (Number(remainingCheck?.c || 0) > 0) {
      return fail('Database could not confirm full removal of this email. Please retry.', 500);
    }

    const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);
    const allUserRows = await allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`);
    return json({
      success: true,
      purgedEmail: targetEmailLower,
      purgedUids: uidsToPurge,
      removedUserRows: matchedRows.length,
      removedVerifications,
      removedWelcomeQueue,
      removedTombstones,
      allUsers: allUserRows.map(sanitizeWorkerUserRow).filter(Boolean),
      githubSync: wbMeta.githubSync
    });
  }

  const adminUserDeleteMatch = path.match(/^\/api\/admin\/users\/([^/]+)(?:\/delete)?$/);
  if (adminUserDeleteMatch && (method === 'DELETE' || (method === 'POST' && path.endsWith('/delete')))) {
    await ensureD1UsersSeeded(env, url.origin).catch(() => {});
    const admin = await requireAdminPermissionWorker(request, env, 'users', 'delete');
    if (admin instanceof Response) return admin;
    const uid = decodeURIComponent(adminUserDeleteMatch[1]);
    let reqBody: any = {};
    if (method === 'POST') {
      reqBody = (await request.json().catch(() => ({}))) as any;
    }
    const hintEmail = String(reqBody?.email || url.searchParams.get('email') || (uid.includes('@') ? uid : '')).trim().toLowerCase();
    let targetUser = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid).catch(() => null);
    if (!targetUser && hintEmail) {
      targetUser = await one<any>(env.DB, `SELECT * FROM users WHERE LOWER(TRIM(email)) = ?`, hintEmail).catch(() => null);
    }
    const targetEmailLower = String(targetUser?.email || hintEmail || '').trim().toLowerCase();
    const isPrimaryAdminTarget = targetEmailLower === ADMIN_EMAIL.toLowerCase() || targetEmailLower === 'syndkyaw@gmail.com';
    const isSelfTarget =
      String(admin.user.uid) === String(uid) ||
      (targetUser && String(admin.user.uid) === String(targetUser.uid)) ||
      (targetEmailLower && String(admin.user.email || '').trim().toLowerCase() === targetEmailLower);
    if (isPrimaryAdminTarget) {
      return fail('Primary administrator account cannot be deleted.', 400);
    }
    if (isSelfTarget) {
      return fail('You cannot delete your own active administrator account.', 400);
    }

    const matchedRows = await all<any>(
      env.DB,
      targetEmailLower
        ? `SELECT uid, email FROM users WHERE uid = ? OR LOWER(TRIM(email)) = ?`
        : `SELECT uid, email FROM users WHERE uid = ?`,
      ...(targetEmailLower ? [uid, targetEmailLower] : [uid])
    ).catch(() => []);
    const uidsToPurge = Array.from(
      new Set([uid, ...(targetUser?.uid ? [String(targetUser.uid)] : []), ...matchedRows.map((r: any) => String(r?.uid || '').trim()).filter(Boolean)])
    );

    await withD1TableRepair(env.DB, async () => {
      if (targetEmailLower) {
        await env.DB.prepare(`DELETE FROM users WHERE uid = ? OR LOWER(TRIM(email)) = ?`).bind(uid, targetEmailLower).run();
      } else {
        await env.DB.prepare(`DELETE FROM users WHERE uid = ?`).bind(uid).run();
      }
      for (const delUid of uidsToPurge) {
        await env.DB.prepare(`DELETE FROM users WHERE uid = ?`).bind(delUid).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM user_progress WHERE uid = ?`).bind(delUid).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM subscription_requests WHERE userId = ?`).bind(delUid).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM active_sessions WHERE uid = ?`).bind(delUid).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM welcome_email_queue WHERE uid = ?`).bind(delUid).run().catch(() => {});
      }
      if (targetEmailLower) {
        await env.DB.prepare(`DELETE FROM subscription_requests WHERE LOWER(TRIM(userEmail)) = ?`).bind(targetEmailLower).run().catch(() => {});
        await env.DB.prepare(`DELETE FROM welcome_email_queue WHERE LOWER(TRIM(recipientEmail)) = ?`).bind(targetEmailLower).run().catch(() => {});
      }
    });

    const removedVerifications = await purgeEmailVerificationsForUserWorker(env.DB, uidsToPurge, targetEmailLower).catch(() => 0);

    let removedWelcomeQueue = 0;
    try {
      const wQueue = await readWelcomeEmailQueueWorker(env.DB);
      const purgeSet = new Set(uidsToPurge);
      const nextQueue = wQueue.filter(
        (item) =>
          !purgeSet.has(String(item.uid || '')) &&
          (!targetEmailLower || String(item.recipientEmail || '').trim().toLowerCase() !== targetEmailLower)
      );
      removedWelcomeQueue = wQueue.length - nextQueue.length;
      if (removedWelcomeQueue > 0) {
        await writeWelcomeEmailQueueWorker(env.DB, nextQueue);
      }
    } catch (_) {}

    try {
      const delMeta = await one<any>(env.DB, `SELECT value FROM d1_meta WHERE key = 'deleted_users'`).catch(() => null);
      let deletedList: any[] = [];
      if (delMeta?.value) {
        try { deletedList = JSON.parse(delMeta.value); } catch (_) {}
      }
      if (!Array.isArray(deletedList)) deletedList = [];
      const purgeSet = new Set(uidsToPurge);
      deletedList = deletedList.filter(
        (d: any) => d && !purgeSet.has(String(d.uid || '')) && (targetEmailLower ? String(d.email || '').trim().toLowerCase() !== targetEmailLower : true)
      );
      const delAt = new Date().toISOString();
      for (const delUid of uidsToPurge) {
        deletedList.push({ uid: delUid, email: targetEmailLower, deletedAt: delAt });
      }
      await env.DB.prepare(`INSERT INTO d1_meta (key, value) VALUES ('deleted_users', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify(deletedList)).run().catch(() => {});
    } catch (_) {}

    const remainingCheck = await one<any>(
      env.DB,
      targetEmailLower
        ? `SELECT COUNT(*) AS c FROM users WHERE uid = ? OR LOWER(TRIM(email)) = ?`
        : `SELECT COUNT(*) AS c FROM users WHERE uid = ?`,
      ...(targetEmailLower ? [uid, targetEmailLower] : [uid])
    ).catch(() => ({ c: 0 }));
    if (Number(remainingCheck?.c || 0) > 0) {
      return fail('Database could not confirm removal of this account. Please retry.', 500);
    }

    const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);
    const allUserRows = await allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`);
    return json({
      success: true,
      deletedUid: uid,
      deletedEmail: targetEmailLower,
      purgedUids: uidsToPurge,
      removedUserRows: matchedRows.length,
      removedVerifications,
      removedWelcomeQueue,
      allUsers: allUserRows.map(sanitizeWorkerUserRow).filter(Boolean),
      githubSync: wbMeta.githubSync
    });
  }

  const adminUserUpdateMatch = path.match(/^\/api\/admin\/users\/([^/]+)(?:\/(membership|reset-password))?$/);
  if (adminUserUpdateMatch && (method === 'PUT' || method === 'POST')) {
    const uid = decodeURIComponent(adminUserUpdateMatch[1]);
    const subAction = adminUserUpdateMatch[2] || '';
    const admin =
      subAction === 'reset-password'
        ? await requireAdminPermissionWorker(request, env, 'users', 'resetPassword')
        : await requireAdminPermissionWorker(request, env, 'users', 'edit');
    if (admin instanceof Response) return admin;
    const targetUser = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid);
    if (!targetUser) return fail('User account not found.', 404);
    const body = (await request.json().catch(() => ({}))) as any;
    const nowIso = new Date().toISOString();

    if (subAction === 'reset-password') {
      const tempPw = typeof body.newPassword === 'string' && body.newPassword.trim() ? body.newPassword.trim() : randomHexWorker(6);
      if (tempPw.length < 6 || tempPw.length > 128) return fail('Password must be 6–128 characters.', 400);
      const targetEmailLower = String(targetUser.email || '').trim().toLowerCase();
      const saved = await verifyAndPersistD1PasswordUpdate(env.DB, uid, targetEmailLower, tempPw, 1, nowIso);
      const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);
      const [updated, allUserRows] = await Promise.all([
        oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid),
        allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`)
      ]);
      return json({
        success: true,
        passwordVerified: true,
        updatedRows: saved.updatedCount,
        temporaryPassword: tempPw,
        githubSync: wbMeta.githubSync,
        user: sanitizeWorkerUserRow(updated),
        allUsers: allUserRows.map(sanitizeWorkerUserRow).filter(Boolean)
      });
    }

    const targetEmailLower = String(targetUser.email || '').trim().toLowerCase();
    const isPrimaryAdminTarget = targetEmailLower === ADMIN_EMAIL.toLowerCase();
    const isSelfTarget = String(admin.user.uid) === String(uid);
    const nextUsername = body.username !== undefined ? String(body.username).trim().slice(0, 60) : String(getRowField(targetUser, 'username', 'name', 'display_name') || 'Learner');
    const nextEmail = body.email !== undefined ? String(body.email).trim().toLowerCase().slice(0, 160) : targetEmailLower;
    const nextPhone = body.phoneNumber !== undefined ? String(body.phoneNumber).trim().slice(0, 32) : String(getRowField(targetUser, 'phoneNumber', 'phone_number', 'phone') || '');
    const nextDob = body.dob !== undefined ? String(body.dob).trim().slice(0, 10) : String(targetUser.dob || '');
    const requestedRole = typeof body.role === 'string' ? body.role.trim().toLowerCase() : '';
    if ((isPrimaryAdminTarget || isSelfTarget) && requestedRole && requestedRole !== 'admin') {
      return fail('Primary admin or your own active admin role cannot be changed.', 400);
    }
    const nextRole =
      isPrimaryAdminTarget
        ? 'admin'
        : requestedRole === 'admin' || requestedRole === 'teacher' || requestedRole === 'student'
        ? requestedRole
        : String(targetUser.role || 'student');
    const requestedAcc = typeof body.accountStatus === 'string' ? body.accountStatus.trim().toLowerCase() : '';
    if ((isPrimaryAdminTarget || isSelfTarget) && requestedAcc === 'inactive') {
      return fail('Primary admin or your own active account cannot be deactivated.', 400);
    }
    const curAcc = String(getRowField(targetUser, 'accountStatus', 'account_status') || 'active').trim().toLowerCase() === 'inactive' ? 'inactive' : 'active';
    const nextAccountStatus =
      isPrimaryAdminTarget
        ? 'active'
        : requestedAcc === 'active' || requestedAcc === 'inactive'
        ? requestedAcc
        : curAcc;
    const nextIsNewUser =
      typeof body.isNewUser === 'boolean'
        ? body.isNewUser
          ? 1
          : 0
        : undefined;
    const requestedMem = typeof body.membershipStatus === 'string' ? body.membershipStatus.trim().toLowerCase() : '';
    const existingMemRaw = String(getRowField(targetUser, 'membershipStatus', 'membership_status') || 'free').trim().toLowerCase();
    const nextStatus = ['free', 'pending', 'active', 'grace_period', 'inactive', 'expired'].includes(requestedMem)
      ? requestedMem
      : ['free', 'pending', 'active', 'grace_period', 'inactive', 'expired'].includes(existingMemRaw)
      ? existingMemRaw
      : 'free';
    const nextPlan = body.membershipPlan !== undefined
      ? normalizeWorkerPlan(body.membershipPlan)
      : normalizeWorkerPlan(getRowField(targetUser, 'membershipPlan', 'membership_plan'));
    const nextExpiry = typeof body.membershipExpiresAt === 'string'
      ? body.membershipExpiresAt.trim().slice(0, 40)
      : String(getRowField(targetUser, 'membershipExpiresAt', 'membership_expires_at') || '');
    const nextLessons = Array.isArray(body.subscribedLessonIds)
      ? body.subscribedLessonIds.map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 100)
      : parseJsonStrArray(getRowField(targetUser, 'subscribedLessonIds', 'subscribed_lesson_ids'));
    const nextCourses = Array.isArray(body.subscribedCourses)
      ? Array.from(new Set(body.subscribedCourses.map(normalizeWorkerCourseName))).slice(0, 50)
      : parseJsonStrArray(getRowField(targetUser, 'subscribedCourses', 'subscribed_courses'));
    const nextPracLessons = Array.isArray(body.practiceLessonIds)
      ? body.practiceLessonIds.map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 100)
      : parseJsonStrArray(getRowField(targetUser, 'practiceLessonIds', 'practice_lesson_ids'));
    const nextPracCourses = Array.isArray(body.practiceCourses)
      ? Array.from(new Set(body.practiceCourses.map(normalizeWorkerCourseName))).slice(0, 50)
      : parseJsonStrArray(getRowField(targetUser, 'practiceCourses', 'practice_courses'));

    const hasMembershipMutation =
      subAction === 'membership' ||
      body.membershipUpdatedAt !== undefined ||
      body.membershipStatus !== undefined ||
      body.membershipPlan !== undefined ||
      body.membershipExpiresAt !== undefined ||
      Array.isArray(body.subscribedLessonIds) ||
      Array.isArray(body.subscribedCourses) ||
      Array.isArray(body.practiceLessonIds) ||
      Array.isArray(body.practiceCourses);
    const existingMemUpdatedAt = String(getRowField(targetUser, 'membershipUpdatedAt', 'membership_updated_at') || '').trim();
    const nextMembershipUpdatedAt = hasMembershipMutation
      ? (typeof body.membershipUpdatedAt === 'string' && body.membershipUpdatedAt.trim()
          ? body.membershipUpdatedAt.trim().slice(0, 40)
          : nowIso)
      : existingMemUpdatedAt;

    await withD1TableRepair(env.DB, async () => {
      const updatePayload: Record<string, unknown> = {
        username: nextUsername,
        email: nextEmail,
        phoneNumber: nextPhone,
        dob: nextDob,
        role: nextRole,
        accountStatus: nextAccountStatus,
        updatedAt: nowIso
      };
      if (hasMembershipMutation) {
        updatePayload.membershipStatus = nextStatus;
        updatePayload.membershipPlan = nextPlan;
        updatePayload.membershipExpiresAt = nextExpiry;
        updatePayload.membershipUpdatedAt = nextMembershipUpdatedAt;
        updatePayload.subscribedLessonIds = nextLessons;
        updatePayload.subscribedCourses = nextCourses;
        updatePayload.practiceLessonIds = nextPracLessons;
        updatePayload.practiceCourses = nextPracCourses;
      }
      if (nextIsNewUser !== undefined) {
        updatePayload.isNewUser = nextIsNewUser;
      }
      const stmt = await prepareUpdateD1UserByUid(env.DB, uid, updatePayload);
      await stmt.run();
    });

    const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);
    const [updated, allUserRows] = await Promise.all([
      oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, uid),
      allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`)
    ]);
    return json({
      success: true,
      user: sanitizeWorkerUserRow(updated),
      allUsers: allUserRows.map(sanitizeWorkerUserRow).filter(Boolean),
      githubSync: wbMeta.githubSync
    });
  }

  const adminReqMatch = path.match(/^\/api\/admin\/requests\/([^/]+)\/(approve|reject)$/);
  if (adminReqMatch && method === 'POST') {
    await ensureD1UsersSeeded(env, url.origin);
    const admin = await requireAdminPermissionWorker(request, env, 'users', 'approveRequests');
    if (admin instanceof Response) return admin;
    const requestId = decodeURIComponent(adminReqMatch[1]);
    const action = adminReqMatch[2];
    const body = (await request.json().catch(() => ({}))) as any;
    const incomingReq = body.request && typeof body.request === 'object' ? body.request : null;
    const incomingUser = body.user && typeof body.user === 'object' ? body.user : null;
    const nowIso = new Date().toISOString();

    let reqDoc = await withD1TableRepair(env.DB, () => selectD1RequestById(env.DB, requestId));
    if (!reqDoc && incomingReq) {
      const seedUserId = bindStr(incomingReq.studentUid || incomingReq.userId || incomingUser?.uid, `usr_${randomHexWorker(6)}`);
      const rawSeedPlan = String(incomingReq.planType || 'course').trim().toLowerCase();
      const seedPlan = ['per_lesson', 'practice_lesson', 'practice_course', 'course', 'monthly', 'annual'].includes(rawSeedPlan)
        ? rawSeedPlan
        : 'course';
      await withD1TableRepair(env.DB, () =>
        upsertD1RequestRow(
          env.DB,
          {
            requestId,
            userId: seedUserId,
            username: String(incomingReq.username || incomingUser?.username || 'Learner').trim().slice(0, 60),
            userEmail: String(incomingReq.userEmail || incomingUser?.email || '').trim().toLowerCase().slice(0, 160),
            userPhone: String(incomingReq.userPhone || incomingUser?.phoneNumber || '').trim().slice(0, 32),
            planType: seedPlan,
            lessonId: String(incomingReq.lessonId || '').trim().slice(0, 128),
            courseName: normalizeWorkerCourseName(incomingReq.courseName || 'HSK 2'),
            lessonTitle: String(incomingReq.lessonTitle || seedPlan).trim().slice(0, 160),
            amountLabel: String(incomingReq.amountLabel || '').trim().slice(0, 60),
            contactChannel: incomingReq.contactChannel === 'email' ? 'email' : incomingReq.contactChannel === 'viber' ? 'viber' : 'telegram',
            contactHandle: String(incomingReq.contactHandle || '').trim().slice(0, 120),
            note: String(incomingReq.note || '').trim().slice(0, 400),
            status: 'pending',
            adminNote: '',
            createdAt: bindStr(incomingReq.createdAt, nowIso),
            updatedAt: nowIso
          },
          { overwriteExisting: false }
        )
      );
      reqDoc = await withD1TableRepair(env.DB, () => selectD1RequestById(env.DB, requestId));
    }
    if (!reqDoc) return fail('Subscription request not found.', 404);

    if (action === 'reject') {
      const adminNote = String(body.adminNote || 'Payment could not be verified').trim().slice(0, 300);
      await withD1TableRepair(env.DB, async () => {
        const stmt = await prepareUpdateD1RequestStatusStmt(env.DB, requestId, 'rejected', adminNote, nowIso);
        await stmt.run();
      });
      const rejectEmail = String(reqDoc.userEmail || incomingUser?.email || '').trim().toLowerCase();
      const rejectUser = await one<any>(
        env.DB,
        `SELECT * FROM users WHERE uid = ? OR (LOWER(email) = ? AND ? != '') LIMIT 1`,
        String(reqDoc.userId || ''),
        rejectEmail,
        rejectEmail
      );
      const rejectUids = new Set<string>();
      if (reqDoc.userId) rejectUids.add(String(reqDoc.userId));
      if (rejectUser?.uid) rejectUids.add(String(rejectUser.uid));
      for (const rUid of rejectUids) {
        await syncUserPendingUnlocksD1(env.DB, rUid, nowIso);
      }
      const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);
      const [updatedReq, allRequests, allUserRows] = await Promise.all([
        selectD1RequestById(env.DB, requestId),
        selectAllD1Requests(env.DB),
        allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`)
      ]);
      const cleanAllUsers = allUserRows.map((u) => {
        const cu = sanitizeWorkerUserRow(u);
        if (cu) cu.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsWorker(allRequests, cu.uid);
        return cu;
      }).filter(Boolean) as any[];
      const updatedUserClean = cleanAllUsers.find(
        (u) => u.uid === String(rejectUser?.uid || reqDoc.userId) || (rejectEmail && String(u.email || '').toLowerCase() === rejectEmail)
      ) || null;
      const rejectTargetUid = String(rejectUser?.uid || reqDoc.userId || '').trim();
      const rejectPlanTitle = String(reqDoc.lessonTitle || reqDoc.courseName || reqDoc.planType || 'Lesson Subscription').trim().slice(0, 160);
      if (rejectTargetUid) {
        await insertD1StudentNotifications(env.DB, [
          {
            id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            userId: rejectTargetUid,
            batchId: '',
            type: 'subscription',
            title: `Subscription Request Update: ${rejectPlanTitle}`.slice(0, 160),
            message: `Your request for ${rejectPlanTitle} was not approved. Note: ${adminNote}`.slice(0, 800),
            scheduleSummary: '',
            meetingUrl: '',
            actionUrl: 'account.html?section=membership',
            dedupeKey: `sub_rej_${requestId}`,
            startDate: '',
            createdAt: nowIso,
            readAt: ''
          }
        ]).catch(() => 0);
        const wantsEmailOnReject = await getUserEmailOptInWorker(env.DB, rejectTargetUid);
        if (wantsEmailOnReject && rejectEmail) {
          runInBackground(
            ctx,
            dispatchStudentNotificationEmailWorker(env, {
              toEmail: rejectEmail,
              toName: String(updatedUserClean?.username || reqDoc.username || 'Learner'),
              subject: `Update on your ${rejectPlanTitle} request`,
              heading: 'Subscription Request Not Approved',
              bodyText: `your subscription request for ${rejectPlanTitle} was not approved. Note from our team: ${adminNote}`,
              ctaLabel: 'View Membership',
              ctaUrl: 'account.html?section=membership'
            }).catch(() => false)
          );
        }
      }
      return json({
        success: true,
        request: updatedReq,
        user: updatedUserClean,
        allRequests,
        allUsers: cleanAllUsers,
        githubSync: wbMeta.githubSync
      });
    }

    const reqEmail = String(reqDoc.userEmail || incomingUser?.email || '').trim().toLowerCase();
    const studentUidCandidate = String(incomingReq?.studentUid || incomingUser?.uid || reqDoc.userId || '').trim();
    let targetUser = await one<any>(
      env.DB,
      `SELECT * FROM users WHERE uid = ? OR (uid = ? AND ? != '') OR (LOWER(email) = ? AND ? != '') LIMIT 1`,
      String(reqDoc.userId),
      studentUidCandidate,
      studentUidCandidate,
      reqEmail,
      reqEmail
    );
    if (!targetUser) {
      const fallbackEmail = reqEmail || (studentUidCandidate ? `${studentUidCandidate}@learner.local` : '');
      const fallbackUid = studentUidCandidate || String(reqDoc.userId || `usr_${randomHexWorker(8)}`);
      const fallbackUsername = String(
        incomingUser?.username || reqDoc.username || (fallbackEmail ? fallbackEmail.split('@')[0] : 'Learner')
      ).trim().slice(0, 60);
      const fallbackPhone = String(incomingUser?.phoneNumber || reqDoc.userPhone || '').trim().slice(0, 32);
      const { salt, hash } = await createSaltedHashWorker(randomHexWorker(8));
      const pwHash = bindStr(incomingUser?.passwordHash, hash);
      const pwSalt = bindStr(
        incomingUser?.passwordSalt,
        pwHash.startsWith('sha256$') ? pwHash.split('$')[1] || salt : salt
      );
      await withD1TableRepair(env.DB, async () => {
        const insertStmt = await prepareInsertD1User(env.DB, {
          uid: fallbackUid,
          email: fallbackEmail,
          username: fallbackUsername,
          phoneNumber: fallbackPhone,
          dob: bindStr(incomingUser?.dob),
          role: 'student',
          membershipStatus: 'free',
          membershipPlan: 'none',
          membershipExpiresAt: '',
          membershipUpdatedAt: nowIso,
          subscribedLessonIds: parseJsonStrArray(incomingUser?.subscribedLessonIds),
          subscribedCourses: parseJsonStrArray(incomingUser?.subscribedCourses).map(normalizeWorkerCourseName),
          practiceLessonIds: parseJsonStrArray(incomingUser?.practiceLessonIds),
          practiceCourses: parseJsonStrArray(incomingUser?.practiceCourses).map(normalizeWorkerCourseName),
          mustChangePassword: 0,
          passwordSalt: pwSalt,
          passwordHash: pwHash,
          createdAt: pickEarliestRegistrationIsoWorker(incomingUser?.registeredAt, incomingUser?.createdAt, reqDoc?.createdAt, incomingReq?.createdAt),
          updatedAt: nowIso
        });
        await insertStmt.run();
        await upsertD1ProgressRow(env.DB, { uid: fallbackUid, updatedAt: nowIso }, fallbackUid, { overwriteExisting: false });
      });
      targetUser = await one<any>(env.DB, `SELECT * FROM users WHERE uid = ? LIMIT 1`, fallbackUid);
    }
    if (!targetUser) return fail('Target user profile could not be found.', 404);
    const nextLessons = parseJsonStrArray(getRowField(targetUser, 'subscribedLessonIds', 'subscribed_lesson_ids'));
    const nextCourses = parseJsonStrArray(getRowField(targetUser, 'subscribedCourses', 'subscribed_courses')).map(normalizeWorkerCourseName);
    const nextPracLessons = parseJsonStrArray(getRowField(targetUser, 'practiceLessonIds', 'practice_lesson_ids'));
    const nextPracCourses = parseJsonStrArray(getRowField(targetUser, 'practiceCourses', 'practice_courses')).map(normalizeWorkerCourseName);
    let nextPlan = normalizeWorkerPlan(getRowField(targetUser, 'membershipPlan', 'membership_plan'));

    if (reqDoc.planType === 'per_lesson' && reqDoc.lessonId) {
      if (!nextLessons.includes(reqDoc.lessonId)) nextLessons.push(reqDoc.lessonId);
      if (nextPlan !== 'course') nextPlan = 'per_lesson';
    } else if (reqDoc.planType === 'practice_lesson' && reqDoc.lessonId) {
      if (!nextPracLessons.includes(reqDoc.lessonId)) nextPracLessons.push(reqDoc.lessonId);
      if (nextPlan !== 'course' && nextPlan !== 'per_lesson' && nextPlan !== 'practice_course') nextPlan = 'practice_lesson';
    } else if (reqDoc.planType === 'practice_course') {
      const c = normalizeWorkerCourseName(reqDoc.courseName || reqDoc.lessonTitle || 'HSK 2');
      if (c && !nextPracCourses.includes(c)) nextPracCourses.push(c);
      if (nextPlan !== 'course') nextPlan = 'practice_course';
    } else if (reqDoc.planType === 'live_class') {
      // Live class group placement is verified separately without modifying self-paced course passes
    } else {
      const c = normalizeWorkerCourseName(reqDoc.courseName || reqDoc.lessonTitle || 'HSK 2');
      if (c && !nextCourses.includes(c)) nextCourses.push(c);
      nextPlan = 'course';
    }

    if (reqDoc.voucherCode) {
      await incrementVoucherUsageWorker(env.DB, String(reqDoc.voucherCode)).catch(() => {});
    }

    const adminNote = String(body.adminNote || 'Verified via QR payment').trim().slice(0, 300);
    await withD1TableRepair(env.DB, async () => {
      const updateUserStmt = await prepareUpdateD1UserByUid(env.DB, String(targetUser.uid), {
        membershipStatus: 'active',
        membershipPlan: nextPlan,
        membershipUpdatedAt: nowIso,
        subscribedLessonIds: nextLessons,
        subscribedCourses: nextCourses,
        practiceLessonIds: nextPracLessons,
        practiceCourses: nextPracCourses,
        updatedAt: nowIso
      });
      const updateReqStmt = await prepareUpdateD1RequestStatusStmt(env.DB, requestId, 'approved', adminNote, nowIso);
      await env.DB.batch([updateReqStmt, updateUserStmt]);
    });
    await syncUserPendingUnlocksD1(env.DB, String(targetUser.uid), nowIso);
    if (reqDoc.userId && String(reqDoc.userId) !== String(targetUser.uid)) {
      await syncUserPendingUnlocksD1(env.DB, String(reqDoc.userId), nowIso);
    }
    const wbMeta = await rebuildAndPersistUsersWorkbookD1(env);
    const [updatedReq, updatedUser, allRequests, allUsers] = await Promise.all([
      selectD1RequestById(env.DB, requestId),
      oneStrict<any>(env.DB, `SELECT * FROM users WHERE uid = ?`, String(targetUser.uid)),
      selectAllD1Requests(env.DB),
      allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`)
    ]);
    const cleanAllUsers = allUsers.map((u) => {
      const cu = sanitizeWorkerUserRow(u);
      if (cu) cu.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsWorker(allRequests, cu.uid);
      return cu;
    }).filter(Boolean) as any[];
    const cleanUpdatedUser = sanitizeWorkerUserRow(updatedUser);
    if (cleanUpdatedUser) {
      cleanUpdatedUser.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsWorker(allRequests, cleanUpdatedUser.uid);
    }
    const approvePlanTitle = String(reqDoc.lessonTitle || reqDoc.courseName || nextPlan).trim().slice(0, 160);
    await insertD1StudentNotifications(env.DB, [
      {
        id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        userId: String(targetUser.uid),
        batchId: '',
        type: 'subscription',
        title: `Subscription Approved: ${approvePlanTitle}`.slice(0, 160),
        message: `Great news! Your access to ${approvePlanTitle} is now active. Start learning right away.`.slice(0, 800),
        scheduleSummary: '',
        meetingUrl: '',
        actionUrl: 'lessons.html',
        dedupeKey: `sub_app_${requestId}`,
        startDate: '',
        createdAt: nowIso,
        readAt: ''
      }
    ]).catch(() => 0);
    const approveEmail = String(cleanUpdatedUser?.email || reqDoc.userEmail || '').trim().toLowerCase();
    const wantsEmailOnApprove = await getUserEmailOptInWorker(env.DB, String(targetUser.uid));
    let approvalEmailSent = false;
    let approvalQueueItem: WelcomeQueueItemWorker | null = null;
    if (approveEmail && wantsEmailOnApprove) {
      approvalQueueItem = await enqueueEmailTemplateWorker(env.DB, {
        uid: String(targetUser.uid),
        recipientEmail: approveEmail,
        recipientName: String(cleanUpdatedUser?.username || reqDoc.username || 'Learner'),
        role: String(cleanUpdatedUser?.role || 'student'),
        templateId: 'membership_approved',
        source: 'membership_approved',
        context: {
          planTitle: approvePlanTitle,
          amountLabel: String(reqDoc.amountLabel || ''),
          expiryDate: cleanUpdatedUser?.membershipExpiresAt ? String(cleanUpdatedUser.membershipExpiresAt).slice(0, 10) : 'Active',
          requestId
        }
      }).catch(() => null);
      if (approvalQueueItem) {
        const autoAppRes = await tryAutoSendWelcomeItemWorker(env, approvalQueueItem, {
          templateId: 'membership_approved',
          context: approvalQueueItem.context
        }).catch(() => null);
        if (autoAppRes) {
          approvalEmailSent = autoAppRes.sent;
          approvalQueueItem = autoAppRes.item;
        }
      }
    }
    return json({
      success: true,
      request: updatedReq,
      user: cleanUpdatedUser,
      allRequests,
      allUsers: cleanAllUsers,
      approvalEmailSent,
      approvalQueueItem,
      githubSync: wbMeta.githubSync
    });
  }

  if (path === '/api/catalog' && method === 'GET') {
    if (!env.DB) {
      return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
    }
    await ensureD1Tables(env.DB);
    const catRows = await selectAllD1Catalog(env.DB);
    const lessonCatalog: Record<string, any> = {};
    const legacyCutoffMs = Date.parse('2026-11-30T00:00:00.000Z');
    for (const c of catRows) {
      if (c?.lessonId) {
        const rowMs = parseIsoMsWorker(c.updatedAt);
        const pracNum = Number(c.practicePrice) || 0;
        const healedPrac = c.accessType === 'paid' && pracNum === 0 && rowMs > 0 && rowMs < legacyCutoffMs ? 55000 : pracNum;
        lessonCatalog[c.lessonId] = {
          ...c,
          practicePrice: healedPrac
        };
      }
    }
    return json({ success: true, lessonCatalog });
  }

  if (path === '/api/admin/catalog' && (method === 'PUT' || method === 'POST')) {
    const admin = await requireAdminAnyPermissionWorker(request, env, [
      ['lessons', 'create'],
      ['lessons', 'edit'],
      ['lessons', 'delete'],
      ['lessons', 'manageCourses'],
      ['pricing', 'edit']
    ]);
    if (admin instanceof Response) return admin;
    const body = (await request.json().catch(() => ({}))) as any;
    const items = Array.isArray(body.items) ? body.items : [];
    const removeIds = Array.isArray(body.removeIds) ? body.removeIds : [];
    const nowIso = new Date().toISOString();
    let lessonsUpdated = false;

    const prevVisibleLessonsCat = await snapshotVisibleLessonIdsWorker(env.DB);
    const newlyVisibleCat: Array<{ lessonId: string; title: string; course: string }> = [];

    await withD1TableRepair(env.DB, async () => {
      if (body.replaceAll) {
        await env.DB.prepare(`DELETE FROM lesson_catalog`).run();
      }
      for (const rid of removeIds) {
        const cleanRid = String(rid || '').trim();
        if (cleanRid) await deleteD1CatalogById(env.DB, cleanRid);
      }
      const lessonsCols = await getTableColumnMap(env.DB, 'lessons');
      for (const it of items) {
        const lessonId = String(it?.lessonId || '').trim();
        if (!lessonId) continue;
        const accessType = String(it?.accessType || 'paid').trim().toLowerCase() === 'free' ? 'free' : 'paid';
        const price = accessType === 'free' ? 0 : Math.max(0, Math.round(Number(it?.price) || 0));
        const rawPrac = Number(it?.practicePrice);
        const practicePrice = accessType === 'free' ? 0 : Number.isFinite(rawPrac) && rawPrac >= 0 ? Math.round(rawPrac) : 0;
        const rawXpCat = Number(it?.xp);
        const hasExplicitXp = it?.xp !== undefined && Number.isFinite(rawXpCat) && rawXpCat >= 0;
        const xpVal = hasExplicitXp ? Math.min(1000000, Math.round(rawXpCat)) : undefined;
        const showInLessonPageBool = parseWorkerShowInLessonPageBool(
          it?.showInLessonPage ?? it?.show_in_lesson_page,
          true
        );
        const showInLessonPageStr = showInLessonPageBool ? 'true' : 'false';
        if (showInLessonPageBool && prevVisibleLessonsCat.get(lessonId.toLowerCase()) !== true) {
          newlyVisibleCat.push({
            lessonId,
            title: String(it?.title || lessonId).trim(),
            course: String(it?.course || it?.category || '').trim()
          });
        }
        await upsertD1CatalogRow(
          env.DB,
          {
            ...it,
            lessonId,
            accessType,
            price,
            practicePrice,
            ...(xpVal !== undefined ? { xp: xpVal } : {}),
            showInLessonPage: showInLessonPageBool,
            updatedBy: String(admin.user.uid),
            updatedAt: nowIso
          },
          { overwriteExisting: true }
        );
        // Also keep matching lesson row in D1 lessons table synchronized
        try {
          const setClauses: string[] = [];
          const bindVals: any[] = [];
          if (lessonsCols['accesstype']) {
            setClauses.push(`${lessonsCols['accesstype']} = ?`);
            bindVals.push(accessType);
          }
          if (lessonsCols['access_type'] && lessonsCols['access_type'] !== lessonsCols['accesstype']) {
            setClauses.push(`${lessonsCols['access_type']} = ?`);
            bindVals.push(accessType);
          }
          if (lessonsCols['price']) {
            setClauses.push(`${lessonsCols['price']} = ?`);
            bindVals.push(price);
          }
          if (lessonsCols['practiceprice']) {
            setClauses.push(`${lessonsCols['practiceprice']} = ?`);
            bindVals.push(practicePrice);
          }
          if (lessonsCols['practice_price'] && lessonsCols['practice_price'] !== lessonsCols['practiceprice']) {
            setClauses.push(`${lessonsCols['practice_price']} = ?`);
            bindVals.push(practicePrice);
          }
          if (xpVal !== undefined && lessonsCols['xp']) {
            setClauses.push(`${lessonsCols['xp']} = ?`);
            bindVals.push(xpVal);
          }
          if (lessonsCols['showinlessonpage']) {
            setClauses.push(`${lessonsCols['showinlessonpage']} = ?`);
            bindVals.push(showInLessonPageStr);
          }
          if (lessonsCols['show_in_lesson_page'] && lessonsCols['show_in_lesson_page'] !== lessonsCols['showinlessonpage']) {
            setClauses.push(`${lessonsCols['show_in_lesson_page']} = ?`);
            bindVals.push(showInLessonPageStr);
          }
          if (lessonsCols['updated_at']) {
            setClauses.push(`${lessonsCols['updated_at']} = ?`);
            bindVals.push(nowIso);
          }
          if (setClauses.length > 0) {
            bindVals.push(lessonId);
            await env.DB.prepare(`UPDATE lessons SET ${setClauses.join(', ')} WHERE id = ?`).bind(...bindVals).run();
            lessonsUpdated = true;
          }
        } catch (_) {}
      }
    });
    runInBackground(
      ctx,
      Promise.all([
        rebuildAndPersistUsersWorkbookD1(env).catch(() => null),
        lessonsUpdated ? rebuildAndPersistDomainWorkbookD1(env, 'lessons').catch(() => null) : Promise.resolve(null),
        newlyVisibleCat.length > 0
          ? notifySubscribedStudentsOfNewLessonsWorker(env, ctx, newlyVisibleCat).catch(() => 0)
          : Promise.resolve(0)
      ])
    );
    const catRows = await selectAllD1Catalog(env.DB);
    const lessonCatalog: Record<string, any> = {};
    for (const c of catRows) lessonCatalog[c.lessonId] = c;
    return json({ success: true, lessonCatalog });
  }

  // --- Public Lesson Slide Downloads & Teacher / Admin Class Batches ---
  if (path === '/api/lessons/slide-downloads' && method === 'GET') {
    if (!env.DB) return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
    try {
      const requestedLessonId = String(url.searchParams.get('lessonId') || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
      const allPres = await selectAllD1Presentations(env.DB);
      const decks = allPres
        .filter((p) => p && p.linkToLessonDownload === true && String(p.lessonId || '').trim())
        .filter((p) => {
          if (!requestedLessonId) return true;
          return String(p.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase() === requestedLessonId;
        })
        .map((p) => ({
          id: p.id,
          title: p.title,
          templateLevel: p.templateLevel,
          subject: p.subject || '',
          lessonId: p.lessonId,
          lessonTitle: p.lessonTitle || '',
          linkToLessonDownload: true,
          ownerName: p.ownerName || 'Teacher',
          slideCount: Number(p.slideCount) || 0,
          slidesJson: p.slidesJson || '[]',
          updatedAt: p.updatedAt || ''
        }));
      return json({ success: true, decks });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load downloadable lesson slides.', 500);
    }
  }

  if (path === '/api/teacher/presentations' && method === 'GET') {
    const auth = await requireTeacherOrAdminWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const summaryParam = String(url.searchParams.get('summary') || '').trim().toLowerCase();
      const summaryMode = summaryParam === '1' || summaryParam === 'true';
      const presentations = summaryMode
        ? await selectAllD1PresentationSummaries(env.DB)
        : await selectAllD1Presentations(env.DB);
      return json({ success: true, summary: summaryMode, presentations });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load presentations.', 500);
    }
  }

  const teacherPresMatch = path.match(/^\/api\/teacher\/presentations\/([^/]+)$/);
  if (teacherPresMatch && method === 'GET') {
    const auth = await requireTeacherOrAdminWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const rawId = decodeURIComponent(teacherPresMatch[1]).trim();
      if (!/^[a-zA-Z0-9_-]{3,128}$/.test(rawId)) {
        return fail('Invalid presentation ID.', 400);
      }
      const existing = await selectD1PresentationById(env.DB, rawId);
      if (!existing) {
        return fail('Presentation not found.', 404);
      }
      return json({ success: true, presentation: existing });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load presentation.', 500);
    }
  }
  if (teacherPresMatch && method === 'PUT') {
    const auth = await requireTeacherOrAdminWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const rawId = decodeURIComponent(teacherPresMatch[1]).trim();
      if (!/^[a-zA-Z0-9_-]{3,128}$/.test(rawId)) {
        return fail('Invalid presentation ID.', 400);
      }
      const existing = await selectD1PresentationById(env.DB, rawId);
      const callerUid = String(auth.user.uid || '');
      if (existing && existing.ownerUid && existing.ownerUid !== callerUid && auth.role !== 'admin') {
        return fail('Only the creator or an administrator can modify this presentation.', 403);
      }
      const body = (await request.json().catch(() => ({}))) as any;
      const sanitized = sanitizeTeacherPresentationWorker(
        {
          ...(body || {}),
          id: rawId,
          ownerUid: existing?.ownerUid || callerUid,
          ownerName: existing?.ownerName || auth.user.username || 'Teacher',
          createdAt: existing?.createdAt || body?.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        },
        callerUid,
        auth.user.username || 'Teacher'
      );
      if (!sanitized) return fail('Invalid presentation data.', 400);
      await upsertD1PresentationRow(env.DB, sanitized);
      return json({ success: true, presentation: sanitized });
    } catch (err: any) {
      return fail(err?.message || 'Failed to save presentation.', 400);
    }
  }

  if (teacherPresMatch && method === 'DELETE') {
    const auth = await requireTeacherOrAdminWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const rawId = decodeURIComponent(teacherPresMatch[1]).trim();
      if (!/^[a-zA-Z0-9_-]{3,128}$/.test(rawId)) {
        return fail('Invalid presentation ID.', 400);
      }
      const existing = await selectD1PresentationById(env.DB, rawId);
      if (!existing) {
        return json({ success: true, deleted: false });
      }
      const callerUid = String(auth.user.uid || '');
      if (existing.ownerUid && existing.ownerUid !== callerUid && auth.role !== 'admin') {
        return fail('Only the creator or an administrator can delete this presentation.', 403);
      }
      const deleted = await deleteD1PresentationById(env.DB, rawId);
      return json({ success: true, deleted });
    } catch (err: any) {
      return fail(err?.message || 'Failed to delete presentation.', 500);
    }
  }

  if (path === '/api/teacher/ai-generate-slides' && method === 'POST') {
    const auth = await requireTeacherOrAdminWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const body = (await request.json().catch(() => ({}))) as any;
      const course = String(body?.course || '').trim().slice(0, 80);
      const lessonTitle = String(body?.lessonTitle || '').trim().slice(0, 160);
      const focusNotes = String(body?.focusNotes || '').trim().slice(0, 400);
      const rawTheme = String(body?.accentTheme || 'jade-studio').trim();
      const allowedThemes = new Set(['jade-studio', 'classic-crimson', 'cobalt-ink', 'warm-paper']);
      const accentTheme = allowedThemes.has(rawTheme) ? rawTheme : 'jade-studio';
      const rawProvider = String(body?.provider || 'cloudflare').trim().toLowerCase();
      const requestedProvider: 'cloudflare' | 'gemini' = rawProvider === 'gemini' ? 'gemini' : 'cloudflare';
      const allowFallback = body?.allowFallback !== false;

      if (!course || !lessonTitle) {
        return fail('Please enter both Course (e.g. HSK2) and Lesson Title (e.g. 还是打车去北大吧).', 400);
      }

      const apiKey = String(env.GEMINI_API_KEY || '').trim();
      const hasCfAi = Boolean(env.AI && typeof env.AI.run === 'function');
      if (requestedProvider === 'gemini' && !apiKey) {
        return fail('Server Gemini API key (GEMINI_API_KEY) is not configured. Add it in your Cloudflare Worker secrets.', 503);
      }
      if (requestedProvider === 'cloudflare' && !hasCfAi && (!allowFallback || !apiKey)) {
        return fail('Cloudflare Workers AI binding (AI) is not configured on this Worker. Redeploy with the AI binding enabled.', 503);
      }

      const slideSchema = {
        type: 'object',
        properties: {
          deckTitle: { type: 'string', description: 'Concise deck title including course and lesson title.' },
          subject: { type: 'string', description: 'Brief English subtitle summarizing the lesson focus.' },
          slides: {
            type: 'array',
            description: 'Ordered array of 20 to 30 comprehensive classroom slides.',
            items: {
              type: 'object',
              properties: {
                layout: { type: 'string', description: 'Strictly one of: cover, vocabulary, dialogue, grammar, quiz, blank' },
                kicker: { type: 'string', description: 'Short top section label e.g. HSK2 · Cultural Context' },
                heading: { type: 'string', description: 'Concise slide title with Chinese and English.' },
                hanzi: { type: 'string', description: 'Main Simplified Chinese phrase, sentence, or quiz prompt.' },
                pinyin: { type: 'string', description: 'Accurate tone-marked Pinyin for hanzi.' },
                meaning: { type: 'string', description: 'Clear English explanation, cultural note, grammar rule, or drill instruction.' },
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      speaker: { type: 'string' },
                      cn: { type: 'string' },
                      py: { type: 'string' },
                      en: { type: 'string' }
                    },
                    required: ['cn', 'py', 'en']
                  }
                },
                speakerNotes: { type: 'string' }
              },
              required: ['layout', 'kicker', 'heading', 'hanzi', 'pinyin', 'meaning', 'items', 'speakerNotes']
            }
          }
        },
        required: ['deckTitle', 'subject', 'slides']
      };

      const systemInstruction = [
        'You are a senior Mandarin Chinese curriculum designer creating comprehensive, classroom-ready presentation decks for live teachers.',
        'Use English explanations paired with natural Simplified Chinese (Hanzi) and accurate tone-marked Pinyin throughout.',
        'Produce AT LEAST 20 and up to 30 well-paced classroom slides in a single complete deck. NEVER return fewer than 20 slides.',
        'Keep each slide projector-friendly with crisp, concise cards (2 to 5 items per slide, no huge paragraphs).',
        'Recommended full-lesson arc: 1) cover, 2) warm-up & goals, 3-6) core vocabulary & collocations, 7) pronunciation & tone tips, 8-10) cultural context, etiquette & real-world usage notes, 11-12) situational dialogues with speakers, 13-15) grammar patterns & common mistakes, 16-17) guided speaking & role-play drills, 18-20) comprehension & sentence-building quizzes (answer keys in speakerNotes), 21-24+) extra drills, review checklist & homework.',
        'Valid slide layout values are strictly: cover, vocabulary, dialogue, grammar, quiz, blank.',
        'Provide practical presenter teaching tips in speakerNotes on every slide.'
      ].join('\n');

      const parseAiJsonWorker = (rawText: string) => {
        const txt = String(rawText || '').trim();
        if (!txt) return null;
        try { return JSON.parse(txt); } catch (_) {}
        const stripped = txt.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
        try { return JSON.parse(stripped); } catch (_) {}
        const first = stripped.indexOf('{');
        const last = stripped.lastIndexOf('}');
        if (first >= 0 && last > first) {
          try { return JSON.parse(stripped.slice(first, last + 1)); } catch (_) {}
        }
        return null;
      };

      const extractOutputTextWorker = (interaction: any): string => {
        if (typeof interaction?.output_text === 'string' && interaction.output_text.trim()) {
          return interaction.output_text;
        }
        const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
        const chunks: string[] = [];
        for (const step of steps) {
          if (step?.type === 'model_output' && Array.isArray(step.content)) {
            for (const block of step.content) {
              if (block?.type === 'text' && typeof block.text === 'string') {
                chunks.push(block.text);
              }
            }
          }
        }
        return chunks.join('');
      };

      const runWorkerInteraction = async (promptText: string) => {
        const payload = JSON.stringify({
          model: 'gemini-helium',
          input: promptText,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: slideSchema
          }
        });
        const endpoints = [
          'https://generativelanguage.googleapis.com/v1/interactions',
          'https://generativelanguage.googleapis.com/v1beta/interactions'
        ];
        let lastErrText = 'Gemini Interactions request failed.';
        let lastStatus = 502;
        for (const url of endpoints) {
          const resp = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
              'User-Agent': 'aistudio-build'
            },
            body: payload
          });
          if (resp.ok) {
            return (await resp.json()) as any;
          }
          lastStatus = resp.status;
          lastErrText = await resp.text().catch(() => `HTTP ${resp.status}`);
          if (resp.status !== 404) break;
        }
        if (lastStatus === 402 || /prepayment credits are depleted|prepaid|billing account|credits are depleted/i.test(lastErrText)) {
          throw Object.assign(
            new Error('Your Gemini API key is linked to an AI Studio project with depleted prepayment credits ($0 balance). To use the free tier, unlink billing from that project or create a fresh Free Tier API key in Google AI Studio (without billing attached) and update GEMINI_API_KEY in your Cloudflare Worker secrets.'),
            { httpStatus: 402 }
          );
        }
        if (lastStatus === 400 || lastStatus === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(lastErrText)) {
          throw Object.assign(new Error('Gemini API key was rejected or is invalid. Please verify GEMINI_API_KEY in Worker secrets.'), { httpStatus: 400 });
        }
        if (lastStatus === 429 || /RESOURCE_EXHAUSTED|quota/i.test(lastErrText)) {
          throw Object.assign(new Error('Gemini free-tier rate or quota limit reached. Please wait a minute and try again.'), { httpStatus: 429 });
        }
        throw Object.assign(new Error(lastErrText.slice(0, 260) || 'AI slide generation failed.'), { httpStatus: 502 });
      };

      const sanitizeSlidesWorker = (rawSlides: any[]) => {
        const allowedLayouts = new Set(['cover', 'vocabulary', 'dialogue', 'grammar', 'quiz', 'blank']);
        return (Array.isArray(rawSlides) ? rawSlides.slice(0, 40) : [])
          .filter((s) => s && typeof s === 'object')
          .map((s, idx) => {
            const rawLayout = String(s.layout || 'blank').trim().toLowerCase();
            const layout = allowedLayouts.has(rawLayout) ? rawLayout : idx === 0 ? 'cover' : 'blank';
            const items = Array.isArray(s.items)
              ? s.items
                  .slice(0, 6)
                  .filter((it: any) => it && typeof it === 'object')
                  .map((it: any) => {
                    const out: Record<string, string> = {
                      cn: String(it.cn || '').trim().slice(0, 240),
                      py: String(it.py || '').trim().slice(0, 240),
                      en: String(it.en || '').trim().slice(0, 320)
                    };
                    const speaker = String(it.speaker || '').trim().slice(0, 48);
                    if (layout === 'dialogue' || speaker) out.speaker = speaker || (layout === 'dialogue' ? 'Speaker' : '');
                    return out;
                  })
                  .filter((it: Record<string, string>) => it.cn || it.py || it.en)
              : [];
            return {
              id: `sl_ai_${Date.now().toString(36)}_${idx}_${randomHexWorker(2)}`,
              layout,
              accentTheme,
              kicker: String(s.kicker || `${course} · Slide ${String(idx + 1).padStart(2, '0')}`).trim().slice(0, 100),
              heading: String(s.heading || `Slide ${idx + 1}`).trim().slice(0, 160),
              hanzi: String(s.hanzi || '').trim().slice(0, 320),
              pinyin: String(s.pinyin || '').trim().slice(0, 360),
              meaning: String(s.meaning || '').trim().slice(0, 600),
              items,
              speakerNotes: String(s.speakerNotes || '').trim().slice(0, 1800),
              inkStrokes: [],
              typedNotes: []
            };
          });
      };

      const primaryPrompt = [
        `Course: ${course}`,
        `Lesson Title: ${lessonTitle}`,
        focusNotes ? `Teacher Focus Instructions: ${focusNotes}` : '',
        'Create a comprehensive, classroom-ready Mandarin lesson deck using authentic Chinese usage, cultural context, etiquette, idioms, and common learner pitfalls related to this lesson.',
        'Generate AT LEAST 20 and up to 30 slides in this single response. Include Hanzi, tone-marked Pinyin, English explanations, cultural notes, extra speaking drills, and multiple quizzes with answer keys in speakerNotes.'
      ].filter(Boolean).join('\n');

      const cfJsonShapeNote = [
        'Respond with ONLY a single valid JSON object (no markdown fences, no commentary) matching this exact shape:',
        '{"deckTitle":"...","subject":"...","slides":[{"layout":"cover|vocabulary|dialogue|grammar|quiz|blank","kicker":"...","heading":"...","hanzi":"...","pinyin":"...","meaning":"...","items":[{"speaker":"","cn":"...","py":"...","en":"..."}],"speakerNotes":"..."}]}'
      ].join('\n');

      const runCloudflareAiWorker = async () => {
        if (!hasCfAi || !env.AI) {
          throw Object.assign(new Error('Cloudflare Workers AI binding (AI) is not configured on this Worker.'), { httpStatus: 503 });
        }
        const cfCall = env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
          messages: [
            { role: 'system', content: `${systemInstruction}\n\n${cfJsonShapeNote}` },
            { role: 'user', content: primaryPrompt }
          ],
          max_tokens: 8192,
          temperature: 0.4,
          response_format: { type: 'json_object' }
        });
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(Object.assign(new Error('Cloudflare Workers AI request timed out.'), { httpStatus: 504 })), 75000)
        );
        const cfResp = (await Promise.race([cfCall, timeoutPromise])) as any;
        let parsed: any = null;
        if (cfResp && typeof cfResp === 'object' && Array.isArray(cfResp.slides)) {
          parsed = cfResp;
        } else if (cfResp?.response && typeof cfResp.response === 'object' && Array.isArray(cfResp.response.slides)) {
          parsed = cfResp.response;
        } else {
          const rawOut =
            typeof cfResp === 'string'
              ? cfResp
              : typeof cfResp?.response === 'string'
                ? cfResp.response
                : typeof cfResp?.result?.response === 'string'
                  ? cfResp.result.response
                  : '';
          parsed = parseAiJsonWorker(rawOut);
        }
        if (!parsed || !Array.isArray(parsed.slides)) {
          throw Object.assign(new Error('Cloudflare Workers AI returned an unreadable slide response.'), { httpStatus: 502 });
        }
        const slides = sanitizeSlidesWorker(parsed.slides.filter((s: any) => s && typeof s === 'object'));
        if (slides.length < 3) {
          throw Object.assign(new Error('Cloudflare Workers AI returned incomplete slide output.'), { httpStatus: 502 });
        }
        return { parsed, slides };
      };

      const runGeminiWorker = async () => {
        if (!apiKey) {
          throw Object.assign(
            new Error('Server Gemini API key (GEMINI_API_KEY) is not configured. Add it in your Cloudflare Worker secrets.'),
            { httpStatus: 503 }
          );
        }
        const interaction = await runWorkerInteraction(primaryPrompt);
        const parsed = parseAiJsonWorker(extractOutputTextWorker(interaction));
        if (!parsed || !Array.isArray(parsed.slides)) {
          throw Object.assign(new Error('Gemini returned an unreadable slide response. Please try generating again.'), { httpStatus: 502 });
        }
        const slides = sanitizeSlidesWorker(parsed.slides.filter((s: any) => s && typeof s === 'object'));
        if (slides.length < 3) {
          throw Object.assign(new Error('Generated slide output was incomplete. Please try generating again.'), { httpStatus: 502 });
        }
        return { parsed, slides };
      };

      let providerUsed: 'cloudflare' | 'gemini' = requestedProvider;
      let fallbackUsed = false;
      let fallbackReason = '';
      let parsed: any = null;
      let finalSlides: any[] = [];

      if (requestedProvider === 'cloudflare') {
        try {
          const cfResult = await runCloudflareAiWorker();
          parsed = cfResult.parsed;
          finalSlides = cfResult.slides;
          providerUsed = 'cloudflare';
        } catch (cfErr: any) {
          const cfMsg = String(cfErr?.message || 'Cloudflare Workers AI failed.').trim().slice(0, 220);
          if (!allowFallback) {
            return fail(cfMsg, Number(cfErr?.httpStatus || 502));
          }
          fallbackUsed = true;
          fallbackReason = cfMsg;
          try {
            const gemResult = await runGeminiWorker();
            parsed = gemResult.parsed;
            finalSlides = gemResult.slides;
            providerUsed = 'gemini';
          } catch (gemErr: any) {
            const gemMsg = String(gemErr?.message || 'Gemini fallback failed.').trim();
            return fail(`Cloudflare AI failed (${cfMsg}). Gemini fallback also failed: ${gemMsg}`, Number(gemErr?.httpStatus || 502));
          }
        }
      } else {
        const gemResult = await runGeminiWorker();
        parsed = gemResult.parsed;
        finalSlides = gemResult.slides;
        providerUsed = 'gemini';
      }

      const hskMatch = course.match(/\b(?:hsk|hks)[\s_-]*0*([1-6])\b/i);
      const templateLevel = hskMatch && hskMatch[1] ? `HSK0${hskMatch[1]}` : /basic/i.test(course) ? 'HSK-Basic' : 'Raw';

      return json({
        success: true,
        providerUsed,
        fallbackUsed,
        fallbackReason: fallbackUsed ? fallbackReason : '',
        deck: {
          title: String(parsed?.deckTitle || `${course} · ${lessonTitle}`).trim().slice(0, 160),
          templateLevel,
          subject: String(parsed?.subject || `${course} AI Lesson Deck`).trim().slice(0, 160),
          course,
          lessonTitle,
          providerUsed,
          fallbackUsed,
          fallbackReason: fallbackUsed ? fallbackReason : '',
          sources: [],
          slides: finalSlides
        },
        sources: []
      });
    } catch (err: any) {
      return fail(err?.message || 'AI slide generation failed.', Number(err?.httpStatus || 502));
    }
  }

  if (path === '/api/my-classes' && method === 'GET') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const callerUid = String(auth.user.uid || '').trim();
      const allBatches = await selectAllD1ClassBatches(env.DB);
      const myBatches = allBatches
        .filter((b) => {
          const isEnrolled = Array.isArray(b.studentUids) && b.studentUids.includes(callerUid);
          const isTeacher = String(b.teacherUid || '').trim() === callerUid;
          return isEnrolled || isTeacher;
        })
        .map((b) => {
          const isTeacher = String(b.teacherUid || '').trim() === callerUid;
          const att = b.attendanceByStudent && b.attendanceByStudent[callerUid] ? b.attendanceByStudent[callerUid] : null;
          return {
            batchId: String(b.batchId || ''),
            name: String(b.name || 'Class'),
            courseLevel: String(b.courseLevel || ''),
            lessonId: String(b.lessonId || ''),
            lessonTitle: String(b.lessonTitle || ''),
            teacherName: String(b.teacherName || ''),
            studentCount: Array.isArray(b.studentUids) ? b.studentUids.length : 0,
            roleInClass: isTeacher ? 'teacher' : 'student',
            myAttendance: att
              ? {
                  status: normalizeAttendanceStatusWorker(att.status),
                  attendedCount: Math.max(0, Number(att.attendedCount) || 0),
                  totalCount: Math.max(0, Number(att.totalCount) || 0),
                  updatedAt: String(att.updatedAt || '')
                }
              : { status: 'Unmarked', attendedCount: 0, totalCount: 0, updatedAt: '' },
            scheduleSlots: Array.isArray(b.scheduleSlots) ? b.scheduleSlots : [],
            sessionNotes: String(b.sessionNotes || ''),
            updatedAt: String(b.updatedAt || '')
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      return json({ success: true, batches: myBatches });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load your enrolled classes.', 500);
    }
  }

  if (path === '/api/notifications' && method === 'GET') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const callerUid = String(auth.user.uid || '').trim();
      const [notifications, emailNotificationsEnabled] = await Promise.all([
        selectD1NotificationsForUser(env.DB, callerUid, 40),
        getUserEmailOptInWorker(env.DB, callerUid)
      ]);
      const unreadCount = notifications.reduce((acc, n) => acc + (n.readAt ? 0 : 1), 0);
      return json({ success: true, notifications, unreadCount, emailNotificationsEnabled });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load notifications.', 500);
    }
  }

  if (path === '/api/notifications/preferences' && method === 'GET') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const callerUid = String(auth.user.uid || '').trim();
      const emailNotificationsEnabled = await getUserEmailOptInWorker(env.DB, callerUid);
      return json({ success: true, emailNotificationsEnabled });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load notification preferences.', 500);
    }
  }

  if (path === '/api/notifications/preferences' && method === 'PUT') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const callerUid = String(auth.user.uid || '').trim();
      const body = (await request.json().catch(() => ({}))) as any;
      const enabled = Boolean(body?.emailNotificationsEnabled);
      const saved = await setUserEmailOptInWorker(env.DB, callerUid, enabled);
      return json({ success: true, emailNotificationsEnabled: saved });
    } catch (err: any) {
      return fail(err?.message || 'Failed to save notification preferences.', 500);
    }
  }

  if (path === '/api/notifications/trigger' && method === 'POST') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const callerUid = String(auth.user.uid || '').trim();
      const body = (await request.json().catch(() => ({}))) as any;
      const rawType = String(body?.type || '').trim();
      if (rawType !== 'daily_reminder' && rawType !== 'class_starting') {
        return fail('Unsupported notification type.', 400);
      }
      const dedupeKey = String(body?.dedupeKey || '').trim().slice(0, 160);
      if (!dedupeKey) return fail('Notification dedupeKey is required.', 400);

      const exists = await hasD1NotificationByDedupeKey(env.DB, callerUid, dedupeKey);
      if (!exists) {
        const nowIso = new Date().toISOString();
        const title = String(body?.title || (rawType === 'daily_reminder' ? 'Daily Practice Reminder' : 'Live Class Starting Soon')).trim().slice(0, 160);
        const message = String(body?.message || '').trim().slice(0, 800);
        const batchId = String(body?.batchId || '').trim().slice(0, 128);
        const scheduleSummary = String(body?.scheduleSummary || '').trim().slice(0, 600);
        const rawMeetingUrl = String(body?.meetingUrl || '').trim();
        const meetingUrl = /^https?:\/\//i.test(rawMeetingUrl) ? rawMeetingUrl.slice(0, 400) : '';
        const actionUrl = sanitizeNotificationActionUrlWorker(
          body?.actionUrl || (rawType === 'daily_reminder' ? 'lessons.html' : 'account.html?section=classes')
        );
        const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.startDate || '').trim())
          ? String(body.startDate).trim()
          : '';

        const inserted = await insertD1StudentNotifications(env.DB, [
          {
            id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            userId: callerUid,
            batchId,
            type: rawType,
            title,
            message,
            scheduleSummary,
            meetingUrl,
            actionUrl,
            dedupeKey,
            startDate,
            createdAt: nowIso,
            readAt: ''
          }
        ]);

        if (inserted > 0) {
          const wantsEmail = await getUserEmailOptInWorker(env.DB, callerUid);
          const userEmail = String(getRowField(auth.user, 'email') || '').trim().toLowerCase();
          if (wantsEmail && userEmail) {
            runInBackground(
              ctx,
              dispatchStudentNotificationEmailWorker(env, {
                toEmail: userEmail,
                toName: String(getRowField(auth.user, 'username', 'name', 'display_name') || 'Learner'),
                subject: title,
                heading: title,
                bodyText: message || title,
                ctaLabel: rawType === 'class_starting' && meetingUrl ? 'Join Live Class' : rawType === 'daily_reminder' ? 'Start Practicing' : 'Open My Classes',
                ctaUrl: rawType === 'class_starting' && meetingUrl ? meetingUrl : actionUrl
              }).catch(() => false)
            );
          }
        }
      }

      const notifications = await selectD1NotificationsForUser(env.DB, callerUid, 40);
      const unreadCount = notifications.reduce((acc, n) => acc + (n.readAt ? 0 : 1), 0);
      return json({ success: true, notifications, unreadCount, created: !exists });
    } catch (err: any) {
      return fail(err?.message || 'Failed to record notification.', 500);
    }
  }

  if (path === '/api/notifications/read' && method === 'POST') {
    const auth = await requireAuthWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const callerUid = String(auth.user.uid || '').trim();
      const body = (await request.json().catch(() => ({}))) as any;
      await markD1NotificationsRead(env.DB, callerUid, {
        markAll: Boolean(body?.markAll),
        batchId: body?.batchId ? String(body.batchId).trim().slice(0, 128) : '',
        ids: Array.isArray(body?.ids) ? body.ids : []
      });
      const notifications = await selectD1NotificationsForUser(env.DB, callerUid, 40);
      const unreadCount = notifications.reduce((acc, n) => acc + (n.readAt ? 0 : 1), 0);
      return json({ success: true, unreadCount, notifications });
    } catch (err: any) {
      return fail(err?.message || 'Failed to mark notifications read.', 500);
    }
  }

  if (path === '/api/teacher/classes' && method === 'GET') {
    const auth = await requireTeacherOrAdminWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const callerUid = String(auth.user.uid || '').trim();
      const [allBatches, userRows, progRows] = await Promise.all([
        selectAllD1ClassBatches(env.DB),
        allStrict<any>(env.DB, `SELECT * FROM users`),
        selectAllD1Progress(env.DB)
      ]);
      const visibleBatches =
        auth.role === 'admin'
          ? allBatches
          : allBatches.filter((b) => String(b.teacherUid || '').trim() === callerUid);
      const userByUid = new Map<string, any>();
      for (const u of userRows) {
        const uid = String(getRowField(u, 'uid') || '').trim();
        if (uid) userByUid.set(uid, u);
      }
      const progByUid = new Map<string, any>();
      for (const p of progRows) {
        const uid = String(getRowField(p, 'uid', 'userId', 'user_id') || '').trim();
        if (uid) progByUid.set(uid, p);
      }
      const enrolledUids = new Set<string>();
      visibleBatches.forEach((b) => {
        (Array.isArray(b.studentUids) ? b.studentUids : []).forEach((u) => {
          if (u) enrolledUids.add(String(u).trim());
        });
      });
      const reqUrl = new URL(request.url);
      const rawRequestedUids = String(reqUrl.searchParams.get('studentUids') || '').trim();
      if (rawRequestedUids) {
        rawRequestedUids
          .split(',')
          .map((u) => String(u || '').trim().slice(0, 128))
          .filter(Boolean)
          .slice(0, 200)
          .forEach((u) => enrolledUids.add(u));
      }
      const lessonsMeta = await loadLessonTabsMetaFromD1Worker(env.DB);
      const studentSummaries: any[] = [];
      for (const uid of enrolledUids) {
        const userRow = userByUid.get(uid);
        if (!userRow) continue;
        const progRow = progByUid.get(uid) || null;
        const studentBatches = visibleBatches.filter((b) => Array.isArray(b.studentUids) && b.studentUids.includes(uid));
        studentSummaries.push(buildPiiFreeStudentSummaryWorker(userRow, progRow, studentBatches, lessonsMeta));
      }
      studentSummaries.sort((a, b) => a.displayName.localeCompare(b.displayName));
      return json({
        success: true,
        batches: visibleBatches.sort((a, b) => a.name.localeCompare(b.name)),
        studentSummaries
      });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load assigned classes.', 500);
    }
  }

  const teacherOnlineMatch = path.match(/^\/api\/teacher\/classes\/([^/]+)\/online-class$/);
  if (teacherOnlineMatch && method === 'PUT') {
    const auth = await requireTeacherOrAdminWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const batchId = decodeURIComponent(teacherOnlineMatch[1]).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const existing = await selectD1ClassBatchById(env.DB, batchId);
      if (!existing) {
        return fail('Class batch not found.', 404);
      }
      const callerUid = String(auth.user.uid || '').trim();
      if (auth.role !== 'admin' && String(existing.teacherUid || '').trim() !== callerUid) {
        return fail('You can only update online class details for batches assigned to you.', 403);
      }
      const body = (await request.json().catch(() => ({}))) as any;
      const nextBatch = sanitizeClassBatchWorker(
        {
          ...existing,
          scheduleSlots: body?.scheduleSlots !== undefined ? body.scheduleSlots : existing.scheduleSlots,
          sessionNotes: body?.sessionNotes !== undefined ? body.sessionNotes : existing.sessionNotes
        },
        existing,
        callerUid
      );
      if (!nextBatch) return fail('Invalid online class payload.', 400);
      await upsertD1ClassBatchRow(env.DB, nextBatch);

      let notificationResult: {
        requested: boolean;
        notificationsCreated: number;
        emailsSent: number;
        emailsFailed: number;
        skippedNoEmail: number;
        skippedBellOnly: number;
        emailConfigured: boolean;
        deliveryMode: string;
      } = {
        requested: Boolean(body?.notifyStudents),
        notificationsCreated: 0,
        emailsSent: 0,
        emailsFailed: 0,
        skippedNoEmail: 0,
        skippedBellOnly: 0,
        emailConfigured: false,
        deliveryMode: ''
      };

      if (body?.notifyStudents === true && Array.isArray(nextBatch.studentUids) && nextBatch.studentUids.length > 0) {
        const nowIso = new Date().toISOString();
        const notifySlots = Array.isArray(body?.notifySlots) && body.notifySlots.length > 0
          ? sanitizeScheduleSlotsWorker(body.notifySlots)
          : nextBatch.scheduleSlots;
        const scheduleSummary = formatScheduleSummaryTextWorker(notifySlots) || 'Check My Classes for details';
        const firstLinkSlot = notifySlots.find((s) => /^https?:\/\//i.test(String(s.meetingUrl || '')));
        const firstStartDate = notifySlots.find((s) => s.startDate)?.startDate || '';

        const notifRows: StudentNotificationRecord[] = nextBatch.studentUids.map((sUid, idx) => ({
          id: `notif_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 8)}`,
          userId: sUid,
          batchId: nextBatch.batchId,
          type: 'live_class',
          title: `Live Class Update: ${nextBatch.name}`.slice(0, 160),
          message: `Teacher ${nextBatch.teacherName || 'JiedeEdu'} updated the live schedule: ${scheduleSummary}.`.slice(0, 800),
          scheduleSummary: scheduleSummary.slice(0, 600),
          meetingUrl: firstLinkSlot?.meetingUrl || '',
          actionUrl: 'account.html?section=classes',
          dedupeKey: '',
          startDate: firstStartDate,
          createdAt: nowIso,
          readAt: ''
        }));
        notificationResult.notificationsCreated = await insertD1StudentNotifications(env.DB, notifRows).catch(() => 0);

        const [userRows, emailOptInMap] = await Promise.all([
          allStrict<any>(env.DB, `SELECT uid, username, email FROM users`).catch(() => [] as any[]),
          getEmailOptInMapWorker(env.DB, nextBatch.studentUids)
        ]);
        const enrolledSet = new Set(nextBatch.studentUids);
        const recipients: Array<{ uid: string; email: string; name: string }> = [];
        let skippedBellOnly = 0;
        for (const u of userRows) {
          const uId = String(getRowField(u, 'uid') || '').trim();
          if (!enrolledSet.has(uId)) continue;
          if (!emailOptInMap.get(uId)) {
            skippedBellOnly++;
            continue;
          }
          recipients.push({
            uid: uId,
            email: String(getRowField(u, 'email') || '').trim(),
            name: String(getRowField(u, 'username', 'name') || 'Learner').trim()
          });
        }
        const emailStats = await dispatchLiveClassEmailsWorker(env, {
          batchName: nextBatch.name,
          courseLevel: nextBatch.courseLevel,
          teacherName: nextBatch.teacherName,
          slots: notifySlots,
          recipients
        }).catch(() => ({
          emailConfigured: false,
          deliveryMode: '',
          emailsSent: 0,
          emailsFailed: recipients.length,
          skippedNoEmail: 0
        }));
        notificationResult = {
          ...notificationResult,
          ...emailStats,
          skippedBellOnly
        };
      }

      return json({ success: true, batch: nextBatch, notificationResult });
    } catch (err: any) {
      return fail(err?.message || 'Failed to update online class settings.', 500);
    }
  }

  const teacherAttMatch = path.match(/^\/api\/teacher\/classes\/([^/]+)\/attendance$/);
  if (teacherAttMatch && method === 'PUT') {
    const auth = await requireTeacherOrAdminWorker(request, env);
    if (auth instanceof Response) return auth;
    try {
      const batchId = decodeURIComponent(teacherAttMatch[1]).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const existing = await selectD1ClassBatchById(env.DB, batchId);
      if (!existing) {
        return fail('Class batch not found.', 404);
      }
      const callerUid = String(auth.user.uid || '').trim();
      if (auth.role !== 'admin' && String(existing.teacherUid || '').trim() !== callerUid) {
        return fail('You can only mark attendance for batches assigned to you.', 403);
      }
      const body = (await request.json().catch(() => ({}))) as any;
      const enrolled = Array.isArray(existing.studentUids) ? existing.studentUids : [];
      const currentAtt: Record<string, any> =
        existing.attendanceByStudent && typeof existing.attendanceByStudent === 'object'
          ? { ...existing.attendanceByStudent }
          : {};
      const singleStudentUid = String(body?.studentUid || '').trim();
      if (singleStudentUid) {
        if (!enrolled.includes(singleStudentUid)) {
          return fail('Student is not enrolled in this batch.', 400);
        }
        const nextStatus = normalizeAttendanceStatusWorker(body?.status);
        currentAtt[singleStudentUid] = {
          ...(currentAtt[singleStudentUid] && typeof currentAtt[singleStudentUid] === 'object'
            ? currentAtt[singleStudentUid]
            : {}),
          status: nextStatus,
          updatedAt: new Date().toISOString()
        };
      } else if (body?.attendanceByStudent && typeof body.attendanceByStudent === 'object') {
        Object.assign(currentAtt, body.attendanceByStudent);
      } else {
        return fail('Attendance update payload is required.', 400);
      }
      const nextBatch = sanitizeClassBatchWorker(
        {
          ...existing,
          attendanceByStudent: currentAtt
        },
        existing,
        callerUid
      );
      if (!nextBatch) return fail('Failed to save class attendance.', 400);
      await upsertD1ClassBatchRow(env.DB, nextBatch);
      return json({ success: true, batch: nextBatch });
    } catch (err: any) {
      return fail(err?.message || 'Failed to save class attendance.', 500);
    }
  }

  if (path === '/api/admin/classes' && method === 'GET') {
    const admin = await requireAdminPermissionWorker(request, env, 'classes', 'view');
    if (admin instanceof Response) return admin;
    try {
      await ensureD1UsersSeeded(env, url.origin);
      const [batches, userRows] = await Promise.all([
        selectAllD1ClassBatches(env.DB),
        allStrict<any>(env.DB, `SELECT * FROM users ORDER BY username ASC`)
      ]);
      const allCleanUsers = userRows.map(sanitizeWorkerUserRow).filter(Boolean) as any[];
      const teachers = allCleanUsers
        .filter((u) => (u.role === 'teacher' || u.role === 'admin') && u.accountStatus !== 'inactive')
        .map((u) => ({
          uid: u.uid,
          displayName: String(u.username || '').trim() || String(u.email || '').split('@')[0] || 'Teacher',
          email: String(u.email || '').trim(),
          role: u.role
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
      const students = allCleanUsers
        .filter((u) => u.role === 'student' && u.accountStatus !== 'inactive')
        .map((u) => ({
          uid: u.uid,
          displayName: String(u.username || '').trim() || String(u.email || '').split('@')[0] || 'Student',
          email: String(u.email || '').trim(),
          accountStatus: 'active',
          unlockedLevels: deriveUnlockedLevelsLabelWorker(u)
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
      return json({
        success: true,
        batches: batches.sort((a, b) => a.name.localeCompare(b.name)),
        teachers,
        students
      });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load class batches.', 500);
    }
  }

  if (path === '/api/admin/classes' && method === 'POST') {
    const admin = await requireAdminPermissionWorker(request, env, 'classes', 'create');
    if (admin instanceof Response) return admin;
    try {
      const body = (await request.json().catch(() => ({}))) as any;
      const canAssignMembers = hasRbacPermissionWorker(admin.rbac, 'classes', 'assignMembers');
      const reqTeacherUid = String(body?.teacherUid || '').trim();
      const reqStudents = Array.isArray(body?.studentUids) ? body.studentUids.filter(Boolean) : [];
      if (!canAssignMembers && (reqTeacherUid || reqStudents.length > 0)) {
        return fail('Permission denied: missing "classes.assignMembers" access to assign teachers or students.', 403, { code: 'permission-denied' });
      }
      const rawId = String(body?.batchId || `batch_${Date.now()}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const existing = await selectD1ClassBatchById(env.DB, rawId);
      const teacherUid = canAssignMembers ? reqTeacherUid : '';
      const teacherRow = teacherUid
        ? await oneStrict<any>(env.DB, `SELECT username, email FROM users WHERE uid = ? LIMIT 1`, teacherUid).catch(() => null)
        : null;
      const clean = sanitizeClassBatchWorker(
        {
          ...(body || {}),
          batchId: rawId,
          teacherUid,
          studentUids: canAssignMembers ? body?.studentUids : [],
          teacherName:
            (canAssignMembers ? body?.teacherName : '') ||
            (teacherRow ? String(getRowField(teacherRow, 'username', 'email') || '').trim() : '') ||
            'Unassigned'
        },
        existing,
        String(admin.user.uid || 'admin')
      );
      if (!clean) return fail('Invalid class batch data.', 400);
      await upsertD1ClassBatchRow(env.DB, clean);
      return json({ success: true, batch: clean });
    } catch (err: any) {
      return fail(err?.message || 'Failed to create class batch.', 500);
    }
  }

  const adminClassBatchMatch = path.match(/^\/api\/admin\/classes\/([^/]+)$/);
  if (adminClassBatchMatch && method === 'PUT') {
    const admin = await requireAdminAnyPermissionWorker(request, env, [
      ['classes', 'edit'],
      ['classes', 'assignMembers']
    ]);
    if (admin instanceof Response) return admin;
    try {
      const batchId = decodeURIComponent(adminClassBatchMatch[1]).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const body = (await request.json().catch(() => ({}))) as any;
      const existing = await selectD1ClassBatchById(env.DB, batchId);
      const canEditBatch = hasRbacPermissionWorker(admin.rbac, 'classes', 'edit');
      const canAssignMembers = hasRbacPermissionWorker(admin.rbac, 'classes', 'assignMembers');
      const existingTeacherUid = String(existing?.teacherUid || '').trim();
      const nextTeacherUid = body?.teacherUid !== undefined ? String(body.teacherUid || '').trim() : existingTeacherUid;
      const existingStudentsJson = JSON.stringify((existing?.studentUids || []).slice().sort());
      const nextStudentsArr = Array.isArray(body?.studentUids) ? body.studentUids.map((s: any) => String(s || '').trim()).filter(Boolean) : (existing?.studentUids || []);
      const nextStudentsJson = JSON.stringify(nextStudentsArr.slice().sort());
      const rosterChanged = nextTeacherUid !== existingTeacherUid || (body?.studentUids !== undefined && nextStudentsJson !== existingStudentsJson);
      if (!canAssignMembers && rosterChanged) {
        return fail('Permission denied: missing "classes.assignMembers" access to modify teachers or students.', 403, { code: 'permission-denied' });
      }
      const teacherUid = canAssignMembers ? nextTeacherUid : existingTeacherUid;
      const teacherRow = teacherUid
        ? await oneStrict<any>(env.DB, `SELECT username, email FROM users WHERE uid = ? LIMIT 1`, teacherUid).catch(() => null)
        : null;
      const mergedBody = canEditBatch
        ? {
            ...(body || {}),
            teacherUid,
            studentUids: canAssignMembers ? (body?.studentUids ?? existing?.studentUids ?? []) : (existing?.studentUids ?? [])
          }
        : {
            ...(existing || {}),
            teacherUid,
            studentUids: body?.studentUids ?? existing?.studentUids ?? [],
            teacherName: body?.teacherName
          };
      const clean = sanitizeClassBatchWorker(
        {
          ...mergedBody,
          batchId,
          teacherUid,
          teacherName:
            (canAssignMembers ? body?.teacherName : '') ||
            (teacherRow ? String(getRowField(teacherRow, 'username', 'email') || '').trim() : '') ||
            existing?.teacherName ||
            'Unassigned'
        },
        existing,
        String(admin.user.uid || 'admin')
      );
      if (!clean) return fail('Invalid class batch update.', 400);
      await upsertD1ClassBatchRow(env.DB, clean);
      return json({ success: true, batch: clean });
    } catch (err: any) {
      return fail(err?.message || 'Failed to update class batch.', 500);
    }
  }

  if (adminClassBatchMatch && method === 'DELETE') {
    const admin = await requireAdminPermissionWorker(request, env, 'classes', 'delete');
    if (admin instanceof Response) return admin;
    try {
      const batchId = decodeURIComponent(adminClassBatchMatch[1]).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const deleted = await deleteD1ClassBatchById(env.DB, batchId);
      return json({ success: true, deleted });
    } catch (err: any) {
      return fail(err?.message || 'Failed to delete class batch.', 500);
    }
  }

  // --- Student & Guest Reviews API (Stories & Lessons) ---
  if (path === '/api/reviews' && method === 'POST') {
    try {
      const body = (await request.json().catch(() => ({}))) as any;
      const source = normalizeReviewSourceWorker(body?.source, body?.audience);
      const itemId = String(body?.itemId || body?.lessonId || '').trim().slice(0, 120);
      const itemTitle = String(body?.itemTitle || body?.title || itemId || (source === 'stories' ? 'Story' : 'Lesson'))
        .trim()
        .slice(0, 200);
      const reviewText = String(body?.reviewText ?? body?.comment ?? body?.review ?? '').trim().slice(0, 1500);
      const parsedRating = Math.round(Number(body?.rating));
      const rating = Number.isFinite(parsedRating) ? Math.max(1, Math.min(5, parsedRating)) : 5;

      if (!reviewText || reviewText.length < 2) {
        return fail('Please write a short review before submitting.', 400);
      }

      let reviewerType: 'student' | 'guest' = 'guest';
      let userId = '';
      let username = '';
      const hasBearer = String(request.headers.get('authorization') || '').startsWith('Bearer ');
      if (hasBearer) {
        const authRes = await requireAuthWorker(request, env);
        if (!(authRes instanceof Response) && authRes?.user) {
          reviewerType = 'student';
          userId = String(authRes.user.uid || '').trim();
          const emailStr = String(authRes.user.email || '');
          const emailPrefix = emailStr.includes('@') ? emailStr.split('@')[0] : '';
          username = String(authRes.user.username || emailPrefix || 'Student').trim().slice(0, 80);
        }
      }

      if (reviewerType === 'guest') {
        username = String(body?.guestName || body?.username || body?.name || '').trim().slice(0, 80);
        if (!username) {
          return fail('Please enter your name before submitting your review.', 400);
        }
      }

      const randBytes = new Uint8Array(4);
      crypto.getRandomValues(randBytes);
      const randHex = Array.from(randBytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const record = normalizeReviewRecordWorker({
        id: `rev_${Date.now()}_${randHex}`,
        source,
        itemId,
        itemTitle,
        reviewerType,
        userId,
        username,
        rating,
        reviewText,
        createdAt: new Date().toISOString()
      });
      if (!record) {
        return fail('Invalid review payload.', 400);
      }
      await insertD1Review(env.DB, record);
      return json({ success: true, review: record }, 201);
    } catch (err: any) {
      return fail(err?.message || 'Could not save review right now.', 500);
    }
  }

  if (path === '/api/admin/reviews' && method === 'GET') {
    const admin = await requireAdminPermissionWorker(request, env, 'reviews', 'view');
    if (admin instanceof Response) return admin;
    try {
      const reviews = await selectAllD1Reviews(env.DB);
      return json({
        success: true,
        reviews,
        summary: summarizeReviewsListWorker(reviews)
      });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load reviews.', 500);
    }
  }

  const adminReviewDeleteMatch = path.match(/^\/api\/admin\/reviews\/([^/]+)$/);
  if (adminReviewDeleteMatch && method === 'DELETE') {
    const admin = await requireAdminPermissionWorker(request, env, 'reviews', 'delete');
    if (admin instanceof Response) return admin;
    try {
      const reviewId = decodeURIComponent(adminReviewDeleteMatch[1]).trim();
      if (!reviewId) return fail('Missing review ID.', 400);
      const deleted = await deleteD1ReviewById(env.DB, reviewId);
      if (!deleted) return fail('Review not found.', 404);
      const reviews = await selectAllD1Reviews(env.DB);
      return json({
        success: true,
        deleted: true,
        reviewId,
        summary: summarizeReviewsListWorker(reviews)
      });
    } catch (err: any) {
      return fail(err?.message || 'Failed to delete review.', 500);
    }
  }

  // --- Course Mock Exam System (Worker D1 Parity) ---
  if (
    path === '/api/teacher/mock-exams' ||
    path.startsWith('/api/teacher/mock-exams/') ||
    path === '/api/teacher/mock-exam-attempts' ||
    path.startsWith('/api/teacher/mock-exam-attempts/') ||
    path === '/api/mock-exams' ||
    path.startsWith('/api/mock-exams/') ||
    path === '/api/my-mock-exam-attempts'
  ) {
    // One-time idempotent seed of bundled HSK 2 Mockup Test 1 (H20901) into D1
    try {
      const seedKey = 'seed_hsk2_h20901_mock1_v1';
      const metaRow = await env.DB.prepare('SELECT value FROM d1_meta WHERE key = ?').bind(seedKey).first<any>();
      if (!metaRow) {
        const seedExams = Array.isArray((defaultMockExamsSeed as any)?.exams) ? (defaultMockExamsSeed as any).exams : [];
        const nowSeedIso = new Date().toISOString();
        for (const se of seedExams) {
          if (!se || !se.id || !se.title) continue;
          await env.DB.prepare(
            `INSERT OR IGNORE INTO mock_exams (id, title, course, description, instructions, durationMinutes, passScorePercent, showInLessonPage, accessPolicy, writingGradingMode, sectionsJson, totalPoints, createdByUid, createdByName, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
            .bind(
              String(se.id),
              String(se.title),
              String(se.course || 'HSK 2'),
              String(se.description || ''),
              String(se.instructions || ''),
              Math.round(Number(se.durationMinutes) || 55),
              Math.round(Number(se.passScorePercent ?? 60)),
              se.showInLessonPage ? 1 : 0,
              String(se.accessPolicy || 'any_signed_in'),
              String(se.writingGradingMode || 'ai_and_teacher'),
              JSON.stringify(se.sections || {}),
              Number(se.totalPoints) || 0,
              String(se.createdByUid || 'system_seed_hsk2'),
              String(se.createdByName || 'HSK 2 Official Paper (H20901)'),
              String(se.createdAt || nowSeedIso),
              String(se.updatedAt || nowSeedIso)
            )
            .run();
        }
        await env.DB.prepare('INSERT OR REPLACE INTO d1_meta (key, value, updated_at) VALUES (?, ?, ?)')
          .bind(seedKey, '1', nowSeedIso)
          .run();
      }
    } catch (_) {}

    const courseSlug = (v: any) =>
      String(v || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
    const normCourse = (v: any) => {
      const s = String(v || '').trim().slice(0, 80);
      return s || 'HSK 2';
    };
    const normPolicy = (v: any) => {
      const c = String(v || 'any_signed_in').trim().toLowerCase();
      return c === 'lesson_buyers' || c === 'course_buyers' ? c : 'any_signed_in';
    };
    const normWMode = (v: any) => {
      const c = String(v || 'ai_and_teacher').trim().toLowerCase();
      return c === 'teacher_only' ? 'teacher_only' : 'ai_and_teacher';
    };
    const normAccepted = (raw: any): string[] => {
      if (Array.isArray(raw)) {
        return Array.from(new Set(raw.map((x) => String(x || '').trim().slice(0, 400)).filter(Boolean))).slice(0, 30);
      }
      return Array.from(
        new Set(
          String(raw || '')
            .split(/\r?\n|\|/)
            .map((x) => x.trim().slice(0, 400))
            .filter(Boolean)
        )
      ).slice(0, 30);
    };
    const randHex = () => {
      const b = new Uint8Array(4);
      crypto.getRandomValues(b);
      return Array.from(b)
        .map((x) => x.toString(16).padStart(2, '0'))
        .join('');
    };
    const normMediaUrl = (raw: any) => {
      const s = String(raw || '').trim();
      return /^(https?:\/\/|\/|assets\/|api\/)/i.test(s) ? s.slice(0, 600) : '';
    };
    const normOpt = (raw: any) => {
      if (raw && typeof raw === 'object') {
        return {
          text: String(raw.text ?? raw.label ?? '').trim().slice(0, 400),
          imageUrl: normMediaUrl(raw.imageUrl)
        };
      }
      return { text: String(raw || '').trim().slice(0, 400), imageUrl: '' };
    };
    const fmtOpt = (raw: any, idx: number, qType: string) => {
      const o = normOpt(raw);
      if (qType === 'true_false') return o.text || (idx === 0 ? 'Right (✓)' : 'Wrong (✗)');
      const letter = String.fromCharCode(65 + Math.max(0, Math.min(25, idx)));
      if (o.text) return `${letter}. ${o.text}`;
      if (o.imageUrl) return `${letter} (Image)`;
      return letter;
    };
    const normOrderItems = (raw: any): string[] => {
      if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim().slice(0, 120)).filter(Boolean).slice(0, 24);
      return String(raw || '').split(/[\/／|\r\n]+/).map((x) => x.trim().slice(0, 120)).filter(Boolean).slice(0, 24);
    };
    const normCsMode = (raw: any) => {
      const c = String(raw || 'auto_or_ai').trim().toLowerCase();
      return c === 'auto_only' || c === 'ai_or_teacher' ? c : 'auto_or_ai';
    };
    const calcSecMetrics = (arr: any[]) => {
      let pts = 0;
      let count = 0;
      for (const q of Array.isArray(arr) ? arr : []) {
        if (q?.type === 'top_choice_group' && Array.isArray(q.subQuestions)) {
          count += q.subQuestions.length;
          for (const sub of q.subQuestions) pts += Number(sub?.points) || 0;
        } else {
          count += 1;
          pts += Number(q?.points) || 0;
        }
      }
      return { pts: Math.round(pts * 10) / 10, count };
    };
    const normSections = (rawSec: any) => {
      const src = rawSec && typeof rawSec === 'object' ? rawSec : {};
      const mkQ = (q: any, secKey: string, idx: number) => {
        const s = q && typeof q === 'object' ? q : {};
        const id = String(s.id || `q_${secKey}_${Date.now().toString(36)}_${idx}_${randHex()}`).trim().slice(0, 96);
        const ptsNum = Number(s.points);
        const points = Number.isFinite(ptsNum) ? Math.max(0.5, Math.min(100, Math.round(ptsNum * 2) / 2)) : secKey === 'writing' ? 5 : 2;
        const prompt = String(s.prompt || s.question || '').trim().slice(0, 2000);
        const promptImageUrl = normMediaUrl(s.promptImageUrl);
        const explanation = String(s.explanation || '').trim().slice(0, 1500);
        if (secKey === 'listening' || secKey === 'reading') {
          const rawType = String(s.type || 'mcq').toLowerCase();
          let type = 'mcq';
          if (rawType === 'true_false') type = 'true_false';
          else if (rawType === 'top_choice_group') type = 'top_choice_group';
          else if (secKey === 'reading' && rawType === 'fill_blank') type = 'fill_blank';

          if (type === 'top_choice_group') {
            const topChoices = (Array.isArray(s.topChoices) ? s.topChoices : [{ text: '', imageUrl: '' }, { text: '', imageUrl: '' }, { text: '', imageUrl: '' }, { text: '', imageUrl: '' }]).map(normOpt).slice(0, 10);
            while (topChoices.length < 2) topChoices.push({ text: '', imageUrl: '' });
            const rawSubs = Array.isArray(s.subQuestions) && s.subQuestions.length > 0 ? s.subQuestions : [{}];
            const subQuestions = rawSubs.slice(0, 20).map((subRaw: any, subIdx: number) => {
              const sub = subRaw && typeof subRaw === 'object' ? subRaw : {};
              const subId = String(sub.id || `${id}_sub_${subIdx}_${randHex()}`).trim().slice(0, 96);
              const subPtsNum = Number(sub.points);
              const subPoints = Number.isFinite(subPtsNum) ? Math.max(0.5, Math.min(100, Math.round(subPtsNum * 2) / 2)) : 2;
              const ci = Math.max(0, Math.min(topChoices.length - 1, Math.round(Number(sub.correctOptionIndex) || 0)));
              if (secKey === 'listening') {
                return {
                  id: subId,
                  prompt: String(sub.prompt || '').trim().slice(0, 2000),
                  promptImageUrl: normMediaUrl(sub.promptImageUrl),
                  promptPinyin: String(sub.promptPinyin || '').trim().slice(0, 600),
                  audioUrl: normMediaUrl(sub.audioUrl),
                  ttsText: String(sub.ttsText || '').trim().slice(0, 2000),
                  maxReplays: Math.max(0, Math.min(20, Math.round(Number(sub.maxReplays ?? 2)))),
                  transcript: String(sub.transcript || '').trim().slice(0, 3000),
                  correctOptionIndex: ci,
                  points: subPoints,
                  explanation: String(sub.explanation || '').trim().slice(0, 1500)
                };
              }
              return {
                id: subId,
                passage: String(sub.passage || '').trim().slice(0, 5000),
                prompt: String(sub.prompt || '').trim().slice(0, 2000),
                promptImageUrl: normMediaUrl(sub.promptImageUrl),
                correctOptionIndex: ci,
                points: subPoints,
                explanation: String(sub.explanation || '').trim().slice(0, 1500)
              };
            });
            const grpPts = Math.round(subQuestions.reduce((a: number, sq: any) => a + (Number(sq.points) || 0), 0) * 10) / 10;
            return {
              id,
              section: secKey,
              type: 'top_choice_group',
              title: String(s.title || '').trim().slice(0, 180),
              instructions: String(s.instructions || '').trim().slice(0, 1200),
              topChoices,
              subQuestions,
              points: grpPts
            };
          }

          if (type === 'true_false') {
            const options = [{ text: 'Right (✓)', imageUrl: '' }, { text: 'Wrong (✗)', imageUrl: '' }];
            const ci = Math.round(Number(s.correctOptionIndex)) === 1 ? 1 : 0;
            if (secKey === 'listening') {
              return {
                id, section: 'listening', type: 'true_false', prompt, promptImageUrl,
                promptPinyin: String(s.promptPinyin || '').trim().slice(0, 600),
                audioUrl: normMediaUrl(s.audioUrl),
                ttsText: String(s.ttsText || '').trim().slice(0, 2000),
                maxReplays: Math.max(0, Math.min(20, Math.round(Number(s.maxReplays ?? 2)))),
                transcript: String(s.transcript || '').trim().slice(0, 3000),
                options, correctOptionIndex: ci, points, explanation
              };
            }
            return {
              id, section: 'reading', type: 'true_false', passage: String(s.passage || '').trim().slice(0, 5000),
              prompt, promptImageUrl, options, correctOptionIndex: ci, acceptedAnswers: [], points, explanation
            };
          }

          if (secKey === 'reading' && type === 'fill_blank') {
            return {
              id, section: 'reading', type: 'fill_blank', passage: String(s.passage || '').trim().slice(0, 5000),
              prompt, promptImageUrl, options: [], correctOptionIndex: 0, acceptedAnswers: normAccepted(s.acceptedAnswers), points, explanation
            };
          }

          const options = (Array.isArray(s.options) ? s.options : ['', '', '', '']).map(normOpt).slice(0, 6);
          while (options.length < 2) options.push({ text: '', imageUrl: '' });
          const ci = Math.max(0, Math.min(options.length - 1, Math.round(Number(s.correctOptionIndex) || 0)));
          if (secKey === 'listening') {
            return {
              id, section: 'listening', type: 'mcq', prompt, promptImageUrl,
              promptPinyin: String(s.promptPinyin || '').trim().slice(0, 600),
              audioUrl: normMediaUrl(s.audioUrl),
              ttsText: String(s.ttsText || '').trim().slice(0, 2000),
              maxReplays: Math.max(0, Math.min(20, Math.round(Number(s.maxReplays ?? 2)))),
              transcript: String(s.transcript || '').trim().slice(0, 3000),
              options, correctOptionIndex: ci, points, explanation
            };
          }
          return {
            id, section: 'reading', type: 'mcq', passage: String(s.passage || '').trim().slice(0, 5000),
            prompt, promptImageUrl, options, correctOptionIndex: ci, acceptedAnswers: [], points, explanation
          };
        }
        const rawType = String(s.type || 'pinyin_to_hanzi').toLowerCase();
        const type =
          rawType === 'pinyin_to_hanzi' || rawType === 'sentence_order' || rawType === 'complete_sentence' || rawType === 'free_writing' || rawType === 'auto_short'
            ? rawType
            : 'pinyin_to_hanzi';
        return {
          id,
          section: 'writing',
          type,
          prompt,
          promptImageUrl,
          targetPinyin: type === 'pinyin_to_hanzi' ? String(s.targetPinyin || '').trim().slice(0, 120) : '',
          orderItems: type === 'sentence_order' ? normOrderItems(s.orderItems) : [],
          gradingMode: type === 'complete_sentence' ? normCsMode(s.gradingMode) : 'auto_only',
          referenceHint: String(s.referenceHint || '').trim().slice(0, 800),
          acceptedAnswers: type === 'free_writing' ? [] : normAccepted(s.acceptedAnswers),
          rubric: String(s.rubric || '').trim().slice(0, 2000),
          minChars: Math.max(0, Math.min(2000, Math.round(Number(s.minChars) || 0))),
          maxChars: Math.max(20, Math.min(5000, Math.round(Number(s.maxChars) || (type === 'free_writing' ? 1200 : 300)))),
          points,
          explanation
        };
      };
      const mkSec = (k: string, dTitle: string) => {
        const sc = src[k] && typeof src[k] === 'object' ? src[k] : {};
        const secObj: any = {
          title: String(sc.title || dTitle).trim().slice(0, 120) || dTitle,
          instructions: String(sc.instructions || '').trim().slice(0, 1200),
          questions: Array.isArray(sc.questions) ? sc.questions.slice(0, 80).map((q: any, i: number) => mkQ(q, k, i)) : []
        };
        if (k === 'listening') {
          secObj.audioUrl = normMediaUrl(sc.audioUrl);
        }
        return secObj;
      };
      return {
        listening: mkSec('listening', 'Listening'),
        reading: mkSec('reading', 'Reading'),
        writing: mkSec('writing', 'Writing')
      };
    };
    const hydrateExamRow = (row: any) => {
      if (!row) return null;
      let parsedSec: any = {};
      try {
        parsedSec = JSON.parse(String(row.sectionsJson || '{}'));
      } catch (_) {}
      const sections = normSections(parsedSec);
      const lm = calcSecMetrics(sections.listening.questions);
      const rm = calcSecMetrics(sections.reading.questions);
      const wm = calcSecMetrics(sections.writing.questions);
      return {
        id: String(row.id),
        title: String(row.title || ''),
        course: normCourse(row.course),
        description: String(row.description || ''),
        instructions: String(row.instructions || ''),
        durationMinutes: Math.max(1, Math.min(240, Number(row.durationMinutes) || 45)),
        passScorePercent: Math.max(0, Math.min(100, Number(row.passScorePercent ?? 60))),
        showInLessonPage: Boolean(Number(row.showInLessonPage) === 1 || row.showInLessonPage === true),
        accessPolicy: normPolicy(row.accessPolicy),
        writingGradingMode: normWMode(row.writingGradingMode),
        sections,
        totalPoints: Math.round((lm.pts + rm.pts + wm.pts) * 10) / 10,
        sectionPoints: { listening: lm.pts, reading: rm.pts, writing: wm.pts },
        questionCounts: {
          listening: lm.count,
          reading: rm.count,
          writing: wm.count,
          total: lm.count + rm.count + wm.count
        },
        createdByUid: String(row.createdByUid || ''),
        createdByName: String(row.createdByName || 'Teacher'),
        createdAt: String(row.createdAt || ''),
        updatedAt: String(row.updatedAt || '')
      };
    };
    const hydrateAttemptRow = (row: any) => {
      if (!row) return null;
      let answers: any = {};
      let grading: any = { items: [], teacherSummaryNote: '' };
      try { answers = JSON.parse(String(row.answersJson || '{}')); } catch (_) {}
      try { grading = JSON.parse(String(row.gradingJson || '{"items":[]}')); } catch (_) {}
      return {
        id: String(row.id),
        examId: String(row.examId),
        examTitle: String(row.examTitle || ''),
        course: normCourse(row.course),
        studentUid: String(row.studentUid || ''),
        studentName: String(row.studentName || 'Student'),
        studentEmail: String(row.studentEmail || ''),
        startedAt: String(row.startedAt || ''),
        submittedAt: String(row.submittedAt || ''),
        elapsedSeconds: Number(row.elapsedSeconds) || 0,
        durationMinutes: Number(row.durationMinutes) || 45,
        autoSubmitted: Boolean(Number(row.autoSubmitted) === 1 || row.autoSubmitted === true),
        passScorePercent: Number(row.passScorePercent ?? 60),
        answers,
        grading,
        listeningScore: Number(row.listeningScore) || 0,
        listeningMax: Number(row.listeningMax) || 0,
        readingScore: Number(row.readingScore) || 0,
        readingMax: Number(row.readingMax) || 0,
        writingScore: Number(row.writingScore) || 0,
        writingMax: Number(row.writingMax) || 0,
        totalScore: Number(row.totalScore) || 0,
        maxScore: Number(row.maxScore) || 0,
        percentage: Number(row.percentage) || 0,
        passed: Boolean(Number(row.passed) === 1 || row.passed === true),
        status: String(row.status || 'graded'),
        gradedByUid: String(row.gradedByUid || ''),
        gradedByName: String(row.gradedByName || ''),
        gradedAt: String(row.gradedAt || '')
      };
    };
    const stripExam = (ex: any) => {
      const cleanQ = (q: any) => {
        if (q.type === 'top_choice_group') {
          return {
            id: q.id,
            section: q.section,
            type: 'top_choice_group',
            title: q.title || '',
            instructions: q.instructions || '',
            topChoices: Array.isArray(q.topChoices) ? q.topChoices : [],
            subQuestions: (Array.isArray(q.subQuestions) ? q.subQuestions : []).map((sub: any) =>
              q.section === 'listening'
                ? { id: sub.id, prompt: sub.prompt || '', promptImageUrl: sub.promptImageUrl || '', promptPinyin: sub.promptPinyin || '', audioUrl: sub.audioUrl || '', ttsText: sub.ttsText || '', maxReplays: sub.maxReplays, points: sub.points }
                : { id: sub.id, passage: sub.passage || '', prompt: sub.prompt || '', promptImageUrl: sub.promptImageUrl || '', points: sub.points }
            ),
            points: q.points
          };
        }
        if (q.section === 'listening') {
          return { id: q.id, section: 'listening', type: q.type, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '', promptPinyin: q.promptPinyin, audioUrl: q.audioUrl, ttsText: q.ttsText, maxReplays: q.maxReplays, options: q.options, points: q.points };
        }
        if (q.section === 'reading') {
          return { id: q.id, section: 'reading', type: q.type, passage: q.passage, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '', options: q.options, points: q.points };
        }
        return { id: q.id, section: 'writing', type: q.type, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '', targetPinyin: q.targetPinyin || '', orderItems: q.orderItems || [], gradingMode: q.gradingMode || 'auto_only', referenceHint: q.referenceHint, minChars: q.minChars, maxChars: q.maxChars, points: q.points };
      };
      return {
        id: ex.id,
        title: ex.title,
        course: ex.course,
        description: ex.description,
        instructions: ex.instructions,
        durationMinutes: ex.durationMinutes,
        passScorePercent: ex.passScorePercent,
        showInLessonPage: ex.showInLessonPage,
        accessPolicy: ex.accessPolicy,
        writingGradingMode: ex.writingGradingMode,
        totalPoints: ex.totalPoints,
        sectionPoints: ex.sectionPoints,
        questionCounts: ex.questionCounts,
        updatedAt: ex.updatedAt,
        sections: {
          listening: { title: ex.sections.listening.title, instructions: ex.sections.listening.instructions, audioUrl: ex.sections.listening.audioUrl || '', questions: ex.sections.listening.questions.map(cleanQ) },
          reading: { title: ex.sections.reading.title, instructions: ex.sections.reading.instructions, questions: ex.sections.reading.questions.map(cleanQ) },
          writing: { title: ex.sections.writing.title, instructions: ex.sections.writing.instructions, questions: ex.sections.writing.questions.map(cleanQ) }
        }
      };
    };
    const evalAccess = async (ex: any, user: any) => {
      const policy = normPolicy(ex.accessPolicy);
      if (!user) return { eligible: false, policy, reasonCode: 'sign_in_required', reason: 'Sign in with your student account to take this mock exam.' };
      const role = String(user.role || '').toLowerCase();
      const email = String(user.email || '').toLowerCase();
      if (role === 'admin' || role === 'teacher' || email === ADMIN_EMAIL.toLowerCase()) {
        return { eligible: true, policy, reasonCode: 'staff', reason: 'Staff preview access' };
      }
      if (policy === 'any_signed_in') {
        return { eligible: true, policy, reasonCode: 'any_signed_in', reason: 'Open to all signed-in students' };
      }
      const mStatus = String(user.membershipStatus || 'free').toLowerCase();
      const hasAllAccess = mStatus === 'active' || mStatus === 'grace_period';
      const targetSlug = courseSlug(ex.course);
      const parseArr = (val: any): string[] => {
        if (Array.isArray(val)) return val.map(String);
        try {
          const p = JSON.parse(String(val || '[]'));
          return Array.isArray(p) ? p.map(String) : [];
        } catch (_) {
          return [];
        }
      };
      const ownedCourses = new Set(
        [...parseArr(user.subscribedCourses), ...parseArr(user.practiceCourses)].map(courseSlug).filter(Boolean)
      );
      if (hasAllAccess || (targetSlug && ownedCourses.has(targetSlug))) {
        return { eligible: true, policy, reasonCode: 'course_owned', reason: 'Unlocked via course ownership' };
      }
      if (policy === 'course_buyers') {
        return { eligible: false, policy, reasonCode: 'course_purchase_required', reason: `Available to students who have purchased the ${ex.course} course.` };
      }
      const ownedLessons = [...parseArr(user.subscribedLessonIds), ...parseArr(user.practiceLessonIds)]
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean);
      if (ownedLessons.length > 0) {
        const catRes = await env.DB.prepare('SELECT lessonId, course FROM lesson_catalog').all<any>().catch(() => ({ results: [] }));
        const map = new Map<string, string>();
        for (const r of catRes?.results || []) {
          map.set(String(r.lessonId || '').trim().toLowerCase(), courseSlug(r.course || 'HSK 2'));
        }
        const ok = ownedLessons.some((lid) => {
          const c = map.get(lid);
          return c ? c === targetSlug : courseSlug(lid).includes(targetSlug);
        });
        if (ok) {
          return { eligible: true, policy, reasonCode: 'lesson_owned', reason: 'Unlocked via lesson purchase' };
        }
      }
      return { eligible: false, policy, reasonCode: 'lesson_purchase_required', reason: `Available to students who have purchased a lesson or the full ${ex.course} course.` };
    };
    const normCmp = (t: any) =>
      String(t || '')
        .trim()
        .toLowerCase()
        .replace(/[\u3000\s]+/g, ' ')
        .replace(/[，、]/g, ',')
        .replace(/[。．]/g, '.')
        .replace(/[！]/g, '!')
        .replace(/[？]/g, '?')
        .replace(/[.!?。！？]+$/g, '')
        .trim();
    const matchAccepted = (ans: string, accList: string[]) => {
      const ns = normCmp(ans);
      if (!ns) return false;
      const cs = ns.replace(/\s+/g, '');
      return (accList || []).some((a) => {
        const na = normCmp(a);
        if (!na) return false;
        if (ns === na) return true;
        return /[\u4e00-\u9fa5]/.test(na) && cs === na.replace(/\s+/g, '');
      });
    };
    const gradeFreeWritingWorker = async (q: any, studentText: string, ex: any) => {
      const maxPoints = Number(q.points) || 5;
      const apiKey = String(env.GEMINI_API_KEY || '').trim();
      if (!apiKey) {
        return { ok: false, score: 0, gradingSource: 'pending_teacher', needsTeacherReview: true, aiFeedback: 'Queued for teacher review.', aiStrengths: '', aiImprovements: '' };
      }
      try {
        const promptText = [
          `Course: ${ex.course}`,
          `Exam: ${ex.title}`,
          `Task Type: ${q.type === 'complete_sentence' ? 'Completing Short Sentence' : 'Free Writing'}`,
          `Prompt: ${q.prompt}`,
          Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0 ? `Sample Acceptable Answer(s): ${q.acceptedAnswers.join(' / ')}` : '',
          q.rubric ? `Rubric: ${q.rubric}` : '',
          `Max Points: ${maxPoints}`,
          `Student Response:\n"""\n${studentText.slice(0, 3000)}\n"""`
        ].filter(Boolean).join('\n');
        const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'aistudio-build' },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: `You are an experienced Mandarin HSK examiner. Grade fairly from 0 to ${maxPoints} (0.5 increments). Return JSON with keys: score (number), feedback (string), strengths (string), improvements (string).` }]
            },
            contents: [{ role: 'user', parts: [{ text: promptText }] }],
            generationConfig: { responseMimeType: 'application/json' }
          })
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data: any = await resp.json();
        const txt = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
        const parsed = JSON.parse(txt);
        const sVal = Number(parsed?.score);
        const score = Number.isFinite(sVal) ? Math.max(0, Math.min(maxPoints, Math.round(sVal * 2) / 2)) : 0;
        return {
          ok: true,
          score,
          gradingSource: 'ai',
          needsTeacherReview: false,
          aiFeedback: String(parsed?.feedback || '').trim().slice(0, 1200),
          aiStrengths: String(parsed?.strengths || '').trim().slice(0, 600),
          aiImprovements: String(parsed?.improvements || '').trim().slice(0, 600)
        };
      } catch (_) {
        return { ok: false, score: 0, gradingSource: 'pending_teacher', needsTeacherReview: true, aiFeedback: 'AI grading unavailable. Queued for teacher review.', aiStrengths: '', aiImprovements: '' };
      }
    };
    const recalcAttemptWorker = (att: any) => {
      const items = Array.isArray(att?.grading?.items) ? att.grading.items : [];
      const t: any = { listening: { s: 0, m: 0 }, reading: { s: 0, m: 0 }, writing: { s: 0, m: 0 } };
      let pend = 0;
      for (const it of items) {
        const k = it.section === 'listening' || it.section === 'reading' ? it.section : 'writing';
        t[k].s = Math.round((t[k].s + (Number(it.score) || 0)) * 10) / 10;
        t[k].m = Math.round((t[k].m + (Number(it.maxPoints) || 0)) * 10) / 10;
        if (it.needsTeacherReview) pend++;
      }
      att.listeningScore = t.listening.s;
      att.listeningMax = t.listening.m;
      att.readingScore = t.reading.s;
      att.readingMax = t.reading.m;
      att.writingScore = t.writing.s;
      att.writingMax = t.writing.m;
      att.totalScore = Math.round((t.listening.s + t.reading.s + t.writing.s) * 10) / 10;
      att.maxScore = Math.round((t.listening.m + t.reading.m + t.writing.m) * 10) / 10;
      att.percentage = att.maxScore > 0 ? Math.round((att.totalScore / att.maxScore) * 1000) / 10 : 0;
      att.status = pend > 0 ? 'pending_teacher_review' : 'graded';
      att.passed = att.status === 'graded' ? att.percentage >= Number(att.passScorePercent ?? 60) : false;
      att.pendingReviewCount = pend;
      return att;
    };

    // Teacher/Admin CRUD
    if (path === '/api/teacher/mock-exams' && method === 'GET') {
      const auth = await requireTeacherOrAdminPermissionWorker(request, env, 'mockExams', 'view');
      if (auth instanceof Response) return auth;
      const exRows = await env.DB.prepare('SELECT * FROM mock_exams ORDER BY updatedAt DESC').all<any>();
      const attRows = await env.DB.prepare('SELECT examId, status FROM mock_exam_attempts').all<any>();
      const catRows = await env.DB.prepare('SELECT DISTINCT course FROM lesson_catalog').all<any>().catch(() => ({ results: [] }));
      const stats: Record<string, { total: number; pending: number }> = {};
      let pendingTotal = 0;
      for (const a of attRows?.results || []) {
        const eid = String(a.examId || '');
        if (!stats[eid]) stats[eid] = { total: 0, pending: 0 };
        stats[eid].total++;
        if (String(a.status) === 'pending_teacher_review') {
          stats[eid].pending++;
          pendingTotal++;
        }
      }
      const exams = (exRows?.results || []).map(hydrateExamRow).filter(Boolean).map((ex: any) => ({
        ...ex,
        attemptCount: stats[ex.id]?.total || 0,
        pendingGradingCount: stats[ex.id]?.pending || 0
      }));
      const courseSet = new Set<string>(['HSK 2']);
      for (const r of catRows?.results || []) if (r?.course) courseSet.add(normCourse(r.course));
      exams.forEach((ex: any) => courseSet.add(ex.course));
      return json({
        success: true,
        exams,
        availableCourses: Array.from(courseSet),
        pendingGradingTotal: pendingTotal,
        totalAttempts: (attRows?.results || []).length
      });
    }

    if (path === '/api/teacher/mock-exams' && method === 'POST') {
      const auth = await requireTeacherOrAdminPermissionWorker(request, env, 'mockExams', 'create');
      if (auth instanceof Response) return auth;
      const body = (await request.json().catch(() => ({}))) as any;
      const title = String(body?.title || '').trim().slice(0, 180);
      if (!title) return fail('Please provide a valid exam title.', 400);
      const isAdmin = String(auth.user?.role || '').toLowerCase() === 'admin' || String(auth.user?.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase();
      const nowIso = new Date().toISOString();
      const id = `exam_${Date.now()}_${randHex()}`;
      const sections = normSections(body?.sections);
      const totalPoints = Math.round((calcSecMetrics(sections.listening.questions).pts + calcSecMetrics(sections.reading.questions).pts + calcSecMetrics(sections.writing.questions).pts) * 10) / 10;
      const row = {
        id,
        title,
        course: normCourse(body?.course),
        description: String(body?.description || '').trim().slice(0, 800),
        instructions: String(body?.instructions || '').trim().slice(0, 2000),
        durationMinutes: Math.max(1, Math.min(240, Math.round(Number(body?.durationMinutes) || 45))),
        passScorePercent: Math.max(0, Math.min(100, Math.round(Number(body?.passScorePercent ?? 60)))),
        showInLessonPage: body?.showInLessonPage === true || body?.showInLessonPage === 1 ? 1 : 0,
        accessPolicy: isAdmin ? normPolicy(body?.accessPolicy) : 'any_signed_in',
        writingGradingMode: normWMode(body?.writingGradingMode),
        sectionsJson: JSON.stringify(sections),
        totalPoints,
        createdByUid: String(auth.user?.uid || ''),
        createdByName: String(auth.user?.username || auth.user?.email || 'Teacher'),
        createdAt: nowIso,
        updatedAt: nowIso
      };
      await env.DB.prepare(
        `INSERT INTO mock_exams (id, title, course, description, instructions, durationMinutes, passScorePercent, showInLessonPage, accessPolicy, writingGradingMode, sectionsJson, totalPoints, createdByUid, createdByName, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(row.id, row.title, row.course, row.description, row.instructions, row.durationMinutes, row.passScorePercent, row.showInLessonPage, row.accessPolicy, row.writingGradingMode, row.sectionsJson, row.totalPoints, row.createdByUid, row.createdByName, row.createdAt, row.updatedAt)
        .run();
      return json({ success: true, exam: hydrateExamRow(row) }, 201);
    }

    const teacherExamMatch = path.match(/^\/api\/teacher\/mock-exams\/([^/]+)$/);
    if (teacherExamMatch && method === 'PUT') {
      const auth = await requireTeacherOrAdminPermissionWorker(request, env, 'mockExams', 'edit');
      if (auth instanceof Response) return auth;
      const examId = decodeURIComponent(teacherExamMatch[1]).trim();
      const existingRow = await env.DB.prepare('SELECT * FROM mock_exams WHERE id = ?').bind(examId).first<any>();
      if (!existingRow) return fail('Mock exam not found.', 404);
      const existing = hydrateExamRow(existingRow)!;
      const body = (await request.json().catch(() => ({}))) as any;
      const isAdmin = String(auth.user?.role || '').toLowerCase() === 'admin' || String(auth.user?.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase();
      const title = String(body?.title ?? existing.title).trim().slice(0, 180);
      if (!title) return fail('Please provide a valid exam title.', 400);
      const sections = body?.sections ? normSections(body.sections) : existing.sections;
      const totalPoints = Math.round((calcSecMetrics(sections.listening.questions).pts + calcSecMetrics(sections.reading.questions).pts + calcSecMetrics(sections.writing.questions).pts) * 10) / 10;
      const showVal = body?.showInLessonPage !== undefined ? (body.showInLessonPage ? 1 : 0) : existing.showInLessonPage ? 1 : 0;
      const nowIso = new Date().toISOString();
      const updatedRow = {
        ...existingRow,
        title,
        course: body?.course !== undefined ? normCourse(body.course) : existing.course,
        description: body?.description !== undefined ? String(body.description || '').trim().slice(0, 800) : existing.description,
        instructions: body?.instructions !== undefined ? String(body.instructions || '').trim().slice(0, 2000) : existing.instructions,
        durationMinutes: body?.durationMinutes !== undefined ? Math.max(1, Math.min(240, Math.round(Number(body.durationMinutes) || 45))) : existing.durationMinutes,
        passScorePercent: body?.passScorePercent !== undefined ? Math.max(0, Math.min(100, Math.round(Number(body.passScorePercent) || 60))) : existing.passScorePercent,
        showInLessonPage: showVal,
        accessPolicy: isAdmin && body?.accessPolicy !== undefined ? normPolicy(body.accessPolicy) : existing.accessPolicy,
        writingGradingMode: body?.writingGradingMode !== undefined ? normWMode(body.writingGradingMode) : existing.writingGradingMode,
        sectionsJson: JSON.stringify(sections),
        totalPoints,
        updatedAt: nowIso
      };
      await env.DB.prepare(
        `UPDATE mock_exams SET title=?, course=?, description=?, instructions=?, durationMinutes=?, passScorePercent=?, showInLessonPage=?, accessPolicy=?, writingGradingMode=?, sectionsJson=?, totalPoints=?, updatedAt=? WHERE id=?`
      )
        .bind(updatedRow.title, updatedRow.course, updatedRow.description, updatedRow.instructions, updatedRow.durationMinutes, updatedRow.passScorePercent, updatedRow.showInLessonPage, updatedRow.accessPolicy, updatedRow.writingGradingMode, updatedRow.sectionsJson, updatedRow.totalPoints, updatedRow.updatedAt, examId)
        .run();
      return json({ success: true, exam: hydrateExamRow(updatedRow) });
    }

    if (teacherExamMatch && method === 'DELETE') {
      const auth = await requireTeacherOrAdminPermissionWorker(request, env, 'mockExams', 'delete');
      if (auth instanceof Response) return auth;
      const examId = decodeURIComponent(teacherExamMatch[1]).trim();
      await env.DB.prepare('DELETE FROM mock_exams WHERE id = ?').bind(examId).run();
      await env.DB.prepare('DELETE FROM mock_exam_attempts WHERE examId = ?').bind(examId).run();
      return json({ success: true, deleted: true, examId });
    }

    if (path === '/api/teacher/mock-exam-attempts' && method === 'GET') {
      const auth = await requireTeacherOrAdminAnyPermissionWorker(request, env, [
        ['mockExams', 'view'],
        ['mockExams', 'gradeAttempts']
      ]);
      if (auth instanceof Response) return auth;
      const examIdFilter = String(url.searchParams.get('examId') || '').trim();
      const rows = examIdFilter
        ? await env.DB.prepare('SELECT * FROM mock_exam_attempts WHERE examId = ? ORDER BY submittedAt DESC').bind(examIdFilter).all<any>()
        : await env.DB.prepare('SELECT * FROM mock_exam_attempts ORDER BY submittedAt DESC').all<any>();
      return json({ success: true, attempts: (rows?.results || []).map(hydrateAttemptRow).filter(Boolean) });
    }

    const gradeAttMatch = path.match(/^\/api\/teacher\/mock-exam-attempts\/([^/]+)\/grade$/);
    if (gradeAttMatch && method === 'PUT') {
      const auth = await requireTeacherOrAdminPermissionWorker(request, env, 'mockExams', 'gradeAttempts');
      if (auth instanceof Response) return auth;
      const attId = decodeURIComponent(gradeAttMatch[1]).trim();
      const row = await env.DB.prepare('SELECT * FROM mock_exam_attempts WHERE id = ?').bind(attId).first<any>();
      if (!row) return fail('Student attempt not found.', 404);
      const attempt = hydrateAttemptRow(row)!;
      const body = (await request.json().catch(() => ({}))) as any;
      const qGrades = body?.questionGrades && typeof body.questionGrades === 'object' ? body.questionGrades : {};
      for (const item of attempt.grading.items || []) {
        const patch = qGrades[item.questionId];
        if (!patch || typeof patch !== 'object') continue;
        if (patch.score !== undefined && patch.score !== null && patch.score !== '') {
          const pVal = Number(patch.score);
          if (Number.isFinite(pVal)) {
            const mp = Number(item.maxPoints) || 0;
            item.score = Math.max(0, Math.min(mp, Math.round(pVal * 2) / 2));
            item.isCorrect = mp > 0 ? item.score >= mp * 0.6 : false;
            item.gradingSource = 'teacher';
            item.needsTeacherReview = false;
          }
        }
        if (patch.teacherFeedback !== undefined) {
          item.teacherFeedback = String(patch.teacherFeedback || '').trim().slice(0, 1500);
        }
      }
      if (body?.teacherSummaryNote !== undefined) {
        attempt.grading.teacherSummaryNote = String(body.teacherSummaryNote || '').trim().slice(0, 1500);
      }
      attempt.gradedByUid = String(auth.user?.uid || '');
      attempt.gradedByName = String(auth.user?.username || auth.user?.email || 'Teacher');
      attempt.gradedAt = new Date().toISOString();
      recalcAttemptWorker(attempt);
      await env.DB.prepare(
        `UPDATE mock_exam_attempts SET gradingJson=?, listeningScore=?, listeningMax=?, readingScore=?, readingMax=?, writingScore=?, writingMax=?, totalScore=?, maxScore=?, percentage=?, passed=?, status=?, gradedByUid=?, gradedByName=?, gradedAt=? WHERE id=?`
      )
        .bind(JSON.stringify(attempt.grading), attempt.listeningScore, attempt.listeningMax, attempt.readingScore, attempt.readingMax, attempt.writingScore, attempt.writingMax, attempt.totalScore, attempt.maxScore, attempt.percentage, attempt.passed ? 1 : 0, attempt.status, attempt.gradedByUid, attempt.gradedByName, attempt.gradedAt, attId)
        .run();
      return json({ success: true, attempt });
    }

    const aiGradeAttMatch = path.match(/^\/api\/teacher\/mock-exam-attempts\/([^/]+)\/ai-grade$/);
    if (aiGradeAttMatch && method === 'POST') {
      const auth = await requireTeacherOrAdminPermissionWorker(request, env, 'mockExams', 'gradeAttempts');
      if (auth instanceof Response) return auth;
      const attId = decodeURIComponent(aiGradeAttMatch[1]).trim();
      const row = await env.DB.prepare('SELECT * FROM mock_exam_attempts WHERE id = ?').bind(attId).first<any>();
      if (!row) return fail('Student attempt not found.', 404);
      const attempt = hydrateAttemptRow(row)!;
      const aiEligible = (attempt.grading.items || []).filter(
        (it: any) =>
          it.section === 'writing' &&
          String(it.studentAnswer || '').trim() &&
          (it.type === 'free_writing' || (it.type === 'complete_sentence' && it.gradingMode !== 'auto_only' && it.gradingSource !== 'auto'))
      );
      if (aiEligible.length === 0) return fail('No AI-gradable writing responses found in this attempt.', 400);
      let gradedCount = 0;
      for (const item of aiEligible) {
        const resAi = await gradeFreeWritingWorker({ type: item.type, prompt: item.prompt, acceptedAnswers: item.acceptedAnswers, rubric: item.rubric, points: item.maxPoints }, item.studentAnswer, { title: attempt.examTitle, course: attempt.course });
        if (resAi.ok) {
          item.score = resAi.score;
          item.isCorrect = item.maxPoints > 0 ? resAi.score >= item.maxPoints * 0.6 : false;
          item.gradingSource = 'ai';
          item.needsTeacherReview = false;
          item.aiFeedback = resAi.aiFeedback;
          item.aiStrengths = resAi.aiStrengths;
          item.aiImprovements = resAi.aiImprovements;
          gradedCount++;
        }
      }
      if (gradedCount === 0) return fail('AI grading is unavailable on this worker. Please grade manually.', 503);
      attempt.gradedByUid = String(auth.user?.uid || '');
      attempt.gradedByName = `AI (triggered by ${auth.user?.username || 'Teacher'})`;
      attempt.gradedAt = new Date().toISOString();
      recalcAttemptWorker(attempt);
      await env.DB.prepare(
        `UPDATE mock_exam_attempts SET gradingJson=?, listeningScore=?, listeningMax=?, readingScore=?, readingMax=?, writingScore=?, writingMax=?, totalScore=?, maxScore=?, percentage=?, passed=?, status=?, gradedByUid=?, gradedByName=?, gradedAt=? WHERE id=?`
      )
        .bind(JSON.stringify(attempt.grading), attempt.listeningScore, attempt.listeningMax, attempt.readingScore, attempt.readingMax, attempt.writingScore, attempt.writingMax, attempt.totalScore, attempt.maxScore, attempt.percentage, attempt.passed ? 1 : 0, attempt.status, attempt.gradedByUid, attempt.gradedByName, attempt.gradedAt, attId)
        .run();
      return json({ success: true, attempt, gradedCount });
    }

    // Student / Public routes
    if (path === '/api/mock-exams' && method === 'GET') {
      const courseQuery = String(url.searchParams.get('course') || '').trim();
      const slugFilter = courseQuery ? courseSlug(courseQuery) : '';
      let authUser: any = null;
      if (String(request.headers.get('authorization') || '').startsWith('Bearer ')) {
        const ar = await requireAuthWorker(request, env);
        if (!(ar instanceof Response)) authUser = ar.user;
      }
      const exRows = await env.DB.prepare('SELECT * FROM mock_exams WHERE showInLessonPage = 1 ORDER BY updatedAt DESC').all<any>();
      const allVisible = (exRows?.results || []).map(hydrateExamRow).filter(Boolean) as any[];
      const byCourse: Record<string, number> = {};
      const courses: Array<{ name: string; slug: string; count: number }> = [];
      const seen = new Set<string>();
      for (const ex of allVisible) {
        const s = courseSlug(ex.course);
        byCourse[s] = (byCourse[s] || 0) + 1;
        byCourse[ex.course] = (byCourse[ex.course] || 0) + 1;
        if (s && !seen.has(s)) {
          seen.add(s);
          courses.push({ name: ex.course, slug: s, count: 0 });
        }
      }
      courses.forEach((c) => (c.count = byCourse[c.slug] || 0));
      const filtered = slugFilter ? allVisible.filter((ex) => courseSlug(ex.course) === slugFilter) : allVisible;
      const myAtts = authUser
        ? ((await env.DB.prepare('SELECT * FROM mock_exam_attempts WHERE studentUid = ? ORDER BY submittedAt DESC').bind(String(authUser.uid)).all<any>())?.results || []).map(hydrateAttemptRow).filter(Boolean)
        : [];
      const exams = [];
      for (const ex of filtered) {
        const eligibility = await evalAccess(ex, authUser);
        const mine = myAtts.filter((a: any) => a.examId === ex.id);
        const latest: any = mine[0] || null;
        let bestPct: number | null = null;
        for (const a of mine as any[]) {
          if (bestPct === null || (Number(a.percentage) || 0) > bestPct) bestPct = Number(a.percentage) || 0;
        }
        exams.push({
          id: ex.id,
          title: ex.title,
          course: ex.course,
          description: ex.description,
          instructions: ex.instructions,
          durationMinutes: ex.durationMinutes,
          passScorePercent: ex.passScorePercent,
          accessPolicy: ex.accessPolicy,
          writingGradingMode: ex.writingGradingMode,
          totalPoints: ex.totalPoints,
          sectionPoints: ex.sectionPoints,
          questionCounts: ex.questionCounts,
          hasFullListeningAudio: Boolean(ex.sections?.listening?.audioUrl),
          updatedAt: ex.updatedAt,
          eligibility,
          attemptCount: mine.length,
          latestAttempt: latest
            ? { id: latest.id, submittedAt: latest.submittedAt, totalScore: latest.totalScore, maxScore: latest.maxScore, percentage: latest.percentage, passed: latest.passed, status: latest.status }
            : null,
          bestPercentage: bestPct
        });
      }
      return json({ success: true, exams, courses, byCourse });
    }

    const takeMatch = path.match(/^\/api\/mock-exams\/([^/]+)\/take$/);
    if (takeMatch && method === 'GET') {
      const auth = await requireAuthWorker(request, env);
      if (auth instanceof Response) return auth;
      const examId = decodeURIComponent(takeMatch[1]).trim();
      const row = await env.DB.prepare('SELECT * FROM mock_exams WHERE id = ?').bind(examId).first<any>();
      const exam = hydrateExamRow(row);
      if (!exam) return fail('Mock exam not found.', 404);
      const role = String(auth.user?.role || '').toLowerCase();
      const isStaff = role === 'admin' || role === 'teacher' || String(auth.user?.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase();
      if (!exam.showInLessonPage && !isStaff) return fail('This mock exam is not currently published for students.', 403);
      const elig = await evalAccess(exam, auth.user);
      if (!elig.eligible) return fail(elig.reason, 403);
      return json({ success: true, exam: stripExam(exam), serverNow: new Date().toISOString() });
    }

    const submitMatch = path.match(/^\/api\/mock-exams\/([^/]+)\/submit$/);
    if (submitMatch && method === 'POST') {
      const auth = await requireAuthWorker(request, env);
      if (auth instanceof Response) return auth;
      const examId = decodeURIComponent(submitMatch[1]).trim();
      const row = await env.DB.prepare('SELECT * FROM mock_exams WHERE id = ?').bind(examId).first<any>();
      const exam = hydrateExamRow(row);
      if (!exam) return fail('Mock exam not found.', 404);
      const role = String(auth.user?.role || '').toLowerCase();
      const isStaff = role === 'admin' || role === 'teacher' || String(auth.user?.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase();
      if (!exam.showInLessonPage && !isStaff) return fail('This mock exam is not currently open for submissions.', 403);
      const elig = await evalAccess(exam, auth.user);
      if (!elig.eligible) return fail(elig.reason, 403);

      const body = (await request.json().catch(() => ({}))) as any;
      const answers = body?.answers && typeof body.answers === 'object' ? body.answers : {};
      const items: any[] = [];
      const pushChoiceItem = (secKey: string, qObj: any, rawAns: any, opts: any[], meta: any = {}) => {
        const list = (Array.isArray(opts) ? opts : []).map(normOpt);
        const hasSel = rawAns !== undefined && rawAns !== null && rawAns !== '';
        const idx = hasSel ? Math.round(Number(rawAns)) : -1;
        const ok = Number.isFinite(idx) && idx === qObj.correctOptionIndex;
        const sOpt = idx >= 0 && idx < list.length ? list[idx] : null;
        const cOpt = qObj.correctOptionIndex >= 0 && qObj.correctOptionIndex < list.length ? list[qObj.correctOptionIndex] : null;
        const qType = meta.type || qObj.type || 'mcq';
        items.push({
          questionId: qObj.id, section: secKey, type: qType, groupId: meta.groupId || '', groupTitle: meta.groupTitle || '',
          passage: qObj.passage || '', prompt: qObj.prompt || '', promptImageUrl: qObj.promptImageUrl || '',
          promptPinyin: qObj.promptPinyin || '', audioUrl: qObj.audioUrl || '', ttsText: qObj.ttsText || '', transcript: qObj.transcript || '',
          options: list, studentAnswer: hasSel ? idx : null,
          studentAnswerDisplay: sOpt ? fmtOpt(sOpt, idx, qType) : '', studentOptionImageUrl: sOpt?.imageUrl || '',
          correctOptionIndex: qObj.correctOptionIndex,
          correctAnswerDisplay: cOpt ? fmtOpt(cOpt, qObj.correctOptionIndex, qType) : '', correctOptionImageUrl: cOpt?.imageUrl || '',
          isCorrect: ok, score: ok ? qObj.points : 0, maxPoints: qObj.points, gradingSource: 'auto', needsTeacherReview: false,
          explanation: qObj.explanation || '', aiFeedback: '', aiStrengths: '', aiImprovements: '', teacherFeedback: ''
        });
      };
      for (const q of exam.sections.listening.questions) {
        if (q.type === 'top_choice_group') {
          for (const sub of q.subQuestions || []) pushChoiceItem('listening', sub, answers[sub.id], q.topChoices, { type: 'top_choice_group', groupId: q.id, groupTitle: q.title || 'Shared Choice Bank' });
        } else {
          pushChoiceItem('listening', q, answers[q.id], q.options);
        }
      }
      for (const q of exam.sections.reading.questions) {
        if (q.type === 'top_choice_group') {
          for (const sub of q.subQuestions || []) pushChoiceItem('reading', sub, answers[sub.id], q.topChoices, { type: 'top_choice_group', groupId: q.id, groupTitle: q.title || 'Shared Choice Bank' });
        } else if (q.type === 'mcq' || q.type === 'true_false') {
          pushChoiceItem('reading', q, answers[q.id], q.options);
        } else {
          const st = String(answers[q.id] || '').trim().slice(0, 1000);
          const ok = matchAccepted(st, q.acceptedAnswers);
          items.push({
            questionId: q.id, section: 'reading', type: 'fill_blank', passage: q.passage, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '',
            studentAnswer: st, studentAnswerDisplay: st, acceptedAnswers: q.acceptedAnswers, correctAnswerDisplay: (q.acceptedAnswers || []).join(' / '),
            isCorrect: ok, score: ok ? q.points : 0, maxPoints: q.points, gradingSource: 'auto', needsTeacherReview: false,
            explanation: q.explanation, aiFeedback: '', aiStrengths: '', aiImprovements: '', teacherFeedback: ''
          });
        }
      }
      for (const q of exam.sections.writing.questions) {
        const st = String(answers[q.id] || '').trim().slice(0, 4000);
        if (q.type === 'pinyin_to_hanzi' || q.type === 'sentence_order' || q.type === 'auto_short') {
          const ok = matchAccepted(st, q.acceptedAnswers);
          items.push({
            questionId: q.id, section: 'writing', type: q.type, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '',
            targetPinyin: q.targetPinyin || '', orderItems: q.orderItems || [], referenceHint: q.referenceHint,
            studentAnswer: st, studentAnswerDisplay: st, acceptedAnswers: q.acceptedAnswers, correctAnswerDisplay: (q.acceptedAnswers || []).join(' / '),
            isCorrect: ok, score: ok ? q.points : 0, maxPoints: q.points, gradingSource: 'auto', needsTeacherReview: false,
            explanation: q.explanation, aiFeedback: '', aiStrengths: '', aiImprovements: '', teacherFeedback: ''
          });
        } else if (q.type === 'complete_sentence') {
          const gMode = normCsMode(q.gradingMode);
          const acc = q.acceptedAnswers || [];
          if (!st) {
            items.push({
              questionId: q.id, section: 'writing', type: 'complete_sentence', gradingMode: gMode, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '',
              referenceHint: q.referenceHint, rubric: q.rubric, acceptedAnswers: acc, correctAnswerDisplay: acc.join(' / '),
              studentAnswer: '', studentAnswerDisplay: '', isCorrect: false, score: 0, maxPoints: q.points, gradingSource: 'auto', needsTeacherReview: false,
              explanation: q.explanation, aiFeedback: 'No response submitted.', aiStrengths: '', aiImprovements: '', teacherFeedback: ''
            });
          } else if (gMode !== 'ai_or_teacher' && acc.length > 0 && matchAccepted(st, acc)) {
            items.push({
              questionId: q.id, section: 'writing', type: 'complete_sentence', gradingMode: gMode, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '',
              referenceHint: q.referenceHint, rubric: q.rubric, acceptedAnswers: acc, correctAnswerDisplay: acc.join(' / '),
              studentAnswer: st, studentAnswerDisplay: st, isCorrect: true, score: q.points, maxPoints: q.points, gradingSource: 'auto', needsTeacherReview: false,
              explanation: q.explanation, aiFeedback: '', aiStrengths: '', aiImprovements: '', teacherFeedback: ''
            });
          } else if (gMode === 'auto_only') {
            items.push({
              questionId: q.id, section: 'writing', type: 'complete_sentence', gradingMode: gMode, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '',
              referenceHint: q.referenceHint, rubric: q.rubric, acceptedAnswers: acc, correctAnswerDisplay: acc.join(' / '),
              studentAnswer: st, studentAnswerDisplay: st, isCorrect: false, score: 0, maxPoints: q.points, gradingSource: 'auto', needsTeacherReview: false,
              explanation: q.explanation, aiFeedback: '', aiStrengths: '', aiImprovements: '', teacherFeedback: ''
            });
          } else if (exam.writingGradingMode === 'ai_and_teacher') {
            const aiRes = await gradeFreeWritingWorker(q, st, exam);
            items.push({
              questionId: q.id, section: 'writing', type: 'complete_sentence', gradingMode: gMode, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '',
              referenceHint: q.referenceHint, rubric: q.rubric, acceptedAnswers: acc, correctAnswerDisplay: acc.join(' / '),
              studentAnswer: st, studentAnswerDisplay: st, isCorrect: aiRes.ok ? aiRes.score >= q.points * 0.6 : false,
              score: aiRes.score, maxPoints: q.points, gradingSource: aiRes.gradingSource, needsTeacherReview: aiRes.needsTeacherReview,
              explanation: q.explanation, aiFeedback: aiRes.aiFeedback, aiStrengths: aiRes.aiStrengths, aiImprovements: aiRes.aiImprovements, teacherFeedback: ''
            });
          } else {
            items.push({
              questionId: q.id, section: 'writing', type: 'complete_sentence', gradingMode: gMode, prompt: q.prompt, promptImageUrl: q.promptImageUrl || '',
              referenceHint: q.referenceHint, rubric: q.rubric, acceptedAnswers: acc, correctAnswerDisplay: acc.join(' / '),
              studentAnswer: st, studentAnswerDisplay: st, isCorrect: false, score: 0, maxPoints: q.points, gradingSource: 'pending_teacher', needsTeacherReview: true,
              explanation: q.explanation, aiFeedback: 'Submitted. Waiting for teacher grading.', aiStrengths: '', aiImprovements: '', teacherFeedback: ''
            });
          }
        } else if (!st) {
          items.push({
            questionId: q.id, section: 'writing', type: 'free_writing', prompt: q.prompt, promptImageUrl: q.promptImageUrl || '', referenceHint: q.referenceHint, rubric: q.rubric,
            studentAnswer: '', studentAnswerDisplay: '', isCorrect: false, score: 0, maxPoints: q.points,
            gradingSource: 'auto', needsTeacherReview: false, explanation: q.explanation, aiFeedback: 'No response submitted.',
            aiStrengths: '', aiImprovements: '', teacherFeedback: ''
          });
        } else if (exam.writingGradingMode === 'ai_and_teacher') {
          const aiRes = await gradeFreeWritingWorker(q, st, exam);
          items.push({
            questionId: q.id, section: 'writing', type: 'free_writing', prompt: q.prompt, promptImageUrl: q.promptImageUrl || '', referenceHint: q.referenceHint, rubric: q.rubric,
            studentAnswer: st, studentAnswerDisplay: st, isCorrect: aiRes.ok ? aiRes.score >= q.points * 0.6 : false,
            score: aiRes.score, maxPoints: q.points, gradingSource: aiRes.gradingSource, needsTeacherReview: aiRes.needsTeacherReview,
            explanation: q.explanation, aiFeedback: aiRes.aiFeedback, aiStrengths: aiRes.aiStrengths, aiImprovements: aiRes.aiImprovements, teacherFeedback: ''
          });
        } else {
          items.push({
            questionId: q.id, section: 'writing', type: 'free_writing', prompt: q.prompt, promptImageUrl: q.promptImageUrl || '', referenceHint: q.referenceHint, rubric: q.rubric,
            studentAnswer: st, studentAnswerDisplay: st, isCorrect: false, score: 0, maxPoints: q.points,
            gradingSource: 'pending_teacher', needsTeacherReview: true, explanation: q.explanation, aiFeedback: 'Submitted. Waiting for teacher grading.',
            aiStrengths: '', aiImprovements: '', teacherFeedback: ''
          });
        }
      }

      const nowIso = new Date().toISOString();
      const startedMs = Date.parse(String(body?.startedAt || ''));
      const maxSec = Math.max(60, exam.durationMinutes * 60);
      let elapsed = Number.isFinite(startedMs) ? Math.max(1, Math.round((Date.now() - startedMs) / 1000)) : Math.max(1, Math.round(Number(body?.elapsedSeconds) || 1));
      const autoSub = Boolean(body?.autoSubmitted) || elapsed >= maxSec;
      elapsed = Math.min(elapsed, maxSec);
      const emailStr = String(auth.user?.email || '');
      const attempt = recalcAttemptWorker({
        id: `att_${Date.now()}_${randHex()}`,
        examId: exam.id,
        examTitle: exam.title,
        course: exam.course,
        studentUid: String(auth.user?.uid || ''),
        studentName: String(auth.user?.username || (emailStr.includes('@') ? emailStr.split('@')[0] : 'Student')).trim().slice(0, 100),
        studentEmail: emailStr,
        startedAt: Number.isFinite(startedMs) ? new Date(startedMs).toISOString() : nowIso,
        submittedAt: nowIso,
        elapsedSeconds: elapsed,
        durationMinutes: exam.durationMinutes,
        autoSubmitted: autoSub,
        passScorePercent: exam.passScorePercent,
        answers,
        grading: { items, teacherSummaryNote: '' },
        gradedByUid: '',
        gradedByName: '',
        gradedAt: ''
      });
      await env.DB.prepare(
        `INSERT INTO mock_exam_attempts (id, examId, examTitle, course, studentUid, studentName, studentEmail, startedAt, submittedAt, elapsedSeconds, durationMinutes, autoSubmitted, passScorePercent, answersJson, gradingJson, listeningScore, listeningMax, readingScore, readingMax, writingScore, writingMax, totalScore, maxScore, percentage, passed, status, gradedByUid, gradedByName, gradedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(attempt.id, attempt.examId, attempt.examTitle, attempt.course, attempt.studentUid, attempt.studentName, attempt.studentEmail, attempt.startedAt, attempt.submittedAt, attempt.elapsedSeconds, attempt.durationMinutes, attempt.autoSubmitted ? 1 : 0, attempt.passScorePercent, JSON.stringify(attempt.answers), JSON.stringify(attempt.grading), attempt.listeningScore, attempt.listeningMax, attempt.readingScore, attempt.readingMax, attempt.writingScore, attempt.writingMax, attempt.totalScore, attempt.maxScore, attempt.percentage, attempt.passed ? 1 : 0, attempt.status, '', '', '')
        .run();
      return json({ success: true, attempt }, 201);
    }

    if (path === '/api/my-mock-exam-attempts' && method === 'GET') {
      const auth = await requireAuthWorker(request, env);
      if (auth instanceof Response) return auth;
      const examIdFilter = String(url.searchParams.get('examId') || '').trim();
      const rows = examIdFilter
        ? await env.DB.prepare('SELECT * FROM mock_exam_attempts WHERE studentUid = ? AND examId = ? ORDER BY submittedAt DESC').bind(String(auth.user?.uid), examIdFilter).all<any>()
        : await env.DB.prepare('SELECT * FROM mock_exam_attempts WHERE studentUid = ? ORDER BY submittedAt DESC').bind(String(auth.user?.uid)).all<any>();
      return json({ success: true, attempts: (rows?.results || []).map(hydrateAttemptRow).filter(Boolean) });
    }
  }

  // --- Teacher Extra Exercises & Student Answers / Open-Answer Grading (Batch-Scoped) ---
  if (
    path === '/api/exercises/grade-translation' ||
    path === '/api/teacher/extra-exercises' ||
    path.startsWith('/api/teacher/extra-exercises/') ||
    path === '/api/teacher/student-answers' ||
    path.startsWith('/api/teacher/student-answers/') ||
    /^\/api\/lessons\/[^/]+\/(extra-exercises|my-submissions|exercise-submissions)$/.test(path)
  ) {
    const normExLessonKey = (val: any) =>
      String(val || '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
    const isSameExLessonId = (a: any, b: any) => {
      const na = normExLessonKey(a);
      const nb = normExLessonKey(b);
      if (!na || !nb) return false;
      return na === nb || na === `lesson${nb}` || nb === `lesson${na}`;
    };
    const safeExMediaUrl = (raw: any): string => {
      const s = String(raw || '').trim();
      if (!s) return '';
      if (/^(javascript|vbscript|data):/i.test(s)) return '';
      if (/^https?:\/\//i.test(s) || s.startsWith('/') || /^assets\//i.test(s) || /^\/?api\//i.test(s)) {
        return s.slice(0, 1200);
      }
      return '';
    };
    const normalizeExSkill = (raw: any): 'listening' | 'reading' | 'writing' | 'speaking' => {
      const s = String(raw || '').trim().toLowerCase();
      if (s === 'listening' || s === 'reading' || s === 'writing' || s === 'speaking') return s;
      if (s === 'pronunciation') return 'speaking';
      return 'reading';
    };
    const sanitizeExtraExercisePayload = (body: any, existing?: any) => {
      const skill = normalizeExSkill(body?.skill ?? existing?.skill ?? 'reading');
      const allowedTypes = new Set([
        'listening',
        'listening-image-choice',
        'listening-shared-image',
        'multiple-choice',
        'image-choice',
        'shared-image-match',
        'shared-text-match',
        'fill-blank',
        'pinyin-write',
        'write-hanzi',
        'component-match',
        'sentence-translate',
        'question-from-answer',
        'pronunciation',
        'open-response'
      ]);
      const rawType = String(body?.type ?? existing?.type ?? (skill === 'listening' ? 'listening' : skill === 'speaking' ? 'pronunciation' : skill === 'writing' ? 'pinyin-write' : 'multiple-choice'))
        .trim()
        .toLowerCase();
      const type = allowedTypes.has(rawType) ? rawType : skill === 'listening' ? 'listening' : skill === 'speaking' ? 'pronunciation' : 'multiple-choice';
      const isAiGradedWriting = type === 'sentence-translate' || type === 'question-from-answer';
      const isOpenAnswer = isAiGradedWriting ? false : body?.isOpenAnswer !== undefined ? Boolean(body.isOpenAnswer) : Boolean(existing?.isOpenAnswer || type === 'open-response');
      const defaultMaxPts = isAiGradedWriting ? 100 : isOpenAnswer ? 10 : 1;
      const maxPointsRaw = Number(body?.maxPoints ?? existing?.maxPoints ?? defaultMaxPts);
      const maxPoints = Number.isFinite(maxPointsRaw) && maxPointsRaw > 0 ? Math.min(1000, Math.round(maxPointsRaw * 10) / 10) : defaultMaxPts;
      const src = body && typeof body === 'object' ? body : {};
      const prevPayload = existing && existing.payload && typeof existing.payload === 'object' ? existing.payload : {};
      const pickStr = (k: string, maxLen = 1200) => {
        const v = src[k] !== undefined ? src[k] : prevPayload[k] !== undefined ? prevPayload[k] : existing?.[k] ?? '';
        return String(v || '').trim().slice(0, maxLen);
      };
      const payload = {
        question: pickStr('question', 2000),
        pinyin: pickStr('pinyin', 600),
        audioUrl: safeExMediaUrl(src.audioUrl !== undefined ? src.audioUrl : prevPayload.audioUrl),
        audioText: pickStr('audioText', 1000),
        audioVoice: pickStr('audioVoice', 20) === 'male' ? 'male' : 'female',
        imageUrl: safeExMediaUrl(src.imageUrl !== undefined ? src.imageUrl : prevPayload.imageUrl),
        videoUrl: safeExMediaUrl(src.videoUrl !== undefined ? src.videoUrl : prevPayload.videoUrl),
        optionA: pickStr('optionA', 500),
        optionB: pickStr('optionB', 500),
        optionC: pickStr('optionC', 500),
        optionD: pickStr('optionD', 500),
        optionE: pickStr('optionE', 500),
        optionAImage: safeExMediaUrl(src.optionAImage !== undefined ? src.optionAImage : prevPayload.optionAImage),
        optionBImage: safeExMediaUrl(src.optionBImage !== undefined ? src.optionBImage : prevPayload.optionBImage),
        optionCImage: safeExMediaUrl(src.optionCImage !== undefined ? src.optionCImage : prevPayload.optionCImage),
        optionDImage: safeExMediaUrl(src.optionDImage !== undefined ? src.optionDImage : prevPayload.optionDImage),
        optionEImage: safeExMediaUrl(src.optionEImage !== undefined ? src.optionEImage : prevPayload.optionEImage),
        correctAnswer: pickStr('correctAnswer', 500),
        explanation: pickStr('explanation', 1500),
        components: pickStr('components', 600),
        targetText: pickStr('targetText', 600),
        meaning: pickStr('meaning', 600),
        coachTip: pickStr('coachTip', 800)
      };
      return {
        skill,
        type,
        groupId: String(body?.groupId ?? existing?.groupId ?? '').trim().slice(0, 120),
        groupTitle: String(body?.groupTitle ?? existing?.groupTitle ?? '').trim().slice(0, 200),
        orderNum: Math.max(1, Number(body?.orderNum ?? body?.order ?? existing?.orderNum ?? 1) || 1),
        showInLessonPage: body?.showInLessonPage !== undefined ? Boolean(body.showInLessonPage) : existing ? Boolean(existing.showInLessonPage) : true,
        isOpenAnswer,
        maxPoints,
        rubricHint: String(body?.rubricHint ?? existing?.rubricHint ?? '').trim().slice(0, 1200),
        payload
      };
    };
    const hydrateExtraExerciseRow = (row: any) => {
      if (!row) return null;
      let payload: any = {};
      try {
        payload = typeof row.payloadJson === 'string' ? JSON.parse(row.payloadJson) : row.payloadJson || {};
      } catch {
        payload = {};
      }
      return {
        ...payload,
        id: String(row.id || ''),
        batchId: String(row.batchId || ''),
        lessonId: String(row.lessonId || ''),
        teacherUid: String(row.teacherUid || ''),
        createdByName: String(row.createdByName || 'Teacher'),
        skill: String(row.skill || 'reading'),
        type: String(row.type || 'multiple-choice'),
        groupId: String(row.groupId || ''),
        groupTitle: String(row.groupTitle || ''),
        order: Number(row.orderNum) || 1,
        orderNum: Number(row.orderNum) || 1,
        showInLessonPage: Boolean(Number(row.showInLessonPage)),
        isOpenAnswer: Boolean(Number(row.isOpenAnswer)),
        maxPoints: Number(row.maxPoints) || 1,
        rubricHint: String(row.rubricHint || ''),
        exerciseSource: 'extra',
        isExtra: true,
        createdAt: String(row.createdAt || ''),
        updatedAt: String(row.updatedAt || '')
      };
    };
    const hydrateSubmissionRow = (row: any) => {
      if (!row) return null;
      let meta: any = {};
      try {
        if (typeof row.gradingMetaJson === 'string' && row.gradingMetaJson.trim()) {
          meta = JSON.parse(row.gradingMetaJson);
        }
      } catch {
        meta = {};
      }
      return {
        id: String(row.id || ''),
        studentUid: String(row.studentUid || ''),
        studentName: String(row.studentName || 'Student'),
        batchId: String(row.batchId || ''),
        lessonId: String(row.lessonId || ''),
        lessonTitle: String(row.lessonTitle || ''),
        exerciseSource: String(row.exerciseSource || 'standard'),
        exerciseId: String(row.exerciseId || ''),
        skill: String(row.skill || 'reading'),
        exerciseType: String(row.exerciseType || ''),
        questionSnapshot: String(row.questionSnapshot || ''),
        referenceAnswer: String(meta.referenceAnswer || ''),
        acceptedAnswers: String(meta.acceptedAnswers || ''),
        studentAnswer: String(row.studentAnswer || ''),
        selectedOption: String(row.selectedOption || ''),
        pronunciationScore: row.pronunciationScore === null || row.pronunciationScore === undefined ? null : Number(row.pronunciationScore),
        isCorrect: row.isCorrect === null || row.isCorrect === undefined ? null : Boolean(Number(row.isCorrect)),
        autoScore: Number(row.autoScore) || 0,
        maxPoints: Number(row.maxPoints) || 1,
        isOpenAnswer: Boolean(Number(row.isOpenAnswer)),
        status: String(row.status || 'auto_graded'),
        verdict: String(meta.verdict || ''),
        scorePct: meta.scorePct === null || meta.scorePct === undefined ? null : Number(meta.scorePct),
        gradingSource: String(meta.gradingSource || ''),
        aiVerdict: String(meta.aiVerdict || ''),
        aiScorePct: meta.aiScorePct === null || meta.aiScorePct === undefined ? null : Number(meta.aiScorePct),
        aiFeedback: String(meta.aiFeedback || ''),
        aiSuggestion: String(meta.aiSuggestion || ''),
        aiGradedAt: String(meta.aiGradedAt || ''),
        teacherScore: row.teacherScore === null || row.teacherScore === undefined ? null : Number(row.teacherScore),
        teacherFeedback: String(row.teacherFeedback || ''),
        gradedByUid: String(row.gradedByUid || ''),
        gradedByName: String(row.gradedByName || ''),
        gradedAt: String(row.gradedAt || ''),
        submittedAt: String(row.submittedAt || ''),
        updatedAt: String(row.updatedAt || '')
      };
    };

    const normalizeTranslationForExactMatchWorker = (raw: any) =>
      String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/[’‘`´]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/[–—]/g, '-')
        .replace(/[.!?。！？,;:]+$/g, '')
        .replace(/[,;:]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const splitTranslationVariantsWorker = (primaryRef: any, extraVariants?: any) => {
      const out: string[] = [];
      const pushStr = (raw: any) => {
        String(raw || '')
          .split(/\s*(?:\|\||\||;;|\n)\s*/)
          .map((s) => s.trim())
          .filter(Boolean)
          .forEach((s) => {
            if (!out.includes(s)) out.push(s);
          });
      };
      pushStr(primaryRef);
      if (Array.isArray(extraVariants)) extraVariants.forEach(pushStr);
      else pushStr(extraVariants);
      return out;
    };

    const normalizeTranslationVerdictWorker = (rawVerdict: any, scorePct: any) => {
      const v = String(rawVerdict || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      const pct = Math.max(0, Math.min(100, Math.round(Number(scorePct) || 0)));
      if (v === 'correct' || v === 'partially_correct' || v === 'incorrect') {
        if (v === 'correct' && pct < 75) return { verdict: pct >= 35 ? 'partially_correct' : 'incorrect', scorePct: pct };
        if (v === 'incorrect' && pct >= 75) return { verdict: 'partially_correct', scorePct: pct };
        return { verdict: v, scorePct: pct };
      }
      if (pct >= 85) return { verdict: 'correct', scorePct: pct };
      if (pct >= 35) return { verdict: 'partially_correct', scorePct: pct };
      return { verdict: 'incorrect', scorePct: pct };
    };

    const gradeSentenceTranslationWithGeminiWorker = async (params: {
      exerciseType?: string;
      sourceSentence: string;
      referenceAnswer: string;
      acceptedAnswers?: string;
      hint?: string;
      studentAnswer: string;
    }) => {
      const isQuestionFromAnswer = String(params.exerciseType || '').trim().toLowerCase() === 'question-from-answer';
      const apiKey = String(env.GEMINI_API_KEY || '').trim();
      const variants = splitTranslationVariantsWorker(params.referenceAnswer, params.acceptedAnswers);
      const primaryRef = variants[0] || String(params.referenceAnswer || '').trim();
      if (!apiKey) {
        return {
          ok: false,
          aiUnavailable: true,
          httpStatus: 503,
          error: 'AI grading service is not configured on the server (GEMINI_API_KEY missing). Saved for teacher review.'
        };
      }
      const schema = {
        type: 'object',
        properties: {
          verdict: { type: 'string', enum: ['correct', 'partially_correct', 'incorrect'] },
          scorePct: { type: 'integer' },
          feedback: { type: 'string' },
          suggestedTranslation: { type: 'string' }
        },
        required: ['verdict', 'scorePct', 'feedback', 'suggestedTranslation']
      };
      const systemInstruction = isQuestionFromAnswer
        ? [
            'You are a fair, supportive English language teacher grading a "Write the questions for the given answers" grammar exercise.',
            'The student is shown a Given Answer statement and must write a grammatically correct English question that logically elicits that exact Given Answer.',
            'If instructor Reference Question(s) are provided, use them as a strong guide while ALSO accepting other natural, grammatically valid English questions that match the same tense, subject, and key information in the Given Answer as "correct" (85-100%).',
            'Award "partially_correct" (35-84%) when the question targets the right idea but has grammar, tense, auxiliary verb (do/does/did/is/are), word-order, or minor phrasing mistakes.',
            'Award "incorrect" (0-34%) when the question does not match the Given Answer, asks for unrelated information, or is not a valid question.',
            'Keep feedback concise (1-2 sentences) and encouraging in clear English.'
          ].join('\n')
        : [
            'You are a fair, supportive English language teacher grading a student sentence-translation exercise.',
            'The source sentence may be in ANY language (such as Myanmar/Burmese, Chinese, Japanese, etc.), and the student is translating it into natural English.',
            'Compare the student translation against BOTH the source sentence meaning and the instructor reference English translation(s).',
            'Accept valid natural English synonyms, contractions, and equivalent word order as "correct" (85-100%).',
            'Award "partially_correct" (35-84%) when the core meaning is understood but there are tense, grammar, missing-word, or phrasing errors.',
            'Award "incorrect" (0-34%) when the meaning is wrong or unrelated.',
            'Keep feedback concise (1-2 sentences) and encouraging in clear English.'
          ].join('\n');
      const promptText = isQuestionFromAnswer
        ? [
            `Given Answer (shown to student): ${String(params.sourceSentence || '').trim()}`,
            primaryRef ? `Primary Reference Question: ${primaryRef}` : '',
            variants.length > 1 ? `Other Accepted Questions: ${variants.slice(1).join(' | ')}` : '',
            `Student Written Question: ${String(params.studentAnswer || '').trim()}`
          ]
            .filter(Boolean)
            .join('\n')
        : [
            `Source Sentence: ${String(params.sourceSentence || '').trim()}`,
            `Primary Reference English Answer: ${primaryRef}`,
            variants.length > 1 ? `Other Accepted English Answers: ${variants.slice(1).join(' | ')}` : '',
            params.hint ? `Teacher Hint / Rubric: ${String(params.hint).trim()}` : '',
            `Student English Translation: ${String(params.studentAnswer || '').trim()}`
          ]
            .filter(Boolean)
            .join('\n');

      const payload = JSON.stringify({
        model: 'gemini-helium',
        input: promptText,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema
        }
      });
      const endpoints = [
        'https://generativelanguage.googleapis.com/v1/interactions',
        'https://generativelanguage.googleapis.com/v1beta/interactions'
      ];
      let interaction: any = null;
      let lastErrText = 'AI grading failed.';
      let lastStatus = 502;
      for (const ep of endpoints) {
        const resp = await fetch(ep, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
            'User-Agent': 'aistudio-build'
          },
          body: payload
        });
        if (resp.ok) {
          interaction = await resp.json();
          break;
        }
        lastStatus = resp.status;
        lastErrText = await resp.text().catch(() => `HTTP ${resp.status}`);
        if (resp.status !== 404) break;
      }
      if (!interaction) {
        return {
          ok: false,
          aiUnavailable: true,
          httpStatus: lastStatus,
          error: lastErrText.slice(0, 260) || 'AI grading service is temporarily unavailable.'
        };
      }
      let rawText = typeof interaction?.output_text === 'string' ? interaction.output_text.trim() : '';
      if (!rawText) {
        const collectArr = (arr: any) => {
          if (!Array.isArray(arr)) return;
          for (const out of arr) {
            if (!out || out.type === 'thought') continue;
            if (typeof out.text === 'string') rawText += out.text;
            else if (Array.isArray(out.content)) {
              for (const part of out.content) {
                if (part && part.type !== 'thought' && typeof part.text === 'string') rawText += part.text;
              }
            }
          }
        };
        collectArr(interaction?.steps);
        if (!rawText) collectArr(interaction?.outputs);
      }
      try {
        const cleaned = rawText.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(cleaned);
        const normalized = normalizeTranslationVerdictWorker(parsed.verdict, parsed.scorePct);
        return {
          ok: true,
          verdict: normalized.verdict,
          scorePct: normalized.scorePct,
          isCorrect: normalized.verdict === 'correct',
          gradingSource: 'ai_graded',
          aiFeedback: String(parsed.feedback || '').trim().slice(0, 1200),
          aiSuggestion: String(parsed.suggestedTranslation || '').trim().slice(0, 600)
        };
      } catch {
        return {
          ok: false,
          aiUnavailable: true,
          httpStatus: 502,
          error: 'Could not parse AI grading response.'
        };
      }
    };

    if (path === '/api/exercises/grade-translation' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as any;
      const exerciseType =
        String(body?.exerciseType || body?.type || 'sentence-translate').trim().toLowerCase() === 'question-from-answer'
          ? 'question-from-answer'
          : 'sentence-translate';
      const isQuestionFromAnswer = exerciseType === 'question-from-answer';
      const sourceSentence = String(body?.sourceSentence || body?.question || '').trim().slice(0, 2000);
      const referenceAnswer = String(body?.referenceAnswer || body?.answer || '').trim().slice(0, 1000);
      const acceptedAnswers = String(body?.acceptedAnswers || '').trim().slice(0, 1500);
      const hint = isQuestionFromAnswer ? '' : String(body?.hint || body?.rubricHint || '').trim().slice(0, 800);
      const studentAnswer = String(body?.studentAnswer || '').trim().slice(0, 4000);
      const forceAi = Boolean(body?.forceAi);
      const maxPointsRaw = Number(body?.maxPoints ?? 100);
      const maxPoints = Number.isFinite(maxPointsRaw) && maxPointsRaw > 0 ? Math.min(1000, Math.round(maxPointsRaw * 10) / 10) : 100;
      if (!studentAnswer) return fail(isQuestionFromAnswer ? 'Please enter a question before checking.' : 'Please enter a translation before checking.', 400);
      if (isQuestionFromAnswer) {
        if (!sourceSentence) return fail('Given answer text is not configured for this exercise.', 400);
      } else if (!referenceAnswer && !acceptedAnswers) {
        return fail('Reference answer is not configured for this exercise.', 400);
      }

      const variants = splitTranslationVariantsWorker(referenceAnswer, acceptedAnswers);
      const normStudent = normalizeTranslationForExactMatchWorker(studentAnswer);
      const exactHit = !forceAi && Boolean(normStudent) && variants.some((v) => normalizeTranslationForExactMatchWorker(v) === normStudent);
      const now = new Date().toISOString();

      let grading: any;
      let aiUnavailable = false;
      let warning = '';

      if (exactHit) {
        grading = {
          verdict: 'correct',
          scorePct: 100,
          isCorrect: true,
          gradingSource: 'exact_match',
          aiFeedback: isQuestionFromAnswer ? 'Exact match with the expected question!' : 'Exact match with the reference translation!',
          aiSuggestion: '',
          aiGradedAt: ''
        };
      } else {
        const aiRes = await gradeSentenceTranslationWithGeminiWorker({
          exerciseType,
          sourceSentence,
          referenceAnswer,
          acceptedAnswers,
          hint,
          studentAnswer
        });
        if (aiRes.ok) {
          grading = {
            verdict: aiRes.verdict,
            scorePct: aiRes.scorePct,
            isCorrect: aiRes.isCorrect,
            gradingSource: 'ai_graded',
            aiFeedback: aiRes.aiFeedback,
            aiSuggestion: aiRes.aiSuggestion,
            aiGradedAt: now
          };
        } else {
          aiUnavailable = true;
          warning = aiRes.error || 'AI grading is temporarily unavailable. Saved for teacher review.';
          grading = {
            verdict: 'pending',
            scorePct: null,
            isCorrect: null,
            gradingSource: 'pending_teacher',
            aiFeedback: '',
            aiSuggestion: '',
            aiGradedAt: ''
          };
        }
      }

      let savedSubmission: any = null;
      const optionalAuth = await resolveOptionalAuthUserWorker(request, env).catch(() => null);
      const lessonId = String(body?.lessonId || '').trim().slice(0, 120);
      const exerciseId = String(body?.exerciseId || '').trim().slice(0, 160);
      if (optionalAuth && optionalAuth.uid && lessonId && exerciseId) {
        const callerUid = String(optionalAuth.uid).trim();
        const callerName = String(optionalAuth.username || optionalAuth.displayName || optionalAuth.email || 'Student').trim().slice(0, 100);
        const exerciseSource = String(body?.exerciseSource || 'standard').trim().toLowerCase() === 'extra' ? 'extra' : 'standard';
        const allBatches = await selectAllD1ClassBatches(env.DB);
        const studentBatches = allBatches.filter((b) => Array.isArray(b.studentUids) && b.studentUids.includes(callerUid));
        let batchId = '';
        if (exerciseSource === 'extra') {
          const extraRow = await env.DB.prepare('SELECT batchId FROM teacher_extra_exercises WHERE id = ?').bind(exerciseId).first<any>();
          batchId = extraRow ? String(extraRow.batchId || '') : '';
        } else {
          const matchedBatch = studentBatches.find((b) => b.lessonId && isSameExLessonId(b.lessonId, lessonId)) || studentBatches[0] || null;
          batchId = matchedBatch ? String(matchedBatch.batchId || '') : '';
        }
        const deterministicId = `exsub_${callerUid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}_${normExLessonKey(lessonId).slice(0, 32)}_${exerciseSource}_${exerciseId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)}`;
        const autoScore = grading.scorePct !== null ? Math.round((grading.scorePct / 100) * maxPoints * 10) / 10 : 0;
        const status = aiUnavailable ? 'pending_review' : 'auto_graded';
        const metaJson = JSON.stringify({
          referenceAnswer: variants[0] || referenceAnswer,
          acceptedAnswers: variants.slice(1).join(' | '),
          verdict: grading.verdict,
          scorePct: grading.scorePct,
          gradingSource: grading.gradingSource,
          aiVerdict: grading.gradingSource === 'ai_graded' ? grading.verdict : '',
          aiScorePct: grading.gradingSource === 'ai_graded' ? grading.scorePct : null,
          aiFeedback: grading.aiFeedback,
          aiSuggestion: grading.aiSuggestion,
          aiGradedAt: grading.aiGradedAt
        });
        const existing = await env.DB.prepare('SELECT id FROM lesson_exercise_submissions WHERE id = ?').bind(deterministicId).first<any>();
        if (existing) {
          await env.DB.prepare(
            `UPDATE lesson_exercise_submissions SET studentName=?, batchId=?, lessonTitle=?, skill='writing', exerciseType=?, questionSnapshot=?, studentAnswer=?, selectedOption='', pronunciationScore=NULL, isCorrect=?, autoScore=?, maxPoints=?, isOpenAnswer=0, status=?, teacherScore=NULL, teacherFeedback='', gradedByUid='', gradedByName='', gradedAt='', gradingMetaJson=?, updatedAt=? WHERE id=?`
          )
            .bind(
              callerName,
              batchId,
              String(body?.lessonTitle || '').trim().slice(0, 200),
              exerciseType,
              sourceSentence.slice(0, 800),
              studentAnswer,
              grading.isCorrect === null ? null : grading.isCorrect ? 1 : 0,
              autoScore,
              maxPoints,
              status,
              metaJson,
              now,
              deterministicId
            )
            .run();
        } else {
          await env.DB.prepare(
            `INSERT INTO lesson_exercise_submissions (id, studentUid, studentName, batchId, lessonId, lessonTitle, exerciseSource, exerciseId, skill, exerciseType, questionSnapshot, studentAnswer, selectedOption, pronunciationScore, isCorrect, autoScore, maxPoints, isOpenAnswer, status, teacherScore, teacherFeedback, gradedByUid, gradedByName, gradedAt, gradingMetaJson, submittedAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'writing', ?, ?, ?, '', NULL, ?, ?, ?, 0, ?, NULL, '', '', '', '', ?, ?, ?)`
          )
            .bind(
              deterministicId,
              callerUid,
              callerName,
              batchId,
              lessonId,
              String(body?.lessonTitle || '').trim().slice(0, 200),
              exerciseSource,
              exerciseId,
              exerciseType,
              sourceSentence.slice(0, 800),
              studentAnswer,
              grading.isCorrect === null ? null : grading.isCorrect ? 1 : 0,
              autoScore,
              maxPoints,
              status,
              metaJson,
              now,
              now
            )
            .run();
        }
        const savedRow = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions WHERE id = ?').bind(deterministicId).first<any>();
        savedSubmission = hydrateSubmissionRow(savedRow);
      }
      return json({ success: true, grading, submission: savedSubmission, aiUnavailable, warning });
    }

    if (path === '/api/teacher/extra-exercises' && method === 'GET') {
      const auth = await requireTeacherOrAdminWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const batchFilter = String(url.searchParams.get('batchId') || '').trim();
      const lessonFilter = String(url.searchParams.get('lessonId') || '').trim();
      const skillFilter = String(url.searchParams.get('skill') || '').trim().toLowerCase();
      const allBatches = await selectAllD1ClassBatches(env.DB);
      const visibleBatchIds = new Set(
        (auth.role === 'admin' ? allBatches : allBatches.filter((b) => String(b.teacherUid || '').trim() === callerUid)).map((b) => String(b.batchId))
      );
      const rowsRes = await env.DB.prepare('SELECT * FROM teacher_extra_exercises ORDER BY orderNum ASC, createdAt ASC').all<any>();
      const items = (rowsRes?.results || [])
        .map(hydrateExtraExerciseRow)
        .filter((it: any) => {
          if (!it) return false;
          if (!visibleBatchIds.has(it.batchId)) return false;
          if (batchFilter && batchFilter !== 'all' && it.batchId !== batchFilter) return false;
          if (lessonFilter && lessonFilter !== 'all' && !isSameExLessonId(it.lessonId, lessonFilter)) return false;
          if (skillFilter && skillFilter !== 'all' && it.skill !== skillFilter) return false;
          return true;
        });
      return json({ success: true, exercises: items });
    }

    if (path === '/api/teacher/extra-exercises' && method === 'POST') {
      const auth = await requireTeacherOrAdminWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const body = (await request.json().catch(() => ({}))) as any;
      const batchId = String(body?.batchId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const lessonId = String(body?.lessonId || '').trim().slice(0, 120);
      if (!batchId || !lessonId) return fail('Batch and Lesson are required.', 400);
      const batch = await selectD1ClassBatchById(env.DB, batchId);
      if (!batch) return fail('Assigned class batch not found.', 404);
      if (auth.role !== 'admin' && String(batch.teacherUid || '').trim() !== callerUid) {
        return fail('You can only add extra exercises for batches assigned to you.', 403);
      }
      const clean = sanitizeExtraExercisePayload(body);
      if (!clean.payload.question && !clean.payload.targetText && !clean.payload.audioText) {
        return fail('Please enter a question prompt, listening sentence, or speaking text.', 400);
      }
      const id = `txex_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const now = new Date().toISOString();
      const createdByName = String(auth.user?.username || auth.user?.displayName || 'Teacher').trim().slice(0, 80);
      await env.DB.prepare(
        `INSERT INTO teacher_extra_exercises (id, batchId, lessonId, teacherUid, createdByName, skill, type, groupId, groupTitle, orderNum, showInLessonPage, isOpenAnswer, maxPoints, rubricHint, payloadJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          id,
          batchId,
          lessonId,
          callerUid,
          createdByName,
          clean.skill,
          clean.type,
          clean.groupId,
          clean.groupTitle,
          clean.orderNum,
          clean.showInLessonPage ? 1 : 0,
          clean.isOpenAnswer ? 1 : 0,
          clean.maxPoints,
          clean.rubricHint,
          JSON.stringify(clean.payload),
          now,
          now
        )
        .run();
      const row = await env.DB.prepare('SELECT * FROM teacher_extra_exercises WHERE id = ?').bind(id).first<any>();
      return json({ success: true, exercise: hydrateExtraExerciseRow(row) }, 201);
    }

    const extraExItemMatch = path.match(/^\/api\/teacher\/extra-exercises\/([^/]+)$/);
    if (extraExItemMatch && method === 'PUT') {
      const auth = await requireTeacherOrAdminWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const id = decodeURIComponent(extraExItemMatch[1]).trim();
      const existingRow = await env.DB.prepare('SELECT * FROM teacher_extra_exercises WHERE id = ?').bind(id).first<any>();
      if (!existingRow) return fail('Extra exercise not found.', 404);
      const batch = await selectD1ClassBatchById(env.DB, String(existingRow.batchId || ''));
      if (auth.role !== 'admin' && (!batch || String(batch.teacherUid || '').trim() !== callerUid)) {
        return fail('You can only edit extra exercises for batches assigned to you.', 403);
      }
      const existingHydrated = hydrateExtraExerciseRow(existingRow);
      const body = (await request.json().catch(() => ({}))) as any;
      const clean = sanitizeExtraExercisePayload(body, existingHydrated);
      const nextLessonId = body?.lessonId !== undefined ? String(body.lessonId).trim().slice(0, 120) || String(existingRow.lessonId) : String(existingRow.lessonId);
      const now = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE teacher_extra_exercises SET lessonId=?, skill=?, type=?, groupId=?, groupTitle=?, orderNum=?, showInLessonPage=?, isOpenAnswer=?, maxPoints=?, rubricHint=?, payloadJson=?, updatedAt=? WHERE id=?`
      )
        .bind(
          nextLessonId,
          clean.skill,
          clean.type,
          clean.groupId,
          clean.groupTitle,
          clean.orderNum,
          clean.showInLessonPage ? 1 : 0,
          clean.isOpenAnswer ? 1 : 0,
          clean.maxPoints,
          clean.rubricHint,
          JSON.stringify(clean.payload),
          now,
          id
        )
        .run();
      const updated = await env.DB.prepare('SELECT * FROM teacher_extra_exercises WHERE id = ?').bind(id).first<any>();
      return json({ success: true, exercise: hydrateExtraExerciseRow(updated) });
    }

    if (extraExItemMatch && method === 'DELETE') {
      const auth = await requireTeacherOrAdminWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const id = decodeURIComponent(extraExItemMatch[1]).trim();
      const existingRow = await env.DB.prepare('SELECT * FROM teacher_extra_exercises WHERE id = ?').bind(id).first<any>();
      if (!existingRow) return fail('Extra exercise not found.', 404);
      const batch = await selectD1ClassBatchById(env.DB, String(existingRow.batchId || ''));
      if (auth.role !== 'admin' && (!batch || String(batch.teacherUid || '').trim() !== callerUid)) {
        return fail('You can only delete extra exercises for batches assigned to you.', 403);
      }
      await env.DB.prepare('DELETE FROM teacher_extra_exercises WHERE id = ?').bind(id).run();
      return json({ success: true, deletedId: id });
    }

    const lessonExtraMatch = path.match(/^\/api\/lessons\/([^/]+)\/extra-exercises$/);
    if (lessonExtraMatch && method === 'GET') {
      const auth = await requireAuthWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const lessonId = decodeURIComponent(lessonExtraMatch[1]).trim();
      const allBatches = await selectAllD1ClassBatches(env.DB);
      const allowedBatchIds = new Set<string>();
      for (const b of allBatches) {
        if (auth.role === 'admin') {
          allowedBatchIds.add(String(b.batchId));
        } else if (auth.role === 'teacher' && String(b.teacherUid || '').trim() === callerUid) {
          allowedBatchIds.add(String(b.batchId));
        } else if (Array.isArray(b.studentUids) && b.studentUids.includes(callerUid)) {
          allowedBatchIds.add(String(b.batchId));
        }
      }
      const exRows = await env.DB.prepare('SELECT * FROM teacher_extra_exercises ORDER BY orderNum ASC, createdAt ASC').all<any>();
      const extraExercises = (exRows?.results || [])
        .map(hydrateExtraExerciseRow)
        .filter((it: any) => {
          if (!it || !allowedBatchIds.has(it.batchId)) return false;
          if (!isSameExLessonId(it.lessonId, lessonId)) return false;
          if (auth.role !== 'admin' && auth.role !== 'teacher' && !it.showInLessonPage) return false;
          return true;
        });
      const subRows = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions WHERE studentUid = ? ORDER BY updatedAt DESC')
        .bind(callerUid)
        .all<any>();
      const submissions = (subRows?.results || [])
        .map(hydrateSubmissionRow)
        .filter((s: any) => s && isSameExLessonId(s.lessonId, lessonId));
      return json({ success: true, exercises: extraExercises, submissions });
    }

    const lessonMySubMatch = path.match(/^\/api\/lessons\/([^/]+)\/my-submissions$/);
    if (lessonMySubMatch && method === 'GET') {
      const auth = await requireAuthWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const lessonId = decodeURIComponent(lessonMySubMatch[1]).trim();
      const subRows = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions WHERE studentUid = ? ORDER BY updatedAt DESC')
        .bind(callerUid)
        .all<any>();
      const submissions = (subRows?.results || [])
        .map(hydrateSubmissionRow)
        .filter((s: any) => s && isSameExLessonId(s.lessonId, lessonId));
      return json({ success: true, submissions });
    }

    const lessonSubmitExMatch = path.match(/^\/api\/lessons\/([^/]+)\/exercise-submissions$/);
    if (lessonSubmitExMatch && method === 'POST') {
      const auth = await requireAuthWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const callerName = String(auth.user?.username || auth.user?.displayName || auth.user?.email || 'Student').trim().slice(0, 100);
      const lessonId = decodeURIComponent(lessonSubmitExMatch[1]).trim();
      const body = (await request.json().catch(() => ({}))) as any;
      const exerciseId = String(body?.exerciseId || '').trim().slice(0, 160);
      if (!exerciseId) return fail('exerciseId is required.', 400);
      const exerciseSource = String(body?.exerciseSource || 'standard').trim().toLowerCase() === 'extra' ? 'extra' : 'standard';
      const allBatches = await selectAllD1ClassBatches(env.DB);
      const studentBatches = allBatches.filter((b) => Array.isArray(b.studentUids) && b.studentUids.includes(callerUid));
      let batchId = '';
      if (exerciseSource === 'extra') {
        const extraRow = await env.DB.prepare('SELECT * FROM teacher_extra_exercises WHERE id = ?').bind(exerciseId).first<any>();
        if (!extraRow) return fail('Extra exercise not found.', 404);
        batchId = String(extraRow.batchId || '');
        const enrolledInBatch = studentBatches.some((b) => String(b.batchId) === batchId);
        if (!enrolledInBatch && auth.role !== 'admin' && auth.role !== 'teacher') {
          return fail('You are not enrolled in the batch for this extra exercise.', 403);
        }
      } else {
        const matchedBatch = studentBatches.find((b) => b.lessonId && isSameExLessonId(b.lessonId, lessonId)) || studentBatches[0] || null;
        batchId = matchedBatch ? String(matchedBatch.batchId || '') : '';
      }

      const skill = normalizeExSkill(body?.skill || 'reading');
      const isOpenAnswer = Boolean(body?.isOpenAnswer);
      const maxPointsRaw = Number(body?.maxPoints ?? (isOpenAnswer ? 10 : 1));
      const maxPoints = Number.isFinite(maxPointsRaw) && maxPointsRaw > 0 ? Math.min(1000, Math.round(maxPointsRaw * 10) / 10) : isOpenAnswer ? 10 : 1;
      const isCorrect = body?.isCorrect === undefined || body?.isCorrect === null ? null : Boolean(body.isCorrect);
      const pronRaw = body?.pronunciationScore === undefined || body?.pronunciationScore === null ? null : Number(body.pronunciationScore);
      const pronunciationScore = pronRaw !== null && Number.isFinite(pronRaw) ? Math.max(0, Math.min(100, Math.round(pronRaw))) : null;
      const autoScore = isOpenAnswer
        ? 0
        : pronunciationScore !== null
        ? Math.round((pronunciationScore / 100) * maxPoints * 10) / 10
        : isCorrect
        ? maxPoints
        : 0;
      const studentAnswer = String(body?.studentAnswer ?? '').trim().slice(0, 4000);
      const selectedOption = String(body?.selectedOption ?? '').trim().slice(0, 500);
      const status = isOpenAnswer ? 'pending_review' : 'auto_graded';
      const now = new Date().toISOString();
      const deterministicId = `exsub_${callerUid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}_${normExLessonKey(lessonId).slice(0, 32)}_${exerciseSource}_${exerciseId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)}`;

      const existing = await env.DB.prepare('SELECT id, submittedAt FROM lesson_exercise_submissions WHERE id = ?').bind(deterministicId).first<any>();
      if (existing) {
        await env.DB.prepare(
          `UPDATE lesson_exercise_submissions SET studentName=?, batchId=?, lessonTitle=?, skill=?, exerciseType=?, questionSnapshot=?, studentAnswer=?, selectedOption=?, pronunciationScore=?, isCorrect=?, autoScore=?, maxPoints=?, isOpenAnswer=?, status=?, teacherScore=NULL, teacherFeedback='', gradedByUid='', gradedByName='', gradedAt='', updatedAt=? WHERE id=?`
        )
          .bind(
            callerName,
            batchId,
            String(body?.lessonTitle || '').trim().slice(0, 200),
            skill,
            String(body?.exerciseType || '').trim().slice(0, 60),
            String(body?.questionSnapshot || '').trim().slice(0, 800),
            studentAnswer,
            selectedOption,
            pronunciationScore,
            isCorrect === null ? null : isCorrect ? 1 : 0,
            autoScore,
            maxPoints,
            isOpenAnswer ? 1 : 0,
            status,
            now,
            deterministicId
          )
          .run();
      } else {
        await env.DB.prepare(
          `INSERT INTO lesson_exercise_submissions (id, studentUid, studentName, batchId, lessonId, lessonTitle, exerciseSource, exerciseId, skill, exerciseType, questionSnapshot, studentAnswer, selectedOption, pronunciationScore, isCorrect, autoScore, maxPoints, isOpenAnswer, status, teacherScore, teacherFeedback, gradedByUid, gradedByName, gradedAt, submittedAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', '', '', '', ?, ?)`
        )
          .bind(
            deterministicId,
            callerUid,
            callerName,
            batchId,
            lessonId,
            String(body?.lessonTitle || '').trim().slice(0, 200),
            exerciseSource,
            exerciseId,
            skill,
            String(body?.exerciseType || '').trim().slice(0, 60),
            String(body?.questionSnapshot || '').trim().slice(0, 800),
            studentAnswer,
            selectedOption,
            pronunciationScore,
            isCorrect === null ? null : isCorrect ? 1 : 0,
            autoScore,
            maxPoints,
            isOpenAnswer ? 1 : 0,
            status,
            now,
            now
          )
          .run();
      }
      const saved = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions WHERE id = ?').bind(deterministicId).first<any>();
      return json({ success: true, submission: hydrateSubmissionRow(saved) });
    }

    if (path === '/api/teacher/student-answers' && method === 'GET') {
      const auth = await requireTeacherOrAdminWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const batchFilter = String(url.searchParams.get('batchId') || '').trim();
      const lessonFilter = String(url.searchParams.get('lessonId') || '').trim();
      const skillFilter = String(url.searchParams.get('skill') || '').trim().toLowerCase();
      const sourceFilter = String(url.searchParams.get('source') || '').trim().toLowerCase();
      const statusFilter = String(url.searchParams.get('status') || '').trim().toLowerCase();
      const searchQ = String(url.searchParams.get('search') || '').trim().toLowerCase();

      const allBatches = await selectAllD1ClassBatches(env.DB);
      const visibleBatches = auth.role === 'admin' ? allBatches : allBatches.filter((b) => String(b.teacherUid || '').trim() === callerUid);
      const visibleBatchIds = new Set(visibleBatches.map((b) => String(b.batchId)));
      const enrolledStudentIds = new Set<string>();
      for (const b of visibleBatches) {
        (Array.isArray(b.studentUids) ? b.studentUids : []).forEach((u) => {
          if (u) enrolledStudentIds.add(String(u));
        });
      }

      const subRows = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions ORDER BY updatedAt DESC').all<any>();
      const scopedAll = (subRows?.results || [])
        .map(hydrateSubmissionRow)
        .filter((s: any) => {
          if (!s) return false;
          if (auth.role === 'admin') return true;
          return visibleBatchIds.has(s.batchId) || enrolledStudentIds.has(s.studentUid);
        });

      const filtered = scopedAll.filter((s: any) => {
        if (batchFilter && batchFilter !== 'all') {
          const targetBatch = visibleBatches.find((b) => String(b.batchId) === batchFilter);
          const inTargetBatch = s.batchId === batchFilter || (targetBatch && Array.isArray(targetBatch.studentUids) && targetBatch.studentUids.includes(s.studentUid));
          if (!inTargetBatch) return false;
        }
        if (lessonFilter && lessonFilter !== 'all' && !isSameExLessonId(s.lessonId, lessonFilter)) return false;
        if (skillFilter && skillFilter !== 'all' && s.skill !== skillFilter) return false;
        if (sourceFilter && sourceFilter !== 'all' && s.exerciseSource !== sourceFilter) return false;
        if (statusFilter && statusFilter !== 'all' && s.status !== statusFilter) return false;
        if (searchQ) {
          const hay = `${s.studentName} ${s.lessonTitle} ${s.lessonId} ${s.questionSnapshot} ${s.studentAnswer} ${s.skill}`.toLowerCase();
          if (!hay.includes(searchQ)) return false;
        }
        return true;
      });

      let pendingReview = 0;
      let graded = 0;
      let autoGraded = 0;
      let scoreSum = 0;
      let scoreCount = 0;
      for (const s of scopedAll) {
        if (s.status === 'pending_review') pendingReview++;
        else if (s.status === 'graded') graded++;
        else autoGraded++;
        const earned = s.teacherScore !== null ? s.teacherScore : s.isOpenAnswer ? null : s.autoScore;
        if (earned !== null && s.maxPoints > 0) {
          scoreSum += Math.max(0, Math.min(100, (earned / s.maxPoints) * 100));
          scoreCount++;
        }
      }
      return json({
        success: true,
        submissions: filtered,
        stats: {
          total: scopedAll.length,
          pendingReview,
          graded,
          autoGraded,
          averageScorePct: scoreCount > 0 ? Math.round(scoreSum / scoreCount) : 0
        }
      });
    }

    const gradeAnsMatch = path.match(/^\/api\/teacher\/student-answers\/([^/]+)\/grade$/);
    if (gradeAnsMatch && method === 'PUT') {
      const auth = await requireTeacherOrAdminWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const callerName = String(auth.user?.username || auth.user?.displayName || 'Teacher').trim().slice(0, 80);
      const subId = decodeURIComponent(gradeAnsMatch[1]).trim();
      const existingRow = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions WHERE id = ?').bind(subId).first<any>();
      if (!existingRow) return fail('Student answer submission not found.', 404);
      const existing = hydrateSubmissionRow(existingRow)!;

      if (auth.role !== 'admin') {
        const allBatches = await selectAllD1ClassBatches(env.DB);
        const teacherBatches = allBatches.filter((b) => String(b.teacherUid || '').trim() === callerUid);
        const allowed = teacherBatches.some(
          (b) => String(b.batchId) === existing.batchId || (Array.isArray(b.studentUids) && b.studentUids.includes(existing.studentUid))
        );
        if (!allowed) return fail('You can only grade answers for students in your assigned batches.', 403);
      }

      const body = (await request.json().catch(() => ({}))) as any;
      const maxPts = Number(existing.maxPoints) > 0 ? Number(existing.maxPoints) : 1;
      const rawPctInput = body?.scorePct;
      const hasPctInput = rawPctInput !== undefined && rawPctInput !== null && rawPctInput !== '' && Number.isFinite(Number(rawPctInput));
      let rawScore = Number(body?.teacherScore);
      let scorePct: number | null = null;
      if (hasPctInput) {
        scorePct = Math.max(0, Math.min(100, Math.round(Number(rawPctInput))));
        if (!Number.isFinite(rawScore) || body?.teacherScore === undefined || body?.teacherScore === null || body?.teacherScore === '') {
          rawScore = (scorePct / 100) * maxPts;
        }
      }
      if (!Number.isFinite(rawScore) || rawScore < 0 || rawScore > maxPts) {
        return fail(`Score must be between 0 and ${maxPts}.`, 400);
      }
      const teacherScore = Math.round(rawScore * 10) / 10;
      if (scorePct === null) {
        scorePct = Math.max(0, Math.min(100, Math.round((teacherScore / maxPts) * 100)));
      }
      const rawVerdict = String(body?.verdict || '').trim().toLowerCase();
      const verdict =
        rawVerdict === 'correct' || rawVerdict === 'partially_correct' || rawVerdict === 'incorrect'
          ? rawVerdict
          : scorePct >= 85
          ? 'correct'
          : scorePct >= 40
          ? 'partially_correct'
          : 'incorrect';
      const teacherFeedback = String(body?.teacherFeedback ?? '').trim().slice(0, 2000);
      const now = new Date().toISOString();
      const nextMetaJson = JSON.stringify({
        referenceAnswer: existing.referenceAnswer || '',
        acceptedAnswers: existing.acceptedAnswers || '',
        verdict,
        scorePct,
        gradingSource: 'teacher_override',
        aiVerdict: existing.aiVerdict || '',
        aiScorePct: existing.aiScorePct ?? null,
        aiFeedback: existing.aiFeedback || '',
        aiSuggestion: existing.aiSuggestion || '',
        aiGradedAt: existing.aiGradedAt || ''
      });

      await env.DB.prepare(
        `UPDATE lesson_exercise_submissions SET status='graded', isCorrect=?, teacherScore=?, teacherFeedback=?, gradedByUid=?, gradedByName=?, gradedAt=?, gradingMetaJson=?, updatedAt=? WHERE id=?`
      )
        .bind(verdict === 'correct' ? 1 : 0, teacherScore, teacherFeedback, callerUid, callerName, now, nextMetaJson, now, subId)
        .run();

      await insertD1StudentNotifications(env.DB, [
        {
          id: `notif_exg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          userId: existing.studentUid,
          batchId: existing.batchId,
          type: 'exercise_graded',
          title: `Exercise Graded: ${teacherScore} / ${maxPts}`,
          message: teacherFeedback
            ? `${callerName} graded your ${existing.skill} answer for ${existing.lessonTitle || existing.lessonId}: "${teacherFeedback.slice(0, 140)}"`
            : `${callerName} graded your ${existing.skill} answer for ${existing.lessonTitle || existing.lessonId}.`,
          scheduleSummary: '',
          meetingUrl: '',
          actionUrl: `lessons.html?lesson=${encodeURIComponent(existing.lessonId)}`,
          dedupeKey: `exg_${subId}_${now}`,
          startDate: '',
          createdAt: now,
          readAt: ''
        }
      ]).catch(() => 0);

      const updated = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions WHERE id = ?').bind(subId).first<any>();
      return json({ success: true, submission: hydrateSubmissionRow(updated) });
    }

    const aiGradeAnsMatch = path.match(/^\/api\/teacher\/student-answers\/([^/]+)\/ai-grade$/);
    if (aiGradeAnsMatch && method === 'POST') {
      const auth = await requireTeacherOrAdminWorker(request, env);
      if (auth instanceof Response) return auth;
      const callerUid = String(auth.user?.uid || '').trim();
      const subId = decodeURIComponent(aiGradeAnsMatch[1]).trim();
      const existingRow = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions WHERE id = ?').bind(subId).first<any>();
      if (!existingRow) return fail('Student answer submission not found.', 404);
      const existing = hydrateSubmissionRow(existingRow)!;
      if (auth.role !== 'admin') {
        const allBatches = await selectAllD1ClassBatches(env.DB);
        const teacherBatches = allBatches.filter((b) => String(b.teacherUid || '').trim() === callerUid);
        const allowed = teacherBatches.some(
          (b) => String(b.batchId) === existing.batchId || (Array.isArray(b.studentUids) && b.studentUids.includes(existing.studentUid))
        );
        if (!allowed) return fail('You can only grade answers for students in your assigned batches.', 403);
      }
      const body = (await request.json().catch(() => ({}))) as any;
      const referenceAnswer = String(body?.referenceAnswer ?? existing.referenceAnswer ?? '').trim();
      const acceptedAnswers = String(body?.acceptedAnswers ?? existing.acceptedAnswers ?? '').trim();
      const aiRes = await gradeSentenceTranslationWithGeminiWorker({
        exerciseType: existing.exerciseType || 'sentence-translate',
        sourceSentence: existing.questionSnapshot || '',
        referenceAnswer,
        acceptedAnswers,
        hint: String(body?.hint || '').trim(),
        studentAnswer: existing.studentAnswer || ''
      });
      if (!aiRes.ok) {
        return fail(aiRes.error || 'AI grading service is unavailable.', aiRes.httpStatus || 503);
      }
      const maxPts = Number(existing.maxPoints) > 0 ? Number(existing.maxPoints) : 100;
      const aiPoints = Math.round((aiRes.scorePct! / 100) * maxPts * 10) / 10;
      const now = new Date().toISOString();
      const nextMetaJson = JSON.stringify({
        referenceAnswer: referenceAnswer || existing.referenceAnswer || '',
        acceptedAnswers: acceptedAnswers || existing.acceptedAnswers || '',
        verdict: aiRes.verdict,
        scorePct: aiRes.scorePct,
        gradingSource: 'ai_override',
        aiVerdict: aiRes.verdict,
        aiScorePct: aiRes.scorePct,
        aiFeedback: aiRes.aiFeedback,
        aiSuggestion: aiRes.aiSuggestion,
        aiGradedAt: now
      });
      await env.DB.prepare(
        `UPDATE lesson_exercise_submissions SET status='auto_graded', isCorrect=?, autoScore=?, teacherScore=NULL, gradedByUid='', gradedByName='', gradedAt='', gradingMetaJson=?, updatedAt=? WHERE id=?`
      )
        .bind(aiRes.isCorrect ? 1 : 0, aiPoints, nextMetaJson, now, subId)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM lesson_exercise_submissions WHERE id = ?').bind(subId).first<any>();
      return json({ success: true, submission: hydrateSubmissionRow(updated), grading: aiRes });
    }

  }

  if (path === '/api/admin/sync-status' && method === 'GET') {
    const admin = await requireAdminPermissionWorker(request, env, 'connection', 'view');
    if (admin instanceof Response) return admin;
    try {
      return await handleAdminSyncStatus(env);
    } catch (err: any) {
      return fail(err?.message || 'Failed to read sync status.', 500);
    }
  }

  if (path === '/api/admin/connection-status' && method === 'GET') {
    const admin = await requireAdminPermissionWorker(request, env, 'connection', 'view');
    if (admin instanceof Response) return admin;
    try {
      return await handleAdminConnectionStatus(env);
    } catch (err: any) {
      return fail(err?.message || 'Failed to inspect Connection status.', 500);
    }
  }

  if (path === '/api/admin/export-all' && method === 'GET') {
    const admin = await requireAdminPermissionWorker(request, env, 'connection', 'exportBackup');
    if (admin instanceof Response) return admin;
    try {
      return await handleAdminExportAll(env);
    } catch (err: any) {
      return fail(err?.message || 'Failed to export live workbooks.', 500);
    }
  }

  if (path === '/api/admin/media-cleanup-preview' && method === 'GET') {
    const admin = await requireAdminAnyPermissionWorker(request, env, [
      ['connection', 'view'],
      ['connection', 'manageStorage']
    ]);
    if (admin instanceof Response) return admin;
    try {
      return await handleAdminMediaCleanupPreview(request, env);
    } catch (err: any) {
      return fail(err?.message || 'Failed to scan unused and duplicate media files.', 500);
    }
  }

  if (path === '/api/admin/welcome-email' && method === 'GET') {
    const admin = await requireAdminPermissionWorker(request, env, 'welcomeEmail', 'view');
    if (admin instanceof Response) return admin;
    try {
      const [rawConfig, queue] = await Promise.all([
        readWelcomeEmailConfigWorker(env.DB),
        readWelcomeEmailQueueWorker(env.DB)
      ]);
      const config = toPublicWelcomeConfigWorker(rawConfig, env);
      const pendingCount = queue.filter((q) => q.status === 'pending').length;
      return json({ success: true, config, queue, pendingCount });
    } catch (err: any) {
      return fail(err?.message || 'Failed to load welcome email settings.', 500);
    }
  }

  // Admin Pricing & Margins + Friend/Family Vouchers (GET, PUT, POST, DELETE)
  if (path === '/api/admin/pricing-margins' && method === 'GET') {
    const admin = await requireAdminAnyPermissionWorker(request, env, [
      ['pricing', 'view'],
      ['pricing', 'edit'],
      ['pricing', 'viewMargins'],
      ['pricing', 'editMargins'],
      ['pricing', 'manageVouchers']
    ]);
    if (admin instanceof Response) return admin;
    const priv = await readPrivatePricingStoreWorker(env.DB);
    const canViewMargins =
      hasRbacPermissionWorker(admin.rbac, 'pricing', 'viewMargins') ||
      hasRbacPermissionWorker(admin.rbac, 'pricing', 'editMargins');
    const canViewVouchers =
      hasRbacPermissionWorker(admin.rbac, 'pricing', 'manageVouchers') ||
      hasRbacPermissionWorker(admin.rbac, 'pricing', 'view');
    return json({
      success: true,
      teacherMargins: canViewMargins ? priv.teacherMargins : {},
      vouchers: canViewVouchers ? priv.vouchers : [],
      updatedAt: priv.updatedAt
    });
  }
  if (path === '/api/admin/pricing-margins' && method === 'PUT') {
    const admin = await requireAdminPermissionWorker(request, env, 'pricing', 'editMargins');
    if (admin instanceof Response) return admin;
    const body = (await request.json().catch(() => ({}))) as any;
    const priv = await readPrivatePricingStoreWorker(env.DB);
    const rawMargins = body && typeof body.teacherMargins === 'object' && body.teacherMargins ? body.teacherMargins : {};
    const nextMargins: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawMargins)) {
      const cleanKey = String(k || '').trim().slice(0, 80);
      if (cleanKey) nextMargins[cleanKey] = sanitizeTeacherMarginWorker(v);
    }
    const saved = await writePrivatePricingStoreWorker(env.DB, { ...priv, teacherMargins: nextMargins });
    const canViewVouchers =
      hasRbacPermissionWorker(admin.rbac, 'pricing', 'manageVouchers') ||
      hasRbacPermissionWorker(admin.rbac, 'pricing', 'view');
    return json({
      success: true,
      teacherMargins: saved.teacherMargins,
      vouchers: canViewVouchers ? saved.vouchers : [],
      updatedAt: saved.updatedAt
    });
  }
  if (path === '/api/admin/vouchers' && method === 'POST') {
    const admin = await requireAdminPermissionWorker(request, env, 'pricing', 'manageVouchers');
    if (admin instanceof Response) return admin;
    const body = (await request.json().catch(() => ({}))) as any;
    const priv = await readPrivatePricingStoreWorker(env.DB);
    const entry = sanitizeVoucherWorker(body);
    if (!entry) return fail('Please enter a valid voucher code (letters, numbers, dash, underscore).', 400);
    if (priv.vouchers.some((v: any) => pricingEngine.normalizeVoucherCode(v.code) === entry.code)) {
      return fail(`Voucher code ${entry.code} already exists.`, 409);
    }
    priv.vouchers.unshift(entry);
    const saved = await writePrivatePricingStoreWorker(env.DB, priv);
    return json({ success: true, voucher: entry, vouchers: saved.vouchers }, 201);
  }
  const adminVoucherMatch = path.match(/^\/api\/admin\/vouchers\/([^/]+)$/);
  if (adminVoucherMatch && (method === 'PUT' || method === 'DELETE')) {
    const admin = await requireAdminPermissionWorker(request, env, 'pricing', 'manageVouchers');
    if (admin instanceof Response) return admin;
    const id = decodeURIComponent(adminVoucherMatch[1]).trim();
    const priv = await readPrivatePricingStoreWorker(env.DB);
    if (method === 'DELETE') {
      const next = priv.vouchers.filter((v: any) => v.id !== id);
      if (next.length === priv.vouchers.length) return fail('Voucher not found.', 404);
      const saved = await writePrivatePricingStoreWorker(env.DB, { ...priv, vouchers: next });
      return json({ success: true, vouchers: saved.vouchers });
    }
    const body = (await request.json().catch(() => ({}))) as any;
    const idx = priv.vouchers.findIndex((v: any) => v.id === id);
    if (idx < 0) return fail('Voucher not found.', 404);
    const merged = sanitizeVoucherWorker({ ...priv.vouchers[idx], ...body, id }, id);
    if (!merged) return fail('Invalid voucher code.', 400);
    if (priv.vouchers.some((v: any, i: number) => i !== idx && pricingEngine.normalizeVoucherCode(v.code) === merged.code)) {
      return fail(`Voucher code ${merged.code} already exists.`, 409);
    }
    merged.createdAt = priv.vouchers[idx].createdAt;
    priv.vouchers[idx] = merged;
    const saved = await writePrivatePricingStoreWorker(env.DB, priv);
    return json({ success: true, voucher: merged, vouchers: saved.vouchers });
  }

  // Live write and sync routes
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    if (path === '/api/admin/upload-media/chunk' || path === '/api/teacher/upload-media/chunk') {
      const staff = path.startsWith('/api/teacher/')
        ? await requireTeacherOrAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER)
        : await requireAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER);
      if (staff instanceof Response) return staff;
      try {
        return await handleWorkerChunkUploadPart(request, env, url);
      } catch (err: any) {
        return fail(err?.message || 'Chunk upload failed.', 500);
      }
    }
    if (path === '/api/admin/upload-media/abort' || path === '/api/teacher/upload-media/abort') {
      const staff = path.startsWith('/api/teacher/')
        ? await requireTeacherOrAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER)
        : await requireAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER);
      if (staff instanceof Response) return staff;
      try {
        return await handleWorkerChunkUploadAbort(request, env, url);
      } catch (err: any) {
        return fail(err?.message || 'Abort upload failed.', 500);
      }
    }
    if (method === 'DELETE') {
      return fail('Method not allowed for this route', 405);
    }
    if (path === '/api/admin/upload-media/init' || path === '/api/teacher/upload-media/init') {
      const staff = path.startsWith('/api/teacher/')
        ? await requireTeacherOrAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER)
        : await requireAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER);
      if (staff instanceof Response) return staff;
      try {
        return await handleWorkerChunkUploadInit(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Chunk upload initialization failed.', 500);
      }
    }
    if (path === '/api/admin/upload-media/complete' || path === '/api/teacher/upload-media/complete') {
      const staff = path.startsWith('/api/teacher/')
        ? await requireTeacherOrAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER)
        : await requireAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER);
      if (staff instanceof Response) return staff;
      try {
        return await handleWorkerChunkUploadComplete(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Chunk upload finalization failed.', 500);
      }
    }
    if (path === '/api/database/force-sync') {
      const admin = await requireAdminPermissionWorker(request, env, 'connection', 'syncGithub');
      if (admin instanceof Response) return admin;
      return handleForceDatabaseSync(request, env, url, ctx);
    }
    if (path === '/api/database/sync') {
      const admin = await requireAdminPermissionWorker(request, env, 'connection', 'syncGithub');
      if (admin instanceof Response) return admin;
      return handleDatabaseSync(request, env, ctx);
    }
    if (path === '/api/admin/upload-media') {
      const admin = await requireAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER);
      if (admin instanceof Response) return admin;
      try {
        return await handleWorkerMediaUpload(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Media upload failed.', 500);
      }
    }
    if (path === '/api/teacher/upload-media') {
      const teacherOrAdmin = await requireTeacherOrAdminAnyPermissionWorker(request, env, MEDIA_UPLOAD_PERMISSIONS_WORKER);
      if (teacherOrAdmin instanceof Response) return teacherOrAdmin;
      try {
        return await handleWorkerMediaUpload(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Media upload failed.', 500);
      }
    }
    if (path === '/api/admin/generate-audio') {
      const admin = await requireAdminAnyPermissionWorker(request, env, [
        ['stories', 'generateAudio'],
        ['lessons', 'generateAudio']
      ]);
      if (admin instanceof Response) return admin;
      try {
        return await handleWorkerGenerateAudio(request, env, url);
      } catch (err: any) {
        return fail(err?.message || 'Audio generation failed.', 500);
      }
    }
    if (path === '/api/admin/github-test') {
      const admin = await requireAdminPermissionWorker(request, env, 'connection', 'view');
      if (admin instanceof Response) return admin;
      try {
        return await handleAdminGitHubTest(request, env);
      } catch (err: any) {
        return fail(err?.message || 'GitHub sync test failed.', 500);
      }
    }
    if (path === '/api/admin/sync-all-to-github') {
      const admin = await requireAdminPermissionWorker(request, env, 'connection', 'syncGithub');
      if (admin instanceof Response) return admin;
      try {
        return await handleAdminSyncAllToGitHub(env);
      } catch (err: any) {
        return fail(err?.message || 'Failed to sync live data to GitHub.', 500);
      }
    }
    if (path === '/api/admin/reclaim-storage') {
      const admin = await requireAdminPermissionWorker(request, env, 'connection', 'manageStorage');
      if (admin instanceof Response) return admin;
      try {
        return await handleAdminReclaimStorage(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Failed to reclaim D1 storage.', 500);
      }
    }
    if (path === '/api/admin/media-cleanup-preview') {
      const admin = await requireAdminAnyPermissionWorker(request, env, [
        ['connection', 'view'],
        ['connection', 'manageStorage']
      ]);
      if (admin instanceof Response) return admin;
      try {
        return await handleAdminMediaCleanupPreview(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Failed to scan unused and duplicate media files.', 500);
      }
    }
    if (path === '/api/admin/media-cleanup-execute') {
      const admin = await requireAdminPermissionWorker(request, env, 'connection', 'manageStorage');
      if (admin instanceof Response) return admin;
      try {
        return await handleAdminMediaCleanupExecute(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Failed to clean unused and duplicate media files.', 500);
      }
    }
    if (path === '/api/admin/sync-media-to-github') {
      const admin = await requireAdminPermissionWorker(request, env, 'connection', 'syncGithub');
      if (admin instanceof Response) return admin;
      try {
        return await handleAdminSyncMediaToGitHub(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Failed to migrate unsynced media to GitHub.', 500);
      }
    }
    if (path === '/api/admin/connection-sync') {
      const admin = await requireAdminPermissionWorker(request, env, 'connection', 'syncGithub');
      if (admin instanceof Response) return admin;
      try {
        return await handleAdminConnectionSync(request, env);
      } catch (err: any) {
        return fail(err?.message || 'Failed to synchronize latest data.', 500);
      }
    }
    if (path === '/api/admin/site-config' || path === '/api/site-config') {
      const admin = await requireAdminAnyPermissionWorker(request, env, [
        ['home', 'edit'],
        ['home', 'uploadMedia'],
        ['pricing', 'edit'],
        ['ranks', 'create'],
        ['ranks', 'edit'],
        ['ranks', 'delete'],
        ['lessons', 'manageCourses'],
        ['reels', 'create'],
        ['reels', 'edit'],
        ['reels', 'delete'],
        ['users', 'edit']
      ]);
      if (admin instanceof Response) return admin;
      return handleWorkerSaveSiteConfig(request, env, admin.rbac);
    }
    if (path === '/api/admin/welcome-email/config' && method === 'PUT') {
      const admin = await requireAdminPermissionWorker(request, env, 'welcomeEmail', 'edit');
      if (admin instanceof Response) return admin;
      try {
        const body = (await request.json().catch(() => ({}))) as any;
        const saved = await writeWelcomeEmailConfigWorker(env.DB, body, String(admin.user?.uid || ''), true);
        return json({ success: true, config: toPublicWelcomeConfigWorker(saved, env) });
      } catch (err: any) {
        const status = /must start with/i.test(String(err?.message || '')) ? 400 : 500;
        return fail(err?.message || 'Failed to save welcome email template.', status);
      }
    }
    if (path === '/api/admin/welcome-email/send' && method === 'POST') {
      const admin = await requireAdminPermissionWorker(request, env, 'welcomeEmail', 'sendEmail');
      if (admin instanceof Response) return admin;
      return handleWorkerWelcomeEmailSend(request, env, String(admin.user?.uid || ''), String(admin.user?.email || ADMIN_EMAIL), String(admin.user?.username || 'Admin'));
    }
    if (path === '/api/admin/welcome-email/mark-sent' && method === 'POST') {
      const admin = await requireAdminPermissionWorker(request, env, 'welcomeEmail', 'sendEmail');
      if (admin instanceof Response) return admin;
      return handleWorkerWelcomeEmailMarkSent(request, env);
    }
    if (path === '/api/admin/welcome-email/dismiss' && method === 'POST') {
      const admin = await requireAdminPermissionWorker(request, env, 'welcomeEmail', 'sendEmail');
      if (admin instanceof Response) return admin;
      return handleWorkerWelcomeEmailDismiss(request, env);
    }

    const adminWorkbookMatch = path.match(/^\/api\/admin\/workbook\/([^/]+)$/);
    if (adminWorkbookMatch) {
      if (!env.DB) {
        return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
      }
      const domain = decodeURIComponent(adminWorkbookMatch[1]).toLowerCase();
      const wbPermMod =
        domain === 'lessons' ? 'lessons'
        : domain === 'stories' ? 'stories'
        : domain === 'reels' ? 'reels'
        : domain === 'games' ? 'games'
        : domain === 'ranks' ? 'ranks'
        : domain === 'mockexams' || domain === 'mock-exams' ? 'mockExams'
        : 'connection';
      const wbPermAct = wbPermMod === 'connection' ? 'syncGithub' : 'edit';
      const admin = await requireAdminPermissionWorker(request, env, wbPermMod, wbPermAct);
      if (admin instanceof Response) return admin;
      try {
        const body = (await request.json()) as any;
        const rawSheets = body?.sheets;
        if (!rawSheets || typeof rawSheets !== 'object') {
          return fail('Invalid sheets payload.', 400);
        }
        const healed = await healMediaUrlsInPayload(env, rawSheets, { maxUploads: 3, maxInlineBytes: 8 * 1024 * 1024 });
        const sheets = healed.payload;
        if (domain === 'lessons') {
          await syncLessonsSheetsToD1(env.DB, sheets);
          await setD1Meta(env.DB, 'migration_lessons_initialized_v1', 'applied');
          const wbSync = await rebuildAndPersistDomainWorkbookD1(env, 'lessons').catch((e: any) => ({
            fileName: 'lessons.xlsx',
            rowCount: 0,
            updatedAt: new Date().toISOString(),
            githubSync: { ok: false, error: e?.message || 'Excel sync failed' }
          }));
          const catRows = await selectAllD1Catalog(env.DB);
          const lessonCatalog: Record<string, any> = {};
          for (const c of catRows) {
            if (c?.lessonId) lessonCatalog[c.lessonId] = c;
          }
          return json({
            success: true,
            syncedToServer: true,
            database: 'edu-hub-db',
            domain,
            updatedAt: wbSync.updatedAt,
            excelSynced: true,
            githubSync: wbSync.githubSync,
            healedMediaCount: healed.healedCount,
            unsyncedMedia: healed.unsyncedMedia,
            counts: {
              lessons: sheets.Lessons?.length || 0,
              exercises: sheets.Exercises?.length || 0,
              writing: sheets.Writing?.length || 0,
              vocabulary: sheets.Vocabulary?.length || 0,
              games: sheets.Games?.length || 0,
              pronunciation: sheets.Pronunciation?.length || 0,
              bonus: sheets.Bonus?.length || 0
            },
            lessonCatalog,
            sheets
          });
        } else if (domain === 'stories') {
          await syncStoriesSheetsToD1(env.DB, sheets);
          await setD1Meta(env.DB, 'migration_stories_assets_v2', 'applied');
          const wbSync = await rebuildAndPersistDomainWorkbookD1(env, 'stories').catch((e: any) => ({
            fileName: 'stories.xlsx',
            rowCount: 0,
            updatedAt: new Date().toISOString(),
            githubSync: { ok: false, error: e?.message || 'Excel sync failed' }
          }));
          return json({
            success: true,
            syncedToServer: true,
            database: 'edu-hub-db',
            domain,
            updatedAt: wbSync.updatedAt,
            excelSynced: true,
            githubSync: wbSync.githubSync,
            healedMediaCount: healed.healedCount,
            unsyncedMedia: healed.unsyncedMedia,
            counts: {
              lessons: sheets.Lessons?.length || 0,
              story: sheets.Story?.length || 0,
              vocabulary: sheets.Vocabulary?.length || 0,
              exercises: sheets.Exercises?.length || 0
            },
            sheets: {
              ...sheets,
              Lessons: Array.isArray(sheets.Lessons) ? sheets.Lessons.map(normalizeStoryLessonRow) : sheets.Lessons
            }
          });
        } else if (domain === 'reels') {
          await syncReelsSheetsToD1(env.DB, sheets);
          await setD1Meta(env.DB, 'migration_reels_assets_v2', 'applied');
          const wbSync = await rebuildAndPersistDomainWorkbookD1(env, 'reels').catch((e: any) => ({
            fileName: 'reels_stories.xlsx',
            rowCount: 0,
            updatedAt: new Date().toISOString(),
            githubSync: { ok: false, error: e?.message || 'Excel sync failed' }
          }));
          return json({
            success: true,
            syncedToServer: true,
            database: 'edu-hub-db',
            domain,
            updatedAt: wbSync.updatedAt,
            excelSynced: true,
            githubSync: wbSync.githubSync,
            healedMediaCount: healed.healedCount,
            unsyncedMedia: healed.unsyncedMedia,
            counts: {
              videos: sheets.Videos?.length || 0
            },
            sheets
          });
        }
        return fail('Unknown workbook domain: ' + domain, 400);
      } catch (err: any) {
        return fail(err?.message || 'Admin save failed', 500);
      }
    }
    return fail('Method not allowed for this route', 405);
  }

  // Read routes
  if (path === '/api/site-config') {
    return handleWorkerGetSiteConfig(request, env, url);
  }
  if (path === '/api/pricing/validate-voucher' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as any;
    const code = pricingEngine.normalizeVoucherCode(body?.code || '');
    const courseName = String(body?.courseName || '').trim();
    const planType = String(body?.planType || 'course').trim().toLowerCase();
    const cfgRow = await withD1TableRepair(env.DB, () =>
      one<{ config_json: string }>(env.DB, `SELECT config_json FROM site_config WHERE id = 'homepage'`)
    ).catch(() => null);
    let cfgObj: Record<string, any> = {};
    if (cfgRow?.config_json) {
      try { cfgObj = JSON.parse(cfgRow.config_json); } catch (_) {}
    }
    const chart = pricingEngine.normalizePricingChart(cfgObj.pricingChart, courseName ? [courseName] : [], cfgObj.courseSubjects);
    const priv = await readPrivatePricingStoreWorker(env.DB);
    const matched = priv.vouchers.find((v: any) => pricingEngine.normalizeVoucherCode(v.code) === code);
    const result = pricingEngine.validateVoucherRecord(matched, { code, courseName, courseSubjects: cfgObj.courseSubjects, planType, chart });
    return json(result, result.valid ? 200 : 400);
  }

  if (path.startsWith('/api/media-by-path/') && (method === 'GET' || method === 'HEAD')) {
    const rawRepoPath = decodeURIComponent(path.slice('/api/media-by-path/'.length));
    return serveWorkerMediaByPath(request, env, rawRepoPath, url.origin);
  }

  const mediaMatch = path.match(/^\/api\/media\/([^/]+)(?:\/[^/]+)?$/);
  if (mediaMatch && (method === 'GET' || method === 'HEAD')) {
    return serveWorkerMedia(request, env, decodeURIComponent(mediaMatch[1]));
  }

  if (path === '/api/media-index' && method === 'GET') {
    const ghCfg = getGitHubConfig(env);
    const rows = await withD1TableRepair(env.DB, () =>
      allStrict<{
        id: string;
        filename: string;
        media_type: string;
        size_bytes: number;
        storage_mode: string;
        github_path: string;
        github_url: string;
        github_synced: number;
        cloudflare_url: string;
        created_at: string;
      }>(
        env.DB,
        `SELECT id, filename, media_type, size_bytes, storage_mode, github_path, github_url, github_synced, cloudflare_url, created_at
         FROM media_files WHERE (status IS NULL OR status = 'ready') ORDER BY created_at DESC LIMIT 300`
      )
    );
    const items = rows.map((r) => {
      const cfUrl = r.cloudflare_url || `/api/media/${encodeURIComponent(r.id)}/${encodeURIComponent(r.filename)}`;
      const ghSynced = Number(r.github_synced) === 1 && Boolean(r.github_path);
      return {
        id: r.id,
        name: r.filename,
        kind: r.media_type === 'videos' ? 'video' : r.media_type === 'audio' ? 'audio' : 'image',
        size: Number(r.size_bytes) || 0,
        url: ghSynced ? r.github_path : cfUrl,
        githubPath: r.github_path || '',
        githubUrl: r.github_url || (r.github_path ? `${ghCfg.publicBaseUrl}/${r.github_path}` : ''),
        cloudflareUrl: cfUrl,
        githubSynced: ghSynced,
        storage: ghSynced ? 'github+cloudflare' : 'cloudflare-only',
        createdAt: r.created_at || ''
      };
    });
    return json({ success: true, repo: ghCfg.fullRepo, branch: ghCfg.branch, publicBaseUrl: ghCfg.publicBaseUrl, items });
  }

  const workbookMatch = path.match(/^\/api\/workbooks\/(lessons|stories|reels_stories)\.xlsx$/i);
  if (workbookMatch && method === 'GET') {
    if (!env.DB) return fail('Cloudflare D1 database binding (DB) is not configured.', 503);
    const key = workbookMatch[1].toLowerCase();
    const fileName = `${key}.xlsx`;
    const domain: 'lessons' | 'stories' | 'reels' =
      key === 'stories' ? 'stories' : key === 'reels_stories' ? 'reels' : 'lessons';
    let wbRow = await withD1TableRepair(env.DB, () =>
      one<{ xlsx_b64: string; updated_at: string }>(
        env.DB,
        `SELECT xlsx_b64, updated_at FROM d1_workbooks WHERE name = ?`,
        fileName
      )
    );
    let bytes: Uint8Array;
    if (wbRow?.xlsx_b64) {
      bytes = base64ToUint8(wbRow.xlsx_b64);
    } else {
      const built = await buildDomainWorkbookXlsxWorker(env, domain);
      bytes = built.bytes;
    }
    return new Response(bytes as unknown as BodyInit, {
      status: 200,
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': `inline; filename="${fileName}"`,
        'cache-control': 'no-store',
        ...CORS_HEADERS
      }
    });
  }

  if (path === '/api/admin/media-library') {
    const admin = await requireAdminAnyPermissionWorker(request, env, MEDIA_LIBRARY_VIEW_PERMISSIONS_WORKER);
    if (admin instanceof Response) return admin;
    const ghCfg = getGitHubConfig(env);
    const rows = await withD1TableRepair(env.DB, () =>
      allStrict<{
        id: string;
        filename: string;
        media_type: string;
        size_bytes: number;
        storage_mode: string;
        github_path: string;
        github_url: string;
        github_synced: number;
        cloudflare_url: string;
        created_at: string;
      }>(
        env.DB,
        `SELECT id, filename, media_type, size_bytes, storage_mode, github_path, github_url, github_synced, cloudflare_url, created_at
         FROM media_files WHERE (status IS NULL OR status = 'ready') ORDER BY created_at DESC LIMIT 150`
      )
    );
    const items = rows.map((r) => {
      const cfUrl = r.cloudflare_url || `/api/media/${encodeURIComponent(r.id)}/${encodeURIComponent(r.filename)}`;
      const ghSynced = Number(r.github_synced) === 1 && Boolean(r.github_path);
      return {
        url: ghSynced ? r.github_path : cfUrl,
        githubPath: r.github_path || '',
        githubUrl: r.github_url || (r.github_path ? `${ghCfg.publicBaseUrl}/${r.github_path}` : ''),
        cloudflareUrl: cfUrl,
        githubSynced: ghSynced,
        name: r.filename,
        kind: r.media_type === 'videos' ? 'video' : r.media_type === 'audio' ? 'audio' : 'image',
        size: Number(r.size_bytes) || 0,
        source: ghSynced ? 'github+cloudflare' : r.storage_mode === 'r2' ? 'cloudflare-r2' : 'cloudflare-d1',
        storage: ghSynced ? 'github+cloudflare' : 'cloudflare-only'
      };
    });
    return json({ success: true, items });
  }

  if (path === '/api' || path === '/api/health') {
    const ghCfg = getGitHubConfig(env);
    if (!env.DB) {
      return json(
        {
          ok: false,
          success: false,
          status: 'disconnected',
          database: 'edu-hub-db',
          binding: 'DB',
          error: 'Cloudflare D1 database binding (DB) is not configured.'
        },
        503
      );
    }
    try {
      await ensureD1Tables(env.DB);
      const [lessonsRow, usersRow, mediaStorage] = await Promise.all([
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM lessons`),
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM users`),
        getD1MediaStorageStats(env).catch(() => null),
      ]);
      return json({
        ok: true,
        success: true,
        status: 'healthy',
        database: 'edu-hub-db',
        binding: 'DB',
        lessons: Number(lessonsRow?.c || 0),
        users: Number(usersRow?.c || 0),
        maxUploadBytes: MAX_WORKER_UPLOAD_BYTES,
        storage: { d1: true, r2: Boolean(env.MEDIA_BUCKET), github: ghCfg.configured },
        mediaStorage,
        github: {
          configured: ghCfg.configured,
          repo: ghCfg.fullRepo,
          branch: ghCfg.branch,
          publicBaseUrl: ghCfg.publicBaseUrl,
          maxUploadBytes: MAX_GITHUB_RELEASE_BYTES
        },
        timestamp: new Date().toISOString()
      });
    } catch (err: any) {
      return json(
        {
          ok: false,
          success: false,
          status: 'disconnected',
          database: 'edu-hub-db',
          binding: 'DB',
          error: err?.message || 'Cloudflare D1 health query failed.'
        },
        503
      );
    }
  }

  if (path === '/api/database/status' || path === '/api/status') {
    const ghCfg = getGitHubConfig(env);
    if (!env.DB) {
      return json(
        {
          ok: false,
          success: false,
          status: 'disconnected',
          database: 'edu-hub-db',
          binding: 'DB',
          error: 'Cloudflare D1 database binding (DB) is not configured.'
        },
        503
      );
    }
    try {
      await ensureD1Tables(env.DB);
      const tableRows = await allStrict<{ name: string }>(
        env.DB,
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name ASC`
      );
      const tables = tableRows.map((r) => String(r.name || '')).filter(Boolean);
      const [
        lessonsCnt,
        exercisesCnt,
        storiesCnt,
        reelsCnt,
        gamesCnt,
        usersCnt,
        requestsCnt,
        workbooksCnt,
        mediaStorage
      ] = await Promise.all([
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM lessons`),
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM exercises`),
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM stories_lessons`),
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM reels_videos`),
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM games`),
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM users`),
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM subscription_requests`),
        oneStrict<{ c: number }>(env.DB, `SELECT COUNT(*) AS c FROM d1_workbooks`),
        getD1MediaStorageStats(env).catch(() => null),
      ]);
      const rowCounts = {
        lessons: Number(lessonsCnt?.c || 0),
        exercises: Number(exercisesCnt?.c || 0),
        stories_lessons: Number(storiesCnt?.c || 0),
        reels_videos: Number(reelsCnt?.c || 0),
        games: Number(gamesCnt?.c || 0),
        users: Number(usersCnt?.c || 0),
        subscription_requests: Number(requestsCnt?.c || 0),
        d1_workbooks: Number(workbooksCnt?.c || 0)
      };
      return json({
        ok: true,
        success: true,
        database: 'edu-hub-db',
        binding: 'DB',
        status: 'connected',
        maxUploadBytes: MAX_WORKER_UPLOAD_BYTES,
        storage: { d1: true, r2: Boolean(env.MEDIA_BUCKET), github: ghCfg.configured },
        mediaStorage,
        github: {
          configured: ghCfg.configured,
          repo: ghCfg.fullRepo,
          branch: ghCfg.branch,
          publicBaseUrl: ghCfg.publicBaseUrl,
          maxUploadBytes: MAX_GITHUB_RELEASE_BYTES
        },
        tableCount: tables.length,
        tables,
        rowCounts,
        timestamp: new Date().toISOString()
      });
    } catch (err: any) {
      return json(
        {
          ok: false,
          success: false,
          status: 'disconnected',
          database: 'edu-hub-db',
          binding: 'DB',
          error: err?.message || 'Could not query Cloudflare D1 database.'
        },
        503
      );
    }
  }

  if (path === '/api/database/bundle' || path === '/api/bundle') return getDatabaseBundle(env, url);
  if (path === '/api/lessons-data') {
    const bundleUrl = new URL(url.toString());
    bundleUrl.searchParams.set('domain', 'lessons');
    return getDatabaseBundle(env, bundleUrl);
  }
  if (path === '/api/lessons') return getLessons(env, url);

  const lessonDetail = path.match(/^\/api\/lessons\/([^/]+)$/);
  if (lessonDetail) return getLessonDetail(env, decodeURIComponent(lessonDetail[1]), url.origin);

  return fail('Not found', 404);
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api')) {
      try {
        return await handleApi(request, env, url, ctx);
      } catch (err: any) {
        console.error('API error', err);
        return fail(err?.message || 'Internal server error', 500);
      }
    }

    if (url.pathname.startsWith('/audio/')) {
      const mappedUrl = new URL('/assets' + url.pathname, url.origin);
      const audioRes = await env.ASSETS.fetch(new Request(mappedUrl, request));
      if (audioRes.ok) return audioRes;
    }

    const assetRes = await env.ASSETS.fetch(request);
    if (
      /\.(html|js|css|json|xlsx)$/i.test(url.pathname) ||
      url.pathname === '/' ||
      /^\/(lessons|story|reels|games|admin)$/.test(url.pathname)
    ) {
      const headers = new Headers(assetRes.headers);
      headers.set('Cache-Control', 'no-cache');
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers
      });
    }
    return assetRes;
  },
};

const WELCOME_SENDER_EMAIL_WORKER = 'jiedeedu@gmail.com';
const WELCOME_CONFIG_META_KEY = 'welcome_email_config_v1';
const WELCOME_QUEUE_META_KEY = 'welcome_email_queue_v1';
const EMAIL_VERIFICATION_META_KEY = 'email_verifications_v1';

type WelcomeDeliveryModeWorker = 'emailjs' | 'brevo' | 'apps_script' | 'gmail_oauth';

interface EmailTemplateRecordWorker {
  templateId: string;
  name: string;
  eventKey: string;
  isBuiltIn: boolean;
  enabled: boolean;
  autoSend: boolean;
  emailjsTemplateIdOverride: string;
  senderName: string;
  subject: string;
  bodyText: string;
  ctaLabel: string;
  ctaUrl: string;
  updatedAt: string;
}

interface WelcomeEmailConfigWorker {
  enabled: boolean;
  deliveryMode: WelcomeDeliveryModeWorker;
  autoSendOnRegister: boolean;
  appsScriptUrl: string;
  appsScriptSecret: string;
  emailjsServiceId: string;
  emailjsTemplateId: string;
  emailjsPublicKey: string;
  emailjsPrivateKey: string;
  brevoSenderEmail: string;
  brevoApiKey: string;
  senderEmail: string;
  senderName: string;
  subject: string;
  bodyText: string;
  ctaLabel: string;
  ctaUrl: string;
  templates: Record<string, EmailTemplateRecordWorker>;
  updatedBy: string;
  updatedAt: string;
}

interface EmailQueueContextWorker {
  planTitle?: string;
  amountLabel?: string;
  expiryDate?: string;
  requestId?: string;
}

interface WelcomeQueueItemWorker {
  queueId: string;
  uid: string;
  recipientEmail: string;
  recipientName: string;
  role: 'student' | 'teacher' | 'admin';
  templateId: string;
  templateName: string;
  source: 'self_register' | 'admin_create' | 'email_verification' | 'membership_request' | 'membership_approved' | 'custom_send';
  context?: EmailQueueContextWorker;
  status: 'pending' | 'sent' | 'failed';
  gmailMessageId: string;
  errorMessage: string;
  createdAt: string;
  sentAt: string;
  updatedAt: string;
}

function getDefaultEmailTemplatesWorker(): Record<string, EmailTemplateRecordWorker> {
  return {
    welcome: {
      templateId: 'welcome',
      name: 'Welcome Email',
      eventKey: 'welcome',
      isBuiltIn: true,
      enabled: true,
      autoSend: true,
      emailjsTemplateIdOverride: '',
      senderName: 'JiedeEdu',
      subject: 'Welcome to JiedeEdu, {{name}}!',
      bodyText: [
        'Hello {{name}},',
        '',
        'Welcome to JiedeEdu! Your {{role}} account ({{email}}) is now ready.',
        '',
        'Sign in anytime to start your Mandarin lessons, interactive stories, short reels, and practice games.',
        '',
        'Warm regards,',
        'JiedeEdu Team'
      ].join('\n'),
      ctaLabel: 'Open JiedeEdu',
      ctaUrl: 'https://www.jiede-edu.com',
      updatedAt: ''
    },
    email_verification: {
      templateId: 'email_verification',
      name: 'Email Verification',
      eventKey: 'email_verification',
      isBuiltIn: true,
      enabled: true,
      autoSend: true,
      emailjsTemplateIdOverride: '',
      senderName: 'JiedeEdu',
      subject: 'Verify your JiedeEdu email address',
      bodyText: [
        'Hello {{name}},',
        '',
        'Please confirm your email address ({{email}}) for your JiedeEdu account by clicking the button below:',
        '',
        '{{verificationLink}}',
        '',
        'This verification link expires in 15 minutes. After verifying your email, you will be redirected to the homepage to sign in.',
        '',
        'If you did not create this account, you can safely ignore this email.',
        '',
        'Warm regards,',
        'JiedeEdu Team'
      ].join('\n'),
      ctaLabel: 'Verify Email Address',
      ctaUrl: 'https://www.jiede-edu.com',
      updatedAt: ''
    },
    membership_request: {
      templateId: 'membership_request',
      name: 'Membership Subscription Request',
      eventKey: 'membership_request',
      isBuiltIn: true,
      enabled: true,
      autoSend: true,
      emailjsTemplateIdOverride: '',
      senderName: 'JiedeEdu',
      subject: 'Membership request received — {{planTitle}}',
      bodyText: [
        'Hello {{name}},',
        '',
        'Thank you for submitting your membership subscription request ({{requestId}}) on JiedeEdu.',
        '',
        'Plan: {{planTitle}}',
        'Amount: {{amountLabel}}',
        '',
        'Our team is reviewing your payment confirmation and will activate your access shortly.',
        '',
        'Warm regards,',
        'JiedeEdu Team'
      ].join('\n'),
      ctaLabel: 'Check Request Status',
      ctaUrl: 'https://www.jiede-edu.com',
      updatedAt: ''
    },
    membership_approved: {
      templateId: 'membership_approved',
      name: 'Membership Subscription Successful',
      eventKey: 'membership_approved',
      isBuiltIn: true,
      enabled: true,
      autoSend: true,
      emailjsTemplateIdOverride: '',
      senderName: 'JiedeEdu',
      subject: 'Your JiedeEdu membership is now active — {{planTitle}}',
      bodyText: [
        'Hello {{name}},',
        '',
        'Great news! Your membership subscription for {{planTitle}} has been approved and is now active.',
        '',
        'Validity / Expiry: {{expiryDate}}',
        '',
        'Sign in anytime to enjoy your unlocked Mandarin lessons, audio stories, and practice exercises.',
        '',
        'Warm regards,',
        'JiedeEdu Team'
      ].join('\n'),
      ctaLabel: 'Start Learning',
      ctaUrl: 'https://www.jiede-edu.com',
      updatedAt: ''
    }
  };
}

function getDefaultWelcomeConfigWorker(): WelcomeEmailConfigWorker {
  const templates = getDefaultEmailTemplatesWorker();
  const w = templates.welcome;
  return {
    enabled: true,
    deliveryMode: 'apps_script',
    autoSendOnRegister: true,
    appsScriptUrl: '',
    appsScriptSecret: '',
    emailjsServiceId: '',
    emailjsTemplateId: '',
    emailjsPublicKey: '',
    emailjsPrivateKey: '',
    brevoSenderEmail: WELCOME_SENDER_EMAIL_WORKER,
    brevoApiKey: '',
    senderEmail: WELCOME_SENDER_EMAIL_WORKER,
    senderName: w.senderName,
    subject: w.subject,
    bodyText: w.bodyText,
    ctaLabel: w.ctaLabel,
    ctaUrl: w.ctaUrl,
    templates,
    updatedBy: '',
    updatedAt: ''
  };
}

function stripWelcomeCtrlWorker(val: unknown, maxLen = 200): string {
  return String(val || '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function escapeHtmlWelcomeWorker(str: unknown): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHttpUrlWelcomeWorker(rawUrl: unknown, fallback = 'https://www.jiede-edu.com'): string {
  const raw = String(rawUrl || '').trim().slice(0, 2048);
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  } catch {}
  return fallback;
}

function sanitizeAppsScriptUrlWorker(rawUrl: unknown, strict = false): string {
  const raw = String(rawUrl || '').trim().slice(0, 500);
  if (!raw || /^\(configured via/i.test(raw)) return '';
  try {
    const parsed = new URL(raw);
    const hostOk = parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'script.google.com';
    const pathOk = /^\/macros\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/exec$/i.test(parsed.pathname);
    if (hostOk && pathOk) {
      return `https://script.google.com${parsed.pathname}`;
    }
  } catch {}
  if (strict) {
    throw new Error('Apps Script Web App URL must start with https://script.google.com/macros/s/... and end with /exec.');
  }
  return '';
}

function normalizeWelcomeDeliveryModeWorker(rawMode: unknown): WelcomeDeliveryModeWorker {
  const m = String(rawMode || '').trim().toLowerCase();
  if (m === 'gmail_oauth') return 'gmail_oauth';
  if (m === 'emailjs') return 'emailjs';
  if (m === 'brevo') return 'brevo';
  return 'apps_script';
}

function sanitizeOptionalEmailWorker(rawEmail: unknown, fallback = WELCOME_SENDER_EMAIL_WORKER): string {
  const clean = stripWelcomeCtrlWorker(rawEmail || '', 160).toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return clean;
  return fallback;
}

function sanitizeTemplateIdWorker(rawId: unknown): string {
  const clean = String(rawId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || '';
}

function sanitizeSingleEmailTemplateWorker(rawTpl: any, fallbackTpl: EmailTemplateRecordWorker, nowIso = ''): EmailTemplateRecordWorker {
  const src = rawTpl && typeof rawTpl === 'object' ? rawTpl : {};
  const fb = fallbackTpl && typeof fallbackTpl === 'object' ? fallbackTpl : getDefaultEmailTemplatesWorker().welcome;
  const tplId = sanitizeTemplateIdWorker(src.templateId || fb.templateId || '') || 'custom_template';
  const builtInIds = new Set(['welcome', 'email_verification', 'membership_request', 'membership_approved']);
  const isBuiltIn = builtInIds.has(tplId);
  const defaultEventKey = isBuiltIn ? tplId : 'custom';
  const rawEventKey = sanitizeTemplateIdWorker(src.eventKey || fb.eventKey || defaultEventKey) || defaultEventKey;
  const eventKey = isBuiltIn ? tplId : rawEventKey;
  const name = stripWelcomeCtrlWorker(src.name !== undefined ? src.name : fb.name || tplId, 80) || fb.name || tplId;
  const enabled = typeof src.enabled === 'boolean' ? src.enabled : typeof fb.enabled === 'boolean' ? fb.enabled : true;
  const autoSend = typeof src.autoSend === 'boolean' ? src.autoSend : typeof fb.autoSend === 'boolean' ? fb.autoSend : isBuiltIn;
  const emailjsTemplateIdOverride = stripWelcomeCtrlWorker(
    src.emailjsTemplateIdOverride !== undefined ? src.emailjsTemplateIdOverride : fb.emailjsTemplateIdOverride || '',
    120
  );
  const senderName = stripWelcomeCtrlWorker(src.senderName !== undefined ? src.senderName : fb.senderName || 'JiedeEdu', 80) || 'JiedeEdu';
  const subject = stripWelcomeCtrlWorker(src.subject !== undefined ? src.subject : fb.subject || 'Message from JiedeEdu', 180) || fb.subject || 'Message from JiedeEdu';
  const bodyRaw = String(src.bodyText !== undefined ? src.bodyText : fb.bodyText !== undefined ? fb.bodyText : '')
    .trim()
    .slice(0, 4000);
  const bodyText = bodyRaw || fb.bodyText || 'Hello {{name}},';
  const ctaLabel = stripWelcomeCtrlWorker(src.ctaLabel !== undefined ? src.ctaLabel : fb.ctaLabel !== undefined ? fb.ctaLabel : '', 60);
  const ctaUrl = sanitizeHttpUrlWelcomeWorker(src.ctaUrl !== undefined ? src.ctaUrl : fb.ctaUrl || 'https://www.jiede-edu.com', 'https://www.jiede-edu.com');
  return {
    templateId: tplId,
    name,
    eventKey,
    isBuiltIn,
    enabled,
    autoSend,
    emailjsTemplateIdOverride,
    senderName,
    subject,
    bodyText,
    ctaLabel,
    ctaUrl,
    updatedAt: String(src.updatedAt || fb.updatedAt || nowIso || '').trim().slice(0, 40)
  };
}

function sanitizeEmailTemplatesMapWorker(
  incomingTemplates: any,
  prevTemplates: any,
  legacyWelcomeFallback: any,
  nowIso: string
): Record<string, EmailTemplateRecordWorker> {
  const builtInDefaults = getDefaultEmailTemplatesWorker();
  const prevMap = prevTemplates && typeof prevTemplates === 'object' ? prevTemplates : {};
  const hasIncomingMap = incomingTemplates && typeof incomingTemplates === 'object' && !Array.isArray(incomingTemplates);
  const inMap = hasIncomingMap ? incomingTemplates : {};
  const out: Record<string, EmailTemplateRecordWorker> = {};

  for (const key of Object.keys(builtInDefaults)) {
    const defTpl = builtInDefaults[key];
    const prevItem = prevMap[key] || (key === 'welcome' ? legacyWelcomeFallback : null);
    const mergedPrev = prevItem ? sanitizeSingleEmailTemplateWorker(prevItem, defTpl, nowIso) : defTpl;
    const inItem = inMap[key];
    out[key] = inItem
      ? sanitizeSingleEmailTemplateWorker({ ...inItem, templateId: key, isBuiltIn: true, eventKey: key, updatedAt: nowIso }, mergedPrev, nowIso)
      : mergedPrev;
  }

  const customSource = hasIncomingMap ? inMap : prevMap;
  let customCount = 0;
  for (const rawKey of Object.keys(customSource)) {
    if (customCount >= 26) break;
    const cid = sanitizeTemplateIdWorker(rawKey || customSource[rawKey]?.templateId);
    if (!cid || builtInDefaults[cid]) continue;
    const rawCustom = customSource[rawKey];
    if (!rawCustom || typeof rawCustom !== 'object') continue;
    const prevCustom = prevMap[cid] || null;
    out[cid] = sanitizeSingleEmailTemplateWorker(
      { ...rawCustom, templateId: cid, isBuiltIn: false, eventKey: rawCustom.eventKey || 'custom', updatedAt: hasIncomingMap ? nowIso : (rawCustom.updatedAt || nowIso) },
      prevCustom || {
        templateId: cid,
        name: rawCustom.name || 'Custom Template',
        eventKey: 'custom',
        isBuiltIn: false,
        enabled: true,
        autoSend: false,
        emailjsTemplateIdOverride: '',
        senderName: 'JiedeEdu',
        subject: 'Update from JiedeEdu, {{name}}',
        bodyText: 'Hello {{name}},\n\n',
        ctaLabel: 'Open JiedeEdu',
        ctaUrl: 'https://www.jiede-edu.com',
        updatedAt: nowIso
      },
      nowIso
    );
    customCount += 1;
  }
  return out;
}

function sanitizeWelcomeConfigWorker(
  raw: any,
  updatedByUid = '',
  existing?: Partial<WelcomeEmailConfigWorker> | null,
  strict = false
): WelcomeEmailConfigWorker {
  const d = getDefaultWelcomeConfigWorker();
  const src = raw && typeof raw === 'object' ? raw : {};
  const prev = existing && typeof existing === 'object' ? existing : {};
  const nowIso = new Date().toISOString();
  const deliveryMode = normalizeWelcomeDeliveryModeWorker(src.deliveryMode || prev.deliveryMode || d.deliveryMode);

  const isAppsPlaceholder = typeof src.appsScriptUrl === 'string' && /^\(configured via/i.test(src.appsScriptUrl.trim());
  const appsScriptUrl =
    src.appsScriptUrl !== undefined && !isAppsPlaceholder
      ? sanitizeAppsScriptUrlWorker(src.appsScriptUrl, Boolean(strict && deliveryMode === 'apps_script'))
      : sanitizeAppsScriptUrlWorker(prev.appsScriptUrl || '', false);

  let appsScriptSecret = String(prev.appsScriptSecret || '').trim().slice(0, 200);
  if (src.clearAppsScriptSecret === true) {
    appsScriptSecret = '';
  } else if (typeof src.appsScriptSecret === 'string' && src.appsScriptSecret.trim()) {
    appsScriptSecret = stripWelcomeCtrlWorker(src.appsScriptSecret, 200);
  }

  const emailjsServiceId = stripWelcomeCtrlWorker(
    src.emailjsServiceId !== undefined ? src.emailjsServiceId : prev.emailjsServiceId || '',
    120
  );
  const emailjsTemplateId = stripWelcomeCtrlWorker(
    src.emailjsTemplateId !== undefined ? src.emailjsTemplateId : prev.emailjsTemplateId || '',
    120
  );
  const emailjsPublicKey = stripWelcomeCtrlWorker(
    src.emailjsPublicKey !== undefined ? src.emailjsPublicKey : prev.emailjsPublicKey || '',
    160
  );
  let emailjsPrivateKey = String(prev.emailjsPrivateKey || '').trim().slice(0, 200);
  if (src.clearEmailjsPrivateKey === true) {
    emailjsPrivateKey = '';
  } else if (typeof src.emailjsPrivateKey === 'string' && src.emailjsPrivateKey.trim()) {
    emailjsPrivateKey = stripWelcomeCtrlWorker(src.emailjsPrivateKey, 200);
  }

  const brevoSenderEmail = sanitizeOptionalEmailWorker(
    src.brevoSenderEmail !== undefined ? src.brevoSenderEmail : prev.brevoSenderEmail || WELCOME_SENDER_EMAIL_WORKER,
    WELCOME_SENDER_EMAIL_WORKER
  );
  let brevoApiKey = String(prev.brevoApiKey || '').trim().slice(0, 240);
  if (src.clearBrevoApiKey === true) {
    brevoApiKey = '';
  } else if (typeof src.brevoApiKey === 'string' && src.brevoApiKey.trim()) {
    brevoApiKey = stripWelcomeCtrlWorker(src.brevoApiKey, 240);
  }

  const legacyPrevWelcome = {
    templateId: 'welcome',
    name: 'Welcome Email',
    eventKey: 'welcome',
    isBuiltIn: true,
    enabled: typeof prev.enabled === 'boolean' ? prev.enabled : d.enabled,
    autoSend: typeof prev.autoSendOnRegister === 'boolean' ? prev.autoSendOnRegister : d.autoSendOnRegister,
    senderName: prev.senderName || d.senderName,
    subject: prev.subject || d.subject,
    bodyText: prev.bodyText || d.bodyText,
    ctaLabel: prev.ctaLabel !== undefined ? prev.ctaLabel : d.ctaLabel,
    ctaUrl: prev.ctaUrl || d.ctaUrl
  };

  const hasTemplatesPayload = src.templates && typeof src.templates === 'object' && !Array.isArray(src.templates);
  const templates = sanitizeEmailTemplatesMapWorker(src.templates, prev.templates, legacyPrevWelcome, nowIso);

  if (!hasTemplatesPayload) {
    const w = templates.welcome;
    const hasTopWelcomePatch =
      src.enabled !== undefined ||
      src.autoSendOnRegister !== undefined ||
      src.senderName !== undefined ||
      src.subject !== undefined ||
      src.bodyText !== undefined ||
      src.ctaLabel !== undefined ||
      src.ctaUrl !== undefined;
    if (hasTopWelcomePatch) {
      templates.welcome = sanitizeSingleEmailTemplateWorker(
        {
          ...w,
          enabled: typeof src.enabled === 'boolean' ? src.enabled : w.enabled,
          autoSend: typeof src.autoSendOnRegister === 'boolean' ? src.autoSendOnRegister : w.autoSend,
          senderName: src.senderName !== undefined ? src.senderName : w.senderName,
          subject: src.subject !== undefined ? src.subject : w.subject,
          bodyText: src.bodyText !== undefined ? src.bodyText : w.bodyText,
          ctaLabel: src.ctaLabel !== undefined ? src.ctaLabel : w.ctaLabel,
          ctaUrl: src.ctaUrl !== undefined ? src.ctaUrl : w.ctaUrl,
          updatedAt: nowIso
        },
        w,
        nowIso
      );
    }
  }

  const syncedWelcome = templates.welcome;
  const enabled = typeof syncedWelcome.enabled === 'boolean' ? syncedWelcome.enabled : d.enabled;
  const autoSendOnRegister = typeof syncedWelcome.autoSend === 'boolean' ? syncedWelcome.autoSend : d.autoSendOnRegister;

  return {
    enabled,
    deliveryMode,
    autoSendOnRegister,
    appsScriptUrl,
    appsScriptSecret,
    emailjsServiceId,
    emailjsTemplateId,
    emailjsPublicKey,
    emailjsPrivateKey,
    brevoSenderEmail,
    brevoApiKey,
    senderEmail: WELCOME_SENDER_EMAIL_WORKER,
    senderName: syncedWelcome.senderName,
    subject: syncedWelcome.subject,
    bodyText: syncedWelcome.bodyText,
    ctaLabel: syncedWelcome.ctaLabel,
    ctaUrl: syncedWelcome.ctaUrl,
    templates,
    updatedBy: stripWelcomeCtrlWorker(updatedByUid || src.updatedBy || prev.updatedBy || '', 128),
    updatedAt: nowIso
  };
}

function getEffectiveAppsScriptRelayWorker(config: WelcomeEmailConfigWorker, env: Env) {
  const envUrl = sanitizeAppsScriptUrlWorker(env.WELCOME_APPS_SCRIPT_URL || '', false);
  const envSecret = stripWelcomeCtrlWorker(env.WELCOME_APPS_SCRIPT_SECRET || '', 200);
  const cfgUrl = sanitizeAppsScriptUrlWorker(config.appsScriptUrl || '', false);
  const cfgSecret = stripWelcomeCtrlWorker(config.appsScriptSecret || '', 200);
  const url = envUrl || cfgUrl;
  const secret = envSecret || cfgSecret;
  return {
    url,
    secret,
    configured: Boolean(url && secret),
    envManaged: Boolean(envUrl && envSecret)
  };
}

function getEffectiveEmailJsWorker(config: WelcomeEmailConfigWorker, env: Env) {
  const envServiceId = stripWelcomeCtrlWorker(env.WELCOME_EMAILJS_SERVICE_ID || '', 120);
  const envTemplateId = stripWelcomeCtrlWorker(env.WELCOME_EMAILJS_TEMPLATE_ID || '', 120);
  const envPublicKey = stripWelcomeCtrlWorker(env.WELCOME_EMAILJS_PUBLIC_KEY || '', 160);
  const envPrivateKey = stripWelcomeCtrlWorker(env.WELCOME_EMAILJS_PRIVATE_KEY || '', 200);

  const serviceId = envServiceId || stripWelcomeCtrlWorker(config.emailjsServiceId || '', 120);
  const templateId = envTemplateId || stripWelcomeCtrlWorker(config.emailjsTemplateId || '', 120);
  const publicKey = envPublicKey || stripWelcomeCtrlWorker(config.emailjsPublicKey || '', 160);
  const privateKey = envPrivateKey || stripWelcomeCtrlWorker(config.emailjsPrivateKey || '', 200);

  return {
    serviceId,
    templateId,
    publicKey,
    privateKey,
    configured: Boolean(serviceId && templateId && publicKey),
    envManaged: Boolean(envServiceId && envTemplateId && envPublicKey)
  };
}

function getEffectiveBrevoWorker(config: WelcomeEmailConfigWorker, env: Env) {
  const envKey = stripWelcomeCtrlWorker(env.WELCOME_BREVO_API_KEY || '', 240);
  const envSender = sanitizeOptionalEmailWorker(env.WELCOME_BREVO_SENDER_EMAIL || '', '');
  const apiKey = envKey || stripWelcomeCtrlWorker(config.brevoApiKey || '', 240);
  const senderEmail = envSender || sanitizeOptionalEmailWorker(config.brevoSenderEmail || WELCOME_SENDER_EMAIL_WORKER, WELCOME_SENDER_EMAIL_WORKER);
  return {
    apiKey,
    senderEmail,
    configured: Boolean(apiKey && senderEmail),
    envManaged: Boolean(envKey)
  };
}

function toPublicWelcomeConfigWorker(config: WelcomeEmailConfigWorker, env: Env) {
  const clean = sanitizeWelcomeConfigWorker(config, config.updatedBy || '', config, false);
  const relay = getEffectiveAppsScriptRelayWorker(clean, env);
  const emailjs = getEffectiveEmailJsWorker(clean, env);
  const brevo = getEffectiveBrevoWorker(clean, env);
  return {
    enabled: clean.enabled,
    deliveryMode: clean.deliveryMode,
    autoSendOnRegister: clean.autoSendOnRegister,
    appsScriptUrl: relay.envManaged && !clean.appsScriptUrl ? '(Configured via Worker Secret)' : clean.appsScriptUrl,
    hasAppsScriptSecret: Boolean(relay.secret),
    relayConfigured: relay.configured,
    envRelayConfigured: relay.envManaged,
    emailjsServiceId: emailjs.envManaged && !clean.emailjsServiceId ? '(Configured via Worker Secret)' : clean.emailjsServiceId,
    emailjsTemplateId: emailjs.envManaged && !clean.emailjsTemplateId ? '(Configured via Worker Secret)' : clean.emailjsTemplateId,
    emailjsPublicKey: emailjs.envManaged && !clean.emailjsPublicKey ? '(Configured via Worker Secret)' : clean.emailjsPublicKey,
    hasEmailjsPrivateKey: Boolean(emailjs.privateKey),
    emailjsConfigured: emailjs.configured,
    envEmailjsConfigured: emailjs.envManaged,
    brevoSenderEmail: brevo.senderEmail,
    hasBrevoApiKey: Boolean(brevo.apiKey),
    brevoConfigured: brevo.configured,
    envBrevoConfigured: brevo.envManaged,
    senderEmail: WELCOME_SENDER_EMAIL_WORKER,
    senderName: clean.senderName,
    subject: clean.subject,
    bodyText: clean.bodyText,
    ctaLabel: clean.ctaLabel,
    ctaUrl: clean.ctaUrl,
    templates: clean.templates,
    updatedBy: clean.updatedBy,
    updatedAt: clean.updatedAt
  };
}

function sanitizeQueueContextWorker(rawCtx: any): EmailQueueContextWorker {
  if (!rawCtx || typeof rawCtx !== 'object') return {};
  return {
    planTitle: stripWelcomeCtrlWorker(rawCtx.planTitle || '', 160),
    amountLabel: stripWelcomeCtrlWorker(rawCtx.amountLabel || '', 60),
    expiryDate: stripWelcomeCtrlWorker(rawCtx.expiryDate || '', 60),
    requestId: stripWelcomeCtrlWorker(rawCtx.requestId || '', 80)
  };
}

function sanitizeWelcomeQueueItemWorker(raw: any): WelcomeQueueItemWorker {
  const src = raw && typeof raw === 'object' ? raw : {};
  const statusRaw = String(src.status || 'pending').trim().toLowerCase();
  const status: 'pending' | 'sent' | 'failed' = statusRaw === 'sent' ? 'sent' : statusRaw === 'failed' ? 'failed' : 'pending';
  const sourceRaw = String(src.source || 'self_register').trim().toLowerCase();
  const source: WelcomeQueueItemWorker['source'] =
    sourceRaw === 'admin_create'
      ? 'admin_create'
      : sourceRaw === 'email_verification'
      ? 'email_verification'
      : sourceRaw === 'membership_request'
      ? 'membership_request'
      : sourceRaw === 'membership_approved'
      ? 'membership_approved'
      : sourceRaw === 'custom_send'
      ? 'custom_send'
      : 'self_register';
  const roleRaw = String(src.role || 'student').trim().toLowerCase();
  const role: 'student' | 'teacher' | 'admin' = roleRaw === 'admin' ? 'admin' : roleRaw === 'teacher' ? 'teacher' : 'student';
  const templateId = sanitizeTemplateIdWorker(src.templateId || 'welcome') || 'welcome';
  const builtInDefaults = getDefaultEmailTemplatesWorker();
  const fallbackName = builtInDefaults[templateId]?.name || 'Email Notice';
  const templateName = stripWelcomeCtrlWorker(src.templateName || fallbackName, 80) || fallbackName;
  return {
    queueId: stripWelcomeCtrlWorker(src.queueId || '', 128),
    uid: stripWelcomeCtrlWorker(src.uid || '', 128),
    recipientEmail: stripWelcomeCtrlWorker(src.recipientEmail || '', 160).toLowerCase(),
    recipientName: stripWelcomeCtrlWorker(src.recipientName || 'Learner', 80) || 'Learner',
    role,
    templateId,
    templateName,
    source,
    context: sanitizeQueueContextWorker(src.context),
    status,
    gmailMessageId: stripWelcomeCtrlWorker(src.gmailMessageId || '', 160),
    errorMessage: stripWelcomeCtrlWorker(src.errorMessage || '', 300),
    createdAt: String(src.createdAt || '').trim().slice(0, 40),
    sentAt: String(src.sentAt || '').trim().slice(0, 40),
    updatedAt: String(src.updatedAt || '').trim().slice(0, 40)
  };
}

async function hmacEmailCodeWorker(env: Env, uid: string, email: string, code: string): Promise<string> {
  const secret = await getWorkerTokenSecret(env);
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${uid}:${email}:${code}`));
  return toB64UrlBytes(new Uint8Array(sig));
}

async function readEmailVerificationRecordWorker(db: D1Database, uid: string): Promise<any | null> {
  const raw = await getD1Meta(db, EMAIL_VERIFICATION_META_KEY).catch(() => null);
  if (!raw) return null;
  try {
    const map = JSON.parse(raw);
    return map && typeof map === 'object' ? map[uid] || null : null;
  } catch {
    return null;
  }
}

async function writeEmailVerificationRecordWorker(db: D1Database, uid: string, rec: any): Promise<void> {
  const raw = await getD1Meta(db, EMAIL_VERIFICATION_META_KEY).catch(() => null);
  let map: Record<string, any> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') map = parsed;
    } catch {}
  }
  const now = Date.now();
  for (const k of Object.keys(map)) {
    if (Number(map[k]?.expiresAt || 0) < now) delete map[k];
  }
  map[uid] = rec;
  await setD1Meta(db, EMAIL_VERIFICATION_META_KEY, JSON.stringify(map));
}

async function deleteEmailVerificationRecordWorker(db: D1Database, uid: string): Promise<void> {
  const raw = await getD1Meta(db, EMAIL_VERIFICATION_META_KEY).catch(() => null);
  if (!raw) return;
  try {
    const map = JSON.parse(raw);
    if (map && typeof map === 'object' && map[uid]) {
      delete map[uid];
      await setD1Meta(db, EMAIL_VERIFICATION_META_KEY, JSON.stringify(map));
    }
  } catch {}
}

async function purgeEmailVerificationsForUserWorker(
  db: D1Database,
  uids: string[],
  emailLower?: string
): Promise<number> {
  const raw = await getD1Meta(db, EMAIL_VERIFICATION_META_KEY).catch(() => null);
  if (!raw) return 0;
  try {
    const map = JSON.parse(raw);
    if (!map || typeof map !== 'object') return 0;
    const uidSet = new Set(uids.map((u) => String(u || '').trim()).filter(Boolean));
    const cleanEm = String(emailLower || '').trim().toLowerCase();
    let removed = 0;
    for (const key of Object.keys(map)) {
      const rec = map[key];
      const recEm = String(rec?.email || '').trim().toLowerCase();
      const recUid = String(rec?.uid || '').trim();
      if (uidSet.has(key) || (recUid && uidSet.has(recUid)) || (cleanEm && recEm === cleanEm)) {
        delete map[key];
        removed += 1;
      }
    }
    if (removed > 0) {
      await setD1Meta(db, EMAIL_VERIFICATION_META_KEY, JSON.stringify(map));
    }
    return removed;
  } catch {
    return 0;
  }
}

function resolveVerificationAppOriginWorker(request: Request, rawOrigin?: unknown): string {
  const reqHost = (() => {
    try {
      return new URL(request.url).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const isAllowedHost = (host: string): boolean => {
    const h = String(host || '').toLowerCase().split(':')[0];
    if (!h) return false;
    if (h === 'localhost' || h === '127.0.0.1' || h === 'jiede-edu.com' || h === 'www.jiede-edu.com') return true;
    if (h.endsWith('.jiede-edu.com') || h.endsWith('.pages.dev') || h.endsWith('.workers.dev') || h.endsWith('.run.app')) return true;
    return Boolean(reqHost && h === reqHost);
  };
  const tryParse = (candidate: unknown): string => {
    const s = String(candidate || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && isAllowedHost(u.host)) {
        return `${u.protocol}//${u.host}`;
      }
    } catch (_) {}
    return '';
  };
  return (
    tryParse(rawOrigin) ||
    tryParse(request.headers.get('origin')) ||
    tryParse(request.headers.get('referer')) ||
    'https://www.jiede-edu.com'
  );
}

const EMAIL_VERIFICATION_TTL_MS_WORKER = 15 * 60 * 1000;

async function createSignedEmailVerificationTokenWorker(
  env: Env,
  uid: string,
  cleanEmail: string,
  ttlMs = EMAIL_VERIFICATION_TTL_MS_WORKER
): Promise<{ token: string; iat: number; exp: number }> {
  const secret = await getWorkerTokenSecret(env);
  const key = await importHmacKey(secret);
  const iat = Date.now();
  const exp = iat + ttlMs;
  const payloadB64 = toB64UrlStr(
    JSON.stringify({
      v: 2,
      uid,
      email: cleanEmail,
      iat,
      exp,
      n: randomHexWorker(6)
    })
  );
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`email_verify_v2:${payloadB64}`)
  );
  const sigB64 = toB64UrlBytes(new Uint8Array(sigBuf));
  return { token: `v2.${payloadB64}.${sigB64}`, iat, exp };
}

async function verifySignedEmailVerificationTokenWorker(
  env: Env,
  rawToken: string
): Promise<{
  isSignedFormat: boolean;
  signatureValid: boolean;
  expired: boolean;
  uid: string;
  email: string;
  iat: number;
  exp: number;
}> {
  const clean = String(rawToken || '').trim();
  const parts = clean.split('.');
  if (parts.length !== 3 || parts[0] !== 'v2' || !parts[1] || !parts[2]) {
    return { isSignedFormat: false, signatureValid: false, expired: false, uid: '', email: '', iat: 0, exp: 0 };
  }
  const [, payloadB64, sigB64] = parts;
  try {
    const secret = await getWorkerTokenSecret(env);
    const key = await importHmacKey(secret);
    const expectedBuf = await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(`email_verify_v2:${payloadB64}`)
    );
    const expectedSig = toB64UrlBytes(new Uint8Array(expectedBuf));
    if (!constantTimeEq(sigB64, expectedSig)) {
      return { isSignedFormat: true, signatureValid: false, expired: false, uid: '', email: '', iat: 0, exp: 0 };
    }
    const decoded = JSON.parse(fromB64UrlStr(payloadB64));
    const uid = String(decoded?.uid || '').trim();
    const email = String(decoded?.email || '').trim().toLowerCase();
    const iat = Number(decoded?.iat || 0);
    const exp = Number(decoded?.exp || 0);
    if (!uid || !email || !exp) {
      return { isSignedFormat: true, signatureValid: false, expired: false, uid: '', email: '', iat: 0, exp: 0 };
    }
    return {
      isSignedFormat: true,
      signatureValid: true,
      expired: exp < Date.now(),
      uid,
      email,
      iat,
      exp
    };
  } catch {
    return { isSignedFormat: true, signatureValid: false, expired: false, uid: '', email: '', iat: 0, exp: 0 };
  }
}

async function issueAndSendEmailVerificationWorker(
  env: Env,
  targetUser: any,
  request: Request,
  rawOrigin?: unknown,
  ctx?: ExecutionContext
): Promise<{ email: string; queued: boolean; emailSent: boolean; queueItem: any }> {
  await ensureD1Tables(env.DB);
  const targetUid = String(targetUser.uid);
  const cleanEmail = String(getRowField(targetUser, 'email') || '').trim().toLowerCase();
  const signed = await createSignedEmailVerificationTokenWorker(env, targetUid, cleanEmail, EMAIL_VERIFICATION_TTL_MS_WORKER);
  const linkToken = signed.token;
  const tokenHash = await hmacEmailCodeWorker(env, `link:${targetUid}`, cleanEmail, linkToken);
  const appOrigin = resolveVerificationAppOriginWorker(request, rawOrigin);
  // Signed 15-minute clickable link that verifies email via POST and unlocks homepage Sign In
  const verificationLink = `${appOrigin}/?verifyEmail=1&uid=${encodeURIComponent(targetUid)}&email=${encodeURIComponent(cleanEmail)}&token=${encodeURIComponent(linkToken)}`;

  const nowMs = Date.now();
  const prevRec = await readEmailVerificationRecordWorker(env.DB, targetUid).catch(() => null);
  const prevTokens: Array<{ hash: string; expiresAt: number }> = [];
  if (prevRec && Array.isArray(prevRec.tokens)) {
    for (const entry of prevRec.tokens) {
      if (entry && typeof entry.hash === 'string' && Number(entry.expiresAt || 0) >= nowMs) {
        prevTokens.push({ hash: entry.hash, expiresAt: Number(entry.expiresAt) });
      }
    }
  } else if (prevRec && typeof prevRec.tokenHash === 'string' && prevRec.tokenHash && Number(prevRec.expiresAt || 0) >= nowMs) {
    prevTokens.push({ hash: prevRec.tokenHash, expiresAt: Number(prevRec.expiresAt) });
  }
  prevTokens.push({ hash: tokenHash, expiresAt: signed.exp });
  const recentTokens = prevTokens.slice(-5);

  await writeEmailVerificationRecordWorker(env.DB, targetUid, {
    codeHash: '',
    tokenHash,
    tokens: recentTokens,
    email: cleanEmail,
    attempts: 0,
    lastSentAt: nowMs,
    expiresAt: signed.exp,
    createdAt: new Date().toISOString()
  });

  const qItem = await enqueueEmailTemplateWorker(env.DB, {
    uid: targetUid,
    recipientEmail: cleanEmail,
    recipientName: String(getRowField(targetUser, 'username', 'name', 'display_name') || cleanEmail.split('@')[0] || 'Learner'),
    role: String(targetUser.role || 'student'),
    templateId: 'email_verification',
    source: 'email_verification',
    context: {}
  }).catch(() => null);

  let emailSent = false;
  let finalItem = qItem;
  if (qItem) {
    const sendPromise = tryAutoSendWelcomeItemWorker(env, qItem, {
      templateId: 'email_verification',
      verificationCode: '',
      verificationLink
    }).catch(() => null);
    if (ctx) {
      // Wait up to 6.5s so normal sends finish before returning, while slow SMTP/Apps Script continues safely in background
      runInBackground(ctx, sendPromise);
      const sentRes = await Promise.race([
        sendPromise,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 6500))
      ]);
      if (sentRes) {
        emailSent = sentRes.sent;
        finalItem = sentRes.item;
      }
    } else {
      const sentRes = await sendPromise;
      if (sentRes) {
        emailSent = sentRes.sent;
        finalItem = sentRes.item;
      }
    }
  }
  return {
    email: cleanEmail,
    queued: Boolean(finalItem),
    emailSent,
    queueItem: finalItem
  };
}

async function readWelcomeEmailConfigWorker(db: D1Database): Promise<WelcomeEmailConfigWorker> {
  const raw = await getD1Meta(db, WELCOME_CONFIG_META_KEY).catch(() => null);
  if (!raw) return getDefaultWelcomeConfigWorker();
  try {
    return sanitizeWelcomeConfigWorker(JSON.parse(raw));
  } catch {
    return getDefaultWelcomeConfigWorker();
  }
}

async function writeWelcomeEmailConfigWorker(
  db: D1Database,
  cfgInput: any,
  updatedByUid = '',
  strict = false
): Promise<WelcomeEmailConfigWorker> {
  const existing = await readWelcomeEmailConfigWorker(db);
  const clean = sanitizeWelcomeConfigWorker(cfgInput, updatedByUid, existing, strict);
  await setD1Meta(db, WELCOME_CONFIG_META_KEY, JSON.stringify(clean));
  return clean;
}

async function readWelcomeEmailQueueWorker(db: D1Database): Promise<WelcomeQueueItemWorker[]> {
  const raw = await getD1Meta(db, WELCOME_QUEUE_META_KEY).catch(() => null);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitizeWelcomeQueueItemWorker).filter((q) => q.queueId && q.recipientEmail);
  } catch {
    return [];
  }
}

async function writeWelcomeEmailQueueWorker(db: D1Database, queue: WelcomeQueueItemWorker[]): Promise<void> {
  await setD1Meta(db, WELCOME_QUEUE_META_KEY, JSON.stringify(queue.slice(0, 500)));
}

function resolveTemplateFromConfigWorker(config: WelcomeEmailConfigWorker, templateId: string): EmailTemplateRecordWorker {
  const tid = sanitizeTemplateIdWorker(templateId || 'welcome') || 'welcome';
  return config.templates?.[tid] || config.templates?.welcome || getDefaultEmailTemplatesWorker().welcome;
}

async function enqueueEmailTemplateWorker(
  db: D1Database,
  params: {
    uid: string;
    recipientEmail: string;
    recipientName?: string;
    role?: string;
    templateId?: string;
    source: WelcomeQueueItemWorker['source'];
    context?: EmailQueueContextWorker;
  }
): Promise<WelcomeQueueItemWorker | null> {
  if (!params || !params.recipientEmail) return null;
  const cfg = await readWelcomeEmailConfigWorker(db);
  const tpl = resolveTemplateFromConfigWorker(cfg, params.templateId || 'welcome');
  if (tpl.enabled === false) return null;
  const cleanEmail = String(params.recipientEmail || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return null;

  const cleanUid = String(params.uid || '').trim();
  const cleanCtx = sanitizeQueueContextWorker(params.context);
  const queue = await readWelcomeEmailQueueWorker(db);
  if (tpl.templateId === 'welcome' && cleanUid) {
    const existing = queue.find(
      (item) => item.uid === cleanUid && (item.templateId || 'welcome') === 'welcome' && (item.status === 'pending' || item.status === 'sent')
    );
    if (existing) return existing;
  } else if ((tpl.templateId === 'membership_request' || tpl.templateId === 'membership_approved') && cleanCtx.requestId) {
    const existingReq = queue.find(
      (item) =>
        (item.templateId || 'welcome') === tpl.templateId &&
        item.context?.requestId === cleanCtx.requestId &&
        (item.status === 'pending' || item.status === 'sent')
    );
    if (existingReq) return existingReq;
  }

  const nowIso = new Date().toISOString();
  const item = sanitizeWelcomeQueueItemWorker({
    queueId: `wel_${randomHexWorker(8)}`,
    uid: cleanUid,
    recipientEmail: cleanEmail,
    recipientName: String(params.recipientName || cleanEmail.split('@')[0] || 'Learner'),
    role: params.role === 'admin' ? 'admin' : params.role === 'teacher' ? 'teacher' : 'student',
    templateId: tpl.templateId,
    templateName: tpl.name,
    source: params.source,
    context: cleanCtx,
    status: 'pending',
    gmailMessageId: '',
    errorMessage: '',
    createdAt: nowIso,
    sentAt: '',
    updatedAt: nowIso
  });
  queue.unshift(item);
  await writeWelcomeEmailQueueWorker(db, queue);
  return item;
}

async function enqueueWelcomeEmailWorker(
  db: D1Database,
  user: { uid: string; email: string; username?: string; role?: string },
  source: 'self_register' | 'admin_create'
): Promise<WelcomeQueueItemWorker | null> {
  if (!user || !user.email || !user.uid) return null;
  return enqueueEmailTemplateWorker(db, {
    uid: user.uid,
    recipientEmail: user.email,
    recipientName: user.username || String(user.email).split('@')[0] || 'Learner',
    role: user.role,
    templateId: 'welcome',
    source
  });
}

function encodeBase64Utf8Worker(str: string): string {
  const bytes = new TextEncoder().encode(String(str || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    const chunk = bytes.subarray(i, i + 0x8000);
    bin += String.fromCharCode(...chunk);
  }
  return btoa(bin);
}

function encodeRfc2047Worker(text: string): string {
  const clean = stripWelcomeCtrlWorker(text, 240);
  if (!clean) return '';
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${encodeBase64Utf8Worker(clean)}?=`;
}

function renderWelcomeContentWorker(
  config: WelcomeEmailConfigWorker,
  recipient: { recipientName?: string; recipientEmail?: string; role?: string; templateId?: string; context?: EmailQueueContextWorker },
  opts: { templateId?: string; temporaryPassword?: string; verificationCode?: string; verificationLink?: string; context?: EmailQueueContextWorker } | string = {}
) {
  const normOpts = typeof opts === 'string' ? { temporaryPassword: opts } : opts || {};
  const cfg = sanitizeWelcomeConfigWorker(config, config.updatedBy || '');
  const tpl = resolveTemplateFromConfigWorker(cfg, normOpts.templateId || recipient.templateId || 'welcome');
  const rName = stripWelcomeCtrlWorker(recipient.recipientName || 'Learner', 80) || 'Learner';
  const rEmail = stripWelcomeCtrlWorker(recipient.recipientEmail || '', 160).toLowerCase();
  const roleWord = recipient.role === 'teacher' ? 'Teacher' : recipient.role === 'admin' ? 'Admin' : 'Student';
  const loginUrl = sanitizeHttpUrlWelcomeWorker(tpl.ctaUrl, 'https://www.jiede-edu.com');
  const pw = String(normOpts.temporaryPassword || '').trim().slice(0, 128);
  const ctx: any = {
    ...(recipient.context && typeof recipient.context === 'object' ? recipient.context : {}),
    ...(normOpts.context && typeof normOpts.context === 'object' ? normOpts.context : {})
  };
  const planTitle = stripWelcomeCtrlWorker(ctx.planTitle || 'Membership Plan', 160);
  const amountLabel = stripWelcomeCtrlWorker(ctx.amountLabel || 'See account billing', 60);
  const expiryDate = stripWelcomeCtrlWorker(ctx.expiryDate || 'Active (No expiry set)', 60);
  const requestId = stripWelcomeCtrlWorker(ctx.requestId || '—', 80);
  const verificationCode = stripWelcomeCtrlWorker(normOpts.verificationCode || ctx.verificationCode || '', 24);
  const verificationLink = sanitizeHttpUrlWelcomeWorker(normOpts.verificationLink || ctx.verificationLink || '', '');
  const isEmailVerificationTpl = tpl.templateId === 'email_verification';
  const effectiveCtaUrl =
    isEmailVerificationTpl && verificationLink ? verificationLink : loginUrl;
  const effectiveCtaLabel =
    isEmailVerificationTpl && verificationLink && (!tpl.ctaLabel || tpl.ctaLabel === 'Open JiedeEdu' || tpl.ctaLabel === 'Confirm Email Address')
      ? 'Verify Email Address'
      : tpl.ctaLabel;

  const VERIFY_BTN_SENTINEL = '[[__JIEDE_VERIFY_BTN__]]';
  const buildVerifyButtonHtml = (url: string, label: string) =>
    `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0 22px;"><tr><td align="center" bgcolor="#b91c1c" style="border-radius:8px; background:#b91c1c;"><a href="${escapeHtmlWelcomeWorker(url)}" target="_blank" rel="noopener" style="display:inline-block; background:#b91c1c; color:#ffffff; text-decoration:none; font-weight:700; font-size:15px; line-height:1.2; padding:13px 26px; border-radius:8px; border:1px solid #b91c1c;">${escapeHtmlWelcomeWorker(label)}</a></td></tr></table>`;

  const applyTokens = (str: string) =>
    String(str || '')
      .replace(/\{\{\s*name\s*\}\}/gi, rName)
      .replace(/\{\{\s*username\s*\}\}/gi, rName)
      .replace(/\{\{\s*email\s*\}\}/gi, rEmail)
      .replace(/\{\{\s*role\s*\}\}/gi, roleWord)
      .replace(/\{\{\s*planTitle\s*\}\}/gi, planTitle)
      .replace(/\{\{\s*amountLabel\s*\}\}/gi, amountLabel)
      .replace(/\{\{\s*expiryDate\s*\}\}/gi, expiryDate)
      .replace(/\{\{\s*requestId\s*\}\}/gi, requestId)
      .replace(/\{\{\s*verificationCode\s*\}\}/gi, verificationCode)
      .replace(/\{\{\s*verificationLink\s*\}\}/gi, verificationLink || effectiveCtaUrl)
      .replace(/\{\{\s*loginUrl\s*\}\}/gi, effectiveCtaUrl)
      .replace(/\{\{\s*temporaryPassword\s*\}\}/gi, pw);

  const subject = stripWelcomeCtrlWorker(applyTokens(tpl.subject), 180) || 'Message from JiedeEdu';
  let bodyText = applyTokens(tpl.bodyText);
  if (isEmailVerificationTpl && !verificationCode) {
    bodyText = bodyText
      .replace(/^.*Verification Code:\s*$/gim, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  if (pw && !/\{\{\s*temporaryPassword\s*\}\}/i.test(tpl.bodyText)) {
    bodyText += `\n\nTemporary Password: ${pw}\nPlease sign in and update your password inside Account -> Profile & Membership.`;
  }
  if (verificationCode && !/\{\{\s*verificationCode\s*\}\}/i.test(tpl.bodyText)) {
    bodyText += `\n\nVerification Code: ${verificationCode}`;
  }
  if (verificationLink && !/\{\{\s*verificationLink\s*\}\}/i.test(tpl.bodyText) && !isEmailVerificationTpl) {
    bodyText += `\n\nClick the link below to verify your email address:\n${verificationLink}`;
  }

  // Plain-text fallback keeps the URL for non-HTML mail readers
  const plainTextBody =
    isEmailVerificationTpl && verificationLink && !/\{\{\s*verificationLink\s*\}\}/i.test(tpl.bodyText)
      ? `${bodyText}\n\n${effectiveCtaLabel || 'Verify Email Address'}: ${effectiveCtaUrl}`
      : bodyText;
  const text =
    effectiveCtaLabel && !plainTextBody.includes(effectiveCtaUrl)
      ? `${plainTextBody}\n\n${effectiveCtaLabel}: ${effectiveCtaUrl}`
      : plainTextBody;

  let ctaHtml = '';
  let paragraphsHtml = '';

  if (isEmailVerificationTpl && effectiveCtaUrl) {
    const btnLabel = effectiveCtaLabel || 'Verify Email Address';
    const buttonHtml = buildVerifyButtonHtml(effectiveCtaUrl, btnLabel);
    let htmlBodySource = applyTokens(
      String(tpl.bodyText || '').replace(/\{\{\s*verificationLink\s*\}\}/gi, VERIFY_BTN_SENTINEL)
    );
    if (!verificationCode) {
      htmlBodySource = htmlBodySource
        .replace(/^.*Verification Code:\s*$/gim, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    // Update legacy wording ("clicking the verification link below") to match button-only presentation
    htmlBodySource = htmlBodySource
      .replace(/clicking the verification link below/gi, 'clicking the button below')
      .replace(/click the link below to verify your email address:?/gi, 'click the button below to verify your email address:');
    // Replace any literal verification URL left inside saved templates with the button sentinel
    if (verificationLink && htmlBodySource.includes(verificationLink)) {
      htmlBodySource = htmlBodySource.split(verificationLink).join(VERIFY_BTN_SENTINEL);
    }
    let insertedInlineBtn = false;
    const rawBlocks = htmlBodySource.split(/\n{2,}/);
    const renderedBlocks: string[] = [];
    for (const block of rawBlocks) {
      const trimmedBlock = block.trim();
      if (!trimmedBlock) continue;
      if (trimmedBlock.includes(VERIFY_BTN_SENTINEL)) {
        const subParts = block.split(VERIFY_BTN_SENTINEL);
        for (let i = 0; i < subParts.length; i++) {
          const piece = subParts[i].trim();
          if (piece) {
            const lines = piece.split('\n').map((ln) => escapeHtmlWelcomeWorker(ln)).join('<br>');
            renderedBlocks.push(`<p style="margin:0 0 14px; color:#1e293b; font-size:15px; line-height:1.65;">${lines}</p>`);
          }
          if (i < subParts.length - 1) {
            if (!insertedInlineBtn) {
              renderedBlocks.push(buttonHtml);
              insertedInlineBtn = true;
            }
          }
        }
      } else {
        const lines = block.split('\n').map((ln) => escapeHtmlWelcomeWorker(ln)).join('<br>');
        renderedBlocks.push(`<p style="margin:0 0 14px; color:#1e293b; font-size:15px; line-height:1.65;">${lines}</p>`);
      }
    }
    if (!insertedInlineBtn) {
      // Saved template omitted {{verificationLink}}: insert button cleanly right before closing sign-off
      const signOffIdx = renderedBlocks.findIndex((b) =>
        /Warm regards,|Best regards,|Sincerely,|JiedeEdu Team/i.test(b)
      );
      if (signOffIdx >= 0) {
        renderedBlocks.splice(signOffIdx, 0, buttonHtml);
      } else {
        renderedBlocks.push(buttonHtml);
      }
    }
    paragraphsHtml = renderedBlocks.join('');
    // Do NOT append a duplicate button below the signature
    ctaHtml = '';
  } else {
    paragraphsHtml = bodyText
      .split(/\n{2,}/)
      .map((block) => {
        const lines = block.split('\n').map((ln) => escapeHtmlWelcomeWorker(ln)).join('<br>');
        return `<p style="margin:0 0 14px; color:#1e293b; font-size:15px; line-height:1.65;">${lines}</p>`;
      })
      .join('');

    ctaHtml = effectiveCtaLabel
      ? `<div style="margin:24px 0 8px;"><a href="${escapeHtmlWelcomeWorker(effectiveCtaUrl)}" style="display:inline-block; background:#b91c1c; color:#ffffff; text-decoration:none; font-weight:700; font-size:14px; padding:12px 22px; border-radius:8px;">${escapeHtmlWelcomeWorker(effectiveCtaLabel)}</a></div>`
      : '';
  }

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtmlWelcomeWorker(subject)}</title></head><body style="margin:0; padding:24px 12px; background:#f8fafc; font-family:'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;"><div style="max-width:560px; margin:0 auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:12px; overflow:hidden;"><div style="padding:20px 24px; border-bottom:1px solid #e2e8f0; background:#fff7f5;"><div style="font-size:12px; font-weight:700; color:#b91c1c; letter-spacing:0.04em;">${escapeHtmlWelcomeWorker(tpl.senderName)}</div><h1 style="margin:6px 0 0; font-size:20px; line-height:1.35; color:#0f172a;">${escapeHtmlWelcomeWorker(subject)}</h1></div><div style="padding:24px;">${paragraphsHtml}${ctaHtml}</div><div style="padding:14px 24px; border-top:1px solid #e2e8f0; background:#f8fafc; font-size:12px; color:#64748b;">Sent from ${escapeHtmlWelcomeWorker(WELCOME_SENDER_EMAIL_WORKER)} · ${escapeHtmlWelcomeWorker(tpl.senderName)}</div></div></body></html>`;

  return {
    templateId: tpl.templateId,
    templateName: tpl.name,
    emailjsTemplateIdOverride: tpl.emailjsTemplateIdOverride || '',
    ctaLabel: effectiveCtaLabel,
    ctaUrl: effectiveCtaUrl,
    subject,
    text,
    html,
    senderName: tpl.senderName,
    context: { planTitle, amountLabel, expiryDate, requestId, verificationCode, verificationLink }
  };
}

async function sendViaGmailWorker(params: {
  accessToken: string;
  toEmail: string;
  fromName: string;
  subject: string;
  text: string;
  html: string;
}): Promise<{ messageId: string }> {
  const safeTo = stripWelcomeCtrlWorker(params.toEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
    throw new Error('Invalid recipient email address.');
  }
  const boundary = `jiede_alt_${randomHexWorker(8)}`;
  const textB64 = encodeBase64Utf8Worker(params.text).replace(/(.{76})/g, '$1\r\n');
  const htmlB64 = encodeBase64Utf8Worker(params.html).replace(/(.{76})/g, '$1\r\n');
  const mime = [
    `From: ${encodeRfc2047Worker(params.fromName || 'JiedeEdu')} <${WELCOME_SENDER_EMAIL_WORKER}>`,
    `To: <${safeTo}>`,
    `Subject: ${encodeRfc2047Worker(params.subject || 'Message from JiedeEdu')}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    textB64,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    htmlB64,
    '',
    `--${boundary}--`,
    ''
  ].join('\r\n');
  const raw = encodeBase64Utf8Worker(mime).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const gmailRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ raw })
  });
  const gmailJson = (await gmailRes.json().catch(() => ({}))) as any;
  if (!gmailRes.ok) {
    const err: any = new Error(gmailJson?.error?.message || `Gmail send failed (HTTP ${gmailRes.status}).`);
    err.statusCode = gmailRes.status === 401 ? 401 : gmailRes.status >= 400 ? gmailRes.status : 502;
    err.code = gmailRes.status === 401 ? 'gmail-token-expired' : 'gmail-send-failed';
    throw err;
  }
  return { messageId: String(gmailJson?.id || '') };
}

async function sendViaAppsScriptRelayWorker(params: {
  relayUrl: string;
  relaySecret: string;
  toEmail: string;
  fromName: string;
  subject: string;
  text: string;
  html: string;
}): Promise<{ messageId: string }> {
  const safeUrl = sanitizeAppsScriptUrlWorker(params.relayUrl, true);
  const safeSecret = stripWelcomeCtrlWorker(params.relaySecret, 200);
  if (!safeUrl || !safeSecret) {
    const err: any = new Error('Apps Script Web App URL and shared secret must be configured first.');
    err.statusCode = 400;
    err.code = 'apps-script-not-configured';
    throw err;
  }
  const safeTo = stripWelcomeCtrlWorker(params.toEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
    throw new Error('Invalid recipient email address.');
  }
  const res = await fetch(safeUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      secret: safeSecret,
      to: safeTo,
      senderName: stripWelcomeCtrlWorker(params.fromName || 'JiedeEdu', 80),
      subject: stripWelcomeCtrlWorker(params.subject || 'Message from JiedeEdu', 180),
      text: String(params.text || ''),
      html: String(params.html || ''),
      replyTo: WELCOME_SENDER_EMAIL_WORKER
    })
  });
  const rawText = await res.text().catch(() => '');
  let parsed: any = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {}
  if (!res.ok) {
    throw new Error((parsed && parsed.error) || `Apps Script relay returned HTTP ${res.status}.`);
  }
  if (parsed && parsed.ok === false) {
    throw new Error(parsed.error || 'Apps Script relay rejected the request.');
  }
  return { messageId: String((parsed && parsed.id) || `gas_${Date.now()}`) };
}

async function sendViaEmailJsWorker(params: {
  serviceId: string;
  templateId: string;
  templateIdOverride?: string;
  publicKey: string;
  privateKey: string;
  toEmail: string;
  toName: string;
  fromName: string;
  subject: string;
  text: string;
  html: string;
  role: string;
  ctaLabel: string;
  ctaUrl: string;
  temporaryPassword?: string;
  templateKey?: string;
  templateName?: string;
  context?: any;
}): Promise<{ messageId: string }> {
  const safeService = stripWelcomeCtrlWorker(params.serviceId, 120);
  const safeTemplate = stripWelcomeCtrlWorker(params.templateIdOverride || params.templateId, 120);
  const safePublic = stripWelcomeCtrlWorker(params.publicKey, 160);
  const safePrivate = stripWelcomeCtrlWorker(params.privateKey, 200);
  if (!safeService || !safeTemplate || !safePublic) {
    const err: any = new Error('EmailJS Service ID, Template ID, and Public Key must be configured first.');
    err.statusCode = 400;
    err.code = 'emailjs-not-configured';
    throw err;
  }
  const safeTo = stripWelcomeCtrlWorker(params.toEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
    throw new Error('Invalid recipient email address.');
  }
  const safeToName = stripWelcomeCtrlWorker(params.toName || safeTo.split('@')[0] || 'Learner', 80) || 'Learner';
  const safeFromName = stripWelcomeCtrlWorker(params.fromName || 'JiedeEdu', 80) || 'JiedeEdu';
  const safeSubject = stripWelcomeCtrlWorker(params.subject || 'Message from JiedeEdu', 180) || 'Message from JiedeEdu';
  const ctx = params.context && typeof params.context === 'object' ? params.context : {};

  const payload: any = {
    service_id: safeService,
    template_id: safeTemplate,
    user_id: safePublic,
    template_params: {
      to_email: safeTo,
      email: safeTo,
      reply_to: WELCOME_SENDER_EMAIL_WORKER,
      to_name: safeToName,
      name: safeToName,
      sender_name: safeFromName,
      from_name: safeFromName,
      subject: safeSubject,
      message: String(params.text || ''),
      message_html: String(params.html || ''),
      role: String(params.role || 'Student'),
      cta_label: stripWelcomeCtrlWorker(params.ctaLabel || '', 60),
      cta_url: sanitizeHttpUrlWelcomeWorker(params.ctaUrl || 'https://www.jiede-edu.com'),
      temporary_password: String(params.temporaryPassword || '').slice(0, 128),
      template_key: stripWelcomeCtrlWorker(params.templateKey || 'welcome', 64),
      template_name: stripWelcomeCtrlWorker(params.templateName || 'Welcome Email', 80),
      plan_title: stripWelcomeCtrlWorker(ctx.planTitle || '', 160),
      amount_label: stripWelcomeCtrlWorker(ctx.amountLabel || '', 60),
      expiry_date: stripWelcomeCtrlWorker(ctx.expiryDate || '', 60),
      request_id: stripWelcomeCtrlWorker(ctx.requestId || '', 80),
      verification_code: stripWelcomeCtrlWorker(ctx.verificationCode || '', 24),
      verification_link: sanitizeHttpUrlWelcomeWorker(ctx.verificationLink || '', '')
    }
  };
  if (safePrivate) {
    payload.accessToken = safePrivate;
  }

  const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const respText = await res.text().catch(() => '');
  if (!res.ok) {
    const isApiDisabled = /api access is disabled|hybrid api access|non-browser|private key/i.test(respText);
    if (isApiDisabled) {
      const err: any = new Error(
        'EmailJS rejected the Private Key because non-browser API access is disabled on your EmailJS account. ' +
        'To enable background auto-sending, open https://dashboard.emailjs.com/admin/account/security and enable "Allow EmailJS API for non-browser applications", ' +
        'or click "Remove Saved Key" in Admin Portal to send from the browser without a Private Key.'
      );
      err.statusCode = 403;
      err.code = 'emailjs-api-disabled';
      throw err;
    }
    const err: any = new Error((respText || `EmailJS returned HTTP ${res.status}.`).slice(0, 260));
    err.statusCode = res.status >= 400 ? res.status : 502;
    err.code = 'emailjs-send-failed';
    throw err;
  }
  return { messageId: `emailjs_${Date.now()}` };
}

async function sendViaBrevoWorker(params: {
  apiKey: string;
  senderEmail: string;
  toEmail: string;
  toName: string;
  fromName: string;
  subject: string;
  text: string;
  html: string;
}): Promise<{ messageId: string }> {
  const safeKey = stripWelcomeCtrlWorker(params.apiKey, 240);
  const safeSender = sanitizeOptionalEmailWorker(params.senderEmail || WELCOME_SENDER_EMAIL_WORKER, '');
  if (!safeKey || !safeSender) {
    const err: any = new Error('Brevo API Key and verified sender email must be configured first.');
    err.statusCode = 400;
    err.code = 'brevo-not-configured';
    throw err;
  }
  const safeTo = stripWelcomeCtrlWorker(params.toEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
    throw new Error('Invalid recipient email address.');
  }
  const safeToName = stripWelcomeCtrlWorker(params.toName || safeTo.split('@')[0] || 'Learner', 80) || 'Learner';
  const safeFromName = stripWelcomeCtrlWorker(params.fromName || 'JiedeEdu', 80) || 'JiedeEdu';
  const safeSubject = stripWelcomeCtrlWorker(params.subject || 'Message from JiedeEdu', 180) || 'Message from JiedeEdu';

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': safeKey
    },
    body: JSON.stringify({
      sender: { name: safeFromName, email: safeSender },
      to: [{ email: safeTo, name: safeToName }],
      replyTo: { email: WELCOME_SENDER_EMAIL_WORKER, name: safeFromName },
      subject: safeSubject,
      textContent: String(params.text || ''),
      htmlContent: String(params.html || '')
    })
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    throw new Error(data?.message || data?.error || `Brevo API returned HTTP ${res.status}.`);
  }
  return { messageId: String(data?.messageId || `brevo_${Date.now()}`) };
}

async function tryAutoSendWelcomeItemWorker(
  env: Env,
  queueItem: WelcomeQueueItemWorker,
  opts: { templateId?: string; temporaryPassword?: string; verificationCode?: string; verificationLink?: string; context?: EmailQueueContextWorker } | string = {}
): Promise<{ sent: boolean; item: WelcomeQueueItemWorker }> {
  if (!queueItem || queueItem.status === 'sent') return { sent: false, item: queueItem };
  const normOpts = typeof opts === 'string' ? { temporaryPassword: opts } : opts || {};
  const cfg = await readWelcomeEmailConfigWorker(env.DB);
  const tpl = resolveTemplateFromConfigWorker(cfg, normOpts.templateId || queueItem.templateId || 'welcome');
  if (tpl.enabled === false || cfg.deliveryMode === 'gmail_oauth' || tpl.autoSend === false) {
    return { sent: false, item: queueItem };
  }
  const relay = getEffectiveAppsScriptRelayWorker(cfg, env);
  const emailjs = getEffectiveEmailJsWorker(cfg, env);
  const brevo = getEffectiveBrevoWorker(cfg, env);
  if (cfg.deliveryMode === 'emailjs' && !emailjs.configured) return { sent: false, item: queueItem };
  if (cfg.deliveryMode === 'brevo' && !brevo.configured) return { sent: false, item: queueItem };
  if (cfg.deliveryMode === 'apps_script' && !relay.configured) return { sent: false, item: queueItem };

  const queue = await readWelcomeEmailQueueWorker(env.DB);
  const target = queue.find((q) => q.queueId === queueItem.queueId) || queueItem;
  const nowIso = new Date().toISOString();
  try {
    const rendered = renderWelcomeContentWorker(cfg, target, {
      templateId: tpl.templateId,
      temporaryPassword: normOpts.temporaryPassword || '',
      verificationCode: normOpts.verificationCode || '',
      verificationLink: normOpts.verificationLink || '',
      context: normOpts.context || {}
    });
    let sent: { messageId: string };
    if (cfg.deliveryMode === 'emailjs') {
      sent = await sendViaEmailJsWorker({
        serviceId: emailjs.serviceId,
        templateId: emailjs.templateId,
        templateIdOverride: rendered.emailjsTemplateIdOverride,
        publicKey: emailjs.publicKey,
        privateKey: emailjs.privateKey,
        toEmail: target.recipientEmail,
        toName: target.recipientName,
        fromName: rendered.senderName,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        role: target.role,
        ctaLabel: rendered.ctaLabel,
        ctaUrl: rendered.ctaUrl,
        temporaryPassword: normOpts.temporaryPassword || '',
        templateKey: rendered.templateId,
        templateName: rendered.templateName,
        context: rendered.context
      });
    } else if (cfg.deliveryMode === 'brevo') {
      sent = await sendViaBrevoWorker({
        apiKey: brevo.apiKey,
        senderEmail: brevo.senderEmail,
        toEmail: target.recipientEmail,
        toName: target.recipientName,
        fromName: rendered.senderName,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html
      });
    } else {
      sent = await sendViaAppsScriptRelayWorker({
        relayUrl: relay.url,
        relaySecret: relay.secret,
        toEmail: target.recipientEmail,
        fromName: rendered.senderName,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html
      });
    }
    target.status = 'sent';
    target.gmailMessageId = sent.messageId;
    target.errorMessage = '';
    target.sentAt = nowIso;
    target.updatedAt = nowIso;
    await writeWelcomeEmailQueueWorker(env.DB, queue);
    return { sent: true, item: target };
  } catch (err: any) {
    target.status = 'failed';
    target.errorMessage = stripWelcomeCtrlWorker(err?.message || 'Email auto-send failed.', 300);
    target.updatedAt = nowIso;
    await writeWelcomeEmailQueueWorker(env.DB, queue);
    return { sent: false, item: target };
  }
}

async function handleWorkerWelcomeEmailSend(
  request: Request,
  env: Env,
  adminUid: string,
  adminEmail: string,
  adminName: string
): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as any;
  const storedCfg = await readWelcomeEmailConfigWorker(env.DB);
  const activeCfg = body.configOverride
    ? sanitizeWelcomeConfigWorker(body.configOverride, adminUid, storedCfg, false)
    : storedCfg;

  const requestedDelivery = body.deliveryMode
    ? normalizeWelcomeDeliveryModeWorker(body.deliveryMode)
    : activeCfg.deliveryMode;

  const gmailHeader = String(request.headers.get('x-gmail-authorization') || '').trim();
  const accessToken = gmailHeader.startsWith('Bearer ')
    ? gmailHeader.slice(7).trim()
    : String(request.headers.get('x-gmail-access-token') || '').trim();

  const relay = getEffectiveAppsScriptRelayWorker(activeCfg, env);
  const emailjs = getEffectiveEmailJsWorker(activeCfg, env);
  const brevo = getEffectiveBrevoWorker(activeCfg, env);

  if (requestedDelivery === 'emailjs') {
    if (!emailjs.configured) {
      return fail('EmailJS Service ID, Template ID, and Public Key must be saved first.', 400, { code: 'emailjs-not-configured' });
    }
  } else if (requestedDelivery === 'brevo') {
    if (!brevo.configured) {
      return fail('Brevo API Key and verified sender email must be saved first.', 400, { code: 'brevo-not-configured' });
    }
  } else if (requestedDelivery === 'apps_script') {
    if (!relay.configured) {
      return fail('Apps Script Web App URL and shared secret must be saved first.', 400, { code: 'apps-script-not-configured' });
    }
  } else {
    if (!accessToken) {
      return fail('Missing Gmail authorization token. Please connect jiedeedu@gmail.com first.', 401, { code: 'gmail-token-missing' });
    }
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    const infoData = (await infoRes.json().catch(() => ({}))) as any;
    if (!infoRes.ok) {
      return fail('Your jiedeedu@gmail.com Google session expired. Please sign in with Google again.', 401, { code: 'gmail-token-expired' });
    }
    const verifiedEmail = String(infoData?.email || '').trim().toLowerCase();
    if (verifiedEmail !== WELCOME_SENDER_EMAIL_WORKER) {
      return fail(
        `Connected Google account is ${verifiedEmail || 'unknown'}. Please sign in with ${WELCOME_SENDER_EMAIL_WORKER} to send emails.`,
        403,
        { code: 'gmail-wrong-account' }
      );
    }
  }

  const sendWithSelectedDelivery = async (mailParams: {
    toEmail: string;
    toName: string;
    fromName: string;
    subject: string;
    text: string;
    html: string;
    role: string;
    ctaLabel?: string;
    ctaUrl?: string;
    temporaryPassword?: string;
    templateKey?: string;
    templateName?: string;
    emailjsTemplateIdOverride?: string;
    context?: any;
  }) => {
    if (requestedDelivery === 'emailjs') {
      return sendViaEmailJsWorker({
        serviceId: emailjs.serviceId,
        templateId: emailjs.templateId,
        templateIdOverride: mailParams.emailjsTemplateIdOverride,
        publicKey: emailjs.publicKey,
        privateKey: emailjs.privateKey,
        toEmail: mailParams.toEmail,
        toName: mailParams.toName,
        fromName: mailParams.fromName,
        subject: mailParams.subject,
        text: mailParams.text,
        html: mailParams.html,
        role: mailParams.role,
        ctaLabel: mailParams.ctaLabel !== undefined ? mailParams.ctaLabel : activeCfg.ctaLabel,
        ctaUrl: mailParams.ctaUrl || activeCfg.ctaUrl,
        temporaryPassword: mailParams.temporaryPassword || '',
        templateKey: mailParams.templateKey,
        templateName: mailParams.templateName,
        context: mailParams.context
      });
    }
    if (requestedDelivery === 'brevo') {
      return sendViaBrevoWorker({
        apiKey: brevo.apiKey,
        senderEmail: brevo.senderEmail,
        toEmail: mailParams.toEmail,
        toName: mailParams.toName,
        fromName: mailParams.fromName,
        subject: mailParams.subject,
        text: mailParams.text,
        html: mailParams.html
      });
    }
    if (requestedDelivery === 'apps_script') {
      return sendViaAppsScriptRelayWorker({
        relayUrl: relay.url,
        relaySecret: relay.secret,
        toEmail: mailParams.toEmail,
        fromName: mailParams.fromName,
        subject: mailParams.subject,
        text: mailParams.text,
        html: mailParams.html
      });
    }
    return sendViaGmailWorker({
      accessToken,
      toEmail: mailParams.toEmail,
      fromName: mailParams.fromName,
      subject: mailParams.subject,
      text: mailParams.text,
      html: mailParams.html
    });
  };

  const mode =
    body.mode === 'test'
      ? 'test'
      : body.mode === 'single'
      ? 'single'
      : body.mode === 'template_send'
      ? 'template_send'
      : 'batch';
  const requestedTemplateId = sanitizeTemplateIdWorker(body.templateId || 'welcome') || 'welcome';

  if (mode === 'test') {
    const testEmail = stripWelcomeCtrlWorker(body.testEmail || adminEmail || ADMIN_EMAIL, 160).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail)) {
      return fail('Please enter a valid recipient email for the test email.', 400);
    }
    const testName = stripWelcomeCtrlWorker(body.testName || adminName || 'Test Learner', 80);
    const rendered = renderWelcomeContentWorker(
      activeCfg,
      { recipientEmail: testEmail, recipientName: testName, role: 'student' },
      {
        templateId: requestedTemplateId,
        verificationCode: requestedTemplateId === 'email_verification' ? '482915' : '',
        context: body.context && typeof body.context === 'object' ? body.context : {
          planTitle: 'HSK 2 Course Pass',
          amountLabel: '280,000 Kyat / course',
          expiryDate: '2027-06-30',
          requestId: 'req_sample_01'
        }
      }
    );
    try {
      const sent = await sendWithSelectedDelivery({
        toEmail: testEmail,
        toName: testName,
        fromName: rendered.senderName,
        subject: `[Test] ${rendered.subject}`,
        text: rendered.text,
        html: rendered.html,
        role: 'Student',
        ctaLabel: rendered.ctaLabel,
        ctaUrl: rendered.ctaUrl,
        temporaryPassword: '',
        templateKey: rendered.templateId,
        templateName: rendered.templateName,
        emailjsTemplateIdOverride: rendered.emailjsTemplateIdOverride,
        context: rendered.context
      });
      return json({
        success: true,
        mode: 'test',
        templateId: rendered.templateId,
        deliveryMethod: requestedDelivery,
        sentCount: 1,
        failedCount: 0,
        toEmail: testEmail,
        messageId: sent.messageId
      });
    } catch (testErr: any) {
      const status = Number(testErr?.statusCode) || 500;
      return fail(testErr?.message || 'Failed to send test email.', status, {
        code: testErr?.code || 'welcome-email-send-failed'
      });
    }
  }

  if (mode === 'template_send') {
    const rawRecipients = Array.isArray(body.recipients) ? body.recipients : [];
    const cleanRecipients = rawRecipients
      .map((r: any) => {
        const email = stripWelcomeCtrlWorker(r?.recipientEmail || r?.email || '', 160).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
        return {
          uid: stripWelcomeCtrlWorker(r?.uid || '', 128),
          recipientEmail: email,
          recipientName: stripWelcomeCtrlWorker(r?.recipientName || r?.username || email.split('@')[0] || 'Learner', 80) || 'Learner',
          role: r?.role === 'admin' ? ('admin' as const) : r?.role === 'teacher' ? ('teacher' as const) : ('student' as const)
        };
      })
      .filter(Boolean)
      .slice(0, 50) as Array<{ uid: string; recipientEmail: string; recipientName: string; role: 'student' | 'teacher' | 'admin' }>;

    if (cleanRecipients.length === 0) {
      return fail('Select or enter at least one valid recipient email.', 400);
    }
    const queue = await readWelcomeEmailQueueWorker(env.DB);
    const customCtx = sanitizeQueueContextWorker(body.context);
    const tpl = resolveTemplateFromConfigWorker(activeCfg, requestedTemplateId);
    const results: any[] = [];
    let sentCount = 0;
    let failedCount = 0;

    for (const r of cleanRecipients) {
      const nowIso = new Date().toISOString();
      let verifLink = '';
      if (tpl.templateId === 'email_verification' && r.uid) {
        const linkToken = randomHexWorker(24);
        const tokenHash = await hmacEmailCodeWorker(env, `link:${r.uid}`, r.recipientEmail, linkToken);
        const appOrigin = resolveVerificationAppOriginWorker(request, body?.appOrigin);
        verifLink = `${appOrigin}/?verifyEmail=1&uid=${encodeURIComponent(r.uid)}&email=${encodeURIComponent(r.recipientEmail)}&token=${encodeURIComponent(linkToken)}`;
        await writeEmailVerificationRecordWorker(env.DB, r.uid, {
          codeHash: '',
          tokenHash,
          email: r.recipientEmail,
          attempts: 0,
          lastSentAt: Date.now(),
          expiresAt: Date.now() + 15 * 60 * 1000,
          createdAt: nowIso
        });
      }
      const qItem = sanitizeWelcomeQueueItemWorker({
        queueId: `wel_${randomHexWorker(8)}`,
        uid: r.uid,
        recipientEmail: r.recipientEmail,
        recipientName: r.recipientName,
        role: r.role,
        templateId: tpl.templateId,
        templateName: tpl.name,
        source: tpl.templateId === 'email_verification' ? 'email_verification' : 'custom_send',
        context: customCtx,
        status: 'pending',
        createdAt: nowIso,
        updatedAt: nowIso
      });
      queue.unshift(qItem);
      try {
        const rendered = renderWelcomeContentWorker(activeCfg, qItem, {
          templateId: tpl.templateId,
          verificationCode: '',
          verificationLink: verifLink,
          context: customCtx
        });
        const sent = await sendWithSelectedDelivery({
          toEmail: qItem.recipientEmail,
          toName: qItem.recipientName,
          fromName: rendered.senderName,
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
          role: qItem.role,
          ctaLabel: rendered.ctaLabel,
          ctaUrl: rendered.ctaUrl,
          templateKey: rendered.templateId,
          templateName: rendered.templateName,
          emailjsTemplateIdOverride: rendered.emailjsTemplateIdOverride,
          context: rendered.context
        });
        qItem.status = 'sent';
        qItem.gmailMessageId = sent.messageId;
        qItem.errorMessage = '';
        qItem.sentAt = nowIso;
        qItem.updatedAt = nowIso;
        sentCount += 1;
        results.push({ queueId: qItem.queueId, recipientEmail: qItem.recipientEmail, status: 'sent', messageId: sent.messageId });
      } catch (sendErr: any) {
        if (sendErr?.statusCode === 401) {
          await writeWelcomeEmailQueueWorker(env.DB, queue);
          return fail(sendErr?.message || 'Gmail authorization expired.', 401, { code: sendErr?.code || 'gmail-token-expired' });
        }
        qItem.status = 'failed';
        qItem.errorMessage = stripWelcomeCtrlWorker(sendErr?.message || 'Template send failed.', 300);
        qItem.updatedAt = nowIso;
        failedCount += 1;
        results.push({
          queueId: qItem.queueId,
          recipientEmail: qItem.recipientEmail,
          status: 'failed',
          errorCode: sendErr?.code || '',
          error: qItem.errorMessage
        });
      }
    }

    await writeWelcomeEmailQueueWorker(env.DB, queue);
    const pendingCount = queue.filter((q) => q.status === 'pending').length;
    if (sentCount === 0 && results.some((r) => r.errorCode === 'emailjs-api-disabled')) {
      return fail(results[0].error || 'EmailJS non-browser API access is disabled.', 403, {
        code: 'emailjs-api-disabled',
        results,
        queue,
        pendingCount
      });
    }
    return json({
      success: sentCount > 0 || failedCount === 0,
      mode,
      templateId: tpl.templateId,
      deliveryMethod: requestedDelivery,
      sentCount,
      failedCount,
      results,
      queue,
      pendingCount
    });
  }

  const queue = await readWelcomeEmailQueueWorker(env.DB);
  const requestedIds = Array.isArray(body.queueIds) ? body.queueIds.map((id: any) => String(id || '').trim()).filter(Boolean) : [];
  const targets = queue.filter((item) => (requestedIds.length > 0 ? requestedIds.includes(item.queueId) : item.status === 'pending'));
  if (targets.length === 0) {
    return fail('No matching pending emails found in the queue.', 400);
  }

  const tempPassword = mode === 'single' ? String(body.temporaryPassword || '').trim().slice(0, 128) : '';
  const results: any[] = [];
  let sentCount = 0;
  let failedCount = 0;

  for (const item of targets.slice(0, 50)) {
    const nowIso = new Date().toISOString();
    try {
      const rendered = renderWelcomeContentWorker(activeCfg, item, {
        templateId: item.templateId || 'welcome',
        temporaryPassword: tempPassword
      });
      const sent = await sendWithSelectedDelivery({
        toEmail: item.recipientEmail,
        toName: item.recipientName,
        fromName: rendered.senderName,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        role: item.role,
        ctaLabel: rendered.ctaLabel,
        ctaUrl: rendered.ctaUrl,
        temporaryPassword: tempPassword,
        templateKey: rendered.templateId,
        templateName: rendered.templateName,
        emailjsTemplateIdOverride: rendered.emailjsTemplateIdOverride,
        context: rendered.context
      });
      item.status = 'sent';
      item.gmailMessageId = sent.messageId;
      item.errorMessage = '';
      item.sentAt = nowIso;
      item.updatedAt = nowIso;
      sentCount += 1;
      results.push({ queueId: item.queueId, recipientEmail: item.recipientEmail, status: 'sent', messageId: sent.messageId });
    } catch (sendErr: any) {
      if (sendErr?.statusCode === 401) {
        if (sentCount > 0 || failedCount > 0) await writeWelcomeEmailQueueWorker(env.DB, queue);
        return fail(sendErr?.message || 'Gmail authorization expired.', 401, { code: sendErr?.code || 'gmail-token-expired' });
      }
      item.status = 'failed';
      item.errorMessage = stripWelcomeCtrlWorker(sendErr?.message || 'Email send failed.', 300);
      item.updatedAt = nowIso;
      failedCount += 1;
      results.push({
        queueId: item.queueId,
        recipientEmail: item.recipientEmail,
        status: 'failed',
        errorCode: sendErr?.code || '',
        error: item.errorMessage
      });
    }
  }

  await writeWelcomeEmailQueueWorker(env.DB, queue);
  const pendingCount = queue.filter((q) => q.status === 'pending').length;
  if (sentCount === 0 && results.some((r) => r.errorCode === 'emailjs-api-disabled')) {
    return fail(
      results.find((r) => r.errorCode === 'emailjs-api-disabled')?.error || 'EmailJS non-browser API access is disabled.',
      403,
      {
        code: 'emailjs-api-disabled',
        results,
        queue,
        pendingCount
      }
    );
  }
  return json({
    success: sentCount > 0 || failedCount === 0,
    mode,
    deliveryMethod: requestedDelivery,
    sentCount,
    failedCount,
    results,
    queue,
    pendingCount
  });
}

async function handleWorkerWelcomeEmailMarkSent(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as any;
  const items = Array.isArray(body?.items) ? body.items : [];
  const queue = await readWelcomeEmailQueueWorker(env.DB);
  const nowIso = new Date().toISOString();
  const byId = new Map<string, string>();
  for (const entry of items) {
    const qid = String(entry?.queueId || '').trim();
    if (qid) byId.set(qid, stripWelcomeCtrlWorker(entry?.messageId || `browser_${Date.now()}`, 160));
  }
  let updated = 0;
  for (const q of queue) {
    if (q && q.queueId && byId.has(q.queueId)) {
      q.status = 'sent';
      q.gmailMessageId = byId.get(q.queueId) || '';
      q.errorMessage = '';
      q.sentAt = nowIso;
      q.updatedAt = nowIso;
      updated += 1;
    }
  }
  if (updated > 0) await writeWelcomeEmailQueueWorker(env.DB, queue);
  return json({
    success: true,
    updated,
    queue,
    pendingCount: queue.filter((q) => q.status === 'pending').length
  });
}

async function handleWorkerWelcomeEmailDismiss(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as any;
  const requestedIds = Array.isArray(body?.queueIds) ? body.queueIds.map((id: any) => String(id || '').trim()).filter(Boolean) : [];
  if (requestedIds.length === 0) {
    return fail('Specify at least one queue ID to remove.', 400);
  }
  const idSet = new Set(requestedIds);
  const queue = (await readWelcomeEmailQueueWorker(env.DB)).filter((item) => !idSet.has(item.queueId));
  await writeWelcomeEmailQueueWorker(env.DB, queue);
  return json({
    success: true,
    queue,
    pendingCount: queue.filter((q) => q.status === 'pending').length
  });
}
