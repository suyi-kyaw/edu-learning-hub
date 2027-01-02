const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const XLSX = require('xlsx');
const multer = require('multer');
const nodemailer = require('nodemailer');
const { GoogleGenAI, Type } = require('@google/genai');
const JSZip = require('jszip');
const { XMLParser } = require('fast-xml-parser');
const {
  buildDeterministicAudioMeta,
  synthesizeEdgeTtsMp3,
  normalizeVoiceKey,
  DEFAULT_RATE
} = require('./lib/edge-tts.js');
const pricingEngine = require('./pricing-engine.js');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_EMAIL = 'syndkyaw@gmail.com';
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Lightweight .env loader (only fills keys missing from process.env)
(function loadDotEnvIfPresent() {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('Could not read .env file:', err.message);
  }
})();

const DATA_DIR = path.join(__dirname, 'data');
const AUTH_STORE_PATH = path.join(DATA_DIR, 'auth-store.json');
const AUTH_SECRET_PATH = path.join(DATA_DIR, 'auth-secret.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

function getTokenSecret() {
  const fromEnv = String(process.env.AUTH_TOKEN_SECRET || '').trim();
  if (fromEnv.length >= 16) return fromEnv;

  try {
    if (fs.existsSync(AUTH_SECRET_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(AUTH_SECRET_PATH, 'utf8'));
      if (parsed && typeof parsed.secret === 'string' && parsed.secret.length >= 32) {
        return parsed.secret;
      }
    }
  } catch (err) {
    console.warn('Could not read data/auth-secret.json:', err.message);
  }

  const generated = crypto.randomBytes(48).toString('hex');
  try {
    const tmp = `${AUTH_SECRET_PATH}.tmp.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify({ secret: generated, createdAt: new Date().toISOString() }, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    });
    fs.renameSync(tmp, AUTH_SECRET_PATH);
  } catch (err) {
    console.warn('Could not persist data/auth-secret.json:', err.message);
  }
  return generated;
}

const TOKEN_SECRET = getTokenSecret();

const USERS_XLSX_PATH = path.join(DATA_DIR, 'users.xlsx');
const USERS_JSON_PATH = path.join(DATA_DIR, 'users.json');
const PRESENTATIONS_JSON_PATH = path.join(DATA_DIR, 'presentations.json');
const CLASSES_JSON_PATH = path.join(DATA_DIR, 'classes.json');
const EXTRA_EXERCISES_JSON_PATH = path.join(DATA_DIR, 'teacher-extra-exercises.json');
const EXERCISE_SUBMISSIONS_JSON_PATH = path.join(DATA_DIR, 'lesson-exercise-submissions.json');

const ACCOUNT_DISABLED_MSG =
  'Your account has been deactivated by an administrator. Please contact support for assistance.';

function normalizeServerRole(role, email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail === ADMIN_EMAIL.toLowerCase()) return 'admin';
  const r = String(role || '').trim().toLowerCase();
  if (r === 'admin') return 'admin';
  if (r === 'teacher') return 'teacher';
  return 'student';
}

function normalizeAccountStatusServer(status, email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail === ADMIN_EMAIL.toLowerCase()) return 'active';
  const s = String(status || '').trim().toLowerCase();
  return s === 'inactive' ? 'inactive' : 'active';
}

function normalizeMembershipStatusServer(status) {
  const s = String(status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'expired' || s === 'inactive') return 'inactive';
  if (s === 'grace_period' || s === 'grace' || s === 'graceperiod') return 'grace_period';
  if (s === 'active' || s === 'pending' || s === 'free') return s;
  return 'free';
}

function getDaysUntilExpiryServer(expiresAt) {
  const raw = String(expiresAt || '').trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const targetUtc = Date.UTC(year, month - 1, day);
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((targetUtc - todayUtc) / 86400000);
}

function formatFutureDateYmdServer(daysFromToday) {
  const now = new Date();
  const futureUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + Number(daysFromToday || 0));
  return new Date(futureUtc).toISOString().slice(0, 10);
}

function evaluateMembershipLifecycleServer(rawStatus, expiresAt) {
  const base = normalizeMembershipStatusServer(rawStatus);
  const daysRemaining = getDaysUntilExpiryServer(expiresAt);
  if (base === 'free' || base === 'pending' || base === 'inactive') {
    return { status: base, daysRemaining };
  }
  if (base === 'grace_period') {
    if (daysRemaining !== null && daysRemaining < 0) {
      return { status: 'inactive', daysRemaining };
    }
    return { status: 'grace_period', daysRemaining };
  }
  if (daysRemaining !== null) {
    if (daysRemaining < 0) return { status: 'inactive', daysRemaining };
    if (daysRemaining <= 3) return { status: 'grace_period', daysRemaining };
  }
  return { status: 'active', daysRemaining };
}

function readPresentationsStore() {
  const empty = { presentations: {}, updatedAt: '' };
  try {
    if (!fs.existsSync(PRESENTATIONS_JSON_PATH)) return empty;
    const parsed = JSON.parse(fs.readFileSync(PRESENTATIONS_JSON_PATH, 'utf8'));
    return {
      presentations:
        parsed && parsed.presentations && typeof parsed.presentations === 'object'
          ? parsed.presentations
          : {},
      updatedAt: String(parsed?.updatedAt || '')
    };
  } catch (err) {
    console.warn('Could not read data/presentations.json:', err.message);
    return empty;
  }
}

function writePresentationsStore(store) {
  try {
    const payload = {
      presentations: store && store.presentations && typeof store.presentations === 'object' ? store.presentations : {},
      updatedAt: new Date().toISOString()
    };
    const tmp = `${PRESENTATIONS_JSON_PATH}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, PRESENTATIONS_JSON_PATH);
    return true;
  } catch (err) {
    console.error('Could not write data/presentations.json:', err.message);
    return false;
  }
}

function readClassesStore() {
  const empty = { batches: {}, updatedAt: '' };
  try {
    if (!fs.existsSync(CLASSES_JSON_PATH)) return empty;
    const parsed = JSON.parse(fs.readFileSync(CLASSES_JSON_PATH, 'utf8'));
    return {
      batches:
        parsed && parsed.batches && typeof parsed.batches === 'object'
          ? parsed.batches
          : {},
      updatedAt: String(parsed?.updatedAt || '')
    };
  } catch (err) {
    console.warn('Could not read data/classes.json:', err.message);
    return empty;
  }
}

function writeClassesStore(store) {
  try {
    const payload = {
      batches: store && store.batches && typeof store.batches === 'object' ? store.batches : {},
      updatedAt: new Date().toISOString()
    };
    const tmp = `${CLASSES_JSON_PATH}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, CLASSES_JSON_PATH);
    return true;
  } catch (err) {
    console.error('Could not write data/classes.json:', err.message);
    return false;
  }
}

function readExtraExercisesStore() {
  const empty = { exercises: {}, updatedAt: '' };
  try {
    if (!fs.existsSync(EXTRA_EXERCISES_JSON_PATH)) return empty;
    const parsed = JSON.parse(fs.readFileSync(EXTRA_EXERCISES_JSON_PATH, 'utf8'));
    return {
      exercises: parsed && parsed.exercises && typeof parsed.exercises === 'object' ? parsed.exercises : {},
      updatedAt: String(parsed?.updatedAt || '')
    };
  } catch (err) {
    console.warn('Could not read data/teacher-extra-exercises.json:', err.message);
    return empty;
  }
}

function writeExtraExercisesStore(store) {
  try {
    const payload = {
      exercises: store && store.exercises && typeof store.exercises === 'object' ? store.exercises : {},
      updatedAt: new Date().toISOString()
    };
    const tmp = `${EXTRA_EXERCISES_JSON_PATH}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, EXTRA_EXERCISES_JSON_PATH);
    return true;
  } catch (err) {
    console.error('Could not write data/teacher-extra-exercises.json:', err.message);
    return false;
  }
}

function readExerciseSubmissionsStore() {
  const empty = { submissions: {}, updatedAt: '' };
  try {
    if (!fs.existsSync(EXERCISE_SUBMISSIONS_JSON_PATH)) return empty;
    const parsed = JSON.parse(fs.readFileSync(EXERCISE_SUBMISSIONS_JSON_PATH, 'utf8'));
    return {
      submissions: parsed && parsed.submissions && typeof parsed.submissions === 'object' ? parsed.submissions : {},
      updatedAt: String(parsed?.updatedAt || '')
    };
  } catch (err) {
    console.warn('Could not read data/lesson-exercise-submissions.json:', err.message);
    return empty;
  }
}

function writeExerciseSubmissionsStore(store) {
  try {
    const payload = {
      submissions: store && store.submissions && typeof store.submissions === 'object' ? store.submissions : {},
      updatedAt: new Date().toISOString()
    };
    const tmp = `${EXERCISE_SUBMISSIONS_JSON_PATH}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, EXERCISE_SUBMISSIONS_JSON_PATH);
    return true;
  } catch (err) {
    console.error('Could not write data/lesson-exercise-submissions.json:', err.message);
    return false;
  }
}

function getDefaultEmailTemplatesServer() {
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

function getDefaultWelcomeEmailConfig() {
  const templates = getDefaultEmailTemplatesServer();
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
    brevoSenderEmail: 'jiedeedu@gmail.com',
    brevoApiKey: '',
    senderEmail: 'jiedeedu@gmail.com',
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

function readAuthStore() {
  const empty = {
    users: {},
    userProgress: {},
    subscriptionRequests: [],
    lessonCatalog: {},
    activeSessions: {},
    deletedUsers: {},
    welcomeEmailConfig: getDefaultWelcomeEmailConfig(),
    welcomeEmailQueue: []
  };
  try {
    if (!fs.existsSync(AUTH_STORE_PATH)) return empty;
    const parsed = JSON.parse(fs.readFileSync(AUTH_STORE_PATH, 'utf8'));
    const rawWelcomeCfg = parsed && parsed.welcomeEmailConfig && typeof parsed.welcomeEmailConfig === 'object'
      ? parsed.welcomeEmailConfig
      : {};
    return {
      users: parsed && parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
      userProgress: parsed && parsed.userProgress && typeof parsed.userProgress === 'object' ? parsed.userProgress : {},
      subscriptionRequests: Array.isArray(parsed?.subscriptionRequests) ? parsed.subscriptionRequests : [],
      lessonCatalog: parsed && parsed.lessonCatalog && typeof parsed.lessonCatalog === 'object' ? parsed.lessonCatalog : {},
      activeSessions: parsed && parsed.activeSessions && typeof parsed.activeSessions === 'object' ? parsed.activeSessions : {},
      deletedUsers: parsed && parsed.deletedUsers && typeof parsed.deletedUsers === 'object' ? parsed.deletedUsers : {},
      welcomeEmailConfig: { ...getDefaultWelcomeEmailConfig(), ...rawWelcomeCfg, senderEmail: 'jiedeedu@gmail.com' },
      welcomeEmailQueue: Array.isArray(parsed?.welcomeEmailQueue) ? parsed.welcomeEmailQueue : [],
      emailVerifications: parsed && parsed.emailVerifications && typeof parsed.emailVerifications === 'object' ? parsed.emailVerifications : {}
    };
  } catch (err) {
    console.warn('Could not read data/auth-store.json:', err.message);
    return empty;
  }
}

function formatPortablePasswordHash(u) {
  if (!u) return '';
  const rawHash = String(u.passwordHash || '').trim();
  if (/^sha256\$[^$]+\$[a-f0-9]{64}$/i.test(rawHash)) return rawHash;
  const rawSalt = String(u.passwordSalt || '').trim();
  if (rawSalt && /^[a-f0-9]{64}$/i.test(rawHash)) {
    return `sha256$${rawSalt}$${rawHash}`;
  }
  return rawHash;
}

const VALID_LEARNING_TABS_SERVER = new Set(['', 'video', 'listening', 'reading', 'writing', 'speaking', 'bonus']);

function normalizeServerLessonTab(raw) {
  const t = String(raw ?? '').trim().toLowerCase();
  return VALID_LEARNING_TABS_SERVER.has(t) ? t : '';
}

function normalizeServerLessonVideoIndex(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(50, n);
}

function parseServerVideoProgressMap(raw) {
  let obj = null;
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
  const clean = {};
  for (const lessonKey of Object.keys(obj).slice(0, 120)) {
    const cleanLessonId = String(lessonKey || '').trim().slice(0, 128);
    const rawVideos = obj[lessonKey];
    if (!cleanLessonId || !rawVideos || typeof rawVideos !== 'object' || Array.isArray(rawVideos)) continue;
    const cleanVideos = {};
    for (const vidKey of Object.keys(rawVideos).slice(0, 50)) {
      const cleanVidKey = String(vidKey || '').trim().slice(0, 80);
      const entry = rawVideos[vidKey];
      if (!cleanVidKey || !entry || typeof entry !== 'object') continue;
      const rawStatus = String(entry.status || '').trim().toLowerCase();
      if (rawStatus !== 'complete' && rawStatus !== 'in_progress' && rawStatus !== 'new') continue;
      const pctNum = Number(entry.maxPct);
      const maxPct = rawStatus === 'new'
        ? 0
        : Number.isFinite(pctNum)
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

function serializeServerVideoProgressMap(map) {
  let jsonStr = JSON.stringify(map || {});
  if (jsonStr.length <= 19500) return jsonStr;
  const trimmed = { ...map };
  for (const k of Object.keys(trimmed)) {
    delete trimmed[k];
    jsonStr = JSON.stringify(trimmed);
    if (jsonStr.length <= 19500) return jsonStr;
  }
  return '{}';
}

function mergeServerVideoProgressJson(existingRaw, incomingRaw) {
  const base = parseServerVideoProgressMap(existingRaw);
  const inc = parseServerVideoProgressMap(incomingRaw);
  const merged = {};
  const lessonIds = new Set([...Object.keys(base), ...Object.keys(inc)]);
  for (const lessonId of lessonIds) {
    const bVids = base[lessonId] || {};
    const iVids = inc[lessonId] || {};
    const outVids = {};
    const vidKeys = new Set([...Object.keys(bVids), ...Object.keys(iVids)]);
    for (const vk of vidKeys) {
      const a = bVids[vk];
      const b = iVids[vk];
      if (!a) {
        outVids[vk] = { ...b };
      } else if (!b) {
        outVids[vk] = { ...a };
      } else {
        const aMs = Date.parse(a.updatedAt || '') || 0;
        const bMs = Date.parse(b.updatedAt || '') || 0;
        if (bMs > aMs && b.status === 'new') {
          outVids[vk] = { status: 'new', maxPct: 0, updatedAt: b.updatedAt };
        } else if (aMs > bMs && a.status === 'new') {
          outVids[vk] = { status: 'new', maxPct: 0, updatedAt: a.updatedAt };
        } else if (a.status === 'new' && bMs >= aMs) {
          outVids[vk] = { ...b };
        } else if (b.status === 'new' && aMs >= bMs) {
          outVids[vk] = { ...a };
        } else {
          const status = a.status === 'complete' || b.status === 'complete' ? 'complete' : 'in_progress';
          const maxPct = Math.max(a.maxPct || 0, b.maxPct || 0, status === 'complete' ? 90 : 0);
          outVids[vk] = {
            status,
            maxPct: Math.min(100, maxPct),
            updatedAt: bMs >= aMs ? (b.updatedAt || a.updatedAt) : (a.updatedAt || b.updatedAt)
          };
        }
      }
    }
    if (Object.keys(outVids).length > 0) {
      merged[lessonId] = outVids;
    }
  }
  return serializeServerVideoProgressMap(merged);
}

const SERVER_LESSON_TAB_ORDER = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
const SERVER_LESSON_TAB_SET = new Set(SERVER_LESSON_TAB_ORDER);

function getLessonTabsMetaFromLessonsJsonServer() {
  const meta = {};
  try {
    const lessonsJsonPath = path.join(DATA_DIR, 'lessons.json');
    if (!fs.existsSync(lessonsJsonPath)) return meta;
    const raw = JSON.parse(fs.readFileSync(lessonsJsonPath, 'utf8'));
    const lessons = Array.isArray(raw?.sheets?.Lessons) ? raw.sheets.Lessons : [];
    const bonuses = Array.isArray(raw?.sheets?.Bonus) ? raw.sheets.Bonus : [];
    const bonusCountByLesson = {};
    for (const b of bonuses) {
      const lid = String(b?.lessonId || '').trim();
      if (!lid) continue;
      const key = lid.toLowerCase();
      bonusCountByLesson[key] = (bonusCountByLesson[key] || 0) + 1;
    }
    for (const l of lessons) {
      const lid = String(l?.id || l?.lessonId || '').trim();
      if (!lid) continue;
      const key = lid.toLowerCase();
      let videoCount = 0;
      try {
        const parsedVids = JSON.parse(String(l?.videosJson || '[]'));
        if (Array.isArray(parsedVids)) {
          videoCount = parsedVids.filter((v) => v && String(v.url || '').trim()).length;
        }
      } catch (_) {}
      if (!videoCount && String(l?.videoUrl || '').trim()) videoCount = 1;
      const hasBonus = (bonusCountByLesson[key] || 0) > 0;
      const info = {
        lessonId: lid,
        videoCount,
        hasBonus,
        totalTabsFull: 5 + (hasBonus ? 1 : 0),
        totalTabsPractice: 4 + (hasBonus ? 1 : 0)
      };
      meta[lid] = info;
      meta[key] = info;
    }
  } catch (_) {}
  return meta;
}

function normalizeServerLessonProgressEntry(rawEntry, fallbackTotalTabs) {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) return null;
  const completedSet = new Set();
  if (Array.isArray(rawEntry.completedTabs)) {
    for (const t of rawEntry.completedTabs) {
      const clean = String(t || '').trim().toLowerCase();
      if (SERVER_LESSON_TAB_SET.has(clean)) completedSet.add(clean);
    }
  }
  const completedTabs = SERVER_LESSON_TAB_ORDER.filter((t) => completedSet.has(t));
  const rawHighest = String(rawEntry.highestUnlockedTab || '').trim().toLowerCase();
  const rawLast = String(rawEntry.lastCompletedTab || '').trim().toLowerCase();
  const rawTotal = Math.round(Number(rawEntry.totalTabs) || 0);
  const inferredTotal =
    rawTotal >= 1 && rawTotal <= 8
      ? Math.max(completedTabs.length, rawTotal)
      : fallbackTotalTabs && fallbackTotalTabs >= 1 && fallbackTotalTabs <= 8
      ? Math.max(completedTabs.length, fallbackTotalTabs)
      : completedTabs.includes('bonus') || rawHighest === 'bonus'
      ? 6
      : 5;
  const rawPctNum = Number(rawEntry.progressPct);
  const hasRawPct = Number.isFinite(rawPctNum);
  const isExplicitZero =
    completedTabs.length === 0 &&
    !rawEntry.isCompleted &&
    hasRawPct &&
    Math.round(rawPctNum) === 0;
  const isCompleted =
    !isExplicitZero &&
    Boolean(
      rawEntry.isCompleted ||
        (inferredTotal > 0 && completedTabs.length >= inferredTotal) ||
        (hasRawPct && Math.round(rawPctNum) >= 100)
    );
  const computedPct = isExplicitZero
    ? 0
    : isCompleted
    ? 100
    : completedTabs.length > 0 && inferredTotal > 0
    ? Math.max(0, Math.min(100, Math.round((completedTabs.length / inferredTotal) * 100)))
    : hasRawPct
    ? Math.max(0, Math.min(100, Math.round(rawPctNum)))
    : 0;
  const lastCompletedTab = SERVER_LESSON_TAB_SET.has(rawLast)
    ? rawLast
    : completedTabs[completedTabs.length - 1] || '';
  const highestUnlockedTab = SERVER_LESSON_TAB_SET.has(rawHighest)
    ? rawHighest
    : completedTabs[completedTabs.length - 1] || 'video';
  return {
    completedTabs,
    totalTabs: inferredTotal,
    highestUnlockedTab,
    lastCompletedTab,
    progressPct: computedPct,
    isCompleted,
    updatedAt: String(rawEntry.updatedAt || '').trim().slice(0, 40)
  };
}

function normalizeServerPendingUnlockItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const requestId = String(raw.requestId || raw.id || '').trim().slice(0, 80);
  if (!requestId) return null;
  const status = String(raw.status || 'pending').trim().toLowerCase();
  if (status !== 'pending') return null;
  const rawPlan = String(raw.planType || 'course').trim().toLowerCase();
  const planType = ['per_lesson', 'practice_lesson', 'practice_course', 'course', 'monthly', 'annual'].includes(rawPlan)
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

function parseServerPendingUnlocks(raw) {
  let arr = null;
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
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const norm = normalizeServerPendingUnlockItem(item);
    if (!norm || seen.has(norm.requestId)) continue;
    seen.add(norm.requestId);
    out.push(norm);
    if (out.length >= 40) break;
  }
  return out;
}

function serializeServerPendingUnlocks(items) {
  const clean = parseServerPendingUnlocks(items);
  let jsonStr = JSON.stringify(clean);
  while (jsonStr.length > 7900 && clean.length > 0) {
    clean.pop();
    jsonStr = JSON.stringify(clean);
  }
  return jsonStr;
}

function buildPendingUnlocksJsonFromRequestsServer(requests, userId = '') {
  const uid = String(userId || '').trim();
  const filtered = (Array.isArray(requests) ? requests : [])
    .filter((r) => {
      if (!r || String(r.status || '').trim().toLowerCase() !== 'pending') return false;
      if (uid && String(r.userId || '').trim() !== uid) return false;
      return true;
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return serializeServerPendingUnlocks(filtered.map(normalizeServerPendingUnlockItem).filter(Boolean));
}

function syncUserPendingUnlocksServer(store, userId) {
  const uid = String(userId || '').trim();
  if (!uid || !store || !store.users) return '[]';
  const jsonStr = buildPendingUnlocksJsonFromRequestsServer(store.subscriptionRequests || [], uid);
  if (store.users[uid]) {
    store.users[uid].pendingUnlockRequestsJson = jsonStr;
    store.users[uid].updatedAt = new Date().toISOString();
  }
  return jsonStr;
}

function parseServerLessonProgressMap(raw) {
  let obj = null;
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
  const clean = {};
  for (const rawKey of Object.keys(obj).slice(0, 120)) {
    const cleanLessonId = String(rawKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLessonId) continue;
    const entry = normalizeServerLessonProgressEntry(obj[rawKey]);
    if (entry) clean[cleanLessonId] = entry;
  }
  return clean;
}

function serializeServerLessonProgressMap(map) {
  const clean = parseServerLessonProgressMap(map);
  let jsonStr = JSON.stringify(clean);
  if (jsonStr.length <= 29000) return jsonStr;
  const trimmed = { ...clean };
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

function mergeServerLessonProgressEntries(aRaw, bRaw) {
  const a = normalizeServerLessonProgressEntry(aRaw);
  const b = normalizeServerLessonProgressEntry(bRaw);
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
  const completedTabs = SERVER_LESSON_TAB_ORDER.filter((t) => unionSet.has(t));
  const totalTabs = Math.max(
    completedTabs.length,
    a.totalTabs,
    b.totalTabs,
    1
  );
  const aHighIdx = Math.max(0, SERVER_LESSON_TAB_ORDER.indexOf(a.highestUnlockedTab));
  const bHighIdx = Math.max(0, SERVER_LESSON_TAB_ORDER.indexOf(b.highestUnlockedTab));
  const lastDoneIdx = completedTabs.length
    ? SERVER_LESSON_TAB_ORDER.indexOf(completedTabs[completedTabs.length - 1])
    : -1;
  const unlockedIdx = Math.min(
    SERVER_LESSON_TAB_ORDER.length - 1,
    Math.max(aHighIdx, bHighIdx, lastDoneIdx >= 0 ? lastDoneIdx + 1 : 0)
  );
  const highestUnlockedTab = SERVER_LESSON_TAB_ORDER[unlockedIdx] || 'video';
  const lastCompletedTab =
    completedTabs[completedTabs.length - 1] ||
    (SERVER_LESSON_TAB_ORDER.indexOf(b.lastCompletedTab) >= SERVER_LESSON_TAB_ORDER.indexOf(a.lastCompletedTab)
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

function mergeServerLessonProgressJson(existingRaw, incomingRaw) {
  const base = parseServerLessonProgressMap(existingRaw);
  const inc = parseServerLessonProgressMap(incomingRaw);
  const merged = {};
  const lessonIds = new Set([...Object.keys(base), ...Object.keys(inc)]);
  for (const lessonId of lessonIds) {
    const entry = mergeServerLessonProgressEntries(base[lessonId], inc[lessonId]);
    if (entry) merged[lessonId] = entry;
  }
  return serializeServerLessonProgressMap(merged);
}

function deriveServerLessonProgressMap(user, progress, lessonsMetaOverride = null) {
  const lessonsMeta = lessonsMetaOverride || getLessonTabsMetaFromLessonsJsonServer();
  let map = parseServerLessonProgressMap(user?.lessonProgressJson);

  // 1. Merge any existing tabProgress entries from userProgress.skillProgress
  const skillMap = progress && progress.skillProgress && typeof progress.skillProgress === 'object'
    ? progress.skillProgress
    : {};
  for (const [rawLid, rawEntry] of Object.entries(skillMap)) {
    const cleanLid = String(rawLid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLid || !rawEntry || typeof rawEntry !== 'object') continue;
    const meta = lessonsMeta[cleanLid] || lessonsMeta[cleanLid.toLowerCase()] || null;
    const fallbackTotal = meta ? meta.totalTabsFull : 6;
    if (rawEntry.tabProgress && typeof rawEntry.tabProgress === 'object') {
      const normalized = normalizeServerLessonProgressEntry(rawEntry.tabProgress, fallbackTotal);
      if (normalized) {
        map[cleanLid] = mergeServerLessonProgressEntries(map[cleanLid], normalized);
      }
    }
    // Also backfill completed skills into completedTabs if not explicitly reset newer
    const doneSkills = [];
    let latestSkillIso = '';
    for (const sk of ['listening', 'reading', 'writing', 'speaking']) {
      const s = rawEntry[sk];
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
      const skillMs = Date.parse(latestSkillIso || progress?.updatedAt || '') || 0;
      const isNewerReset =
        existing &&
        existing.completedTabs.length === 0 &&
        !existing.isCompleted &&
        existing.progressPct === 0 &&
        existingMs > skillMs;
      if (!isNewerReset) {
        const candidate = normalizeServerLessonProgressEntry(
          {
            completedTabs: doneSkills,
            totalTabs: existing?.totalTabs || fallbackTotal,
            updatedAt: latestSkillIso || String(progress?.updatedAt || '').slice(0, 40)
          },
          fallbackTotal
        );
        map[cleanLid] = mergeServerLessonProgressEntries(existing, candidate);
      }
    }
  }

  // 2. Backfill completed video tab from user.videoProgressJson
  const videoMap = parseServerVideoProgressMap(user?.videoProgressJson);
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
      const vidMs = Date.parse(latestVidIso || user?.lastLessonUpdatedAt || '') || 0;
      const isNewerReset =
        existing &&
        existing.completedTabs.length === 0 &&
        !existing.isCompleted &&
        existing.progressPct === 0 &&
        existingMs > vidMs;
      if (!isNewerReset) {
        const totalTabs = meta ? meta.totalTabsFull : (existing?.totalTabs || 6);
        const lastTab = normalizeServerLessonTab(user?.lastLessonId === cleanLid ? user?.lastLessonTab : '');
        const highestUnlockedTab =
          lastTab && SERVER_LESSON_TAB_ORDER.indexOf(lastTab) > 1 ? lastTab : 'listening';
        const candidate = normalizeServerLessonProgressEntry(
          {
            completedTabs: ['video'],
            totalTabs,
            highestUnlockedTab,
            lastCompletedTab: 'video',
            updatedAt: latestVidIso || String(user?.lastLessonUpdatedAt || '').slice(0, 40)
          },
          totalTabs
        );
        map[cleanLid] = mergeServerLessonProgressEntries(existing, candidate);
      }
    }
  }

  // 3. Backfill 100% for lessons in progress.completedLessonIds
  const completedIds = Array.isArray(progress?.completedLessonIds) ? progress.completedLessonIds : [];
  for (const rawLid of completedIds) {
    const cleanLid = String(rawLid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLid) continue;
    const meta = lessonsMeta[cleanLid] || lessonsMeta[cleanLid.toLowerCase()] || null;
    const totalTabs = meta ? meta.totalTabsFull : 6;
    const allTabs = SERVER_LESSON_TAB_ORDER.slice(0, totalTabs);
    const existing = map[cleanLid];
    const candidate = normalizeServerLessonProgressEntry(
      {
        completedTabs: allTabs,
        totalTabs,
        highestUnlockedTab: allTabs[allTabs.length - 1] || 'speaking',
        lastCompletedTab: allTabs[allTabs.length - 1] || 'speaking',
        progressPct: 100,
        isCompleted: true,
        updatedAt: String(progress?.updatedAt || user?.lastLessonUpdatedAt || '').slice(0, 40)
      },
      totalTabs
    );
    map[cleanLid] = mergeServerLessonProgressEntries(existing, candidate);
  }

  // 4. Enforce authoritative curriculum totalTabs (including Bonus tab when present) so 1/6 stays 17%
  const isStaffUser = user && (user.role === 'admin' || user.role === 'teacher');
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

function hydrateSkillProgressWithLessonProgressServer(skillProgress, lessonProgressMap) {
  const out = {};
  if (skillProgress && typeof skillProgress === 'object' && !Array.isArray(skillProgress)) {
    for (const [k, v] of Object.entries(skillProgress)) {
      if (v && typeof v === 'object') out[k] = { ...v };
    }
  }
  const lpMap = parseServerLessonProgressMap(lessonProgressMap);
  for (const [lid, entry] of Object.entries(lpMap)) {
    if (!out[lid] || typeof out[lid] !== 'object') out[lid] = {};
    out[lid].tabProgress = mergeServerLessonProgressEntries(out[lid].tabProgress, entry);
  }
  return out;
}

function syncUsersFilesFromStore(store, syncOpts = {}) {
  try {
    if (!store || typeof store !== 'object') return;
    const usersList = Object.values(store.users || {}).filter((u) => u && u.email && u.uid);
    const jsonUsers = {};
    const lessonsMetaForSync = getLessonTabsMetaFromLessonsJsonServer();
    const userSheetRows = usersList.map((u) => {
      const portableHash = formatPortablePasswordHash(u);
      const resolvedRole = normalizeServerRole(u.role, u.email);
      const resolvedAccountStatus = normalizeAccountStatusServer(u.accountStatus, u.email);
      const resolvedMembershipStatus = evaluateMembershipLifecycleServer(
        u.membershipStatus,
        u.membershipExpiresAt
      ).status;
      const lastLessonId = String(u.lastLessonId || '').trim().slice(0, 128);
      const lastLessonTab = normalizeServerLessonTab(u.lastLessonTab);
      const lastLessonVideoIndex = normalizeServerLessonVideoIndex(u.lastLessonVideoIndex);
      const videoProgressJson = serializeServerVideoProgressMap(parseServerVideoProgressMap(u.videoProgressJson));
      const userProg = store.userProgress && store.userProgress[u.uid] ? store.userProgress[u.uid] : null;
      const derivedLessonMap = deriveServerLessonProgressMap(u, userProg, lessonsMetaForSync);
      const lessonProgressJson = serializeServerLessonProgressMap(derivedLessonMap);
      u.lessonProgressJson = lessonProgressJson;
      const pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsServer(
        store.subscriptionRequests || [],
        u.uid
      );
      u.pendingUnlockRequestsJson = pendingUnlockRequestsJson;
      if (userProg && Object.keys(derivedLessonMap).length > 0) {
        userProg.skillProgress = hydrateSkillProgressWithLessonProgressServer(userProg.skillProgress, derivedLessonMap);
      }
      const lastLessonUpdatedAt = String(u.lastLessonUpdatedAt || '').trim().slice(0, 40);
      jsonUsers[u.uid] = {
        uid: String(u.uid),
        username: String(u.username || 'Learner'),
        email: String(u.email || '').trim().toLowerCase(),
        phoneNumber: String(u.phoneNumber || ''),
        dob: String(u.dob || ''),
        role: resolvedRole,
        accountStatus: resolvedAccountStatus,
        membershipStatus: resolvedMembershipStatus,
        membershipPlan: normalizeServerPlan(u.membershipPlan),
        membershipExpiresAt: String(u.membershipExpiresAt || ''),
        membershipUpdatedAt: String(u.membershipUpdatedAt || ''),
        subscribedLessonIds: Array.isArray(u.subscribedLessonIds) ? u.subscribedLessonIds : [],
        subscribedCourses: Array.isArray(u.subscribedCourses) ? u.subscribedCourses : [],
        practiceLessonIds: Array.isArray(u.practiceLessonIds) ? u.practiceLessonIds : [],
        practiceCourses: Array.isArray(u.practiceCourses) ? u.practiceCourses : [],
        linkedProviders: ['password'],
        mustChangePassword: Boolean(u.mustChangePassword),
        passwordSalt: String(u.passwordSalt || ''),
        passwordHash: portableHash,
        lastLessonId,
        lastLessonTab,
        lastLessonVideoIndex,
        videoProgressJson,
        lessonProgressJson,
        pendingUnlockRequestsJson,
        lastLessonUpdatedAt,
        isNewUser: Boolean(u.isNewUser),
        emailVerified: u.emailVerified !== false,
        emailVerifiedAt: String(u.emailVerifiedAt || ''),
        createdAt: pickEarliestRegistrationIsoServer(u.registeredAt, u.createdAt) || '',
        updatedAt: u.updatedAt || new Date().toISOString()
      };
      return {
        uid: String(u.uid),
        username: String(u.username || 'Learner'),
        email: String(u.email || '').trim().toLowerCase(),
        phoneNumber: String(u.phoneNumber || ''),
        dob: String(u.dob || ''),
        passwordHash: portableHash,
        role: resolvedRole,
        accountStatus: resolvedAccountStatus,
        membershipStatus: resolvedMembershipStatus,
        membershipPlan: normalizeServerPlan(u.membershipPlan),
        membershipExpiresAt: String(u.membershipExpiresAt || ''),
        membershipUpdatedAt: String(u.membershipUpdatedAt || ''),
        subscribedLessonIds: Array.isArray(u.subscribedLessonIds) ? u.subscribedLessonIds.join(',') : '',
        subscribedCourses: Array.isArray(u.subscribedCourses) ? u.subscribedCourses.join(',') : '',
        practiceLessonIds: Array.isArray(u.practiceLessonIds) ? u.practiceLessonIds.join(',') : '',
        practiceCourses: Array.isArray(u.practiceCourses) ? u.practiceCourses.join(',') : '',
        mustChangePassword: u.mustChangePassword ? 'true' : 'false',
        isNewUser: u.isNewUser ? 'true' : 'false',
        emailVerified: u.emailVerified === false ? 'false' : 'true',
        emailVerifiedAt: String(u.emailVerifiedAt || ''),
        lastLessonId,
        lastLessonTab,
        lastLessonVideoIndex,
        videoProgressJson,
        lessonProgressJson,
        pendingUnlockRequestsJson,
        lastLessonUpdatedAt,
        createdAt: pickEarliestRegistrationIsoServer(u.registeredAt, u.createdAt) || '',
        updatedAt: u.updatedAt || ''
      };
    });

    const reqRows = (Array.isArray(store.subscriptionRequests) ? store.subscriptionRequests : []).map((r) => ({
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

    const progRows = Object.values(store.userProgress || {}).map((p) => ({
      uid: String(p.uid || ''),
      currentStreak: Number(p.currentStreak) || 0,
      bestStreak: Number(p.bestStreak) || 0,
      lastCompletedDate: String(p.lastCompletedDate || ''),
      streakDates: Array.isArray(p.streakDates) ? p.streakDates.join(',') : '',
      completedLessonIds: Array.isArray(p.completedLessonIds) ? p.completedLessonIds.join(',') : '',
      skillProgress: JSON.stringify(sanitizeSkillProgressServer(p.skillProgress || {})),
      reminderEnabled: p.reminderEnabled !== false ? 'true' : 'false',
      reminderTime: String(p.reminderTime || '18:00'),
      lastNotifiedDate: String(p.lastNotifiedDate || ''),
      updatedAt: String(p.updatedAt || '')
    }));

    const catRows = Object.values(store.lessonCatalog || {}).map((c) => ({
      lessonId: String(c.lessonId || ''),
      title: String(c.title || ''),
      course: String(c.course || ''),
      accessType: String(c.accessType || 'free'),
      price: Number(c.price) || 0,
      practicePrice: Number(c.practicePrice) || 0,
      xp: Math.max(0, Math.min(1000000, Math.round(Number(c.xp) || 0))),
      hasExercises: c.hasExercises === false ? 'false' : 'true',
      showInLessonPage: c.showInLessonPage === false ? 'false' : 'true',
      updatedBy: String(c.updatedBy || ''),
      updatedAt: String(c.updatedAt || '')
    }));

    // Write data/users.json atomically
    const jsonPayload = {
      updatedAt: new Date().toISOString(),
      users: jsonUsers,
      userProgress: store.userProgress || {},
      subscriptionRequests: store.subscriptionRequests || [],
      lessonCatalog: store.lessonCatalog || {},
      deletedUsers: store.deletedUsers || {}
    };
    const jsonTmp = `${USERS_JSON_PATH}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(jsonTmp, JSON.stringify(jsonPayload, null, 2), 'utf8');
    fs.renameSync(jsonTmp, USERS_JSON_PATH);

    // Write data/users.xlsx atomically
    const wb = XLSX.utils.book_new();
    const sheetSpecs = [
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
        rows: reqRows,
        headers: [
          'requestId', 'userId', 'username', 'userEmail', 'userPhone', 'planType', 'lessonId',
          'courseName', 'lessonTitle', 'amountLabel', 'contactChannel', 'contactHandle',
          'note', 'status', 'adminNote', 'createdAt', 'updatedAt'
        ]
      },
      {
        name: 'Progress',
        rows: progRows,
        headers: [
          'uid', 'currentStreak', 'bestStreak', 'lastCompletedDate', 'streakDates',
          'completedLessonIds', 'skillProgress', 'reminderEnabled', 'reminderTime', 'lastNotifiedDate', 'updatedAt'
        ]
      },
      {
        name: 'Catalog',
        rows: catRows,
        headers: ['lessonId', 'title', 'course', 'accessType', 'price', 'practicePrice', 'xp', 'hasExercises', 'showInLessonPage', 'updatedBy', 'updatedAt']
      }
    ];
    for (const spec of sheetSpecs) {
      const ws =
        spec.rows.length > 0
          ? XLSX.utils.json_to_sheet(spec.rows, { header: spec.headers })
          : XLSX.utils.aoa_to_sheet([spec.headers]);
      XLSX.utils.book_append_sheet(wb, ws, spec.name);
    }
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const xlsxTmp = `${USERS_XLSX_PATH}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(xlsxTmp, xlsxBuf);
    fs.renameSync(xlsxTmp, USERS_XLSX_PATH);
  } catch (err) {
    console.warn('Could not sync users.xlsx / users.json:', err.message);
    if (syncOpts && syncOpts.strict) {
      throw err;
    }
  }
}

const NODE_GITHUB_REPO = String(process.env.GITHUB_REPO || 'suyi-kyaw/edu-learning-hub').trim();
const NODE_GITHUB_BRANCH = String(process.env.GITHUB_BRANCH || 'main').trim();
const NODE_GITHUB_PUBLIC_BASE_URL = String(process.env.GITHUB_PUBLIC_BASE_URL || 'https://www.jiede-edu.com').trim().replace(/\/+$/, '');
const NODE_MAX_GITHUB_UPLOAD_BYTES = 25 * 1024 * 1024;

function validateNodeGitHubPath(repoPath) {
  const clean = String(repoPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || /[\x00-\x1f\x7f]/.test(clean)) {
    throw new Error('Invalid GitHub repository path.');
  }
  if (!/^(assets\/(images|video|audio|uploads\/(images|videos|audio))|data)\/[a-zA-Z0-9._\-\/]+$/.test(clean)) {
    throw new Error(`Path "${clean}" is outside allowed assets/ or data/ directories.`);
  }
  return clean;
}

async function commitBufferToGitHubNode(rawRepoPath, buf, commitMessage) {
  const token = String(process.env.GITHUB_TOKEN || '').trim();
  if (!token) {
    return { ok: false, skipped: true };
  }
  if (!buf || buf.length > NODE_MAX_GITHUB_UPLOAD_BYTES) {
    return { ok: false, skipped: true, overLimit: true, reason: 'File exceeds 25 MB GitHub API limit.' };
  }
  let repoPath;
  try {
    repoPath = validateNodeGitHubPath(rawRepoPath);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const [owner = 'suyi-kyaw', repo = 'edu-learning-hub'] = NODE_GITHUB_REPO.split('/').filter(Boolean);
  const encodedPath = repoPath.split('/').map((s) => encodeURIComponent(s)).join('/');
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JiedeEdu-Node-Server/1.0',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const b64 = Buffer.from(buf).toString('base64');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      let sha = '';
      const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(NODE_GITHUB_BRANCH)}`, { headers });
      if (getRes.ok) {
        const meta = await getRes.json().catch(() => null);
        if (meta && typeof meta.sha === 'string') sha = meta.sha;
      }
      const putRes = await fetch(apiUrl, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: String(commitMessage || `Update ${repoPath}`).slice(0, 200),
          content: b64,
          branch: NODE_GITHUB_BRANCH,
          ...(sha ? { sha } : {})
        })
      });
      if (putRes.ok) {
        return {
          ok: true,
          repoPath,
          githubUrl: `${NODE_GITHUB_PUBLIC_BASE_URL}/${repoPath}`,
          rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${NODE_GITHUB_BRANCH}/${repoPath}`
        };
      }
      if (putRes.status === 409 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      const errData = await putRes.json().catch(() => null);
      return { ok: false, repoPath, error: String(errData?.message || `GitHub HTTP ${putRes.status}`) };
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      return { ok: false, repoPath, error: err?.message || 'GitHub network error.' };
    }
  }
  return { ok: false, repoPath, error: 'GitHub commit failed.' };
}

async function syncUsersFilesToGitHubNode(reasonMessage = 'Sync users workbook from Node server') {
  if (String(process.env.ALLOW_NODE_GITHUB_USERS_SYNC || '').trim().toLowerCase() !== 'true') {
    return {
      ok: false,
      skipped: true,
      reason: 'Disabled on preview server — live Cloudflare Worker owns GitHub user sync.'
    };
  }
  const token = String(process.env.GITHUB_TOKEN || '').trim();
  if (!token) {
    return { ok: false, skipped: true };
  }
  try {
    let xlsxRes = { ok: false, skipped: true };
    if (fs.existsSync(USERS_XLSX_PATH)) {
      const xlsxBuf = fs.readFileSync(USERS_XLSX_PATH);
      xlsxRes = await commitBufferToGitHubNode('data/users.xlsx', xlsxBuf, reasonMessage);
    }
    if (fs.existsSync(USERS_JSON_PATH)) {
      const jsonBuf = fs.readFileSync(USERS_JSON_PATH);
      const jsonRes = await commitBufferToGitHubNode('data/users.json', jsonBuf, `${reasonMessage} (JSON mirror)`);
      if (!jsonRes.ok) {
        return jsonRes;
      }
    }
    return xlsxRes;
  } catch (err) {
    return { ok: false, error: err?.message || 'GitHub users sync failed.' };
  }
}

function writeAuthStore(store, opts = {}) {
  const tmpPath = `${AUTH_STORE_PATH}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, AUTH_STORE_PATH);
  syncUsersFilesFromStore(store, opts);
  if (
    !opts.skipAsyncGitHub &&
    String(process.env.ALLOW_NODE_GITHUB_USERS_SYNC || '').trim().toLowerCase() === 'true' &&
    process.env.GITHUB_TOKEN &&
    fs.existsSync(USERS_XLSX_PATH)
  ) {
    syncUsersFilesToGitHubNode('Sync users workbook from Node server').catch(() => {});
  }
}

function isAdminClaimed(store = readAuthStore()) {
  return Object.values(store.users).some((u) => u && u.role === 'admin');
}

function findUserByEmail(store, email) {
  const target = String(email || '').trim().toLowerCase();
  if (!target) return null;
  return Object.values(store.users).find((u) => u && String(u.email || '').trim().toLowerCase() === target) || null;
}

function normalizeCourseNameServer(val) {
  const raw = String(val || '').trim();
  if (!raw) return 'HSK 2';
  const compact = raw.toLowerCase().replace(/[\s_-]+/g, '');
  if (compact === 'hsk1') return 'HSK 1';
  if (compact === 'hsk2') return 'HSK 2';
  if (compact === 'hsk3') return 'HSK 3';
  if (compact === 'hsk4') return 'HSK 4';
  return raw.slice(0, 80);
}

function courseSlugServer(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
}

function getLessonCourseServer(lesson) {
  if (!lesson || typeof lesson !== 'object') return 'HSK 2';
  const raw = String(lesson.course || lesson.courseName || lesson.category || '').trim();
  return raw ? normalizeCourseNameServer(raw) : 'HSK 2';
}

function normalizeServerPlan(plan) {
  const p = String(plan || 'none').trim().toLowerCase();
  if (p === 'practice_lesson' || p === 'practice-lesson') return 'practice_lesson';
  if (p === 'practice_course' || p === 'practice-course') return 'practice_course';
  if (p === 'per_lesson' || p === 'lesson') return 'per_lesson';
  if (p === 'monthly' || p === 'annual') return p;
  if (p === 'course' || p === 'hsk') return 'course';
  return 'none';
}

function normalizeLessonIdKeyServer(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]+/g, '-')
    .toLowerCase();
}

function getActiveLessonAndStorySetsFromWorkbooks() {
  let validLessonIdMap = null;
  let validStoryIdSet = null;
  const addLessonRow = (r) => {
    const rawId = String(r?.id || r?.lessonId || '').trim();
    const key = normalizeLessonIdKeyServer(rawId);
    if (key) {
      if (!validLessonIdMap) validLessonIdMap = new Map();
      if (!validLessonIdMap.has(key)) validLessonIdMap.set(key, rawId);
    }
  };
  const addStoryRow = (r) => {
    const key = normalizeLessonIdKeyServer(r?.id || r?.lessonId || '');
    if (key) {
      if (!validStoryIdSet) validStoryIdSet = new Set();
      validStoryIdSet.add(key);
    }
  };
  try {
    const lessonsXlsxPath = path.join(__dirname, 'data', 'lessons.xlsx');
    if (fs.existsSync(lessonsXlsxPath)) {
      const wb = XLSX.read(fs.readFileSync(lessonsXlsxPath), { type: 'buffer' });
      const sheetName = wb.SheetNames.find((s) => String(s).toLowerCase() === 'lessons');
      const rows = sheetName ? XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' }) : [];
      if (!validLessonIdMap) validLessonIdMap = new Map();
      for (const r of rows) addLessonRow(r);
    }
  } catch (err) {
    console.warn('Could not inspect data/lessons.xlsx for reconciliation:', err.message);
  }
  try {
    const lessonsJsonPath = path.join(__dirname, 'data', 'lessons.json');
    if (fs.existsSync(lessonsJsonPath)) {
      const parsed = JSON.parse(fs.readFileSync(lessonsJsonPath, 'utf8'));
      const rows = Array.isArray(parsed?.sheets?.Lessons) ? parsed.sheets.Lessons : [];
      if (rows.length > 0 && !validLessonIdMap) validLessonIdMap = new Map();
      for (const r of rows) addLessonRow(r);
    }
  } catch (err) {
    console.warn('Could not inspect data/lessons.json for reconciliation:', err.message);
  }
  try {
    const storiesXlsxPath = path.join(__dirname, 'data', 'stories.xlsx');
    if (fs.existsSync(storiesXlsxPath)) {
      const wb = XLSX.read(fs.readFileSync(storiesXlsxPath), { type: 'buffer' });
      const sheetName = wb.SheetNames.find((s) => String(s).toLowerCase() === 'lessons');
      const rows = sheetName ? XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' }) : [];
      if (!validStoryIdSet) validStoryIdSet = new Set();
      for (const r of rows) addStoryRow(r);
    }
  } catch (err) {
    console.warn('Could not inspect data/stories.xlsx for reconciliation:', err.message);
  }
  try {
    const storiesJsonPath = path.join(__dirname, 'data', 'stories.json');
    if (fs.existsSync(storiesJsonPath)) {
      const parsed = JSON.parse(fs.readFileSync(storiesJsonPath, 'utf8'));
      const rows = Array.isArray(parsed?.sheets?.Lessons) ? parsed.sheets.Lessons : [];
      if (rows.length > 0 && !validStoryIdSet) validStoryIdSet = new Set();
      for (const r of rows) addStoryRow(r);
    }
  } catch (err) {
    console.warn('Could not inspect data/stories.json for reconciliation:', err.message);
  }
  return { validLessonIdMap, validStoryIdSet };
}

function arraysEqualServer(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isDatedPassActiveServer(user) {
  const daysRemaining = getDaysUntilExpiryServer(user?.membershipExpiresAt);
  return daysRemaining !== null && daysRemaining >= 0;
}

function reconcileAuthStoreWithLessons(store, validMapOverride = null, storySetOverride = null, explicitDeletedIds = []) {
  if (!store || typeof store !== 'object') return { store, changed: false };
  const wbSets = (validMapOverride && storySetOverride) ? null : getActiveLessonAndStorySetsFromWorkbooks();
  const validLessonIdMap = validMapOverride || (wbSets ? wbSets.validLessonIdMap : null);
  const validStoryIdSet = storySetOverride || (wbSets ? wbSets.validStoryIdSet : null);
  const explicitDeletedSet = new Set(
    (Array.isArray(explicitDeletedIds) ? explicitDeletedIds : []).map(normalizeLessonIdKeyServer).filter(Boolean)
  );

  if (!validLessonIdMap && explicitDeletedSet.size === 0) {
    return { store, changed: false };
  }

  let changed = false;
  const nowIso = new Date().toISOString();

  // 1. Prune lessonCatalog
  if (store.lessonCatalog && typeof store.lessonCatalog === 'object') {
    for (const catKey of Object.keys(store.lessonCatalog)) {
      const key = normalizeLessonIdKeyServer(catKey);
      if (explicitDeletedSet.has(key) || (validLessonIdMap && !validLessonIdMap.has(key))) {
        delete store.lessonCatalog[catKey];
        changed = true;
      }
    }
  }

  const filterLessonIds = (arr) => {
    const orig = Array.isArray(arr) ? arr : [];
    const out = [];
    const seen = new Set();
    for (const rawId of orig) {
      const key = normalizeLessonIdKeyServer(rawId);
      if (!key) continue;
      if (explicitDeletedSet.has(key)) continue;
      if (validLessonIdMap && !validLessonIdMap.has(key)) continue;
      const canonical = (validLessonIdMap && validLessonIdMap.get(key)) || String(rawId).trim();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(canonical);
      }
    }
    return { next: out, diff: !arraysEqualServer(orig, out) };
  };

  // 2. Reconcile user entitlements & revert empty active learners to free
  for (const uid of Object.keys(store.users || {})) {
    const u = store.users[uid];
    if (!u) continue;
    let uChanged = false;

    const fullLessonsRes = filterLessonIds(u.subscribedLessonIds);
    const pracLessonsRes = filterLessonIds(u.practiceLessonIds);
    if (fullLessonsRes.diff || !Array.isArray(u.subscribedLessonIds)) {
      u.subscribedLessonIds = fullLessonsRes.next;
      uChanged = true;
    }
    if (pracLessonsRes.diff || !Array.isArray(u.practiceLessonIds)) {
      u.practiceLessonIds = pracLessonsRes.next;
      uChanged = true;
    }

    const fullLessons = Array.isArray(u.subscribedLessonIds) ? u.subscribedLessonIds : [];
    const pracLessons = Array.isArray(u.practiceLessonIds) ? u.practiceLessonIds : [];
    const courses = Array.isArray(u.subscribedCourses) ? u.subscribedCourses.filter(Boolean) : [];
    const pracCourses = Array.isArray(u.practiceCourses) ? u.practiceCourses.filter(Boolean) : [];
    const isAdminUser = u.role === 'admin' || String(u.email || '').trim().toLowerCase() === ADMIN_EMAIL.toLowerCase();

    const normalizedAcc = normalizeAccountStatusServer(u.accountStatus, u.email);
    if (u.accountStatus !== normalizedAcc) {
      u.accountStatus = normalizedAcc;
      uChanged = true;
    }

    const evaluatedLifecycle = evaluateMembershipLifecycleServer(u.membershipStatus, u.membershipExpiresAt);
    if (u.membershipStatus !== evaluatedLifecycle.status) {
      u.membershipStatus = evaluatedLifecycle.status;
      uChanged = true;
    }

    if (!isAdminUser) {
      const hasAny =
        fullLessons.length > 0 ||
        pracLessons.length > 0 ||
        courses.length > 0 ||
        pracCourses.length > 0;
      const curPlan = normalizeServerPlan(u.membershipPlan);
      const isTimePlan = curPlan === 'monthly' || curPlan === 'annual';
      const hasDated = isDatedPassActiveServer(u);

      if (hasAny && (u.membershipStatus === 'active' || u.membershipStatus === 'grace_period') && !isTimePlan) {
        const matches =
          (curPlan === 'course' && courses.length > 0) ||
          (curPlan === 'practice_course' && pracCourses.length > 0) ||
          (curPlan === 'per_lesson' && fullLessons.length > 0) ||
          (curPlan === 'practice_lesson' && pracLessons.length > 0) ||
          hasDated;
        if (!matches) {
          u.membershipPlan = courses.length
            ? 'course'
            : pracCourses.length
            ? 'practice_course'
            : fullLessons.length
            ? 'per_lesson'
            : 'practice_lesson';
          uChanged = true;
        }
      }
    }

    if (uChanged) {
      u.updatedAt = nowIso;
      changed = true;
    }
  }

  // 3. Prune deleted lesson IDs from userProgress.completedLessonIds (preserve story IDs!)
  for (const uid of Object.keys(store.userProgress || {})) {
    const prog = store.userProgress[uid];
    if (!prog || !Array.isArray(prog.completedLessonIds)) continue;
    const orig = prog.completedLessonIds;
    const next = orig.filter((id) => {
      const key = normalizeLessonIdKeyServer(id);
      if (!key) return false;
      if (explicitDeletedSet.has(key)) return false;
      if (
        validLessonIdMap &&
        validLessonIdMap.size > 0 &&
        validStoryIdSet &&
        validStoryIdSet.size > 0 &&
        !validLessonIdMap.has(key) &&
        !validStoryIdSet.has(key)
      ) {
        return false;
      }
      return true;
    });
    if (!arraysEqualServer(orig, next)) {
      prog.completedLessonIds = next;
      prog.updatedAt = nowIso;
      changed = true;
    }
  }

  // 4. Reject pending lesson-specific requests targeting removed lessons
  if (Array.isArray(store.subscriptionRequests)) {
    for (const r of store.subscriptionRequests) {
      if (!r || r.status !== 'pending') continue;
      if (r.planType !== 'per_lesson' && r.planType !== 'practice_lesson') continue;
      const key = normalizeLessonIdKeyServer(r.lessonId);
      if (!key) continue;
      if (explicitDeletedSet.has(key) || (validLessonIdMap && !validLessonIdMap.has(key))) {
        r.status = 'rejected';
        r.adminNote = 'Lesson removed from curriculum';
        r.updatedAt = nowIso;
        changed = true;
      }
    }
  }

  return { store, changed };
}

function parseRegistrationMsServer(val) {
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

function pickEarliestRegistrationIsoServer(...candidates) {
  let bestMs = Infinity;
  let bestIso = '';
  for (const c of candidates) {
    const ms = parseRegistrationMsServer(c);
    if (ms > 0 && ms < bestMs) {
      bestMs = ms;
      bestIso = typeof c === 'string' && c.trim() ? c.trim() : new Date(ms).toISOString();
    }
  }
  return bestIso;
}

function parseMembershipMsServer(val) {
  const raw = String(val || '').trim();
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function isServerUserEntitled(u) {
  if (!u || typeof u !== 'object') return false;
  const st = String(u.membershipStatus || 'free').trim().toLowerCase();
  const plan = normalizeServerPlan(u.membershipPlan);
  if (st === 'active' || st === 'grace_period') return true;
  if (plan !== 'none') return true;
  if (Array.isArray(u.subscribedLessonIds) && u.subscribedLessonIds.length > 0) return true;
  if (Array.isArray(u.subscribedCourses) && u.subscribedCourses.length > 0) return true;
  if (Array.isArray(u.practiceLessonIds) && u.practiceLessonIds.length > 0) return true;
  if (Array.isArray(u.practiceCourses) && u.practiceCourses.length > 0) return true;
  return false;
}

function shouldAdoptIncomingMembershipServer(existingUser, incomingUser) {
  if (!existingUser) return true;
  const exMemMs = parseMembershipMsServer(existingUser.membershipUpdatedAt);
  const inMemMs = parseMembershipMsServer(incomingUser?.membershipUpdatedAt);
  const exTs = parseMembershipMsServer(existingUser.updatedAt);
  const inTs = parseMembershipMsServer(incomingUser?.updatedAt);
  const exEnt = isServerUserEntitled(existingUser);
  const inEnt = isServerUserEntitled(incomingUser);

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

function sanitizeUserPublic(u) {
  if (!u) return null;
  const lifecycle = evaluateMembershipLifecycleServer(u.membershipStatus, u.membershipExpiresAt);
  return {
    uid: String(u.uid || ''),
    username: String(u.username || 'Learner'),
    email: String(u.email || ''),
    phoneNumber: String(u.phoneNumber || ''),
    dob: String(u.dob || ''),
    role: normalizeServerRole(u.role, u.email),
    accountStatus: normalizeAccountStatusServer(u.accountStatus, u.email),
    membershipStatus: lifecycle.status,
    daysUntilExpiry: lifecycle.daysRemaining,
    membershipPlan: normalizeServerPlan(u.membershipPlan),
    membershipExpiresAt: String(u.membershipExpiresAt || ''),
    membershipUpdatedAt: String(u.membershipUpdatedAt || ''),
    subscribedLessonIds: Array.isArray(u.subscribedLessonIds) ? u.subscribedLessonIds.slice(0, 100) : [],
    subscribedCourses: Array.isArray(u.subscribedCourses)
      ? Array.from(new Set(u.subscribedCourses.map(normalizeCourseNameServer).filter(Boolean))).slice(0, 50)
      : [],
    practiceLessonIds: Array.isArray(u.practiceLessonIds) ? u.practiceLessonIds.slice(0, 100) : [],
    practiceCourses: Array.isArray(u.practiceCourses)
      ? Array.from(new Set(u.practiceCourses.map(normalizeCourseNameServer).filter(Boolean))).slice(0, 50)
      : [],
    linkedProviders: ['password'],
    mustChangePassword: Boolean(u.mustChangePassword),
    isNewUser: Boolean(u.isNewUser),
    emailVerified: u.emailVerified !== false,
    emailVerifiedAt: String(u.emailVerifiedAt || ''),
    lastLessonId: String(u.lastLessonId || '').trim().slice(0, 128),
    lastLessonTab: normalizeServerLessonTab(u.lastLessonTab),
    lastLessonVideoIndex: normalizeServerLessonVideoIndex(u.lastLessonVideoIndex),
    videoProgressJson: serializeServerVideoProgressMap(parseServerVideoProgressMap(u.videoProgressJson)),
    lessonProgressJson: serializeServerLessonProgressMap(parseServerLessonProgressMap(u.lessonProgressJson)),
    pendingUnlockRequestsJson: serializeServerPendingUnlocks(parseServerPendingUnlocks(u.pendingUnlockRequestsJson)),
    lastLessonUpdatedAt: String(u.lastLessonUpdatedAt || '').trim().slice(0, 40),
    createdAt: pickEarliestRegistrationIsoServer(u.registeredAt, u.createdAt) || null,
    updatedAt: u.updatedAt || null
  };
}

function hashPassword(password, existingSalt = null) {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const hex = crypto.createHash('sha256').update(`${salt}:${String(password)}`, 'utf8').digest('hex');
  return { salt, hash: `sha256$${salt}$${hex}` };
}

function verifyPassword(password, salt, expectedHash) {
  if (!expectedHash) return false;
  const expectedStr = String(expectedHash).trim();
  const shaMatch = expectedStr.match(/^sha256\$([^$]+)\$([a-f0-9]{64})$/i);
  if (shaMatch) {
    try {
      const candidateHex = crypto
        .createHash('sha256')
        .update(`${shaMatch[1]}:${String(password)}`, 'utf8')
        .digest('hex');
      const a = Buffer.from(candidateHex.toLowerCase(), 'utf8');
      const b = Buffer.from(shaMatch[2].toLowerCase(), 'utf8');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch (_) {
      return false;
    }
  }
  if (salt && /^[a-f0-9]{64}$/i.test(expectedStr)) {
    try {
      const candidateHex = crypto
        .createHash('sha256')
        .update(`${String(salt)}:${String(password)}`, 'utf8')
        .digest('hex');
      const a = Buffer.from(candidateHex.toLowerCase(), 'utf8');
      const b = Buffer.from(expectedStr.toLowerCase(), 'utf8');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch (_) {
      return false;
    }
  }
  if (!salt) return false;
  try {
    const derivedBuf = crypto.scryptSync(String(password), String(salt), 64);
    const expectedBuf = Buffer.from(expectedStr, 'hex');
    if (derivedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch (_) {
    return false;
  }
}

function normalizePhoneServer(raw) {
  return String(raw || '').trim().replace(/[\s\-().+]+/g, '');
}

function phonesMatchServer(a, b) {
  const na = normalizePhoneServer(a);
  const nb = normalizePhoneServer(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const da = String(a || '').replace(/\D+/g, '');
  const db = String(b || '').replace(/\D+/g, '');
  const variants = (d) => {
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

function findAndSyncExcelUser(store, email, password) {
  try {
    const usersXlsxPath = path.join(__dirname, 'data', 'users.xlsx');
    if (!fs.existsSync(usersXlsxPath)) return null;
    const wb = XLSX.read(fs.readFileSync(usersXlsxPath), { type: 'buffer' });
    const sheetName =
      wb.SheetNames.find((s) => String(s).toLowerCase() === 'users') || wb.SheetNames[0];
    if (!sheetName) return null;
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });
    const targetEmail = String(email || '').trim().toLowerCase();
    if (store.deletedUsers && (store.deletedUsers[targetEmail] || Object.values(store.deletedUsers).some((d) => d && (d.email === targetEmail || d.uid === targetEmail)))) return null;
    const row = rows.find(
      (r) => String(r.email || r.Email || '').trim().toLowerCase() === targetEmail
    );
    if (!row) return null;
    const uidFromRow = String(row.uid || row.UID || '').trim();
    if (store.deletedUsers && (store.deletedUsers[uidFromRow] || store.deletedUsers[targetEmail] || Object.values(store.deletedUsers).some((d) => d && (d.uid === uidFromRow || d.email === targetEmail)))) return null;

    const storedPw = String(row.passwordHash || row.password || row.Password || '').trim();
    if (!storedPw) return null;
    const verified = storedPw.startsWith('sha256$')
      ? verifyPassword(password, '', storedPw)
      : storedPw === String(password);
    if (!verified) return null;

    const uid =
      String(row.uid || row.UID || '').trim() ||
      `usr_${targetEmail.replace(/[^a-z0-9]/g, '_')}`;
    const { salt, hash } = storedPw.startsWith('sha256$')
      ? { salt: storedPw.split('$')[1] || '', hash: storedPw }
      : hashPassword(password);
    const rawPlan = String(row.membershipPlan || 'none').trim().toLowerCase();
    const rawCourses = String(row.subscribedCourses || row.SubscribedCourses || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(normalizeCourseNameServer);
    const rawLessons = String(row.subscribedLessonIds || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const rawPracticeCourses = String(row.practiceCourses || row.PracticeCourses || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(normalizeCourseNameServer);
    const rawPracticeLessons = String(row.practiceLessonIds || row.PracticeLessonIds || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const resolvedRowRole = normalizeServerRole(row.role, targetEmail);
    const resolvedAccountStatus = normalizeAccountStatusServer(row.accountStatus || row.AccountStatus, targetEmail);
    const resolvedExpiry = String(row.membershipExpiresAt || '').trim().slice(0, 40);
    const resolvedMembershipStatus = evaluateMembershipLifecycleServer(row.membershipStatus, resolvedExpiry).status;

    const nowIso = new Date().toISOString();
    const syncedUser = {
      uid,
      username:
        String(row.username || row.name || targetEmail.split('@')[0] || 'Learner').trim().slice(0, 60),
      email: targetEmail,
      phoneNumber: String(row.phoneNumber || row.phone || '').trim().slice(0, 32),
      dob: /^\d{4}-\d{2}-\d{2}/.test(String(row.dob || '').trim())
        ? String(row.dob).trim().slice(0, 10)
        : '',
      role: resolvedRowRole,
      accountStatus: resolvedAccountStatus,
      membershipStatus: resolvedMembershipStatus,
      membershipPlan: normalizeServerPlan(rawPlan),
      membershipExpiresAt: resolvedExpiry,
      membershipUpdatedAt: String(row.membershipUpdatedAt || row.membership_updated_at || '').trim().slice(0, 40),
      subscribedLessonIds: rawLessons,
      subscribedCourses: rawCourses,
      practiceLessonIds: rawPracticeLessons,
      practiceCourses: rawPracticeCourses,
      linkedProviders: ['password'],
      mustChangePassword: String(row.mustChangePassword || '').toLowerCase() === 'true',
      isNewUser: String(row.isNewUser || '').toLowerCase() === 'true',
      emailVerified: String(row.emailVerified || '').trim().toLowerCase() !== 'false',
      emailVerifiedAt: String(row.emailVerifiedAt || '').trim().slice(0, 40),
      lastLessonId: String(row.lastLessonId || '').trim().slice(0, 128),
      lastLessonTab: normalizeServerLessonTab(row.lastLessonTab),
      lastLessonVideoIndex: normalizeServerLessonVideoIndex(row.lastLessonVideoIndex),
      videoProgressJson: serializeServerVideoProgressMap(parseServerVideoProgressMap(row.videoProgressJson)),
      lessonProgressJson: serializeServerLessonProgressMap(parseServerLessonProgressMap(row.lessonProgressJson)),
      pendingUnlockRequestsJson: serializeServerPendingUnlocks(parseServerPendingUnlocks(row.pendingUnlockRequestsJson)),
      lastLessonUpdatedAt: String(row.lastLessonUpdatedAt || '').trim().slice(0, 40),
      passwordSalt: salt,
      passwordHash: hash,
      createdAt: pickEarliestRegistrationIsoServer(row.registeredAt, row.createdAt),
      updatedAt: nowIso
    };

    store.users[uid] = syncedUser;
    if (!store.userProgress[uid]) {
      store.userProgress[uid] = sanitizeProgressInput(null, uid);
    }
    writeAuthStore(store);
    return syncedUser;
  } catch (err) {
    console.warn('Excel user sync note:', err.message);
    return null;
  }
}

function syncAllExcelUsers(store) {
  try {
    const usersXlsxPath = path.join(__dirname, 'data', 'users.xlsx');
    if (fs.existsSync(usersXlsxPath)) {
      const wb = XLSX.read(fs.readFileSync(usersXlsxPath), { type: 'buffer' });
      const sheetName =
        wb.SheetNames.find((s) => String(s).toLowerCase() === 'users') || wb.SheetNames[0];
      if (sheetName) {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });
        let changed = false;
        if (store.deletedUsers && typeof store.deletedUsers === 'object') {
          for (const delKey of Object.keys(store.deletedUsers)) {
            const entry = store.deletedUsers[delKey];
            const delEmail = entry?.email ? String(entry.email).toLowerCase() : (delKey.includes('@') ? delKey.toLowerCase() : '');
            const delUid = entry?.uid || (!delKey.includes('@') ? delKey : '');
            if (delUid && store.users[delUid]) {
              delete store.users[delUid];
              changed = true;
            }
            if (delEmail) {
              for (const k of Object.keys(store.users)) {
                if (store.users[k] && String(store.users[k].email || '').toLowerCase() === delEmail) {
                  delete store.users[k];
                  changed = true;
                }
              }
            }
          }
        }
        for (const row of rows) {
          const email = String(row.email || row.Email || '').trim().toLowerCase();
          if (!email) continue;
          const uid = String(row.uid || row.UID || '').trim() || `usr_${email.replace(/[^a-z0-9]/g, '_')}`;
          if (store.deletedUsers && (store.deletedUsers[uid] || store.deletedUsers[email] || Object.values(store.deletedUsers).some(d => d && (d.uid === uid || d.email === email)))) continue;
          if (!store.users[uid]) {
            const resolvedRowRole = normalizeServerRole(row.role, email);
            const isAdminRow = resolvedRowRole === 'admin';
            const resolvedRowExpiry = String(row.membershipExpiresAt || '').trim();
            const resolvedRowStatus = evaluateMembershipLifecycleServer(
              row.membershipStatus || (isAdminRow ? 'active' : 'free'),
              resolvedRowExpiry
            ).status;
            const storedPw = String(row.passwordHash || row.password || row.Password || '').trim();
            let salt = '';
            let hash = '';
            if (storedPw.startsWith('sha256$')) {
              const parts = storedPw.split('$');
              salt = parts[1] || '';
              hash = storedPw;
            } else if (storedPw) {
              const res = hashPassword(storedPw);
              salt = res.salt;
              hash = res.hash;
            }
            store.users[uid] = {
              uid,
              username: String(row.username || row.Username || email.split('@')[0]).trim(),
              email,
              phoneNumber: String(row.phoneNumber || row.PhoneNumber || '').trim(),
              dob: String(row.dob || row.DOB || '').trim(),
              role: resolvedRowRole,
              accountStatus: normalizeAccountStatusServer(row.accountStatus || row.AccountStatus, email),
              membershipStatus: resolvedRowStatus,
              membershipPlan: String(row.membershipPlan || (isAdminRow ? 'course' : 'none')).trim(),
              membershipExpiresAt: resolvedRowExpiry,
              membershipUpdatedAt: String(row.membershipUpdatedAt || row.membership_updated_at || '').trim().slice(0, 40),
              subscribedLessonIds: String(row.subscribedLessonIds || '').split(',').map((s) => s.trim()).filter(Boolean),
              subscribedCourses: String(row.subscribedCourses || '').split(',').map((s) => s.trim()).filter(Boolean),
              practiceLessonIds: String(row.practiceLessonIds || '').split(',').map((s) => s.trim()).filter(Boolean),
              practiceCourses: String(row.practiceCourses || '').split(',').map((s) => s.trim()).filter(Boolean),
              linkedProviders: ['password'],
              mustChangePassword: String(row.mustChangePassword || '').toLowerCase() === 'true',
              isNewUser: String(row.isNewUser || '').toLowerCase() === 'true',
              emailVerified: String(row.emailVerified || '').trim().toLowerCase() !== 'false',
              emailVerifiedAt: String(row.emailVerifiedAt || '').trim().slice(0, 40),
              lastLessonId: String(row.lastLessonId || '').trim().slice(0, 128),
              lastLessonTab: normalizeServerLessonTab(row.lastLessonTab),
              lastLessonVideoIndex: normalizeServerLessonVideoIndex(row.lastLessonVideoIndex),
              videoProgressJson: serializeServerVideoProgressMap(parseServerVideoProgressMap(row.videoProgressJson)),
              lessonProgressJson: serializeServerLessonProgressMap(parseServerLessonProgressMap(row.lessonProgressJson)),
              pendingUnlockRequestsJson: serializeServerPendingUnlocks(parseServerPendingUnlocks(row.pendingUnlockRequestsJson)),
              lastLessonUpdatedAt: String(row.lastLessonUpdatedAt || '').trim().slice(0, 40),
              passwordSalt: salt,
              passwordHash: hash,
              createdAt: pickEarliestRegistrationIsoServer(row.registeredAt, row.createdAt),
              updatedAt: String(row.updatedAt || new Date().toISOString())
            };
            if (!store.userProgress[uid]) {
              store.userProgress[uid] = sanitizeProgressInput(null, uid);
            }
            changed = true;
          } else {
            const earliest = pickEarliestRegistrationIsoServer(store.users[uid].registeredAt, store.users[uid].createdAt, row.registeredAt, row.createdAt);
            const curMs = parseRegistrationMsServer(store.users[uid].createdAt);
            const earlyMs = parseRegistrationMsServer(earliest);
            if (earliest && (curMs === 0 || (earlyMs > 0 && earlyMs < curMs))) {
              store.users[uid].createdAt = earliest;
              changed = true;
            }
            if (row.videoProgressJson) {
              const mergedVid = mergeServerVideoProgressJson(store.users[uid].videoProgressJson, row.videoProgressJson);
              if (mergedVid !== (store.users[uid].videoProgressJson || '{}')) {
                store.users[uid].videoProgressJson = mergedVid;
                changed = true;
              }
            }
            if (row.lessonProgressJson) {
              const mergedLp = mergeServerLessonProgressJson(store.users[uid].lessonProgressJson, row.lessonProgressJson);
              if (mergedLp !== (store.users[uid].lessonProgressJson || '{}')) {
                store.users[uid].lessonProgressJson = mergedLp;
                changed = true;
              }
            }
          }
        }
        // Backfill lessonProgressJson across all users from videoProgressJson, skillProgress & completedLessonIds
        const lessonsMeta = getLessonTabsMetaFromLessonsJsonServer();
        for (const uid of Object.keys(store.users || {})) {
          const u = store.users[uid];
          if (!u) continue;
          const prog = store.userProgress?.[uid] || null;
          const derivedMap = deriveServerLessonProgressMap(u, prog, lessonsMeta);
          const nextLpJson = serializeServerLessonProgressMap(derivedMap);
          if (nextLpJson !== String(u.lessonProgressJson || '{}')) {
            u.lessonProgressJson = nextLpJson;
            changed = true;
          }
          const nextPendingJson = buildPendingUnlocksJsonFromRequestsServer(store.subscriptionRequests || [], u.uid);
          if (nextPendingJson !== String(u.pendingUnlockRequestsJson || '[]')) {
            u.pendingUnlockRequestsJson = nextPendingJson;
            changed = true;
          }
          if (Object.keys(derivedMap).length > 0) {
            if (!store.userProgress[uid]) {
              store.userProgress[uid] = sanitizeProgressInput(null, uid);
            }
            const beforeSkillStr = JSON.stringify(store.userProgress[uid].skillProgress || {});
            store.userProgress[uid].skillProgress = hydrateSkillProgressWithLessonProgressServer(
              store.userProgress[uid].skillProgress,
              derivedMap
            );
            if (JSON.stringify(store.userProgress[uid].skillProgress || {}) !== beforeSkillStr) {
              changed = true;
            }
          }
        }
        const reconciled = reconcileAuthStoreWithLessons(store);
        if (changed || reconciled.changed || !fs.existsSync(USERS_JSON_PATH)) {
          writeAuthStore(store);
        }
        return store;
      }
    }
    if (!fs.existsSync(USERS_JSON_PATH)) {
      syncUsersFilesFromStore(store);
    }
  } catch (err) {
    console.warn('Could not sync users from users.xlsx:', err.message);
  }
  return store;
}

// Initial sync of all Excel users into store & users.json on launch
syncAllExcelUsers(readAuthStore());

function generateTempPassword(length = 12) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const pick = (pool) => pool[crypto.randomInt(0, pool.length)];
  const chars = [pick(upper), pick(lower), pick(digits)];
  while (chars.length < length) {
    chars.push(pick(all));
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

function toBase64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function fromBase64Url(str) {
  const normalized = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64').toString('utf8');
}

function isSingleDeviceEnforcedRoleServer(user) {
  if (!user) return false;
  return normalizeServerRole(user.role, user.email) !== 'admin';
}

function parseUserAgentSummaryServer(uaRaw) {
  const ua = String(uaRaw || '');
  let browserName = 'Web Browser';
  if (/Edg\//i.test(ua)) browserName = 'Microsoft Edge';
  else if (/OPR\/|Opera/i.test(ua)) browserName = 'Opera';
  else if (/Firefox\//i.test(ua)) browserName = 'Firefox';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browserName = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browserName = 'Safari';

  let deviceName = 'Desktop';
  if (/iPhone/i.test(ua)) deviceName = 'iPhone';
  else if (/iPad/i.test(ua)) deviceName = 'iPad';
  else if (/Android/i.test(ua)) deviceName = /Mobile/i.test(ua) ? 'Android Phone' : 'Android Tablet';
  else if (/Macintosh|Mac OS X/i.test(ua)) deviceName = 'Mac';
  else if (/Windows/i.test(ua)) deviceName = 'Windows PC';
  else if (/CrOS/i.test(ua)) deviceName = 'Chromebook';
  else if (/Linux/i.test(ua)) deviceName = 'Linux PC';

  return { browserName, deviceName };
}

function sanitizeClientSessionMetaServer(body, req) {
  const fallback = parseUserAgentSummaryServer(req?.headers?.['user-agent']);
  const rawDeviceId = String(body?.deviceId || '').trim();
  const deviceId = /^[a-zA-Z0-9_-]{8,128}$/.test(rawDeviceId)
    ? rawDeviceId
    : `dev_${crypto.randomBytes(10).toString('hex')}`;
  const cleanLabel = (val, fb) => {
    const s = String(val || '').replace(/[\r\n\t<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    return s || fb;
  };
  return {
    deviceId,
    deviceName: cleanLabel(body?.deviceName, fallback.deviceName),
    browserName: cleanLabel(body?.browserName, fallback.browserName)
  };
}

function isActiveSessionRecordFresh(rec) {
  if (!rec || typeof rec !== 'object' || !rec.sessionId) return false;
  const ts = Date.parse(String(rec.updatedAt || rec.loggedInAt || ''));
  if (!Number.isFinite(ts)) return true;
  return Date.now() - ts < TOKEN_TTL_MS;
}

function signAuthToken(user, sessionId = '') {
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'LP' }));
  const now = Date.now();
  const payloadObj = {
    uid: user.uid,
    email: user.email,
    role: normalizeServerRole(user.role, user.email),
    iat: now,
    exp: now + TOKEN_TTL_MS
  };
  if (sessionId) {
    payloadObj.sid = String(sessionId);
  }
  const payload = toBase64Url(JSON.stringify(payloadObj));
  const sig = toBase64Url(crypto.createHmac('sha256', TOKEN_SECRET).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

function verifyAuthToken(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) throw new Error('Malformed session token.');
  const [header, payloadB64, sigB64] = parts;
  const expectedSig = toBase64Url(
    crypto.createHmac('sha256', TOKEN_SECRET).update(`${header}.${payloadB64}`).digest()
  );
  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new Error('Invalid session signature.');
  }
  const decoded = JSON.parse(fromBase64Url(payloadB64));
  if (!decoded || !decoded.uid || !decoded.exp || Number(decoded.exp) < Date.now()) {
    throw new Error('Session expired. Please sign in again.');
  }
  return decoded;
}

function getSmtpConfig() {
  const host = String(process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT) || 465;
  const secureEnv = String(process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure = secureEnv ? secureEnv === 'true' || secureEnv === '1' : port === 465;
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '').trim();
  const from = String(process.env.SMTP_FROM || user || `JiedeEdu <${ADMIN_EMAIL}>`).trim();
  const configured = Boolean(host && user && pass);
  return { configured, host, port, secure, user, pass, from };
}

function isSmtpConfigured() {
  return getSmtpConfig().configured;
}

async function sendSmtpMail({ to, subject, text, html }) {
  const cfg = getSmtpConfig();
  if (!cfg.configured) {
    throw new Error('SMTP is not configured on the server.');
  }
  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: {
      user: cfg.user,
      pass: cfg.pass
    }
  });
  await transporter.sendMail({
    from: cfg.from,
    to,
    subject,
    text,
    html
  });
}

const WELCOME_SENDER_EMAIL = 'jiedeedu@gmail.com';

function stripHeaderControlsServer(value, maxLen = 200) {
  return String(value || '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function escapeHtmlEmailServer(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHttpUrlServer(rawUrl, fallback = 'https://www.jiede-edu.com') {
  const raw = String(rawUrl || '').trim().slice(0, 2048);
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch (_) {}
  return fallback;
}

function sanitizeAppsScriptRelayUrlServer(rawUrl, strict = false) {
  const raw = String(rawUrl || '').trim().slice(0, 500);
  if (!raw || /^\(configured via/i.test(raw)) return '';
  try {
    const parsed = new URL(raw);
    const hostOk = parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'script.google.com';
    const pathOk = /^\/macros\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/exec$/i.test(parsed.pathname);
    if (hostOk && pathOk) {
      return `https://script.google.com${parsed.pathname}`;
    }
  } catch (_) {}
  if (strict) {
    throw new Error('Apps Script Web App URL must start with https://script.google.com/macros/s/... and end with /exec.');
  }
  return '';
}

function normalizeWelcomeDeliveryModeServer(rawMode) {
  const m = String(rawMode || '').trim().toLowerCase();
  if (m === 'gmail_oauth') return 'gmail_oauth';
  if (m === 'emailjs') return 'emailjs';
  if (m === 'brevo') return 'brevo';
  return 'apps_script';
}

function sanitizeOptionalEmailServer(rawEmail, fallback = WELCOME_SENDER_EMAIL) {
  const clean = stripHeaderControlsServer(rawEmail || '', 160).toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return clean;
  return fallback;
}

function sanitizeTemplateIdServer(rawId) {
  const clean = String(rawId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || '';
}

function sanitizeSingleEmailTemplateServer(rawTpl, fallbackTpl, nowIso = '') {
  const src = rawTpl && typeof rawTpl === 'object' ? rawTpl : {};
  const fb = fallbackTpl && typeof fallbackTpl === 'object' ? fallbackTpl : getDefaultEmailTemplatesServer().welcome;
  const tplId = sanitizeTemplateIdServer(src.templateId || fb.templateId || '') || 'custom_template';
  const builtInIds = new Set(['welcome', 'email_verification', 'membership_request', 'membership_approved']);
  const isBuiltIn = builtInIds.has(tplId);
  const defaultEventKey = isBuiltIn ? tplId : 'custom';
  const rawEventKey = sanitizeTemplateIdServer(src.eventKey || fb.eventKey || defaultEventKey) || defaultEventKey;
  const eventKey = isBuiltIn ? tplId : rawEventKey;
  const name = stripHeaderControlsServer(src.name !== undefined ? src.name : fb.name || tplId, 80) || fb.name || tplId;
  const enabled = typeof src.enabled === 'boolean' ? src.enabled : typeof fb.enabled === 'boolean' ? fb.enabled : true;
  const autoSend = typeof src.autoSend === 'boolean' ? src.autoSend : typeof fb.autoSend === 'boolean' ? fb.autoSend : isBuiltIn;
  const emailjsTemplateIdOverride = stripHeaderControlsServer(
    src.emailjsTemplateIdOverride !== undefined ? src.emailjsTemplateIdOverride : fb.emailjsTemplateIdOverride || '',
    120
  );
  const senderName = stripHeaderControlsServer(
    src.senderName !== undefined ? src.senderName : fb.senderName || 'JiedeEdu',
    80
  ) || 'JiedeEdu';
  const subject = stripHeaderControlsServer(
    src.subject !== undefined ? src.subject : fb.subject || 'Message from JiedeEdu',
    180
  ) || fb.subject || 'Message from JiedeEdu';
  const bodyRaw = String(src.bodyText !== undefined ? src.bodyText : fb.bodyText !== undefined ? fb.bodyText : '')
    .trim()
    .slice(0, 4000);
  const bodyText = bodyRaw || fb.bodyText || 'Hello {{name}},';
  const ctaLabel = stripHeaderControlsServer(
    src.ctaLabel !== undefined ? src.ctaLabel : fb.ctaLabel !== undefined ? fb.ctaLabel : '',
    60
  );
  const ctaUrl = sanitizeHttpUrlServer(
    src.ctaUrl !== undefined ? src.ctaUrl : fb.ctaUrl || 'https://www.jiede-edu.com',
    'https://www.jiede-edu.com'
  );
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

function sanitizeEmailTemplatesMapServer(incomingTemplates, prevTemplates, legacyWelcomeFallback, nowIso) {
  const builtInDefaults = getDefaultEmailTemplatesServer();
  const prevMap = prevTemplates && typeof prevTemplates === 'object' ? prevTemplates : {};
  const hasIncomingMap = incomingTemplates && typeof incomingTemplates === 'object' && !Array.isArray(incomingTemplates);
  const inMap = hasIncomingMap ? incomingTemplates : {};
  const out = {};

  for (const key of Object.keys(builtInDefaults)) {
    const defTpl = builtInDefaults[key];
    const prevItem = prevMap[key] || (key === 'welcome' ? legacyWelcomeFallback : null);
    const mergedPrev = prevItem ? sanitizeSingleEmailTemplateServer(prevItem, defTpl, nowIso) : defTpl;
    const inItem = inMap[key];
    out[key] = inItem
      ? sanitizeSingleEmailTemplateServer({ ...inItem, templateId: key, isBuiltIn: true, eventKey: key, updatedAt: nowIso }, mergedPrev, nowIso)
      : mergedPrev;
  }

  const customSource = hasIncomingMap ? inMap : prevMap;
  let customCount = 0;
  for (const rawKey of Object.keys(customSource)) {
    if (customCount >= 26) break;
    const cid = sanitizeTemplateIdServer(rawKey || customSource[rawKey]?.templateId);
    if (!cid || builtInDefaults[cid]) continue;
    const rawCustom = customSource[rawKey];
    if (!rawCustom || typeof rawCustom !== 'object') continue;
    const prevCustom = prevMap[cid] || null;
    out[cid] = sanitizeSingleEmailTemplateServer(
      { ...rawCustom, templateId: cid, isBuiltIn: false, eventKey: rawCustom.eventKey || 'custom', updatedAt: hasIncomingMap ? nowIso : (rawCustom.updatedAt || nowIso) },
      prevCustom || { templateId: cid, name: rawCustom.name || 'Custom Template', eventKey: 'custom', isBuiltIn: false, enabled: true, autoSend: false, senderName: 'JiedeEdu', subject: 'Update from JiedeEdu, {{name}}', bodyText: 'Hello {{name}},\n\n', ctaLabel: 'Open JiedeEdu', ctaUrl: 'https://www.jiede-edu.com' },
      nowIso
    );
    customCount += 1;
  }
  return out;
}

function sanitizeWelcomeEmailConfigServer(raw, updatedByUid = '', existingConfig = null, opts = {}) {
  const defaults = getDefaultWelcomeEmailConfig();
  const src = raw && typeof raw === 'object' ? raw : {};
  const prev = existingConfig && typeof existingConfig === 'object' ? existingConfig : {};
  const nowIso = new Date().toISOString();
  const deliveryMode = normalizeWelcomeDeliveryModeServer(src.deliveryMode || prev.deliveryMode || defaults.deliveryMode);

  const isAppsPlaceholder = typeof src.appsScriptUrl === 'string' && /^\(configured via/i.test(src.appsScriptUrl.trim());
  const appsScriptUrl =
    src.appsScriptUrl !== undefined && !isAppsPlaceholder
      ? sanitizeAppsScriptRelayUrlServer(src.appsScriptUrl, Boolean(opts.strict && deliveryMode === 'apps_script'))
      : sanitizeAppsScriptRelayUrlServer(prev.appsScriptUrl || '', false);

  let appsScriptSecret = String(prev.appsScriptSecret || '').trim().slice(0, 200);
  if (src.clearAppsScriptSecret === true) {
    appsScriptSecret = '';
  } else if (typeof src.appsScriptSecret === 'string' && src.appsScriptSecret.trim()) {
    appsScriptSecret = stripHeaderControlsServer(src.appsScriptSecret, 200);
  }

  const emailjsServiceId = stripHeaderControlsServer(
    src.emailjsServiceId !== undefined ? src.emailjsServiceId : prev.emailjsServiceId || '',
    120
  );
  const emailjsTemplateId = stripHeaderControlsServer(
    src.emailjsTemplateId !== undefined ? src.emailjsTemplateId : prev.emailjsTemplateId || '',
    120
  );
  const emailjsPublicKey = stripHeaderControlsServer(
    src.emailjsPublicKey !== undefined ? src.emailjsPublicKey : prev.emailjsPublicKey || '',
    160
  );
  let emailjsPrivateKey = String(prev.emailjsPrivateKey || '').trim().slice(0, 200);
  if (src.clearEmailjsPrivateKey === true) {
    emailjsPrivateKey = '';
  } else if (typeof src.emailjsPrivateKey === 'string' && src.emailjsPrivateKey.trim()) {
    emailjsPrivateKey = stripHeaderControlsServer(src.emailjsPrivateKey, 200);
  }

  const brevoSenderEmail = sanitizeOptionalEmailServer(
    src.brevoSenderEmail !== undefined ? src.brevoSenderEmail : prev.brevoSenderEmail || WELCOME_SENDER_EMAIL,
    WELCOME_SENDER_EMAIL
  );
  let brevoApiKey = String(prev.brevoApiKey || '').trim().slice(0, 240);
  if (src.clearBrevoApiKey === true) {
    brevoApiKey = '';
  } else if (typeof src.brevoApiKey === 'string' && src.brevoApiKey.trim()) {
    brevoApiKey = stripHeaderControlsServer(src.brevoApiKey, 240);
  }

  const legacyPrevWelcome = {
    templateId: 'welcome',
    name: 'Welcome Email',
    eventKey: 'welcome',
    isBuiltIn: true,
    enabled: typeof prev.enabled === 'boolean' ? prev.enabled : defaults.enabled,
    autoSend: typeof prev.autoSendOnRegister === 'boolean' ? prev.autoSendOnRegister : defaults.autoSendOnRegister,
    senderName: prev.senderName || defaults.senderName,
    subject: prev.subject || defaults.subject,
    bodyText: prev.bodyText || defaults.bodyText,
    ctaLabel: prev.ctaLabel !== undefined ? prev.ctaLabel : defaults.ctaLabel,
    ctaUrl: prev.ctaUrl || defaults.ctaUrl
  };

  const hasTemplatesPayload = src.templates && typeof src.templates === 'object' && !Array.isArray(src.templates);
  const templates = sanitizeEmailTemplatesMapServer(src.templates, prev.templates, legacyPrevWelcome, nowIso);

  // Sync top-level legacy Welcome fields <-> templates.welcome bidirectionally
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
      templates.welcome = sanitizeSingleEmailTemplateServer(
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
  const enabled = typeof syncedWelcome.enabled === 'boolean' ? syncedWelcome.enabled : defaults.enabled;
  const autoSendOnRegister = typeof syncedWelcome.autoSend === 'boolean' ? syncedWelcome.autoSend : defaults.autoSendOnRegister;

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
    senderEmail: WELCOME_SENDER_EMAIL,
    senderName: syncedWelcome.senderName,
    subject: syncedWelcome.subject,
    bodyText: syncedWelcome.bodyText,
    ctaLabel: syncedWelcome.ctaLabel,
    ctaUrl: syncedWelcome.ctaUrl,
    templates,
    updatedBy: stripHeaderControlsServer(updatedByUid || src.updatedBy || prev.updatedBy || '', 128),
    updatedAt: nowIso
  };
}

function getEffectiveAppsScriptRelayServer(config) {
  const envUrl = sanitizeAppsScriptRelayUrlServer(process.env.WELCOME_APPS_SCRIPT_URL || '', false);
  const envSecret = stripHeaderControlsServer(process.env.WELCOME_APPS_SCRIPT_SECRET || '', 200);
  const cfgUrl = sanitizeAppsScriptRelayUrlServer(config?.appsScriptUrl || '', false);
  const cfgSecret = stripHeaderControlsServer(config?.appsScriptSecret || '', 200);
  const url = envUrl || cfgUrl;
  const secret = envSecret || cfgSecret;
  return {
    url,
    secret,
    configured: Boolean(url && secret),
    envManaged: Boolean(envUrl && envSecret)
  };
}

function getEffectiveEmailJsServer(config) {
  const envServiceId = stripHeaderControlsServer(process.env.WELCOME_EMAILJS_SERVICE_ID || '', 120);
  const envTemplateId = stripHeaderControlsServer(process.env.WELCOME_EMAILJS_TEMPLATE_ID || '', 120);
  const envPublicKey = stripHeaderControlsServer(process.env.WELCOME_EMAILJS_PUBLIC_KEY || '', 160);
  const envPrivateKey = stripHeaderControlsServer(process.env.WELCOME_EMAILJS_PRIVATE_KEY || '', 200);

  const serviceId = envServiceId || stripHeaderControlsServer(config?.emailjsServiceId || '', 120);
  const templateId = envTemplateId || stripHeaderControlsServer(config?.emailjsTemplateId || '', 120);
  const publicKey = envPublicKey || stripHeaderControlsServer(config?.emailjsPublicKey || '', 160);
  const privateKey = envPrivateKey || stripHeaderControlsServer(config?.emailjsPrivateKey || '', 200);

  return {
    serviceId,
    templateId,
    publicKey,
    privateKey,
    configured: Boolean(serviceId && templateId && publicKey),
    envManaged: Boolean(envServiceId && envTemplateId && envPublicKey)
  };
}

function getEffectiveBrevoServer(config) {
  const envKey = stripHeaderControlsServer(process.env.WELCOME_BREVO_API_KEY || '', 240);
  const envSender = sanitizeOptionalEmailServer(process.env.WELCOME_BREVO_SENDER_EMAIL || '', '');
  const apiKey = envKey || stripHeaderControlsServer(config?.brevoApiKey || '', 240);
  const senderEmail = envSender || sanitizeOptionalEmailServer(config?.brevoSenderEmail || WELCOME_SENDER_EMAIL, WELCOME_SENDER_EMAIL);
  return {
    apiKey,
    senderEmail,
    configured: Boolean(apiKey && senderEmail),
    envManaged: Boolean(envKey)
  };
}

function toPublicWelcomeEmailConfigServer(config) {
  const clean = sanitizeWelcomeEmailConfigServer(config, config?.updatedBy || '', config, { strict: false });
  const relay = getEffectiveAppsScriptRelayServer(clean);
  const emailjs = getEffectiveEmailJsServer(clean);
  const brevo = getEffectiveBrevoServer(clean);
  return {
    enabled: clean.enabled,
    deliveryMode: clean.deliveryMode,
    autoSendOnRegister: clean.autoSendOnRegister,
    appsScriptUrl: relay.envManaged && !clean.appsScriptUrl ? '(Configured via Server Secret)' : clean.appsScriptUrl,
    hasAppsScriptSecret: Boolean(relay.secret),
    relayConfigured: relay.configured,
    envRelayConfigured: relay.envManaged,
    emailjsServiceId: emailjs.envManaged && !clean.emailjsServiceId ? '(Configured via Server Secret)' : clean.emailjsServiceId,
    emailjsTemplateId: emailjs.envManaged && !clean.emailjsTemplateId ? '(Configured via Server Secret)' : clean.emailjsTemplateId,
    emailjsPublicKey: emailjs.envManaged && !clean.emailjsPublicKey ? '(Configured via Server Secret)' : clean.emailjsPublicKey,
    hasEmailjsPrivateKey: Boolean(emailjs.privateKey),
    emailjsConfigured: emailjs.configured,
    envEmailjsConfigured: emailjs.envManaged,
    brevoSenderEmail: brevo.senderEmail,
    hasBrevoApiKey: Boolean(brevo.apiKey),
    brevoConfigured: brevo.configured,
    envBrevoConfigured: brevo.envManaged,
    senderEmail: WELCOME_SENDER_EMAIL,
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

function sanitizeQueueContextServer(rawCtx) {
  if (!rawCtx || typeof rawCtx !== 'object') return {};
  return {
    planTitle: stripHeaderControlsServer(rawCtx.planTitle || '', 160),
    amountLabel: stripHeaderControlsServer(rawCtx.amountLabel || '', 60),
    expiryDate: stripHeaderControlsServer(rawCtx.expiryDate || '', 60),
    requestId: stripHeaderControlsServer(rawCtx.requestId || '', 80)
  };
}

function sanitizeWelcomeQueueItemServer(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const statusRaw = String(src.status || 'pending').trim().toLowerCase();
  const status = statusRaw === 'sent' ? 'sent' : statusRaw === 'failed' ? 'failed' : 'pending';
  const sourceRaw = String(src.source || 'self_register').trim().toLowerCase();
  const allowedSources = new Set([
    'self_register',
    'admin_create',
    'email_verification',
    'membership_request',
    'membership_approved',
    'custom_send'
  ]);
  const source = allowedSources.has(sourceRaw) ? sourceRaw : 'self_register';
  const roleRaw = String(src.role || 'student').trim().toLowerCase();
  const role = roleRaw === 'admin' ? 'admin' : roleRaw === 'teacher' ? 'teacher' : 'student';
  const templateId = sanitizeTemplateIdServer(src.templateId || 'welcome') || 'welcome';
  const builtInDefaults = getDefaultEmailTemplatesServer();
  const fallbackName = builtInDefaults[templateId]?.name || 'Email Notice';
  const templateName = stripHeaderControlsServer(src.templateName || fallbackName, 80) || fallbackName;
  return {
    queueId: stripHeaderControlsServer(src.queueId || '', 128),
    uid: stripHeaderControlsServer(src.uid || '', 128),
    recipientEmail: stripHeaderControlsServer(src.recipientEmail || '', 160).toLowerCase(),
    recipientName: stripHeaderControlsServer(src.recipientName || 'Learner', 80) || 'Learner',
    role,
    templateId,
    templateName,
    source,
    context: sanitizeQueueContextServer(src.context),
    status,
    gmailMessageId: stripHeaderControlsServer(src.gmailMessageId || '', 160),
    errorMessage: stripHeaderControlsServer(src.errorMessage || '', 300),
    createdAt: String(src.createdAt || '').trim().slice(0, 40),
    sentAt: String(src.sentAt || '').trim().slice(0, 40),
    updatedAt: String(src.updatedAt || '').trim().slice(0, 40)
  };
}

function resolveTemplateFromConfigServer(config, templateId) {
  const cfg = sanitizeWelcomeEmailConfigServer(config, config?.updatedBy || '', config, { strict: false });
  const tid = sanitizeTemplateIdServer(templateId || 'welcome') || 'welcome';
  return cfg.templates?.[tid] || cfg.templates?.welcome || getDefaultEmailTemplatesServer().welcome;
}

function enqueueEmailTemplateServer(store, { uid, recipientEmail, recipientName, role, templateId = 'welcome', source = 'self_register', context = {} }) {
  if (!store || !recipientEmail) return null;
  const cfg = sanitizeWelcomeEmailConfigServer(store.welcomeEmailConfig, store.welcomeEmailConfig?.updatedBy || '', store.welcomeEmailConfig);
  const tpl = resolveTemplateFromConfigServer(cfg, templateId);
  if (tpl.enabled === false) return null;
  if (!Array.isArray(store.welcomeEmailQueue)) store.welcomeEmailQueue = [];
  const cleanEmail = String(recipientEmail || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return null;

  const cleanUid = String(uid || '').trim();
  const cleanCtx = sanitizeQueueContextServer(context);
  if (tpl.templateId === 'welcome' && cleanUid) {
    const existing = store.welcomeEmailQueue.find(
      (item) => item && item.uid === cleanUid && (item.templateId || 'welcome') === 'welcome' && (item.status === 'pending' || item.status === 'sent')
    );
    if (existing) return existing;
  } else if ((tpl.templateId === 'membership_request' || tpl.templateId === 'membership_approved') && cleanCtx.requestId) {
    const existingReqMail = store.welcomeEmailQueue.find(
      (item) =>
        item &&
        (item.templateId || 'welcome') === tpl.templateId &&
        item.context?.requestId === cleanCtx.requestId &&
        (item.status === 'pending' || item.status === 'sent')
    );
    if (existingReqMail) return existingReqMail;
  }

  const nowIso = new Date().toISOString();
  const item = sanitizeWelcomeQueueItemServer({
    queueId: `wel_${crypto.randomBytes(8).toString('hex')}`,
    uid: cleanUid,
    recipientEmail: cleanEmail,
    recipientName: String(recipientName || cleanEmail.split('@')[0] || 'Learner'),
    role: normalizeServerRole(role, cleanEmail),
    templateId: tpl.templateId,
    templateName: tpl.name,
    source,
    context: cleanCtx,
    status: 'pending',
    gmailMessageId: '',
    errorMessage: '',
    createdAt: nowIso,
    sentAt: '',
    updatedAt: nowIso
  });
  store.welcomeEmailQueue.unshift(item);
  if (store.welcomeEmailQueue.length > 500) {
    store.welcomeEmailQueue = store.welcomeEmailQueue.slice(0, 500);
  }
  return item;
}

function enqueueWelcomeEmailServer(store, user, source = 'self_register') {
  if (!store || !user || !user.email) return null;
  return enqueueEmailTemplateServer(store, {
    uid: user.uid,
    recipientEmail: user.email,
    recipientName: user.username || String(user.email).split('@')[0] || 'Learner',
    role: user.role,
    templateId: 'welcome',
    source: source === 'admin_create' ? 'admin_create' : 'self_register'
  });
}

function renderWelcomeEmailContentServer(config, recipient, opts = {}) {
  const cfg = sanitizeWelcomeEmailConfigServer(config, config?.updatedBy || '');
  const targetTemplateId = opts.templateId || recipient?.templateId || 'welcome';
  const tpl = resolveTemplateFromConfigServer(cfg, targetTemplateId);
  const recipientName = stripHeaderControlsServer(recipient?.recipientName || recipient?.username || 'Learner', 80) || 'Learner';
  const recipientEmail = stripHeaderControlsServer(recipient?.recipientEmail || recipient?.email || '', 160).toLowerCase();
  const roleWord = recipient?.role === 'teacher' ? 'Teacher' : recipient?.role === 'admin' ? 'Admin' : 'Student';
  const loginUrl = sanitizeHttpUrlServer(tpl.ctaUrl, 'https://www.jiede-edu.com');
  const tempPassword = String(opts.temporaryPassword || '').trim().slice(0, 128);
  const ctx = {
    ...(recipient?.context && typeof recipient.context === 'object' ? recipient.context : {}),
    ...(opts.context && typeof opts.context === 'object' ? opts.context : {})
  };
  const planTitle = stripHeaderControlsServer(ctx.planTitle || 'Membership Plan', 160);
  const amountLabel = stripHeaderControlsServer(ctx.amountLabel || 'See account billing', 60);
  const expiryDate = stripHeaderControlsServer(ctx.expiryDate || 'Active (No expiry set)', 60);
  const requestId = stripHeaderControlsServer(ctx.requestId || '—', 80);
  const verificationCode = stripHeaderControlsServer(opts.verificationCode || ctx.verificationCode || '', 24);
  const verificationLink = sanitizeHttpUrlServer(opts.verificationLink || ctx.verificationLink || '', '');
  const isEmailVerificationTpl = tpl.templateId === 'email_verification';
  const effectiveCtaUrl =
    isEmailVerificationTpl && verificationLink ? verificationLink : loginUrl;
  const effectiveCtaLabel =
    isEmailVerificationTpl && verificationLink && (!tpl.ctaLabel || tpl.ctaLabel === 'Open JiedeEdu' || tpl.ctaLabel === 'Confirm Email Address')
      ? 'Verify Email Address'
      : tpl.ctaLabel;

  const VERIFY_BTN_SENTINEL = '[[__JIEDE_VERIFY_BTN__]]';
  const buildVerifyButtonHtml = (url, label) =>
    `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0 22px;"><tr><td align="center" bgcolor="#b91c1c" style="border-radius:8px; background:#b91c1c;"><a href="${escapeHtmlEmailServer(url)}" target="_blank" rel="noopener" style="display:inline-block; background:#b91c1c; color:#ffffff; text-decoration:none; font-weight:700; font-size:15px; line-height:1.2; padding:13px 26px; border-radius:8px; border:1px solid #b91c1c;">${escapeHtmlEmailServer(label)}</a></td></tr></table>`;

  const applyTokens = (templateStr) =>
    String(templateStr || '')
      .replace(/\{\{\s*name\s*\}\}/gi, recipientName)
      .replace(/\{\{\s*username\s*\}\}/gi, recipientName)
      .replace(/\{\{\s*email\s*\}\}/gi, recipientEmail)
      .replace(/\{\{\s*role\s*\}\}/gi, roleWord)
      .replace(/\{\{\s*planTitle\s*\}\}/gi, planTitle)
      .replace(/\{\{\s*amountLabel\s*\}\}/gi, amountLabel)
      .replace(/\{\{\s*expiryDate\s*\}\}/gi, expiryDate)
      .replace(/\{\{\s*requestId\s*\}\}/gi, requestId)
      .replace(/\{\{\s*verificationCode\s*\}\}/gi, verificationCode)
      .replace(/\{\{\s*verificationLink\s*\}\}/gi, verificationLink || effectiveCtaUrl)
      .replace(/\{\{\s*loginUrl\s*\}\}/gi, effectiveCtaUrl)
      .replace(/\{\{\s*temporaryPassword\s*\}\}/gi, tempPassword);

  const subject = stripHeaderControlsServer(applyTokens(tpl.subject), 180) || `Message from JiedeEdu`;
  let bodyText = applyTokens(tpl.bodyText);
  if (isEmailVerificationTpl && !verificationCode) {
    bodyText = bodyText
      .replace(/^.*Verification Code:\s*$/gim, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  if (tempPassword && !/\{\{\s*temporaryPassword\s*\}\}/i.test(tpl.bodyText)) {
    bodyText += `\n\nTemporary Password: ${tempPassword}\nPlease sign in and update your password inside Account -> Profile & Membership.`;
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

  let paragraphsHtml = '';
  let ctaBlockHtml = '';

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
    htmlBodySource = htmlBodySource
      .replace(/clicking the verification link below/gi, 'clicking the button below')
      .replace(/click the link below to verify your email address:?/gi, 'click the button below to verify your email address:');
    if (verificationLink && htmlBodySource.includes(verificationLink)) {
      htmlBodySource = htmlBodySource.split(verificationLink).join(VERIFY_BTN_SENTINEL);
    }
    let insertedInlineBtn = false;
    const rawBlocks = htmlBodySource.split(/\n{2,}/);
    const renderedBlocks = [];
    for (const block of rawBlocks) {
      const trimmedBlock = block.trim();
      if (!trimmedBlock) continue;
      if (trimmedBlock.includes(VERIFY_BTN_SENTINEL)) {
        const subParts = block.split(VERIFY_BTN_SENTINEL);
        for (let i = 0; i < subParts.length; i++) {
          const piece = subParts[i].trim();
          if (piece) {
            const lines = piece
              .split('\n')
              .map((ln) => escapeHtmlEmailServer(ln))
              .join('<br>');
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
        const lines = block
          .split('\n')
          .map((ln) => escapeHtmlEmailServer(ln))
          .join('<br>');
        renderedBlocks.push(`<p style="margin:0 0 14px; color:#1e293b; font-size:15px; line-height:1.65;">${lines}</p>`);
      }
    }
    if (!insertedInlineBtn) {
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
    ctaBlockHtml = '';
  } else {
    paragraphsHtml = bodyText
      .split(/\n{2,}/)
      .map((block) => {
        const lines = block
          .split('\n')
          .map((ln) => escapeHtmlEmailServer(ln))
          .join('<br>');
        return `<p style="margin:0 0 14px; color:#1e293b; font-size:15px; line-height:1.65;">${lines}</p>`;
      })
      .join('');

    ctaBlockHtml = effectiveCtaLabel
      ? `<div style="margin:24px 0 8px;">
         <a href="${escapeHtmlEmailServer(effectiveCtaUrl)}" style="display:inline-block; background:#b91c1c; color:#ffffff; text-decoration:none; font-weight:700; font-size:14px; padding:12px 22px; border-radius:8px;">
           ${escapeHtmlEmailServer(effectiveCtaLabel)}
         </a>
       </div>`
      : '';
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtmlEmailServer(subject)}</title></head>
<body style="margin:0; padding:24px 12px; background:#f8fafc; font-family:'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;">
  <div style="max-width:560px; margin:0 auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:12px; overflow:hidden;">
    <div style="padding:20px 24px; border-bottom:1px solid #e2e8f0; background:#fff7f5;">
      <div style="font-size:12px; font-weight:700; color:#b91c1c; letter-spacing:0.04em;">${escapeHtmlEmailServer(tpl.senderName)}</div>
      <h1 style="margin:6px 0 0; font-size:20px; line-height:1.35; color:#0f172a;">${escapeHtmlEmailServer(subject)}</h1>
    </div>
    <div style="padding:24px;">
      ${paragraphsHtml}
      ${ctaBlockHtml}
    </div>
    <div style="padding:14px 24px; border-top:1px solid #e2e8f0; background:#f8fafc; font-size:12px; color:#64748b;">
      Sent from ${escapeHtmlEmailServer(WELCOME_SENDER_EMAIL)} · ${escapeHtmlEmailServer(tpl.senderName)}
    </div>
  </div>
</body>
</html>`;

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

function encodeRfc2047Utf8(text) {
  const clean = stripHeaderControlsServer(text, 240);
  if (!clean) return '';
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function buildGmailRawMimeMessage({ fromEmail, fromName, toEmail, subject, text, html }) {
  const safeFromEmail = stripHeaderControlsServer(fromEmail || WELCOME_SENDER_EMAIL, 160);
  const safeToEmail = stripHeaderControlsServer(toEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeToEmail)) {
    throw new Error('Invalid recipient email address.');
  }
  const safeFromName = encodeRfc2047Utf8(fromName || 'JiedeEdu');
  const safeSubject = encodeRfc2047Utf8(subject || 'Welcome to JiedeEdu');
  const boundary = `jiede_alt_${crypto.randomBytes(10).toString('hex')}`;
  const textB64 = Buffer.from(String(text || ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  const htmlB64 = Buffer.from(String(html || ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');

  const mime = [
    `From: ${safeFromName} <${safeFromEmail}>`,
    `To: <${safeToEmail}>`,
    `Subject: ${safeSubject}`,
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

  return Buffer.from(mime, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function verifyGmailOAuthSenderToken(accessToken) {
  const token = String(accessToken || '').trim();
  if (!token) {
    const err = new Error('Missing Gmail authorization token. Please connect jiedeedu@gmail.com first.');
    err.statusCode = 401;
    err.code = 'gmail-token-missing';
    throw err;
  }
  const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` }
  });
  const infoData = await infoRes.json().catch(() => ({}));
  if (!infoRes.ok) {
    const err = new Error('Your jiedeedu@gmail.com Google session expired. Please sign in with Google again.');
    err.statusCode = 401;
    err.code = 'gmail-token-expired';
    throw err;
  }
  const connectedEmail = String(infoData?.email || '').trim().toLowerCase();
  if (connectedEmail !== WELCOME_SENDER_EMAIL) {
    const err = new Error(
      `Connected Google account is ${connectedEmail || 'unknown'}. Please sign in with ${WELCOME_SENDER_EMAIL} to send emails.`
    );
    err.statusCode = 403;
    err.code = 'gmail-wrong-account';
    throw err;
  }
  return connectedEmail;
}

async function sendViaGmailOAuthApi({ accessToken, toEmail, fromName, subject, text, html }) {
  const raw = buildGmailRawMimeMessage({
    fromEmail: WELCOME_SENDER_EMAIL,
    fromName,
    toEmail,
    subject,
    text,
    html
  });
  const gmailRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ raw })
  });
  const gmailJson = await gmailRes.json().catch(() => ({}));
  if (!gmailRes.ok) {
    const errMsg = gmailJson?.error?.message || `Gmail send failed (HTTP ${gmailRes.status}).`;
    const err = new Error(errMsg);
    err.statusCode = gmailRes.status === 401 ? 401 : gmailRes.status >= 400 ? gmailRes.status : 502;
    err.code = gmailRes.status === 401 ? 'gmail-token-expired' : 'gmail-send-failed';
    throw err;
  }
  return {
    messageId: String(gmailJson?.id || ''),
    threadId: String(gmailJson?.threadId || '')
  };
}

async function sendViaAppsScriptRelayServer({ relayUrl, relaySecret, toEmail, fromName, subject, text, html }) {
  const safeUrl = sanitizeAppsScriptRelayUrlServer(relayUrl, true);
  const safeSecret = stripHeaderControlsServer(relaySecret, 200);
  if (!safeUrl || !safeSecret) {
    const err = new Error('Apps Script relay URL and shared secret must be configured first.');
    err.statusCode = 400;
    err.code = 'apps-script-not-configured';
    throw err;
  }
  const safeTo = stripHeaderControlsServer(toEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
    throw new Error('Invalid recipient email address.');
  }
  const res = await fetch(safeUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      secret: safeSecret,
      to: safeTo,
      senderName: stripHeaderControlsServer(fromName || 'JiedeEdu', 80),
      subject: stripHeaderControlsServer(subject || 'Message from JiedeEdu', 180),
      text: String(text || ''),
      html: String(html || ''),
      replyTo: WELCOME_SENDER_EMAIL
    }),
    signal: AbortSignal.timeout(15000)
  });
  const rawText = await res.text().catch(() => '');
  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch (_) {}
  if (!res.ok) {
    throw new Error((parsed && parsed.error) || `Apps Script relay returned HTTP ${res.status}.`);
  }
  if (parsed && parsed.ok === false) {
    throw new Error(parsed.error || 'Apps Script relay rejected the request.');
  }
  return {
    messageId: String((parsed && parsed.id) || `gas_${Date.now()}`)
  };
}

async function sendViaEmailJsServer({
  serviceId,
  templateId,
  templateIdOverride,
  publicKey,
  privateKey,
  toEmail,
  toName,
  fromName,
  subject,
  text,
  html,
  role,
  ctaLabel,
  ctaUrl,
  temporaryPassword,
  templateKey,
  templateName,
  context
}) {
  const safeService = stripHeaderControlsServer(serviceId, 120);
  const safeTemplate = stripHeaderControlsServer(templateIdOverride || templateId, 120);
  const safePublic = stripHeaderControlsServer(publicKey, 160);
  const safePrivate = stripHeaderControlsServer(privateKey, 200);
  if (!safeService || !safeTemplate || !safePublic) {
    const err = new Error('EmailJS Service ID, Template ID, and Public Key must be configured first.');
    err.statusCode = 400;
    err.code = 'emailjs-not-configured';
    throw err;
  }
  const safeTo = stripHeaderControlsServer(toEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
    throw new Error('Invalid recipient email address.');
  }
  const safeToName = stripHeaderControlsServer(toName || safeTo.split('@')[0] || 'Learner', 80) || 'Learner';
  const safeFromName = stripHeaderControlsServer(fromName || 'JiedeEdu', 80) || 'JiedeEdu';
  const safeSubject = stripHeaderControlsServer(subject || 'Message from JiedeEdu', 180) || 'Message from JiedeEdu';
  const ctx = context && typeof context === 'object' ? context : {};

  const payload = {
    service_id: safeService,
    template_id: safeTemplate,
    user_id: safePublic,
    template_params: {
      to_email: safeTo,
      email: safeTo,
      reply_to: WELCOME_SENDER_EMAIL,
      to_name: safeToName,
      name: safeToName,
      sender_name: safeFromName,
      from_name: safeFromName,
      subject: safeSubject,
      message: String(text || ''),
      message_html: String(html || ''),
      role: String(role || 'Student'),
      cta_label: stripHeaderControlsServer(ctaLabel || '', 60),
      cta_url: sanitizeHttpUrlServer(ctaUrl || 'https://www.jiede-edu.com'),
      temporary_password: String(temporaryPassword || '').slice(0, 128),
      template_key: stripHeaderControlsServer(templateKey || 'welcome', 64),
      template_name: stripHeaderControlsServer(templateName || 'Welcome Email', 80),
      plan_title: stripHeaderControlsServer(ctx.planTitle || '', 160),
      amount_label: stripHeaderControlsServer(ctx.amountLabel || '', 60),
      expiry_date: stripHeaderControlsServer(ctx.expiryDate || '', 60),
      request_id: stripHeaderControlsServer(ctx.requestId || '', 80),
      verification_code: stripHeaderControlsServer(ctx.verificationCode || '', 24),
      verification_link: sanitizeHttpUrlServer(ctx.verificationLink || '', '')
    }
  };
  if (safePrivate) {
    payload.accessToken = safePrivate;
  }

  const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  const respText = await res.text().catch(() => '');
  if (!res.ok) {
    const isApiDisabled = /api access is disabled|hybrid api access|non-browser|private key/i.test(respText);
    if (isApiDisabled) {
      const err = new Error(
        'EmailJS rejected the Private Key because non-browser API access is disabled on your EmailJS account. ' +
        'To enable background auto-sending, open https://dashboard.emailjs.com/admin/account/security and enable "Allow EmailJS API for non-browser applications", ' +
        'or click "Remove Saved Key" in Admin Portal to send from the browser without a Private Key.'
      );
      err.statusCode = 403;
      err.code = 'emailjs-api-disabled';
      throw err;
    }
    const err = new Error((respText || `EmailJS returned HTTP ${res.status}.`).slice(0, 260));
    err.statusCode = res.status >= 400 ? res.status : 502;
    err.code = 'emailjs-send-failed';
    throw err;
  }
  return { messageId: `emailjs_${Date.now()}` };
}

async function sendViaBrevoServer({ apiKey, senderEmail, toEmail, toName, fromName, subject, text, html }) {
  const safeKey = stripHeaderControlsServer(apiKey, 240);
  const safeSender = sanitizeOptionalEmailServer(senderEmail || WELCOME_SENDER_EMAIL, '');
  if (!safeKey || !safeSender) {
    const err = new Error('Brevo API Key and verified sender email must be configured first.');
    err.statusCode = 400;
    err.code = 'brevo-not-configured';
    throw err;
  }
  const safeTo = stripHeaderControlsServer(toEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
    throw new Error('Invalid recipient email address.');
  }
  const safeToName = stripHeaderControlsServer(toName || safeTo.split('@')[0] || 'Learner', 80) || 'Learner';
  const safeFromName = stripHeaderControlsServer(fromName || 'JiedeEdu', 80) || 'JiedeEdu';
  const safeSubject = stripHeaderControlsServer(subject || 'Message from JiedeEdu', 180) || 'Message from JiedeEdu';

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
      replyTo: { email: WELCOME_SENDER_EMAIL, name: safeFromName },
      subject: safeSubject,
      textContent: String(text || ''),
      htmlContent: String(html || '')
    }),
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || data?.error || `Brevo API returned HTTP ${res.status}.`);
  }
  return { messageId: String(data?.messageId || `brevo_${Date.now()}`) };
}

async function tryAutoSendWelcomeItemServer(store, queueItem, opts = {}) {
  if (!store || !queueItem || queueItem.status === 'sent') return false;
  const cfg = sanitizeWelcomeEmailConfigServer(store.welcomeEmailConfig, store.welcomeEmailConfig?.updatedBy || '', store.welcomeEmailConfig);
  const tpl = resolveTemplateFromConfigServer(cfg, opts.templateId || queueItem.templateId || 'welcome');
  if (tpl.enabled === false || cfg.deliveryMode === 'gmail_oauth' || tpl.autoSend === false) {
    return false;
  }

  const relay = getEffectiveAppsScriptRelayServer(cfg);
  const emailjs = getEffectiveEmailJsServer(cfg);
  const brevo = getEffectiveBrevoServer(cfg);
  if (cfg.deliveryMode === 'emailjs' && !emailjs.configured) return false;
  if (cfg.deliveryMode === 'brevo' && !brevo.configured) return false;
  if (cfg.deliveryMode === 'apps_script' && !relay.configured) return false;

  const nowIso = new Date().toISOString();
  try {
    const rendered = renderWelcomeEmailContentServer(cfg, queueItem, {
      templateId: tpl.templateId,
      temporaryPassword: opts.temporaryPassword || '',
      verificationCode: opts.verificationCode || '',
      verificationLink: opts.verificationLink || '',
      context: opts.context || {}
    });
    let sent;
    if (cfg.deliveryMode === 'emailjs') {
      sent = await sendViaEmailJsServer({
        serviceId: emailjs.serviceId,
        templateId: emailjs.templateId,
        templateIdOverride: rendered.emailjsTemplateIdOverride,
        publicKey: emailjs.publicKey,
        privateKey: emailjs.privateKey,
        toEmail: queueItem.recipientEmail,
        toName: queueItem.recipientName,
        fromName: rendered.senderName,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        role: queueItem.role,
        ctaLabel: rendered.ctaLabel,
        ctaUrl: rendered.ctaUrl,
        temporaryPassword: opts.temporaryPassword || '',
        templateKey: rendered.templateId,
        templateName: rendered.templateName,
        context: rendered.context
      });
    } else if (cfg.deliveryMode === 'brevo') {
      sent = await sendViaBrevoServer({
        apiKey: brevo.apiKey,
        senderEmail: brevo.senderEmail,
        toEmail: queueItem.recipientEmail,
        toName: queueItem.recipientName,
        fromName: rendered.senderName,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html
      });
    } else {
      sent = await sendViaAppsScriptRelayServer({
        relayUrl: relay.url,
        relaySecret: relay.secret,
        toEmail: queueItem.recipientEmail,
        fromName: rendered.senderName,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html
      });
    }
    queueItem.status = 'sent';
    queueItem.gmailMessageId = sent.messageId;
    queueItem.errorMessage = '';
    queueItem.sentAt = nowIso;
    queueItem.updatedAt = nowIso;
    writeAuthStore(store, { skipAsyncGitHub: true });
    return true;
  } catch (err) {
    queueItem.status = 'failed';
    queueItem.errorMessage = stripHeaderControlsServer(err?.message || 'Email auto-send failed.', 300);
    queueItem.updatedAt = nowIso;
    writeAuthStore(store, { skipAsyncGitHub: true });
    return false;
  }
}

// Ensure local upload and canonical direct asset directories exist
const UPLOADS_ROOT = path.join(__dirname, 'assets', 'uploads');
const UPLOAD_SUBDIRS = {
  images: path.join(UPLOADS_ROOT, 'images'),
  videos: path.join(UPLOADS_ROOT, 'videos'),
  audio: path.join(UPLOADS_ROOT, 'audio'),
  documents: path.join(UPLOADS_ROOT, 'documents')
};
const DIRECT_ASSET_SUBDIRS = {
  images: path.join(__dirname, 'assets', 'images'),
  videos: path.join(__dirname, 'assets', 'video'),
  audio: path.join(__dirname, 'assets', 'audio'),
  documents: path.join(__dirname, 'assets', 'documents')
};
const MEDIA_BUCKET_PUBLIC_FOLDER = {
  images: 'images',
  videos: 'video',
  audio: 'audio',
  documents: 'documents'
};
for (const dir of [...Object.values(UPLOAD_SUBDIRS), ...Object.values(DIRECT_ASSET_SUBDIRS)]) {
  fs.mkdirSync(dir, { recursive: true });
}

const DEFAULT_LEARNING_RANKS = [
  { id: 'starter', name: 'Starter', chineseName: '入门者', xpRequired: 0, icon: '🌱' },
  { id: 'beginner', name: 'Beginner', chineseName: '初学者', xpRequired: 100, icon: '📘' },
  { id: 'steady-learner', name: 'Steady Learner', chineseName: '稳步学者', xpRequired: 300, icon: '🌿' },
  { id: 'rising-speaker', name: 'Rising Speaker', chineseName: '口语新星', xpRequired: 600, icon: '🗣️' },
  { id: 'mandarin-pro', name: 'Mandarin Pro', chineseName: '中文达人', xpRequired: 1000, icon: '👑' }
];

const SITE_CONFIG_PATH = path.join(__dirname, 'data', 'site-config.json');
const REVIEWS_PATH = path.join(__dirname, 'data', 'reviews.json');
const DEFAULT_SITE_CONFIG = {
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
  storiesLabel: 'Interactive Reading',
  storiesTitle: 'Featured Stories',
  storiesSubtitle:
    'Explore illustrated Mandarin stories with native narration, sentence-by-sentence pinyin, key vocabulary, and comprehension exercises.',
  reelsLabel: 'Bite-Sized Video Immersion',
  reelsTitle: 'Short Reels',
  reelsSubtitle:
    'Watch bite-sized vertical video reels and cultural shorts with quad-language subtitles in Hanzi, Pinyin, English, and Myanmar.',
  gamesLabel: 'Interactive Practice',
  gamesTitle: 'Play & Practice Games',
  gamesSubtitle:
    'Reinforce your Chinese tones, character recognition, and rapid recall through interactive gameplay.',
  lessonsLabel: 'Structured HSK Curriculum',
  lessonsTitle: 'Mandarin Courses & Lessons',
  lessonsSubtitle:
    'Study step by step with HSK 2 and custom courses featuring video lessons, 5 interactive exercise types, and stroke writing.',
  lessonsBadge: 'HSK 2 • Structured Course',
  lessonsCardTitle: 'Explore HSK 2 Courses & Lessons',
  lessonsCardSubtitle: '系统汉语课程 • Video, Exercises & Stroke Order',
  lessonsCardDesc:
    'Browse structured HSK 2 lessons in our learning workspace. Practice listening, picture matching, pinyin character writing, and speaking.',
  lessonsBullets: [
    'HSK 2 conversational and grammar curriculum',
    '5 interactive exercise formats including Pinyin character writing',
    'Unlock individual lessons or the full HSK 2 course in Kyat'
  ],
  lessonsCta: 'Go to Lessons →',
  courses: ['HSK 2'],
  coursePrices: {
    'HSK 2': 280000
  },
  coursePracticePrices: {
    'HSK 2': 200000
  },
  courseIntroVideos: {},
  hiddenCourses: [],
  lessonPrice: 75000,
  practicePrice: 55000,
  learningRanks: DEFAULT_LEARNING_RANKS.map((r) => ({ ...r })),
  contactEmail: 'jiedeedu@gmail.com',
  contactPhone: '+95 9 773 914 087',
  contactTelegram: '+95 9 773 914 087',
  contactViber: '+95 9 773 914 087',
  footerDescription:
    '杰德浯玉 — 用短片、故事、词汇和互动游戏，轻松快乐学中文。\nJiede Education — Learn Chinese step by step through short reels, stories, vocabulary, and interactive games.\nJiede Education — တိုတောင်းသော ဗီဒီယိုများ၊ ပုံပြင်များ၊ ဝေါဟာရများနှင့် ဂိမ်းများဖြင့် တရုတ်စာကို လွယ်ကူပျော်ရွှင်စွာ လေ့လာပါ။',
  footerCopyright: '© 2026 JiedeEdu. All rights reserved. Practical Chinese Learning.',
  featuredReelIds: ['cny_01', 'daily_01', 'kids_01'],
  featuredStoryIds: ['lesson-01', 'lesson-02'],
  featuredGameIds: ['game-01'],
  subjects: [
    {
      id: 'chinese',
      name: 'Chinese',
      nativeGlyph: '汉语',
      subtitle: 'Mandarin · HSK Courses',
      description: 'Structured video lessons, listening and reading quizzes, pinyin writing, stroke order, and speaking practice.',
      status: 'active',
      hidden: false,
      order: 1
    },
    {
      id: 'english',
      name: 'English',
      nativeGlyph: 'Aa',
      subtitle: 'Grammar & Everyday Speaking',
      description: 'Guided English foundations, real-world conversations, vocabulary, and listening practice.',
      status: 'coming_soon',
      hidden: false,
      order: 2
    },
    {
      id: 'maths',
      name: 'Maths',
      nativeGlyph: '∑',
      subtitle: 'Core Foundations & Problem Solving',
      description: 'Step-by-step arithmetic, algebra, geometry, and interactive problem-solving practice.',
      status: 'coming_soon',
      hidden: false,
      order: 3
    },
    {
      id: 'thai',
      name: 'Thai',
      nativeGlyph: 'ไทย',
      subtitle: 'Thai Script & Conversation',
      description: 'Read Thai script confidently and practice essential tones, greetings, and everyday phrases.',
      status: 'coming_soon',
      hidden: false,
      order: 4
    },
    {
      id: 'japanese',
      name: 'Japanese',
      nativeGlyph: 'あ',
      subtitle: 'Kana, Kanji & JLPT Prep',
      description: 'Learn Hiragana, Katakana, daily conversation patterns, and structured JLPT study paths.',
      status: 'coming_soon',
      hidden: false,
      order: 5
    }
  ],
  courseSubjects: {},
  inactivityTimeoutMinutes: 60,
  workerApiBaseUrl: ''
};

// Enable CORS, Cross-Origin Resource Sharing for assets, and preflight handling
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, Range, X-Admin-Uid, X-User-Uid, X-Admin-Password-Hash, X-Gmail-Authorization, X-Gmail-Access-Token');
  res.header('Access-Control-Max-Age', '86400');
  res.header('Cross-Origin-Resource-Policy', 'cross-origin');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

const jsonParser = express.json({ limit: '15mb' });

function sanitizeSkillProgressServer(rawSkillMap) {
  const out = {};
  if (!rawSkillMap || typeof rawSkillMap !== 'object' || Array.isArray(rawSkillMap)) {
    return out;
  }
  const skillKeys = ['listening', 'reading', 'writing', 'speaking'];
  const validTabs = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
  const entries = Object.entries(rawSkillMap).slice(0, 100);
  for (const [rawLessonId, rawEntry] of entries) {
    const cleanLessonId = String(rawLessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLessonId || !rawEntry || typeof rawEntry !== 'object') continue;
    const lessonObj = {};
    for (const sk of skillKeys) {
      const src = rawEntry[sk];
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
    if (rawEntry.tabProgress && typeof rawEntry.tabProgress === 'object' && !Array.isArray(rawEntry.tabProgress)) {
      const normalizedTp = normalizeServerLessonProgressEntry(rawEntry.tabProgress);
      if (normalizedTp) {
        lessonObj.tabProgress = normalizedTp;
      }
    }
    if (Object.keys(lessonObj).length > 0) {
      out[cleanLessonId] = lessonObj;
    }
  }
  return out;
}

function sanitizeMissedItemsServer(rawList) {
  if (!Array.isArray(rawList)) return [];
  const byKey = new Map();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const text = String(item.text || '').trim().slice(0, 120);
    if (!text) continue;
    const skill = ['listening', 'reading', 'writing', 'speaking'].includes(String(item.skill || '').toLowerCase())
      ? String(item.skill).toLowerCase()
      : 'reading';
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
  return Array.from(byKey.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 80);
}

function sanitizeProgressInput(raw, uid) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const cleanDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : '');
  const cleanTime = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '').trim()) ? String(v).trim() : '18:00');
  const streakDates = Array.isArray(input.streakDates)
    ? Array.from(new Set(input.streakDates.map((d) => cleanDate(d)).filter(Boolean))).slice(-366)
    : [];
  const completedByKey = new Map();
  if (Array.isArray(input.completedLessonIds)) {
    for (const rawId of input.completedLessonIds) {
      const cleanId = String(rawId || '').trim().slice(0, 128);
      if (!cleanId) continue;
      const key = normalizeLessonIdKeyServer(cleanId);
      if (key && !completedByKey.has(key)) {
        completedByKey.set(key, cleanId);
      }
    }
  }
  const completedLessonIds = Array.from(completedByKey.values()).slice(-200);
  const currentStreak = Math.min(10000, Math.max(0, Math.round(Number(input.currentStreak) || 0)));
  const bestStreak = Math.min(10000, Math.max(currentStreak, Math.round(Number(input.bestStreak) || 0)));
  return {
    uid: String(uid),
    currentStreak,
    bestStreak,
    lastCompletedDate: cleanDate(input.lastCompletedDate),
    streakDates,
    completedLessonIds,
    reminderEnabled: input.reminderEnabled !== false,
    reminderTime: cleanTime(input.reminderTime),
    lastNotifiedDate: cleanDate(input.lastNotifiedDate),
    skillProgress: sanitizeSkillProgressServer(input.skillProgress),
    missedItems: sanitizeMissedItemsServer(input.missedItems),
    updatedAt: new Date().toISOString()
  };
}

function buildSessionResponse(store, user, token) {
  const pubUser = sanitizeUserPublic(user);
  const isAdmin = pubUser.role === 'admin';
  const myRequests = (store.subscriptionRequests || [])
    .filter((r) => r.userId === pubUser.uid)
    .sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));

  const baseProgress =
    store.userProgress && store.userProgress[pubUser.uid]
      ? { ...store.userProgress[pubUser.uid] }
      : { ...sanitizeProgressInput(null, pubUser.uid), updatedAt: '' };
  const derivedLp = deriveServerLessonProgressMap(user, baseProgress);
  pubUser.lessonProgressJson = serializeServerLessonProgressMap(derivedLp);
  pubUser.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsServer(
    store.subscriptionRequests || [],
    pubUser.uid
  );
  const userProgress = {
    ...baseProgress,
    skillProgress: hydrateSkillProgressWithLessonProgressServer(baseProgress.skillProgress, derivedLp)
  };

  const activeRec =
    store.activeSessions && store.activeSessions[pubUser.uid] && isActiveSessionRecordFresh(store.activeSessions[pubUser.uid])
      ? {
          sessionId: String(store.activeSessions[pubUser.uid].sessionId || ''),
          deviceId: String(store.activeSessions[pubUser.uid].deviceId || ''),
          deviceName: String(store.activeSessions[pubUser.uid].deviceName || ''),
          browserName: String(store.activeSessions[pubUser.uid].browserName || ''),
          loggedInAt: String(store.activeSessions[pubUser.uid].loggedInAt || '')
        }
      : null;

  const payload = {
    success: true,
    user: {
      uid: pubUser.uid,
      email: pubUser.email,
      displayName: pubUser.username,
      role: pubUser.role,
      mustChangePassword: pubUser.mustChangePassword
    },
    profile: pubUser,
    userProgress,
    myRequests,
    activeSession: activeRec,
    lessonCatalog: store.lessonCatalog || {},
    adminClaimed: isAdminClaimed(store),
    smtpConfigured: isSmtpConfigured()
  };
  if (token) {
    payload.token = token;
  }
  if (isAdmin) {
    payload.allRequests = [...(store.subscriptionRequests || [])].sort(
      (a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || '')
    );
    payload.allUsers = Object.values(store.users || {})
      .map((u) => {
        const clean = sanitizeUserPublic(u);
        clean.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsServer(
          store.subscriptionRequests || [],
          clean.uid
        );
        return clean;
      })
      .sort((a, b) => (a.username || '').localeCompare(b.username || ''));
    payload.allProgress = store.userProgress || {};
    payload.rbac = resolveUserRbacServer(user);
  }
  return payload;
}

function resolveUserFromAdminHashHeader(req) {
  const adminHash = String(req.headers['x-admin-password-hash'] || '').trim();
  if (!adminHash || !/^sha256\$[^$]+\$[a-f0-9]{64}$/i.test(adminHash)) return null;
  const store = readAuthStore();
  const adm = findUserByEmail(store, ADMIN_EMAIL.toLowerCase());
  if (adm && adm.passwordHash && String(adm.passwordHash).toLowerCase() === adminHash.toLowerCase()) {
    return adm;
  }
  return null;
}

// Authenticated User Middleware (HMAC-SHA256 Bearer token + active user lookup)
function requireAuthToken(req, res, next) {
  try {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.startsWith('Bearer ') || !authHeader.slice(7).trim()) {
      const hashAdm = resolveUserFromAdminHashHeader(req);
      if (hashAdm) {
        req.authDecoded = { uid: hashAdm.uid, email: hashAdm.email, role: hashAdm.role || 'admin' };
        req.authUser = hashAdm;
        return next();
      }
      return res.status(401).json({ success: false, error: 'Please sign in first.' });
    }
    const token = authHeader.slice(7).trim();
    const decoded = verifyAuthToken(token);
    const store = readAuthStore();
    const user = store.users[decoded.uid];
    if (!user) {
      return res.status(401).json({ success: false, error: 'Account no longer exists. Please sign in again.' });
    }
    if (normalizeAccountStatusServer(user.accountStatus, user.email) === 'inactive') {
      return res.status(403).json({ success: false, code: 'account-inactive', error: ACCOUNT_DISABLED_MSG });
    }
    if (isSingleDeviceEnforcedRoleServer(user)) {
      const activeRec = store.activeSessions && store.activeSessions[user.uid];
      if (isActiveSessionRecordFresh(activeRec) && (!decoded.sid || activeRec.sessionId !== decoded.sid)) {
        return res.status(401).json({
          success: false,
          code: 'session-superseded',
          error: 'Your account was signed in on another browser or device.',
          activeSession: {
            deviceName: String(activeRec.deviceName || 'Another device'),
            browserName: String(activeRec.browserName || 'Another browser'),
            loggedInAt: String(activeRec.loggedInAt || activeRec.updatedAt || '')
          }
        });
      }
    }
    req.authDecoded = decoded;
    req.authUser = user;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, error: err.message || 'Invalid or expired session.' });
  }
}

// Admin Authentication Middleware (Bearer token + verified admin role in store)
function requireAdminToken(req, res, next) {
  const tryHashFallback = () => {
    const hashAdm = resolveUserFromAdminHashHeader(req);
    if (hashAdm) {
      req.authDecoded = { uid: hashAdm.uid, email: hashAdm.email, role: 'admin' };
      req.authUser = hashAdm;
      req.adminUser = hashAdm;
      return true;
    }
    return false;
  };
  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.startsWith('Bearer ') || !authHeader.slice(7).trim()) {
    if (tryHashFallback()) return next();
    return res.status(401).json({ success: false, error: 'Please sign in as an administrator first.' });
  }
  const token = authHeader.slice(7).trim();
  try {
    const decoded = verifyAuthToken(token);
    const store = readAuthStore();
    const user = store.users[decoded.uid];
    if (!user) {
      if (tryHashFallback()) return next();
      return res.status(401).json({ success: false, error: 'Account no longer exists. Please sign in again.' });
    }
    if (normalizeAccountStatusServer(user.accountStatus, user.email) === 'inactive') {
      return res.status(403).json({ success: false, code: 'account-inactive', error: ACCOUNT_DISABLED_MSG });
    }
    const email = String(user.email || '').trim().toLowerCase();
    if (user.role !== 'admin' && email !== ADMIN_EMAIL.toLowerCase()) {
      return res.status(403).json({ success: false, error: 'Administrator privileges required.' });
    }
    req.authDecoded = decoded;
    req.authUser = user;
    req.adminUser = user;
    return next();
  } catch (err) {
    if (tryHashFallback()) return next();
    return res.status(401).json({ success: false, error: err.message || 'Invalid or expired session.' });
  }
}

// --- RBAC Store & Middleware (Preview Server Mirror) ---
const RBAC_CONFIG_PATH = path.join(__dirname, 'data', 'rbac-config.json');
const RBAC_ACTION_LABELS_SERVER = {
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
const RBAC_MODULE_CATALOG_SERVER = [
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

const MEDIA_UPLOAD_PERMISSIONS_SERVER = [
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

const MEDIA_LIBRARY_VIEW_PERMISSIONS_SERVER = [
  ...MEDIA_UPLOAD_PERMISSIONS_SERVER,
  ['home', 'view'],
  ['reels', 'view'],
  ['lessons', 'view'],
  ['stories', 'view'],
  ['games', 'view'],
  ['mockExams', 'view'],
  ['connection', 'view'],
  ['connection', 'manageStorage']
];

function buildFullPermissionsMapServer() {
  const perms = {};
  RBAC_MODULE_CATALOG_SERVER.forEach((mod) => { perms[mod.key] = mod.actions.slice(); });
  return perms;
}
function buildDefaultSystemAdminPermissionsServer() {
  const perms = {};
  RBAC_MODULE_CATALOG_SERVER.forEach((mod) => {
    if (mod.key === 'pricing') return;
    if (mod.key === 'connection') {
      perms[mod.key] = mod.actions.filter((a) => a !== 'manageStorage' && a !== 'exportBackup');
      return;
    }
    perms[mod.key] = mod.actions.slice();
  });
  return perms;
}
function sanitizePermissionsMapServer(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  RBAC_MODULE_CATALOG_SERVER.forEach((mod) => {
    const allowed = new Set(mod.actions);
    const modVal = raw[mod.key];
    let rawActions = [];
    if (Array.isArray(modVal)) {
      rawActions = modVal.map((a) => String(a || '').trim());
    } else if (modVal && typeof modVal === 'object') {
      rawActions = Object.entries(modVal)
        .filter(([, enabled]) => enabled === true || enabled === 1 || enabled === 'true')
        .map(([actionKey]) => String(actionKey || '').trim());
    }
    const clean = Array.from(new Set(rawActions.filter((a) => allowed.has(a))));
    if (mod.key === 'pricing' && clean.includes('editMargins') && !clean.includes('viewMargins')) {
      clean.push('viewMargins');
    }
    if (clean.length > 0 && !clean.includes('view') && allowed.has('view')) clean.unshift('view');
    if (clean.length > 0) out[mod.key] = clean;
  });
  return out;
}
function buildDefaultRbacConfigServer() {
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
        permissions: sanitizePermissionsMapServer({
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
        permissions: sanitizePermissionsMapServer({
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
        permissions: sanitizePermissionsMapServer({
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
        permissions: buildDefaultSystemAdminPermissionsServer(),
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
function normalizeRbacConfigServer(raw) {
  const def = buildDefaultRbacConfigServer();
  if (!raw || typeof raw !== 'object') return def;
  const departments = Array.isArray(raw.departments) && raw.departments.length
    ? raw.departments.map((d) => ({
        id: String(d?.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
        name: String(d?.name || '').trim().slice(0, 80),
        description: String(d?.description || '').trim().slice(0, 240),
        isDefault: Boolean(d?.isDefault),
        createdAt: String(d?.createdAt || def.updatedAt),
        updatedAt: String(d?.updatedAt || def.updatedAt)
      })).filter((d) => d.id && d.name)
    : def.departments;
  const validDeptIds = new Set(departments.map((d) => d.id));
  const fallbackDeptId = departments[0]?.id || 'dept_it';
  const roles = Array.isArray(raw.roles) && raw.roles.length
    ? raw.roles.map((r) => ({
        id: String(r?.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
        name: String(r?.name || '').trim().slice(0, 80),
        departmentId: validDeptIds.has(String(r?.departmentId || '')) ? String(r.departmentId) : fallbackDeptId,
        description: String(r?.description || '').trim().slice(0, 240),
        permissions: sanitizePermissionsMapServer(r?.permissions),
        isDefault: Boolean(r?.isDefault),
        createdAt: String(r?.createdAt || def.updatedAt),
        updatedAt: String(r?.updatedAt || def.updatedAt)
      })).filter((r) => r.id && r.name)
    : def.roles;
  const validRoleIds = new Set(roles.map((r) => r.id));
  const assignments = {};
  if (raw.assignments && typeof raw.assignments === 'object' && !Array.isArray(raw.assignments)) {
    Object.entries(raw.assignments).forEach(([uid, rId]) => {
      const cleanUid = String(uid || '').trim();
      const cleanRoleId = String(rId || '').trim();
      if (cleanUid && validRoleIds.has(cleanRoleId)) assignments[cleanUid] = cleanRoleId;
    });
  }
  return { version: 1, departments, roles, assignments, updatedAt: String(raw.updatedAt || def.updatedAt), updatedBy: String(raw.updatedBy || 'system') };
}
function readRbacConfigServer() {
  try {
    if (fs.existsSync(RBAC_CONFIG_PATH)) {
      return normalizeRbacConfigServer(JSON.parse(fs.readFileSync(RBAC_CONFIG_PATH, 'utf8')));
    }
  } catch {}
  const seeded = buildDefaultRbacConfigServer();
  try {
    fs.mkdirSync(path.dirname(RBAC_CONFIG_PATH), { recursive: true });
    fs.writeFileSync(RBAC_CONFIG_PATH, JSON.stringify(seeded, null, 2), 'utf8');
  } catch {}
  return seeded;
}
function writeRbacConfigServer(cfg) {
  const normalized = normalizeRbacConfigServer(cfg);
  fs.mkdirSync(path.dirname(RBAC_CONFIG_PATH), { recursive: true });
  const tmpPath = `${RBAC_CONFIG_PATH}.tmp.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8');
  fs.renameSync(tmpPath, RBAC_CONFIG_PATH);
  return normalized;
}
function resolveUserRbacServer(user) {
  const email = String(user?.email || '').trim().toLowerCase();
  const uid = String(user?.uid || '').trim();
  if (email === ADMIN_EMAIL.toLowerCase() || email === 'syndkyaw@gmail.com') {
    return {
      isSuperAdmin: true,
      isDefaultFallback: false,
      roleId: 'super_admin',
      roleName: 'Super Admin (Owner)',
      departmentId: 'dept_it',
      departmentName: 'System & IT Administration',
      permissions: buildFullPermissionsMapServer()
    };
  }
  const cfg = readRbacConfigServer();
  const assignedRoleId = uid ? cfg.assignments[uid] || '' : '';
  let role = assignedRoleId ? cfg.roles.find((r) => r.id === assignedRoleId) : null;
  let isDefaultFallback = false;
  if (!role && !assignedRoleId) {
    role = cfg.roles.find((r) => r.id === 'role_system_admin') || null;
    isDefaultFallback = Boolean(role);
  }
  if (!role) {
    return { isSuperAdmin: false, isDefaultFallback: false, roleId: '', roleName: 'No Role Assigned', departmentId: '', departmentName: '', permissions: {} };
  }
  const dept = cfg.departments.find((d) => d.id === role.departmentId);
  return {
    isSuperAdmin: false,
    isDefaultFallback,
    roleId: role.id,
    roleName: role.name,
    departmentId: role.departmentId,
    departmentName: dept ? dept.name : '',
    permissions: role.permissions
  };
}
function hasRbacPermissionServer(rbac, modKey, actionKey) {
  if (!rbac) return false;
  if (rbac.isSuperAdmin) return true;
  return Array.isArray(rbac.permissions?.[modKey]) && rbac.permissions[modKey].includes(actionKey);
}
function isSiteConfigFieldAllowedForRbacServer(fieldKey, rbac) {
  if (!rbac) return false;
  if (rbac.isSuperAdmin) return true;
  if (
    fieldKey === 'pricingChart' ||
    fieldKey === 'lessonPrice' ||
    fieldKey === 'practicePrice' ||
    fieldKey === 'coursePrices' ||
    fieldKey === 'coursePracticePrices'
  ) {
    return hasRbacPermissionServer(rbac, 'pricing', 'edit');
  }
  if (fieldKey === 'learningRanks') {
    return (
      hasRbacPermissionServer(rbac, 'ranks', 'create') ||
      hasRbacPermissionServer(rbac, 'ranks', 'edit') ||
      hasRbacPermissionServer(rbac, 'ranks', 'delete')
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
    return hasRbacPermissionServer(rbac, 'lessons', 'manageCourses');
  }
  if (fieldKey === 'reelCategories') {
    return (
      hasRbacPermissionServer(rbac, 'reels', 'create') ||
      hasRbacPermissionServer(rbac, 'reels', 'edit') ||
      hasRbacPermissionServer(rbac, 'reels', 'delete')
    );
  }
  if (fieldKey === 'inactivityTimeoutMinutes' || fieldKey === 'sessionTimeoutMinutes') {
    return hasRbacPermissionServer(rbac, 'users', 'edit');
  }
  if (
    fieldKey === 'siteLogoUrl' ||
    fieldKey === 'heroBannerUrl' ||
    fieldKey === 'heroImageUrl' ||
    fieldKey === 'contactBannerUrl'
  ) {
    return hasRbacPermissionServer(rbac, 'home', 'edit') || hasRbacPermissionServer(rbac, 'home', 'uploadMedia');
  }
  if (fieldKey === 'updatedAt' || fieldKey === '_pendingServerSync' || fieldKey === '_savedLocallyOnly') {
    return true;
  }
  return hasRbacPermissionServer(rbac, 'home', 'edit');
}
function requireAdminPermission(modKey, actionKey) {
  return (req, res, next) => {
    requireAdminToken(req, res, () => {
      const rbac = resolveUserRbacServer(req.adminUser);
      req.adminRbac = rbac;
      if (!hasRbacPermissionServer(rbac, modKey, actionKey)) {
        return res.status(403).json({ success: false, code: 'permission-denied', error: `Permission denied: missing "${modKey}.${actionKey}" access.` });
      }
      return next();
    });
  };
}
function requireAdminAnyPermission(checks) {
  return (req, res, next) => {
    requireAdminToken(req, res, () => {
      const rbac = resolveUserRbacServer(req.adminUser);
      req.adminRbac = rbac;
      if (!checks.some(([m, a]) => hasRbacPermissionServer(rbac, m, a))) {
        return res.status(403).json({ success: false, code: 'permission-denied', error: 'Permission denied for this admin action.' });
      }
      return next();
    });
  };
}
function requireTeacherOrAdminPermission(modKey, actionKey) {
  return (req, res, next) => {
    requireTeacherOrAdminToken(req, res, () => {
      const user = req.authUser;
      const email = String(user?.email || '').trim().toLowerCase();
      const isAdmin = user?.role === 'admin' || email === ADMIN_EMAIL.toLowerCase();
      if (!isAdmin) return next();
      const rbac = resolveUserRbacServer(user);
      req.adminRbac = rbac;
      if (!hasRbacPermissionServer(rbac, modKey, actionKey)) {
        return res.status(403).json({ success: false, code: 'permission-denied', error: `Permission denied: missing "${modKey}.${actionKey}" access.` });
      }
      return next();
    });
  };
}
function requireTeacherOrAdminAnyPermission(checks) {
  return (req, res, next) => {
    requireTeacherOrAdminToken(req, res, () => {
      const user = req.authUser;
      const email = String(user?.email || '').trim().toLowerCase();
      const isAdmin = user?.role === 'admin' || email === ADMIN_EMAIL.toLowerCase();
      if (!isAdmin) return next();
      const rbac = resolveUserRbacServer(user);
      req.adminRbac = rbac;
      if (!checks.some(([m, a]) => hasRbacPermissionServer(rbac, m, a))) {
        return res.status(403).json({ success: false, code: 'permission-denied', error: 'Permission denied for this admin action.' });
      }
      return next();
    });
  };
}


// Teacher or Admin Authentication Middleware
function requireTeacherOrAdminToken(req, res, next) {
  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.startsWith('Bearer ') || !authHeader.slice(7).trim()) {
    const hashAdm = resolveUserFromAdminHashHeader(req);
    if (hashAdm) {
      req.authDecoded = { uid: hashAdm.uid, email: hashAdm.email, role: 'admin' };
      req.authUser = hashAdm;
      return next();
    }
    return res.status(401).json({ success: false, error: 'Please sign in with a Teacher or Administrator account first.' });
  }
  const token = authHeader.slice(7).trim();
  try {
    const decoded = verifyAuthToken(token);
    const store = readAuthStore();
    const user = store.users[decoded.uid];
    if (!user) {
      return res.status(401).json({ success: false, error: 'Account no longer exists. Please sign in again.' });
    }
    if (normalizeAccountStatusServer(user.accountStatus, user.email) === 'inactive') {
      return res.status(403).json({ success: false, code: 'account-inactive', error: ACCOUNT_DISABLED_MSG });
    }
    const resolvedRole = normalizeServerRole(user.role, user.email);
    if (resolvedRole !== 'admin' && resolvedRole !== 'teacher') {
      return res.status(403).json({ success: false, error: 'Teacher or Administrator privileges required.' });
    }
    req.authDecoded = { ...decoded, role: resolvedRole };
    req.authUser = { ...user, role: resolvedRole };
    return next();
  } catch (err) {
    return res.status(401).json({ success: false, error: err.message || 'Invalid or expired session.' });
  }
}

// Helper to parse workbooks
function parseWorkbookFile(excelPath, missingMessage) {
  if (!fs.existsSync(excelPath)) {
    throw new Error(missingMessage);
  }
  const fileBuffer = fs.readFileSync(excelPath);
  const workbook = XLSX.read(fileBuffer, { type: 'buffer' });
  const sheets = {};
  // Never fall back to filesystem mtime — container clones and restarts reset mtime,
  // which would fabricate a fake newer timestamp on stale workspace Excel workbooks.
  let updatedAt = '';
  for (const sheetName of workbook.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
    if (String(sheetName).toLowerCase() === '_meta') {
      const tsRow = rows.find((r) => String(r?.key || '').trim().toLowerCase() === 'updatedat');
      if (tsRow && tsRow.value) updatedAt = String(tsRow.value).trim();
      continue;
    }
    sheets[sheetName] = rows;
  }
  return {
    sheetNames: workbook.SheetNames.filter((n) => String(n).toLowerCase() !== '_meta'),
    updatedAt,
    sheets
  };
}

function parseLessonsWorkbook() {
  return parseWorkbookFile(path.join(__dirname, 'data', 'lessons.xlsx'), 'data/lessons.xlsx not found');
}

function parseStoriesWorkbook() {
  return parseWorkbookFile(path.join(__dirname, 'data', 'stories.xlsx'), 'data/stories.xlsx not found');
}

function parseReelsStoriesWorkbook() {
  return parseWorkbookFile(path.join(__dirname, 'data', 'reels_stories.xlsx'), 'data/reels_stories.xlsx not found');
}

const DEFAULT_SHEET_HEADERS = {
  Lessons: [
    'id', 'course', 'category', 'categoryKey', 'categoryNum', 'title',
    'chineseTitle', 'pinyin', 'meaning', 'level', 'description',
    'videoUrl', 'videosJson', 'posterUrl', 'fullAudio', 'keywords', 'pdfUrl', 'pdfsJson', 'accessType', 'price', 'practicePrice', 'xp', 'showInLessonPage'
  ],
  Story: ['lessonId', 'order', 'chinese', 'pinyin', 'english', 'image', 'audio', 'audioVoice'],
  Vocabulary: ['lessonId', 'order', 'character', 'pinyin', 'meaning', 'audio', 'audioVoice'],
  Writing: [
    'lessonId', 'order', 'character', 'pinyin', 'meaning', 'strokeCount',
    'radical', 'strokeAnimationUrl', 'svgPath', 'strokeOrderSteps'
  ],
  Exercises: [
    'lessonId', 'order', 'type', 'groupId', 'groupTitle', 'pinyin', 'question', 'imageUrl', 'videoUrl', 'audioUrl', 'audioText', 'audioVoice',
    'optionA', 'optionB', 'optionC', 'optionD', 'optionE',
    'optionAImage', 'optionBImage', 'optionCImage', 'optionDImage', 'optionEImage',
    'answer', 'explanation'
  ],
  Games: ['id', 'order', 'title', 'category', 'badge', 'description', 'embed_code', 'embed_url', 'width', 'height', 'active'],
  Pronunciation: ['lessonId', 'order', 'chinese', 'pinyin', 'meaning', 'focus', 'audioUrl', 'audioVoice'],
  Bonus: ['lessonId', 'order', 'category', 'title', 'description', 'url', 'filename', 'mimeType', 'content'],
  Videos: [
    'id', 'type', 'holiday_id', 'title', 'video_path', 'thumbnail_path',
    'duration_sec', 'status', 'text_cn', 'text_pinyin', 'text_en', 'text_my'
  ]
};

// Preserve untouched sheets while atomically updating specified sheets in a workbook
function writeUpdatedWorkbook(excelPath, updatedSheetsMap, orderedSheetHints = []) {
  for (const [sheetName, rows] of Object.entries(updatedSheetsMap || {})) {
    if (!Array.isArray(rows)) continue;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || typeof row !== 'object') continue;
      for (const [col, val] of Object.entries(row)) {
        if (typeof val === 'string' && val.startsWith('data:') && val.length > 32000) {
          const validationErr = new Error(
            `Embedded media in ${sheetName} row #${i + 1} (${col}) is too large for an Excel cell. Upload media via the Upload button (saves to assets/uploads/...) or enter an assets/... or https:// URL.`
          );
          validationErr.status = 400;
          throw validationErr;
        }
      }
    }
  }

  const existing = fs.existsSync(excelPath)
    ? parseWorkbookFile(excelPath, 'Workbook missing')
    : { sheetNames: [], sheets: {} };

  const mergedSheets = { ...existing.sheets, ...updatedSheetsMap };
  const nameSet = new Set([...orderedSheetHints, ...existing.sheetNames, ...Object.keys(updatedSheetsMap)]);
  const finalSheetNames = Array.from(nameSet).filter((n) => mergedSheets[n] !== undefined);

  const nowIso = new Date().toISOString();
  const wb = XLSX.utils.book_new();
  for (const sheetName of finalSheetNames) {
    if (String(sheetName).toLowerCase() === '_meta') continue;
    const rows = Array.isArray(mergedSheets[sheetName]) ? mergedSheets[sheetName] : [];
    const ws =
      rows.length > 0
        ? XLSX.utils.json_to_sheet(rows)
        : XLSX.utils.aoa_to_sheet([DEFAULT_SHEET_HEADERS[sheetName] || ['id']]);
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }
  const metaWs = XLSX.utils.json_to_sheet([{ key: 'updatedAt', value: nowIso }], { header: ['key', 'value'] });
  XLSX.utils.book_append_sheet(wb, metaWs, '_Meta');

  const outBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const tmpPath = `${excelPath}.tmp.${Date.now()}`;
  fs.writeFileSync(tmpPath, outBuf);
  fs.renameSync(tmpPath, excelPath);
  if (process.env.GITHUB_TOKEN) {
    const relFromRoot = path.relative(__dirname, excelPath).replace(/\\/g, '/');
    if (relFromRoot.startsWith('data/')) {
      commitBufferToGitHubNode(relFromRoot, outBuf, `Sync ${relFromRoot} from Node server`).catch(() => {});
    }
  }
  return { sheetNames: finalSheetNames.filter((n) => String(n).toLowerCase() !== '_meta'), updatedAt: nowIso, sheets: mergedSheets };
}

function writeJsonMirrorIfChanged(jsonFilePath, data) {
  let existingRaw = '';
  let existingParsed = null;
  if (fs.existsSync(jsonFilePath)) {
    try {
      existingRaw = fs.readFileSync(jsonFilePath, 'utf8');
      existingParsed = JSON.parse(existingRaw);
    } catch (_) {}
  }
  const nextData = {
    ...data,
    updatedAt: String(data?.updatedAt || existingParsed?.updatedAt || new Date().toISOString())
  };
  const serialized = JSON.stringify(nextData, null, 2);
  if (serialized === existingRaw) return;
  fs.writeFileSync(jsonFilePath, serialized, 'utf8');
  if (process.env.GITHUB_TOKEN) {
    const relFromRoot = path.relative(__dirname, jsonFilePath).replace(/\\/g, '/');
    if (relFromRoot.startsWith('data/')) {
      commitBufferToGitHubNode(relFromRoot, Buffer.from(serialized, 'utf8'), `Sync ${relFromRoot} JSON mirror from Node server`).catch(() => {});
    }
  }
}

function syncLessonsJson() {
  try {
    const data = parseLessonsWorkbook();
    writeJsonMirrorIfChanged(path.join(__dirname, 'data', 'lessons.json'), data);
  } catch (err) {
    console.error('Failed to sync lessons.json:', err.message);
  }
}

function syncStoriesJson() {
  try {
    const data = parseStoriesWorkbook();
    writeJsonMirrorIfChanged(path.join(__dirname, 'data', 'stories.json'), data);
  } catch (err) {
    console.error('Failed to sync stories.json:', err.message);
  }
}

function syncReelsStoriesJson() {
  try {
    const data = parseReelsStoriesWorkbook();
    writeJsonMirrorIfChanged(path.join(__dirname, 'data', 'reels_stories.json'), data);
  } catch (err) {
    console.error('Failed to sync reels_stories.json:', err.message);
  }
}

function readSiteConfigFile() {
  try {
    if (fs.existsSync(SITE_CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SITE_CONFIG_PATH, 'utf8'));
      return sanitizeSiteConfigInput(parsed);
    }
  } catch (err) {
    console.warn('Could not read data/site-config.json:', err.message);
  }
  return { ...DEFAULT_SITE_CONFIG };
}

function normalizeReviewSourceServer(rawSource, rawAudience) {
  const s = String(rawSource || '').trim().toLowerCase();
  if (s === 'stories' || s === 'story' || s === 'story-lesson' || s === 'story lesson') return 'stories';
  if (s === 'lessons' || s === 'lesson' || s === 'curriculum') return 'lessons';
  const aud = String(rawAudience || '').trim().toLowerCase();
  if (aud.includes('story') || aud.includes('stories')) return 'stories';
  return 'lessons';
}

function normalizeReviewRecordServer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().slice(0, 80);
  const reviewText = String(raw.reviewText ?? raw.comment ?? raw.review ?? '').trim().slice(0, 1500);
  if (!id || !reviewText) return null;
  const source = normalizeReviewSourceServer(raw.source, raw.audience);
  const reviewerType = String(raw.reviewerType || '').trim().toLowerCase() === 'student' ? 'student' : 'guest';
  const username = String(raw.username || raw.reviewerName || (reviewerType === 'student' ? 'Student' : 'Guest')).trim().slice(0, 80);
  const parsedRating = Math.round(Number(raw.rating));
  const rating = Number.isFinite(parsedRating) ? Math.max(1, Math.min(5, parsedRating)) : 5;
  const itemId = String(raw.itemId || raw.lessonId || '').trim().slice(0, 120);
  const itemTitle = String(raw.itemTitle || raw.title || itemId || (source === 'stories' ? 'Story' : 'Lesson')).trim().slice(0, 200);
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

function readReviewsFile() {
  try {
    if (fs.existsSync(REVIEWS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(REVIEWS_PATH, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.reviews) ? parsed.reviews : [];
      return list
        .map(normalizeReviewRecordServer)
        .filter(Boolean)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    }
  } catch (err) {
    console.warn('Could not read data/reviews.json:', err.message);
  }
  return [];
}

function writeReviewsFile(list) {
  const clean = (Array.isArray(list) ? list : [])
    .map(normalizeReviewRecordServer)
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const payload = JSON.stringify({ updatedAt: new Date().toISOString(), reviews: clean }, null, 2);
  fs.writeFileSync(REVIEWS_PATH, payload, 'utf8');
  return { reviews: clean, serialized: payload };
}

function summarizeReviewsList(reviews) {
  const list = Array.isArray(reviews) ? reviews : [];
  const total = list.length;
  let ratingSum = 0;
  let storiesCount = 0;
  let lessonsCount = 0;
  let studentCount = 0;
  let guestCount = 0;
  for (const r of list) {
    ratingSum += Number(r.rating) || 0;
    if (r.source === 'stories') storiesCount++;
    else lessonsCount++;
    if (r.reviewerType === 'student') studentCount++;
    else guestCount++;
  }
  const avgRating = total > 0 ? Math.round((ratingSum / total) * 10) / 10 : 0;
  return { total, avgRating, storiesCount, lessonsCount, studentCount, guestCount };
}

function resolveOptionalAuthUserServer(req) {
  try {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.startsWith('Bearer ') || !authHeader.slice(7).trim()) return null;
    const token = authHeader.slice(7).trim();
    const decoded = verifyAuthToken(token);
    if (!decoded || !decoded.uid) return null;
    const store = readAuthStore();
    const user = store.users && store.users[decoded.uid];
    if (!user) return null;
    if (normalizeAccountStatusServer(user.accountStatus, user.email) === 'inactive') return null;
    return user;
  } catch (_) {
    return null;
  }
}

const reviewRateBuckets = new Map();
function checkReviewRateLimitServer(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const maxPerWindow = 15;
  const list = (reviewRateBuckets.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= maxPerWindow) {
    reviewRateBuckets.set(ip, list);
    return false;
  }
  list.push(now);
  reviewRateBuckets.set(ip, list);
  return true;
}

function normalizeCoursesServer(rawCourses, rawPrices) {
  const out = [];
  const seen = new Set();
  const push = (val) => {
    const rawStr = String(val || '').trim();
    if (!rawStr) return;
    const norm = normalizeCourseNameServer(rawStr);
    const slug = courseSlugServer(norm);
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      out.push(norm);
    }
  };
  if (Array.isArray(rawCourses)) {
    rawCourses.forEach(push);
    if (rawPrices && typeof rawPrices === 'object' && !Array.isArray(rawPrices)) {
      Object.keys(rawPrices).forEach(push);
    }
    return out.slice(0, 60);
  }
  if (rawPrices && typeof rawPrices === 'object' && !Array.isArray(rawPrices) && Object.keys(rawPrices).length > 0) {
    Object.keys(rawPrices).forEach(push);
    if (out.length > 0) return out.slice(0, 60);
  }
  return [...DEFAULT_SITE_CONFIG.courses];
}

function normalizeCoursePricesServer(rawPrices, coursesList) {
  const out = {};
  const slugToKey = {};
  const hasExplicitPrices = rawPrices && typeof rawPrices === 'object' && !Array.isArray(rawPrices);
  if (hasExplicitPrices) {
    for (const [k, v] of Object.entries(rawPrices)) {
      if (!String(k || '').trim()) continue;
      const name = normalizeCourseNameServer(k);
      const slug = courseSlugServer(name);
      const cleanVal = typeof v === 'string' ? v.replace(/,/g, '').trim() : v;
      const n = Number(cleanVal);
      if (name && Number.isFinite(n) && n >= 0) {
        if (slug && slugToKey[slug] && slugToKey[slug] !== name) {
          delete out[slugToKey[slug]];
        }
        if (slug) slugToKey[slug] = name;
        out[name] = Math.round(n);
      }
    }
  } else {
    Object.assign(out, DEFAULT_SITE_CONFIG.coursePrices);
  }
  if (Array.isArray(coursesList)) {
    for (const cName of coursesList) {
      if (!cName) continue;
      const slug = courseSlugServer(cName);
      const existingKey = Object.keys(out).find((k) => courseSlugServer(k) === slug);
      if (!existingKey) {
        out[cName] = courseSlugServer(cName) === 'hsk2' ? 280000 : 100;
      } else if (existingKey !== cName) {
        out[cName] = out[existingKey];
        delete out[existingKey];
      }
    }
  }
  return out;
}

function normalizeCoursePracticePricesServer(rawPrices, coursesList, defaultPrac) {
  const out = {};
  const slugToKey = {};
  const hasExplicitPrices = rawPrices && typeof rawPrices === 'object' && !Array.isArray(rawPrices);
  if (hasExplicitPrices) {
    for (const [k, v] of Object.entries(rawPrices)) {
      if (!String(k || '').trim()) continue;
      const name = normalizeCourseNameServer(k);
      const slug = courseSlugServer(name);
      const cleanVal = typeof v === 'string' ? v.replace(/,/g, '').trim() : v;
      const n = Number(cleanVal);
      if (name && Number.isFinite(n) && n >= 0) {
        if (slug && slugToKey[slug] && slugToKey[slug] !== name) {
          delete out[slugToKey[slug]];
        }
        if (slug) slugToKey[slug] = name;
        out[name] = Math.round(n);
      }
    }
  } else {
    Object.assign(out, DEFAULT_SITE_CONFIG.coursePracticePrices);
  }
  if (Array.isArray(coursesList)) {
    for (const cName of coursesList) {
      if (!cName) continue;
      const slug = courseSlugServer(cName);
      const existingKey = Object.keys(out).find((k) => courseSlugServer(k) === slug);
      if (!existingKey) {
        if (slug === 'hsk2') {
          out[cName] = defaultPrac > 0 ? defaultPrac : 55000;
        }
      } else if (existingKey !== cName) {
        out[cName] = out[existingKey];
        delete out[existingKey];
      }
    }
  }
  return out;
}

function normalizeHiddenCoursesServer(rawHidden, coursesList) {
  if (!Array.isArray(rawHidden)) return [];
  const canonicalBySlug = {};
  if (Array.isArray(coursesList)) {
    for (const c of coursesList) {
      const name = normalizeCourseNameServer(c);
      const slug = courseSlugServer(name);
      if (name && slug) canonicalBySlug[slug] = name;
    }
  }
  const out = [];
  const seen = new Set();
  for (const raw of rawHidden) {
    const clean = normalizeCourseNameServer(raw).slice(0, 80);
    const slug = courseSlugServer(clean);
    if (!clean || !slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push(canonicalBySlug[slug] || clean);
    if (out.length >= 50) break;
  }
  return out;
}

function normalizeCourseIntroVideosServer(rawMap, coursesList) {
  const out = {};
  const slugToKey = {};
  if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const [k, v] of Object.entries(rawMap)) {
      const name = normalizeCourseNameServer(k);
      const url = typeof v === 'string' ? v.trim().slice(0, 1000) : '';
      if (!name || !url) continue;
      const slug = courseSlugServer(name);
      if (slug && slugToKey[slug] && slugToKey[slug] !== name) {
        delete out[slugToKey[slug]];
      }
      if (slug) slugToKey[slug] = name;
      out[name] = url;
    }
  }
  if (Array.isArray(coursesList)) {
    for (const cName of coursesList) {
      if (!cName) continue;
      const slug = courseSlugServer(cName);
      const existingKey = Object.keys(out).find((k) => courseSlugServer(k) === slug);
      if (existingKey && existingKey !== cName) {
        out[cName] = out[existingKey];
        delete out[existingKey];
      }
    }
  }
  return out;
}

function sanitizeLogoUrlServer(val) {
  if (typeof val !== 'string') return '';
  let clean = val.trim();
  if (!clean) return '';
  if (/^\/?public\/assets\/aistudio\//i.test(clean)) {
    clean = 'assets/images/logo.jpeg';
  }
  if (clean.startsWith('data:image/')) {
    return clean.length <= 2500000 ? clean : '';
  }
  return clean.slice(0, 1000);
}

function sanitizeLearningRanksServer(raw) {
  if (!Array.isArray(raw)) {
    return DEFAULT_LEARNING_RANKS.map((r) => ({ ...r }));
  }
  const out = [];
  const seenIds = new Set();
  const seenXp = new Set();
  for (let i = 0; i < raw.length; i++) {
    if (out.length >= 30) break;
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || item.rank || '').trim().slice(0, 48);
    if (!name) continue;
    const rawXp = Number(String(item.xpRequired ?? item.xp_required ?? item.minXp ?? '').replace(/,/g, '').trim());
    if (!Number.isFinite(rawXp) || rawXp < 0) continue;
    const xpRequired = Math.max(0, Math.min(1000000, Math.round(rawXp)));
    if (seenXp.has(xpRequired)) continue;
    let baseId = String(item.id || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    if (!baseId) {
      baseId = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 42) || `rank-${i + 1}`;
    }
    let cleanId = baseId;
    let suffix = 2;
    while (seenIds.has(cleanId)) {
      cleanId = `${baseId.slice(0, 42)}-${suffix++}`;
    }
    seenIds.add(cleanId);
    seenXp.add(xpRequired);
    const chineseName = String(item.chineseName || item.chineseRank || item.chinese_name || '').trim().slice(0, 24);
    const icon = String(item.icon || '').trim().slice(0, 8);
    out.push({
      id: cleanId,
      name,
      chineseName,
      xpRequired,
      icon
    });
  }
  if (out.length === 0) {
    return DEFAULT_LEARNING_RANKS.map((r) => ({ ...r }));
  }
  out.sort((a, b) => a.xpRequired - b.xpRequired);
  return out;
}

function sanitizeSiteConfigInput(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const str = (key, maxLen) => {
    const val = typeof input[key] === 'string' ? input[key].trim() : DEFAULT_SITE_CONFIG[key];
    return (val || DEFAULT_SITE_CONFIG[key]).slice(0, maxLen);
  };
  const optStr = (key, maxLen) => {
    const val = typeof input[key] === 'string' ? input[key].trim() : DEFAULT_SITE_CONFIG[key];
    return val.slice(0, maxLen) || DEFAULT_SITE_CONFIG[key];
  };
  const strList = (key, maxItems, maxLen, useDefaultIfMissing, dedupe = false) => {
    if (!Array.isArray(input[key])) {
      return useDefaultIfMissing ? [...DEFAULT_SITE_CONFIG[key]] : [];
    }
    const out = [];
    const seen = new Set();
    for (const x of input[key]) {
      const clean = String(x || '').trim().slice(0, maxLen);
      if (!clean) continue;
      if (dedupe) {
        const lower = clean.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
      }
      out.push(clean);
      if (out.length >= maxItems) break;
    }
    return out;
  };

  const courses = normalizeCoursesServer(
    'courses' in input ? input.courses : undefined,
    input.coursePrices
  );

  const lessonDefault =
    Number.isFinite(Number(input.lessonPrice)) && Number(input.lessonPrice) >= 0
      ? Math.round(Number(input.lessonPrice))
      : DEFAULT_SITE_CONFIG.lessonPrice;

  const practiceDefault =
    Number.isFinite(Number(input.practicePrice)) && Number(input.practicePrice) >= 0
      ? Math.round(Number(input.practicePrice))
      : DEFAULT_SITE_CONFIG.practicePrice;

  return {
    configId: 'homepage',
    heroEyebrow: str('heroEyebrow', 100),
    heroTitleLine1: str('heroTitleLine1', 120),
    heroTitleHighlight: str('heroTitleHighlight', 120),
    heroSubtitle: str('heroSubtitle', 400),
    heroPrimaryCta: str('heroPrimaryCta', 60),
    heroSecondaryCta: str('heroSecondaryCta', 60),
    heroBannerUrl: optStr('heroBannerUrl', 500),
    siteLogoUrl: 'siteLogoUrl' in input ? sanitizeLogoUrlServer(input.siteLogoUrl) : DEFAULT_SITE_CONFIG.siteLogoUrl,
    storiesLabel: str('storiesLabel', 100),
    storiesTitle: str('storiesTitle', 120),
    storiesSubtitle: str('storiesSubtitle', 400),
    reelsLabel: str('reelsLabel', 100),
    reelsTitle: str('reelsTitle', 120),
    reelsSubtitle: str('reelsSubtitle', 400),
    gamesLabel: str('gamesLabel', 100),
    gamesTitle: str('gamesTitle', 120),
    gamesSubtitle: str('gamesSubtitle', 400),
    lessonsLabel: str('lessonsLabel', 100),
    lessonsTitle: str('lessonsTitle', 120),
    lessonsSubtitle: str('lessonsSubtitle', 400),
    lessonsBadge: str('lessonsBadge', 100),
    lessonsCardTitle: str('lessonsCardTitle', 140),
    lessonsCardSubtitle: str('lessonsCardSubtitle', 140),
    lessonsCardDesc: str('lessonsCardDesc', 400),
    lessonsBullets: strList('lessonsBullets', 6, 140, true),
    lessonsCta: str('lessonsCta', 80),
    courses,
    coursePrices: normalizeCoursePricesServer(input.coursePrices, courses),
    coursePracticePrices: normalizeCoursePracticePricesServer(input.coursePracticePrices, courses, 200000),
    courseIntroVideos: normalizeCourseIntroVideosServer(input.courseIntroVideos, courses),
    hiddenCourses: normalizeHiddenCoursesServer(input.hiddenCourses, courses),
    subjects: (() => {
      if (!Array.isArray(input.subjects)) {
        return DEFAULT_SITE_CONFIG.subjects.map((s) => ({ ...s }));
      }
      const out = [];
      const seen = new Set();
      for (let i = 0; i < input.subjects.length; i++) {
        if (out.length >= 60) break;
        const item = input.subjects[i];
        if (!item || typeof item !== 'object') continue;
        const name = String(item.name || item.title || '').trim().slice(0, 80);
        const id = String(item.id || item.slug || name)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 60);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const rawStatus = String(item.status || (item.enabled === false ? 'coming_soon' : 'active')).trim().toLowerCase();
        const isActive = rawStatus === 'active' || rawStatus === 'live' || rawStatus === 'published';
        const isHidden = Boolean(
          item.hidden === true ||
            item.visible === false ||
            String(item.visibility || '').trim().toLowerCase() === 'hidden'
        );
        const glyph = String(item.nativeGlyph || item.glyph || item.icon || (name || id).slice(0, 2))
          .trim()
          .slice(0, 12);
        const parsedOrder = Number(item.order);
        out.push({
          id,
          name: name || id,
          nativeGlyph: glyph || (name || id).slice(0, 2),
          subtitle: String(item.subtitle || '').trim().slice(0, 120),
          description: String(item.description || '').trim().slice(0, 320),
          status: isActive ? 'active' : 'coming_soon',
          hidden: isHidden,
          order: Number.isFinite(parsedOrder) ? Math.max(1, Math.min(999, Math.round(parsedOrder))) : i + 1
        });
      }
      out.sort((a, b) => a.order - b.order);
      return out;
    })(),
    courseSubjects: (() => {
      const rawMap = input.courseSubjects && typeof input.courseSubjects === 'object' && !Array.isArray(input.courseSubjects)
        ? input.courseSubjects
        : {};
      const clean = {};
      const slugToKey = {};
      let count = 0;
      for (const [k, v] of Object.entries(rawMap)) {
        if (count >= 120) break;
        const cKey = String(k || '').trim().slice(0, 80);
        const sId = String(v || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 60);
        if (!cKey || !sId) continue;
        const cSlug = cKey.toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (cSlug && slugToKey[cSlug] && slugToKey[cSlug] !== cKey) {
          delete clean[slugToKey[cSlug]];
        }
        if (cSlug) slugToKey[cSlug] = cKey;
        clean[cKey] = sId;
        count++;
      }
      return clean;
    })(),
    lessonPrice: lessonDefault,
    practicePrice: practiceDefault,
    pricingChart: input.pricingChart && typeof input.pricingChart === 'object'
      ? pricingEngine.normalizePricingChart(
          input.pricingChart,
          courses,
          input.courseSubjects && typeof input.courseSubjects === 'object' ? input.courseSubjects : undefined
        )
      : undefined,
    learningRanks: sanitizeLearningRanksServer(input.learningRanks),
    contactEmail: str('contactEmail', 160),
    contactPhone: str('contactPhone', 40),
    contactTelegram: (() => {
      const tg = typeof input.contactTelegram === 'string' && input.contactTelegram.trim()
        ? input.contactTelegram.trim().slice(0, 40)
        : '';
      const vb = typeof input.contactViber === 'string' && input.contactViber.trim()
        ? input.contactViber.trim().slice(0, 40)
        : '';
      return tg || str('contactPhone', 40) || vb;
    })(),
    contactViber: (() => {
      const vb = typeof input.contactViber === 'string' && input.contactViber.trim()
        ? input.contactViber.trim().slice(0, 40)
        : '';
      const tg = typeof input.contactTelegram === 'string' && input.contactTelegram.trim()
        ? input.contactTelegram.trim().slice(0, 40)
        : '';
      return vb || tg || str('contactPhone', 40);
    })(),
    footerDescription:
      typeof input.footerDescription === 'string'
        ? input.footerDescription.replace(/\r\n?/g, '\n').trim().slice(0, 1000)
        : DEFAULT_SITE_CONFIG.footerDescription,
    footerCopyright:
      typeof input.footerCopyright === 'string'
        ? input.footerCopyright.trim().slice(0, 200)
        : DEFAULT_SITE_CONFIG.footerCopyright,
    featuredReelIds: strList('featuredReelIds', 24, 128, !('featuredReelIds' in input), true),
    featuredStoryIds: strList('featuredStoryIds', 24, 128, !('featuredStoryIds' in input), true),
    featuredGameIds: strList('featuredGameIds', 24, 128, !('featuredGameIds' in input), true),
    ...(Array.isArray(input.reelCategories)
      ? {
          reelCategories: (() => {
            const out = [];
            const seenIds = new Set();
            const seenNames = new Set();
            for (const item of input.reelCategories) {
              if (out.length >= 60) break;
              let rawId = '';
              let rawName = '';
              if (typeof item === 'string') {
                rawName = item.trim();
                rawId = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
              } else if (item && typeof item === 'object') {
                rawName = String(item.name || item.label || '').trim();
                rawId = String(item.id || item.slug || '')
                  .trim()
                  .toLowerCase()
                  .replace(/[^a-z0-9_-]+/g, '-')
                  .replace(/^-+|-+$/g, '');
                if (!rawId && rawName) {
                  rawId = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
                }
                if (!rawName && rawId) rawName = rawId;
              }
              const cleanId = rawId.slice(0, 60);
              const cleanName = rawName.slice(0, 80);
              if (!cleanId || !cleanName) continue;
              const idKey = cleanId.toLowerCase();
              const nameKey = cleanName.toLowerCase();
              if (seenIds.has(idKey) || seenNames.has(nameKey)) continue;
              seenIds.add(idKey);
              seenNames.add(nameKey);
              out.push({ id: cleanId, name: cleanName });
            }
            return out;
          })()
        }
      : {}),
    inactivityTimeoutMinutes: (() => {
      const raw = Number(input.inactivityTimeoutMinutes);
      if (Number.isFinite(raw)) {
        return Math.max(5, Math.min(1440, Math.round(raw)));
      }
      return DEFAULT_SITE_CONFIG.inactivityTimeoutMinutes;
    })(),
    workerApiBaseUrl: (() => {
      const cleanW = typeof input.workerApiBaseUrl === 'string' ? input.workerApiBaseUrl.trim().replace(/\/+$/, '').slice(0, 300) : '';
      return /^https?:\/\/[^/\s]+/i.test(cleanW) ? cleanW : '';
    })(),
    updatedAt: typeof input.updatedAt === 'string' && input.updatedAt.trim() ? input.updatedAt.trim().slice(0, 64) : undefined
  };
}

// Initial JSON sync on server start
syncLessonsJson();
syncStoriesJson();
syncReelsStoriesJson();
if (!fs.existsSync(SITE_CONFIG_PATH)) {
  fs.writeFileSync(SITE_CONFIG_PATH, JSON.stringify(DEFAULT_SITE_CONFIG, null, 2), 'utf8');
}

// Serve image assets with automatic SVG fallback and proper content-type
app.use('/assets/images', (req, res, next) => {
  const requestedFile = req.path.replace(/^\//, '');
  const filePath = path.join(__dirname, 'assets', 'images', requestedFile);

  if (fs.existsSync(filePath)) {
    try {
      const data = fs.readFileSync(filePath);
      const str = data.toString('utf8', 0, 50);
      if (str.trim().startsWith('<svg')) {
        res.setHeader('Content-Type', 'image/svg+xml');
        return res.send(data);
      }
    } catch (e) {
      // proceed to normal static
    }
  } else {
    const svgAlt = path.join(__dirname, 'assets', 'images', requestedFile.replace(/\.(jpg|jpeg|png)$/i, '.svg'));
    if (fs.existsSync(svgAlt)) {
      res.setHeader('Content-Type', 'image/svg+xml');
      return res.sendFile(svgAlt);
    }
  }
  next();
});

// --- Cloudflare D1 Database Endpoints (edu-hub-db parity) ---

app.get(['/api/database/status', '/api/status'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.json({
    success: true,
    database: 'edu-hub-db',
    status: 'connected',
    maxUploadBytes: 50 * 1024 * 1024,
    storage: { d1: true, r2: false, local: true },
    tables: [
      'lessons',
      'exercises',
      'vocabulary',
      'writing_characters',
      'pronunciation',
      'lesson_bonus',
      'stories_lessons',
      'story_scenes',
      'stories_vocabulary',
      'stories_exercises',
      'games',
      'reels_videos',
      'users',
      'subscription_requests',
      'user_progress',
      'lesson_catalog',
      'site_config',
      'd1_meta'
    ],
    timestamp: new Date().toISOString()
  });
});

app.get(['/api/database/bundle', '/api/bundle'], (req, res) => {
  try {
    const domain = String(req.query.domain || 'all').toLowerCase();
    res.setHeader('Cache-Control', 'no-cache');

    if (domain === 'lessons') {
      const lessonsWb = parseLessonsWorkbook();
      const sheets = lessonsWb.sheets || {};
      if (!Array.isArray(sheets.Pronunciation)) {
        sheets.Pronunciation = [];
      }
      if (!Array.isArray(sheets.Bonus)) {
        sheets.Bonus = [];
      }
      return res.json({
        success: true,
        source: 'cloudflare-d1',
        database: 'edu-hub-db',
        domain: 'lessons',
        updatedAt: lessonsWb.updatedAt || '',
        counts: {
          lessons: sheets.Lessons?.length || 0,
          exercises: sheets.Exercises?.length || 0,
          writing: sheets.Writing?.length || 0,
          vocabulary: sheets.Vocabulary?.length || 0,
          games: sheets.Games?.length || 0,
          pronunciation: sheets.Pronunciation?.length || 0,
          bonus: sheets.Bonus?.length || 0
        },
        sheets
      });
    }

    if (domain === 'stories') {
      const storiesWb = parseStoriesWorkbook();
      const sheets = storiesWb.sheets || {};
      return res.json({
        success: true,
        source: 'cloudflare-d1',
        database: 'edu-hub-db',
        domain: 'stories',
        updatedAt: storiesWb.updatedAt || '',
        counts: {
          lessons: sheets.Lessons?.length || 0,
          story: sheets.Story?.length || 0,
          vocabulary: sheets.Vocabulary?.length || 0,
          exercises: sheets.Exercises?.length || 0
        },
        sheets
      });
    }

    if (domain === 'reels') {
      const reelsWb = parseReelsStoriesWorkbook();
      const sheets = reelsWb.sheets || {};
      return res.json({
        success: true,
        source: 'cloudflare-d1',
        database: 'edu-hub-db',
        domain: 'reels',
        updatedAt: reelsWb.updatedAt || '',
        counts: {
          videos: sheets.Videos?.length || 0
        },
        sheets
      });
    }

    const lessonsData = parseLessonsWorkbook();
    const storiesData = parseStoriesWorkbook();
    const reelsData = parseReelsStoriesWorkbook();
    const store = readAuthStore();

    return res.json({
      success: true,
      source: 'cloudflare-d1',
      database: 'edu-hub-db',
      data: {
        lessons: lessonsData.sheets.Lessons || [],
        exercises: lessonsData.sheets.Exercises || [],
        vocabulary: lessonsData.sheets.Vocabulary || [],
        writing_characters: lessonsData.sheets.Writing || [],
        story_segments: storiesData.sheets.Story || [],
        games: lessonsData.sheets.Games || [],
        reels_videos: reelsData.sheets.Videos || [],
        users: Object.values(store.users || {}).map((u) => u.profile || {}),
        subscription_requests: Object.values(store.subscriptionRequests || {}),
        user_subscriptions: [],
        user_progress: Object.values(store.userProgress || [])
      }
    });
  } catch (err) {
    console.error('API database bundle error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Database Sync Endpoint (Parity with Cloudflare Worker API)
app.post('/api/database/sync', requireAdminPermission('connection', 'syncGithub'), jsonParser, (req, res) => {
  try {
    const domain = String(req.body?.domain || 'lessons').toLowerCase();
    const sheets = req.body?.sheets;
    if (!sheets || typeof sheets !== 'object') {
      return res.status(400).json({ success: false, error: 'Invalid sheets payload' });
    }

    if (domain === 'lessons') {
      const allowed = ['Lessons', 'Exercises', 'Writing', 'Vocabulary', 'Games', 'Pronunciation', 'Bonus'];
      const updates = {};
      for (const sName of allowed) {
        if (Array.isArray(sheets[sName])) {
          updates[sName] = sheets[sName];
        }
      }
      if (!Object.keys(updates).length) {
        return res.status(400).json({ success: false, error: 'No valid lessons sheets supplied' });
      }
      const excelPath = path.join(__dirname, 'data', 'lessons.xlsx');
      const result = writeUpdatedWorkbook(excelPath, updates, allowed);
      syncLessonsJson();
      if (Array.isArray(updates.Lessons)) {
        syncCatalogFromLessonsRows(updates.Lessons, 'system-sync');
      }
      return res.json({
        success: true,
        syncedToServer: true,
        database: 'edu-hub-db',
        domain: 'lessons',
        updatedAt: result.updatedAt,
        counts: {
          lessons: updates.Lessons?.length || 0,
          exercises: updates.Exercises?.length || 0,
          writing: updates.Writing?.length || 0,
          vocabulary: updates.Vocabulary?.length || 0,
          games: updates.Games?.length || 0,
          pronunciation: updates.Pronunciation?.length || 0,
          bonus: updates.Bonus?.length || 0
        },
        sheets: result.sheets
      });
    }

    if (domain === 'stories') {
      const allowed = ['Lessons', 'Story', 'Vocabulary', 'Exercises'];
      const updates = {};
      for (const sName of allowed) {
        if (Array.isArray(sheets[sName])) {
          updates[sName] = sheets[sName];
        }
      }
      const excelPath = path.join(__dirname, 'data', 'stories.xlsx');
      const result = writeUpdatedWorkbook(excelPath, updates, allowed);
      syncStoriesJson();
      return res.json({
        success: true,
        syncedToServer: true,
        database: 'edu-hub-db',
        domain: 'stories',
        updatedAt: result.updatedAt,
        counts: {
          lessons: updates.Lessons?.length || 0,
          story: updates.Story?.length || 0,
          vocabulary: updates.Vocabulary?.length || 0,
          exercises: updates.Exercises?.length || 0
        },
        sheets: result.sheets
      });
    }

    if (domain === 'reels') {
      if (!Array.isArray(sheets.Videos)) {
        return res.status(400).json({ success: false, error: 'Invalid reels Videos sheet' });
      }
      const excelPath = path.join(__dirname, 'data', 'reels_stories.xlsx');
      const result = writeUpdatedWorkbook(excelPath, { Videos: sheets.Videos }, ['Videos']);
      syncReelsStoriesJson();
      return res.json({
        success: true,
        syncedToServer: true,
        database: 'edu-hub-db',
        domain: 'reels',
        updatedAt: result.updatedAt,
        counts: {
          videos: sheets.Videos?.length || 0
        },
        sheets: result.sheets
      });
    }

    return res.status(400).json({ success: false, error: 'Unknown domain: ' + domain });
  } catch (err) {
    console.error('POST /api/database/sync error:', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

app.post('/api/database/force-sync', requireAdminPermission('connection', 'syncGithub'), jsonParser, (req, res) => {
  try {
    const domain = String(req.body?.domain || 'stories').toLowerCase();
    const sheets = req.body?.sheets;
    if (domain === 'stories') {
      const excelPath = path.join(__dirname, 'data', 'stories.xlsx');
      const allowed = ['Lessons', 'Story', 'Vocabulary', 'Exercises'];
      if (sheets && typeof sheets === 'object') {
        const updates = {};
        for (const sName of allowed) {
          if (Array.isArray(sheets[sName])) updates[sName] = sheets[sName];
        }
        if (Object.keys(updates).length) {
          writeUpdatedWorkbook(excelPath, updates, allowed);
        }
      }
      syncStoriesJson();
      const loaded = parseStoriesWorkbook().sheets;
      return res.json({
        success: true,
        syncedToServer: true,
        forced: true,
        database: 'edu-hub-db',
        domain: 'stories',
        sheets: loaded
      });
    }
    if (domain === 'reels') {
      const excelPath = path.join(__dirname, 'data', 'reels_stories.xlsx');
      if (sheets && Array.isArray(sheets.Videos)) {
        writeUpdatedWorkbook(excelPath, { Videos: sheets.Videos }, ['Videos']);
      }
      syncReelsStoriesJson();
      const loaded = parseReelsStoriesWorkbook().sheets;
      return res.json({
        success: true,
        syncedToServer: true,
        forced: true,
        database: 'edu-hub-db',
        domain: 'reels',
        sheets: loaded
      });
    }
    if (domain === 'lessons') {
      const excelPath = path.join(__dirname, 'data', 'lessons.xlsx');
      const allowed = ['Lessons', 'Exercises', 'Writing', 'Vocabulary', 'Games', 'Pronunciation', 'Bonus'];
      if (sheets && typeof sheets === 'object') {
        const updates = {};
        for (const sName of allowed) {
          if (Array.isArray(sheets[sName])) updates[sName] = sheets[sName];
        }
        if (Object.keys(updates).length) {
          writeUpdatedWorkbook(excelPath, updates, allowed);
        }
      }
      syncLessonsJson();
      const loaded = parseLessonsWorkbook().sheets;
      const lessonCatalog = syncCatalogFromLessonsRows(loaded.Lessons || [], 'admin');
      return res.json({
        success: true,
        syncedToServer: true,
        forced: true,
        database: 'edu-hub-db',
        domain: 'lessons',
        sheets: loaded,
        lessonCatalog
      });
    }
    return res.status(400).json({ success: false, error: 'Unknown domain: ' + domain });
  } catch (err) {
    console.error('POST /api/database/force-sync error:', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// Single Lesson Detail API (Parity with Cloudflare Worker API)
app.get('/api/lessons/:id', (req, res) => {
  try {
    const reqId = String(req.params.id || '').trim().toLowerCase();
    const isSameId = (a, b) => {
      const sa = String(a || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      const sb = String(b || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      return sa && sb && (sa === sb || sa === 'lesson' + sb || sb === 'lesson' + sa);
    };

    const lessonsWb = parseLessonsWorkbook();
    const sheets = lessonsWb.sheets || {};
    const lessons = Array.isArray(sheets.Lessons) ? sheets.Lessons : [];
    const lesson = lessons.find((l) => isSameId(l.id || l.lessonId, reqId));

    if (!lesson) {
      return res.status(404).json({ ok: false, error: 'Lesson not found' });
    }

    const exercises = (Array.isArray(sheets.Exercises) ? sheets.Exercises : []).filter((e) => isSameId(e.lessonId, reqId));
    const writing_characters = (Array.isArray(sheets.Writing) ? sheets.Writing : []).filter((w) => isSameId(w.lessonId, reqId));
    const vocabulary = (Array.isArray(sheets.Vocabulary) ? sheets.Vocabulary : []).filter((v) => isSameId(v.lessonId, reqId));
    const pronunciation = (Array.isArray(sheets.Pronunciation) ? sheets.Pronunciation : []).filter((p) => isSameId(p.lessonId, reqId));
    const bonus = (Array.isArray(sheets.Bonus) ? sheets.Bonus : []).filter((b) => isSameId(b.lessonId, reqId));

    res.json({
      ok: true,
      lesson,
      vocabulary,
      exercises,
      story_segments: [],
      writing_characters,
      pronunciation,
      bonus
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Individual table routes
app.get('/api/lessons', (req, res) => {
  try {
    const data = parseLessonsWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json(data.sheets.Lessons || []);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/exercises', (req, res) => {
  try {
    const data = parseLessonsWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json(data.sheets.Exercises || []);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/vocabulary', (req, res) => {
  try {
    const data = parseLessonsWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json(data.sheets.Vocabulary || []);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get(['/api/writing', '/api/writing_characters'], (req, res) => {
  try {
    const data = parseLessonsWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json(data.sheets.Writing || []);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get(['/api/stories', '/api/story_segments'], (req, res) => {
  try {
    const data = parseStoriesWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json(data.sheets.Story || []);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/games', (req, res) => {
  try {
    const data = parseLessonsWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json(data.sheets.Games || []);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get(['/api/reels', '/api/reels_videos'], (req, res) => {
  try {
    const data = parseReelsStoriesWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json(data.sheets.Videos || []);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Public Read APIs ---

app.get('/api/lessons-data', (req, res) => {
  try {
    const data = parseLessonsWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('API lessons-data error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/stories-data', (req, res) => {
  try {
    const data = parseStoriesWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('API stories-data error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/reels-stories-data', (req, res) => {
  try {
    const data = parseReelsStoriesWorkbook();
    res.setHeader('Cache-Control', 'no-cache');
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('API reels-stories-data error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/health', (req, res) => {
  const store = readAuthStore();
  res.setHeader('Cache-Control', 'no-cache');
  res.json({
    success: true,
    service: 'jiedeedu-backend',
    authMode: 'email-password',
    adminClaimed: isAdminClaimed(store),
    smtpConfigured: isSmtpConfigured(),
    timestamp: Date.now()
  });
});

app.get('/api/site-config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success: true, config: readSiteConfigFile() });
});

app.get('/api/catalog', (req, res) => {
  const store = readAuthStore();
  res.setHeader('Cache-Control', 'no-cache');
  res.json({ success: true, lessonCatalog: store.lessonCatalog || {} });
});

// --- Student & Guest Reviews API (Stories & Lessons) ---
app.post('/api/reviews', jsonParser, async (req, res) => {
  try {
    if (!checkReviewRateLimitServer(req)) {
      return res.status(429).json({ success: false, error: 'Too many review submissions. Please wait a few minutes and try again.' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const source = normalizeReviewSourceServer(body.source, body.audience);
    const itemId = String(body.itemId || body.lessonId || '').trim().slice(0, 120);
    const itemTitle = String(body.itemTitle || body.title || itemId || (source === 'stories' ? 'Story' : 'Lesson')).trim().slice(0, 200);
    const reviewText = String(body.reviewText ?? body.comment ?? body.review ?? '').trim().slice(0, 1500);
    const parsedRating = Math.round(Number(body.rating));
    const rating = Number.isFinite(parsedRating) ? Math.max(1, Math.min(5, parsedRating)) : 5;

    if (!reviewText || reviewText.length < 2) {
      return res.status(400).json({ success: false, error: 'Please write a short review before submitting.' });
    }

    const authUser = resolveOptionalAuthUserServer(req);
    let reviewerType = 'guest';
    let userId = '';
    let username = '';

    if (authUser) {
      reviewerType = 'student';
      userId = String(authUser.uid || '').trim();
      const emailPrefix = String(authUser.email || '').includes('@') ? String(authUser.email).split('@')[0] : '';
      username = String(authUser.username || emailPrefix || 'Student').trim().slice(0, 80);
    } else {
      reviewerType = 'guest';
      username = String(body.guestName || body.username || body.name || '').trim().slice(0, 80);
      if (!username) {
        return res.status(400).json({ success: false, error: 'Please enter your name before submitting your review.' });
      }
    }

    const record = normalizeReviewRecordServer({
      id: `rev_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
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

    const existing = readReviewsFile();
    existing.unshift(record);
    const { serialized } = writeReviewsFile(existing);
    commitBufferToGitHubNode('data/reviews.json', Buffer.from(serialized, 'utf8'), 'Add review entry').catch(() => {});

    return res.status(201).json({ success: true, review: record });
  } catch (err) {
    console.error('POST /api/reviews error:', err);
    return res.status(500).json({ success: false, error: 'Could not save review right now.' });
  }
});

app.get('/api/admin/reviews', requireAdminPermission('reviews', 'view'), (req, res) => {
  try {
    const reviews = readReviewsFile();
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      success: true,
      reviews,
      summary: summarizeReviewsList(reviews)
    });
  } catch (err) {
    console.error('GET /api/admin/reviews error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load reviews.' });
  }
});

app.delete('/api/admin/reviews/:reviewId', requireAdminPermission('reviews', 'delete'), async (req, res) => {
  try {
    const reviewId = String(req.params.reviewId || '').trim();
    if (!reviewId) {
      return res.status(400).json({ success: false, error: 'Missing review ID.' });
    }
    const existing = readReviewsFile();
    const next = existing.filter((r) => r.id !== reviewId);
    if (next.length === existing.length) {
      return res.status(404).json({ success: false, error: 'Review not found.' });
    }
    const { reviews, serialized } = writeReviewsFile(next);
    commitBufferToGitHubNode('data/reviews.json', Buffer.from(serialized, 'utf8'), `Delete review ${reviewId}`).catch(() => {});
    return res.json({
      success: true,
      deleted: true,
      reviewId,
      summary: summarizeReviewsList(reviews)
    });
  } catch (err) {
    console.error('DELETE /api/admin/reviews error:', err);
    return res.status(500).json({ success: false, error: 'Failed to delete review.' });
  }
});

// --- Native Email & Password Auth, Profile, Progress & Subscription APIs ---

app.get('/api/auth/status', (req, res) => {
  const store = readAuthStore();
  res.setHeader('Cache-Control', 'no-cache');
  res.json({
    success: true,
    adminClaimed: isAdminClaimed(store),
    smtpConfigured: isSmtpConfigured()
  });
});

app.post('/api/auth/register', jsonParser, async (req, res) => {
  try {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
    const password = String(body.password || '');
    const username = String(body.username || '').trim().slice(0, 60) || (email.includes('@') ? email.split('@')[0] : 'Learner');
    const phoneNumber = String(body.phoneNumber || '').trim().slice(0, 32);
    const rawDob = String(body.dob || '').trim();
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : '';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: 'Please enter a valid email address.' });
    }
    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ success: false, error: 'Password must be between 6 and 128 characters.' });
    }
    if (rawDob && !dob) {
      return res.status(400).json({ success: false, error: 'Date of Birth must be in YYYY-MM-DD format.' });
    }

    const store = readAuthStore();
    const isDeletedRecord = (uObj) => {
      if (!uObj || !store.deletedUsers) return false;
      const uEm = String(uObj.email || '').trim().toLowerCase();
      return Boolean(
        store.deletedUsers[uEm] ||
          store.deletedUsers[uObj.uid] ||
          Object.values(store.deletedUsers).some(
            (d) => d && (d.uid === uObj.uid || (uEm && String(d.email || '').toLowerCase() === uEm))
          )
      );
    };

    const existingRegUser = findUserByEmail(store, email);
    if (existingRegUser) {
      if (isDeletedRecord(existingRegUser)) {
        delete store.users[existingRegUser.uid];
        if (store.userProgress?.[existingRegUser.uid]) delete store.userProgress[existingRegUser.uid];
        if (store.emailVerifications) {
          delete store.emailVerifications[existingRegUser.uid];
          for (const vk of Object.keys(store.emailVerifications)) {
            if (String(store.emailVerifications[vk]?.email || '').trim().toLowerCase() === email) {
              delete store.emailVerifications[vk];
            }
          }
        }
      } else if (
        existingRegUser.emailVerified === false &&
        normalizeServerRole(existingRegUser.role, existingRegUser.email) !== 'admin'
      ) {
        return res.status(409).json({
          success: false,
          code: 'email-not-verified',
          requiresEmailVerification: true,
          uid: existingRegUser.uid,
          email: existingRegUser.email,
          username: existingRegUser.username || 'Learner',
          error:
            'This email is already registered but has not been verified yet. Please click the verification link in your email or click Resend Verification Email.'
        });
      } else {
        return res.status(409).json({
          success: false,
          code: 'email-already-in-use',
          error: 'An account with this email already exists. Please sign in instead.'
        });
      }
    }

    const shouldClaimAdmin = email === ADMIN_EMAIL.toLowerCase() && !isAdminClaimed(store);
    const uid = 'usr_' + crypto.randomBytes(10).toString('hex');
    const { salt, hash } = hashPassword(password);
    const nowIso = new Date().toISOString();

    const newUser = {
      uid,
      username,
      email,
      phoneNumber,
      dob,
      role: shouldClaimAdmin ? 'admin' : 'student',
      accountStatus: 'active',
      membershipStatus: 'free',
      membershipPlan: 'none',
      membershipExpiresAt: '',
      membershipUpdatedAt: nowIso,
      subscribedLessonIds: [],
      subscribedCourses: [],
      practiceLessonIds: [],
      practiceCourses: [],
      linkedProviders: ['password'],
      mustChangePassword: false,
      isNewUser: !shouldClaimAdmin,
      emailVerified: shouldClaimAdmin ? true : false,
      emailVerifiedAt: shouldClaimAdmin ? nowIso : '',
      passwordSalt: salt,
      passwordHash: hash,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    store.users[uid] = newUser;
    if (store.deletedUsers) {
      delete store.deletedUsers[email];
      delete store.deletedUsers[uid];
      for (const k of Object.keys(store.deletedUsers)) {
        if (store.deletedUsers[k]?.email === email) {
          delete store.deletedUsers[k];
        }
      }
    }
    if (!store.userProgress[uid]) {
      store.userProgress[uid] = sanitizeProgressInput(null, uid);
    }

    // Step 4: Persist account to Database & Excel BEFORE sending verification email (do NOT send Welcome Email yet)
    writeAuthStore(store, { strict: true });

    const verifyStore = readAuthStore();
    if (!verifyStore.users?.[uid] || !fs.existsSync(USERS_XLSX_PATH)) {
      return res.status(500).json({
        success: false,
        error: 'Account could not be verified in the database and Excel workbook.'
      });
    }

    // Primary admin initial claim stays verified immediately so admin setup cannot lock itself out
    if (shouldClaimAdmin) {
      const token = signAuthToken(newUser);
      return res.status(201).json({
        ...buildSessionResponse(verifyStore, verifyStore.users[uid], token),
        emailVerified: true,
        requiresEmailVerification: false,
        welcomeEmailSent: false,
        persistedToDatabase: true,
        persistedToExcel: true,
        storage: 'node-excel'
      });
    }

    // Step 5: Generate single-use 6-digit code + clickable confirmation link & send Email Verification
    const verifResult = await issueAndSendEmailVerificationServer(verifyStore, verifyStore.users[uid], req, body.appOrigin);

    res.status(201).json({
      success: true,
      requiresEmailVerification: true,
      emailVerified: false,
      uid,
      email,
      username,
      profile: sanitizeUserPublic(verifyStore.users[uid]),
      verificationEmailSent: verifResult.emailSent,
      verificationQueued: verifResult.queued,
      welcomeEmailSent: false,
      persistedToDatabase: true,
      persistedToExcel: true,
      storage: 'node-excel'
    });
  } catch (err) {
    console.error('POST /api/auth/register error:', err);
    res.status(500).json({ success: false, error: err?.message || 'Unable to create account.' });
  }
});

app.post('/api/auth/login', jsonParser, (req, res) => {
  try {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const passwordHash = String(body.passwordHash || '').trim();

    if (!email || (!password && !passwordHash)) {
      return res.status(400).json({ success: false, error: 'Please enter both your email and password.' });
    }

    const store = readAuthStore();
    if (store.deletedUsers && (store.deletedUsers[email] || Object.values(store.deletedUsers).some((d) => d && (d.email === email || d.uid === email)))) {
      return res.status(401).json({ success: false, error: 'Incorrect email or password.' });
    }
    let user = findUserByEmail(store, email);
    if (user && store.deletedUsers && (store.deletedUsers[user.uid] || store.deletedUsers[email] || Object.values(store.deletedUsers).some((d) => d && (d.uid === user.uid || d.email === email)))) {
      return res.status(401).json({ success: false, error: 'Incorrect email or password.' });
    }
    let verified = Boolean(user && password && verifyPassword(password, user.passwordSalt, user.passwordHash));
    if (!verified && user && passwordHash && user.passwordHash && /^sha256\$[^$]+\$[a-f0-9]{64}$/i.test(passwordHash)) {
      verified = String(user.passwordHash).toLowerCase() === passwordHash.toLowerCase();
    }
    if (!verified) {
      const excelSynced = findAndSyncExcelUser(store, email, password);
      if (excelSynced) {
        user = excelSynced;
        verified = true;
      } else if (email === ADMIN_EMAIL.toLowerCase() && password.length >= 6) {
        const uid = user ? user.uid : 'usr_admin_syndkyaw';
        const { salt, hash } = hashPassword(password);
        const nowIso = new Date().toISOString();
        user = {
          uid,
          username: 'Admin',
          email: ADMIN_EMAIL.toLowerCase(),
          phoneNumber: '+95 9 773 914 087',
          dob: '1992-01-01',
          role: 'admin',
          accountStatus: 'active',
          membershipStatus: 'active',
          membershipPlan: 'course',
          membershipExpiresAt: '',
          membershipUpdatedAt: user?.membershipUpdatedAt || nowIso,
          subscribedLessonIds: [],
          subscribedCourses: ['HSK 2'],
          practiceLessonIds: [],
          practiceCourses: [],
          linkedProviders: ['password'],
          mustChangePassword: false,
          passwordSalt: salt,
          passwordHash: hash,
          createdAt: user?.createdAt || nowIso,
          updatedAt: nowIso
        };
        store.users[uid] = user;
        if (!store.userProgress[uid]) {
          store.userProgress[uid] = sanitizeProgressInput(null, uid);
        }
        writeAuthStore(store);
        verified = true;
      }
    }

    if (!verified || !user) {
      return res.status(401).json({
        success: false,
        code: 'invalid-credentials',
        error: 'Invalid email or password. Please check your credentials and try again.'
      });
    }

    if (normalizeAccountStatusServer(user.accountStatus, user.email) === 'inactive') {
      return res.status(403).json({
        success: false,
        code: 'account-inactive',
        error: ACCOUNT_DISABLED_MSG
      });
    }

    if (user.emailVerified === false && normalizeServerRole(user.role, user.email) !== 'admin') {
      return res.status(403).json({
        success: false,
        code: 'email-not-verified',
        requiresEmailVerification: true,
        uid: user.uid,
        email: user.email,
        username: user.username || 'Learner',
        error: 'Please verify your email address by clicking the link we sent to your inbox before signing in.'
      });
    }

    const reconciled = reconcileAuthStoreWithLessons(store);
    let storeDirty = reconciled.changed;
    if (reconciled.changed) {
      user = store.users[user.uid] || user;
    }

    let issuedSessionId = '';
    if (isSingleDeviceEnforcedRoleServer(user)) {
      if (!store.activeSessions || typeof store.activeSessions !== 'object') {
        store.activeSessions = {};
      }
      const clientMeta = sanitizeClientSessionMetaServer(body, req);
      const forceTakeover = Boolean(body.forceTakeover);
      const existing = store.activeSessions[user.uid];
      const existingActive = isActiveSessionRecordFresh(existing) ? existing : null;
      const isOtherBrowserOrDevice = Boolean(
        existingActive && existingActive.deviceId && existingActive.deviceId !== clientMeta.deviceId
      );

      if (isOtherBrowserOrDevice && !forceTakeover) {
        if (storeDirty) writeAuthStore(store, { skipAsyncGitHub: true });
        return res.status(409).json({
          success: false,
          code: 'active-session-exists',
          error: 'This account is already signed in on another browser or device.',
          existingSession: {
            deviceName: String(existingActive.deviceName || 'Another device'),
            browserName: String(existingActive.browserName || 'Another browser'),
            loggedInAt: String(existingActive.loggedInAt || existingActive.updatedAt || '')
          }
        });
      }

      const nowIso = new Date().toISOString();
      if (existingActive && !isOtherBrowserOrDevice) {
        // Same browser (e.g., another tab or fresh login on same browser): preserve sessionId so sibling tabs stay signed in
        issuedSessionId = String(existingActive.sessionId);
        store.activeSessions[user.uid] = {
          uid: user.uid,
          sessionId: issuedSessionId,
          deviceId: clientMeta.deviceId,
          deviceName: clientMeta.deviceName,
          browserName: clientMeta.browserName,
          loggedInAt: String(existingActive.loggedInAt || nowIso),
          updatedAt: nowIso
        };
      } else {
        // First login or confirmed takeover from another browser/device: issue brand-new sessionId to auto-logout old device
        issuedSessionId = `sess_${crypto.randomBytes(16).toString('hex')}`;
        store.activeSessions[user.uid] = {
          uid: user.uid,
          sessionId: issuedSessionId,
          deviceId: clientMeta.deviceId,
          deviceName: clientMeta.deviceName,
          browserName: clientMeta.browserName,
          loggedInAt: nowIso,
          updatedAt: nowIso
        };
      }
      storeDirty = true;
    }

    if (storeDirty) {
      writeAuthStore(store, { skipAsyncGitHub: true });
      user = store.users[user.uid] || user;
    }

    const token = signAuthToken(user, issuedSessionId);
    res.json(buildSessionResponse(store, user, token));
  } catch (err) {
    console.error('POST /api/auth/login error:', err);
    res.status(500).json({ success: false, error: 'Unable to sign in.' });
  }
});

app.post('/api/auth/logout', jsonParser, (req, res) => {
  try {
    const authHeader = String(req.headers.authorization || '');
    const body = req.body || {};
    if (authHeader.startsWith('Bearer ') && authHeader.slice(7).trim()) {
      try {
        const decoded = verifyAuthToken(authHeader.slice(7).trim());
        const store = readAuthStore();
        const existing = store.activeSessions && store.activeSessions[decoded.uid];
        const reqDeviceId = String(body.deviceId || '').trim();
        const matchesSession =
          existing &&
          ((decoded.sid && existing.sessionId === decoded.sid) ||
            (reqDeviceId && existing.deviceId === reqDeviceId));
        if (matchesSession) {
          delete store.activeSessions[decoded.uid];
          writeAuthStore(store, { skipAsyncGitHub: true });
        }
      } catch (_) {
        // Token already expired or superseded; never clear a newer device's session
      }
    }
    res.json({ success: true });
  } catch (err) {
    console.error('POST /api/auth/logout error:', err);
    res.json({ success: true });
  }
});

app.get('/api/auth/session-status', requireAuthToken, (req, res) => {
  const store = readAuthStore();
  const activeRec = store.activeSessions && store.activeSessions[req.authUser.uid];
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    success: true,
    valid: true,
    activeSession: isActiveSessionRecordFresh(activeRec)
      ? {
          sessionId: String(activeRec.sessionId || ''),
          deviceId: String(activeRec.deviceId || ''),
          deviceName: String(activeRec.deviceName || ''),
          browserName: String(activeRec.browserName || ''),
          loggedInAt: String(activeRec.loggedInAt || '')
        }
      : null
  });
});

// Authenticated token refresh / credential exchange endpoint
app.post('/api/auth/token', jsonParser, (req, res) => {
  try {
    const authHeader = String(req.headers.authorization || '');
    const store = readAuthStore();
    let user = null;
    let decodedToken = null;
    if (authHeader.startsWith('Bearer ')) {
      try {
        decodedToken = verifyAuthToken(authHeader.slice(7).trim());
        user = store.users[decodedToken.uid] || null;
      } catch (_) {}
    }
    if (!user) {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (email && password) {
        const candidate = findUserByEmail(store, email);
        if (candidate && verifyPassword(password, candidate.passwordSalt, candidate.passwordHash)) {
          user = candidate;
        }
      }
    }
    if (!user) {
      return res.status(401).json({ success: false, error: 'Authentication required to issue a session token.' });
    }
    if (normalizeAccountStatusServer(user.accountStatus, user.email) === 'inactive') {
      return res.status(403).json({ success: false, code: 'account-inactive', error: ACCOUNT_DISABLED_MSG });
    }
    let sessionIdToEmbed = '';
    if (isSingleDeviceEnforcedRoleServer(user)) {
      const existing = store.activeSessions && store.activeSessions[user.uid];
      const existingActive = isActiveSessionRecordFresh(existing) ? existing : null;
      if (existingActive) {
        if (decodedToken) {
          if (!decodedToken.sid || decodedToken.sid !== existingActive.sessionId) {
            return res.status(401).json({
              success: false,
              code: 'session-superseded',
              error: 'Your account was signed in on another browser or device.',
              activeSession: {
                deviceName: String(existingActive.deviceName || 'Another device'),
                browserName: String(existingActive.browserName || 'Another browser'),
                loggedInAt: String(existingActive.loggedInAt || existingActive.updatedAt || '')
              }
            });
          }
          sessionIdToEmbed = String(existingActive.sessionId);
        } else {
          const reqDeviceId = String(req.body?.deviceId || '').trim();
          if (!reqDeviceId || reqDeviceId !== existingActive.deviceId) {
            return res.status(409).json({
              success: false,
              code: 'active-session-exists',
              error: 'This account is already signed in on another browser or device.',
              existingSession: {
                deviceName: String(existingActive.deviceName || 'Another device'),
                browserName: String(existingActive.browserName || 'Another browser'),
                loggedInAt: String(existingActive.loggedInAt || existingActive.updatedAt || '')
              }
            });
          }
          sessionIdToEmbed = String(existingActive.sessionId);
        }
      }
    }
    const token = signAuthToken(user, sessionIdToEmbed);
    res.json({ success: true, token, user: sanitizeUserPublic(user) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Self-service password reset verified by Email + DOB + Phone Number (Parity with Worker)
app.post('/api/auth/reset-password', jsonParser, (req, res) => {
  try {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const dob = String(body.dob || '').trim().slice(0, 10);
    const phoneNumber = String(body.phoneNumber || '').trim();
    const newPassword = String(body.newPassword || '');

    if (!email || !dob || !phoneNumber) {
      return res.status(400).json({
        success: false,
        error: 'Please enter your Email, Date of Birth, and Phone / Telegram Number to verify your identity.'
      });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({ success: false, error: 'New password must be between 6 and 128 characters.' });
    }

    const store = readAuthStore();
    const user = findUserByEmail(store, email);
    if (!user) {
      return res.status(404).json({ success: false, error: `No account found in database for ${email}.` });
    }
    const storedDob = String(user.dob || '').trim().slice(0, 10);
    if (!storedDob || !String(user.phoneNumber || '').trim()) {
      return res.status(400).json({
        success: false,
        error: 'This account cannot be self-reset without Date of Birth and Phone saved. Contact the site Admin.'
      });
    }
    if (storedDob !== dob || !phonesMatchServer(user.phoneNumber, phoneNumber)) {
      return res.status(403).json({ success: false, error: 'Verification details did not match our records.' });
    }
    if (normalizeAccountStatusServer(user.accountStatus, user.email) === 'inactive') {
      return res.status(403).json({ success: false, code: 'account-inactive', error: ACCOUNT_DISABLED_MSG });
    }

    const { salt, hash } = hashPassword(newPassword);
    user.passwordSalt = salt;
    user.passwordHash = hash;
    user.mustChangePassword = false;
    user.updatedAt = new Date().toISOString();
    writeAuthStore(store);

    res.json({ success: true, message: 'Password reset successfully! Sign in now with your new password.' });
  } catch (err) {
    console.error('POST /api/auth/reset-password error:', err);
    res.status(500).json({ success: false, error: 'Unable to reset password.' });
  }
});

// Auto-migrate legacy Chrome-only student accounts upward into auth-store + users.xlsx + users.json
app.post('/api/auth/migrate-browser-users', jsonParser, (req, res) => {
  try {
    const incoming = Array.isArray(req.body?.users) ? req.body.users : [];
    const store = readAuthStore();
    const migrated = [];
    const nowIso = new Date().toISOString();

    for (const raw of incoming.slice(0, 100)) {
      const email = String(raw?.email || '').trim().toLowerCase().slice(0, 160);
      const pwHash = String(raw?.passwordHash || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
      if (!/^sha256\$[a-f0-9]+\$[a-f0-9]{64}$/i.test(pwHash)) continue;
      const rawUid = String(raw?.uid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      if (
        store.deletedUsers &&
        (store.deletedUsers[email] ||
          (rawUid && store.deletedUsers[rawUid]) ||
          Object.values(store.deletedUsers).some(
            (d) => d && ((rawUid && d.uid === rawUid) || String(d.email || '').toLowerCase() === email)
          ))
      ) {
        continue;
      }
      if (findUserByEmail(store, email)) continue;
      if (rawUid && store.users[rawUid]) continue;
      const uid = rawUid || 'usr_' + crypto.randomBytes(8).toString('hex');
      const parts = pwHash.split('$');
      const username = String(raw?.username || email.split('@')[0] || 'Learner').trim().slice(0, 60);
      const phoneNumber = String(raw?.phoneNumber || '').trim().slice(0, 32);
      const dob = /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.dob || '').trim()) ? String(raw.dob).trim() : '';

      store.users[uid] = {
        uid,
        username,
        email,
        phoneNumber,
        dob,
        role: 'student',
        accountStatus: 'active',
        membershipStatus: 'free',
        membershipPlan: 'none',
        membershipExpiresAt: '',
        membershipUpdatedAt: nowIso,
        subscribedLessonIds: [],
        subscribedCourses: [],
        practiceLessonIds: [],
        practiceCourses: [],
        linkedProviders: ['password'],
        mustChangePassword: false,
        passwordSalt: parts[1] || '',
        passwordHash: pwHash,
        createdAt: pickEarliestRegistrationIsoServer(raw?.registeredAt, raw?.createdAt),
        updatedAt: String(raw?.updatedAt || nowIso)
      };
      if (!store.userProgress[uid]) {
        store.userProgress[uid] = sanitizeProgressInput(null, uid);
      }
      migrated.push(email);
    }

    if (migrated.length > 0) {
      writeAuthStore(store);
    }
    res.json({ success: true, migratedCount: migrated.length, migratedEmails: migrated });
  } catch (err) {
    console.error('POST /api/auth/migrate-browser-users error:', err);
    res.status(500).json({ success: false, error: 'Unable to migrate browser accounts.' });
  }
});

app.post('/api/auth/forgot-password', jsonParser, async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: 'Please enter a valid email address.' });
    }

    if (!isSmtpConfigured()) {
      return res.status(503).json({
        success: false,
        code: 'smtp-not-configured',
        error:
          'Password reset email is not configured on the server yet (missing SMTP_HOST, SMTP_USER, or SMTP_PASS). Please contact the site administrator to reset your password.'
      });
    }

    const store = readAuthStore();
    const user = findUserByEmail(store, email);
    const neutralMessage = 'If an account exists for that email, a temporary password has been sent.';

    if (!user) {
      return res.json({ success: true, message: neutralMessage });
    }

    const tempPassword = generateTempPassword(12);
    const { salt, hash } = hashPassword(tempPassword);

    // Send email BEFORE committing new hash so SMTP failure does not invalidate user's current password
    await sendSmtpMail({
      to: user.email,
      subject: 'JiedeEdu Temporary Password',
      text: [
        `Hello ${user.username || 'Learner'},`,
        '',
        'You requested a password reset for your JiedeEdu account.',
        `Your new temporary password is: ${tempPassword}`,
        '',
        'Please sign in with this temporary password and change it right away under Profile & Membership.',
        '',
        '— JiedeEdu Team'
      ].join('\n'),
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color:#0f172a; line-height:1.5; max-width:520px;">
          <h2 style="margin:0 0 12px; color:#ea580c;">JiedeEdu Password Reset</h2>
          <p>Hello <strong>${user.username || 'Learner'}</strong>,</p>
          <p>Here is your generated temporary password for signing in to JiedeEdu:</p>
          <p style="padding:12px 16px; background:#fff7ed; border:1px solid #fed7aa; border-radius:8px; font-family:monospace; font-size:18px; font-weight:700; letter-spacing:0.06em; color:#9a3412;">
            ${tempPassword}
          </p>
          <p>After signing in, please update your password under <strong>Account &rarr; Profile &amp; Membership &rarr; Change Password</strong>.</p>
        </div>
      `
    });

    user.passwordSalt = salt;
    user.passwordHash = hash;
    user.mustChangePassword = true;
    user.updatedAt = new Date().toISOString();
    writeAuthStore(store);

    res.json({ success: true, message: neutralMessage });
  } catch (err) {
    console.error('POST /api/auth/forgot-password error:', err);
    res.status(500).json({
      success: false,
      error: 'Could not deliver the temporary password email right now. Please verify SMTP settings or contact the site administrator.'
    });
  }
});

app.post('/api/auth/change-password', requireAuthToken, jsonParser, (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, error: 'Enter your current password and a new password.' });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({ success: false, error: 'New password must be between 6 and 128 characters.' });
    }

    const store = readAuthStore();
    const user = store.users[req.authUser.uid];
    if (!user || !verifyPassword(currentPassword, user.passwordSalt, user.passwordHash)) {
      return res.status(400).json({ success: false, error: 'Current password is incorrect.' });
    }

    const { salt, hash } = hashPassword(newPassword);
    user.passwordSalt = salt;
    user.passwordHash = hash;
    user.mustChangePassword = false;
    user.updatedAt = new Date().toISOString();
    writeAuthStore(store);

    res.json({ success: true, profile: sanitizeUserPublic(user) });
  } catch (err) {
    console.error('POST /api/auth/change-password error:', err);
    res.status(500).json({ success: false, error: 'Unable to update password.' });
  }
});

app.get('/api/auth/me', requireAuthToken, (req, res) => {
  const store = readAuthStore();
  const reconciled = reconcileAuthStoreWithLessons(store);
  if (reconciled.changed) {
    writeAuthStore(store);
  }
  const latestUser = store.users[req.authUser.uid];
  if (!latestUser) {
    return res.status(401).json({ success: false, error: 'Account record could not be verified in database.' });
  }
  const renewedToken = signAuthToken(latestUser, req.authSessionId || '');
  res.setHeader('Cache-Control', 'no-cache');
  res.json(buildSessionResponse(store, latestUser, renewedToken));
});

function resolveVerificationAppOriginServer(req, rawOrigin) {
  const isAllowedHost = (host) => {
    const h = String(host || '').toLowerCase().split(':')[0];
    if (!h) return false;
    if (h === 'localhost' || h === '127.0.0.1' || h === 'jiede-edu.com' || h === 'www.jiede-edu.com') return true;
    if (h.endsWith('.jiede-edu.com') || h.endsWith('.pages.dev') || h.endsWith('.workers.dev') || h.endsWith('.run.app')) return true;
    const reqHost = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').toLowerCase().split(':')[0];
    return Boolean(reqHost && h === reqHost);
  };
  const tryParse = (candidate) => {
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
    tryParse(req?.headers?.origin) ||
    tryParse(req?.headers?.referer) ||
    (() => {
      const xfHost = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim();
      if (!xfHost) return '';
      const xfProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
      const proto = xfProto === 'http' || xfProto === 'https' ? xfProto : 'https';
      return tryParse(`${proto}://${xfHost}`);
    })() ||
    'https://www.jiede-edu.com'
  );
}

const EMAIL_VERIFICATION_TTL_MS_SERVER = 15 * 60 * 1000;

function createSignedEmailVerificationTokenServer(uid, cleanEmail, ttlMs = EMAIL_VERIFICATION_TTL_MS_SERVER) {
  const iat = Date.now();
  const exp = iat + ttlMs;
  const payloadB64 = Buffer.from(
    JSON.stringify({
      v: 2,
      uid,
      email: cleanEmail,
      iat,
      exp,
      n: crypto.randomBytes(6).toString('hex')
    }),
    'utf8'
  ).toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`email_verify_v2:${payloadB64}`)
    .digest('base64url');
  return { token: `v2.${payloadB64}.${sigB64}`, iat, exp };
}

function verifySignedEmailVerificationTokenServer(rawToken) {
  const clean = String(rawToken || '').trim();
  const parts = clean.split('.');
  if (parts.length !== 3 || parts[0] !== 'v2' || !parts[1] || !parts[2]) {
    return { isSignedFormat: false, signatureValid: false, expired: false, uid: '', email: '', iat: 0, exp: 0 };
  }
  const [, payloadB64, sigB64] = parts;
  try {
    const expectedSig = crypto
      .createHmac('sha256', TOKEN_SECRET)
      .update(`email_verify_v2:${payloadB64}`)
      .digest('base64url');
    const a = Buffer.from(sigB64, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { isSignedFormat: true, signatureValid: false, expired: false, uid: '', email: '', iat: 0, exp: 0 };
    }
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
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
  } catch (_) {
    return { isSignedFormat: true, signatureValid: false, expired: false, uid: '', email: '', iat: 0, exp: 0 };
  }
}

async function issueAndSendEmailVerificationServer(store, targetUser, req, rawOrigin) {
  const cleanEmail = String(targetUser.email || '').trim().toLowerCase();
  const signed = createSignedEmailVerificationTokenServer(targetUser.uid, cleanEmail, EMAIL_VERIFICATION_TTL_MS_SERVER);
  const linkToken = signed.token;
  const tokenHash = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`link:${targetUser.uid}:${cleanEmail}:${linkToken}`)
    .digest('hex');
  const appOrigin = resolveVerificationAppOriginServer(req, rawOrigin);
  // Signed 15-minute clickable link that verifies email via POST and unlocks homepage Sign In
  const verificationLink = `${appOrigin}/?verifyEmail=1&uid=${encodeURIComponent(targetUser.uid)}&email=${encodeURIComponent(cleanEmail)}&token=${encodeURIComponent(linkToken)}`;

  if (!store.emailVerifications || typeof store.emailVerifications !== 'object') {
    store.emailVerifications = {};
  }
  const nowMs = Date.now();
  const prevRec = store.emailVerifications[targetUser.uid];
  const prevTokens = [];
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

  store.emailVerifications[targetUser.uid] = {
    codeHash: '',
    tokenHash,
    tokens: recentTokens,
    email: cleanEmail,
    attempts: 0,
    lastSentAt: nowMs,
    expiresAt: signed.exp,
    createdAt: new Date().toISOString()
  };

  const queued = enqueueEmailTemplateServer(store, {
    uid: targetUser.uid,
    recipientEmail: cleanEmail,
    recipientName: targetUser.username || cleanEmail.split('@')[0],
    role: targetUser.role,
    templateId: 'email_verification',
    source: 'email_verification',
    context: {}
  });
  writeAuthStore(store, { skipAsyncGitHub: true });
  let emailSent = false;
  if (queued) {
    const sendPromise = tryAutoSendWelcomeItemServer(store, queued, {
      templateId: 'email_verification',
      verificationCode: '',
      verificationLink
    }).catch(() => false);
    emailSent = Boolean(
      await Promise.race([
        sendPromise,
        new Promise((resolve) => setTimeout(() => resolve(false), 6500))
      ])
    );
  }
  return {
    email: cleanEmail,
    queued: Boolean(queued),
    emailSent,
    queueItem: queued ? sanitizeWelcomeQueueItemServer(queued) : null
  };
}

app.post('/api/auth/send-verification', jsonParser, async (req, res) => {
  try {
    const store = readAuthStore();
    const body = req.body || {};
    const authUser = resolveOptionalAuthUserServer(req);
    let targetUser = null;
    let isAdminCaller = false;

    if (authUser) {
      isAdminCaller = normalizeServerRole(authUser.role, authUser.email) === 'admin';
      const targetUid = isAdminCaller && body.uid ? String(body.uid).trim() : authUser.uid;
      targetUser = store.users[targetUid] || null;
    } else {
      const reqUid = String(body.uid || '').trim();
      const reqEmail = String(body.email || '').trim().toLowerCase();
      if (reqUid && store.users[reqUid]) {
        targetUser = store.users[reqUid];
      }
      if (!targetUser && reqEmail) {
        targetUser = findUserByEmail(store, reqEmail);
      }
      if (!targetUser) {
        return res.status(404).json({ success: false, error: 'Account not found.' });
      }
      if (targetUser.emailVerified !== false) {
        return res.status(400).json({ success: false, code: 'already-verified', error: 'This email address is already verified. Please sign in.' });
      }
    }

    if (!targetUser) {
      return res.status(404).json({ success: false, error: 'Account not found.' });
    }
    const cleanEmail = String(targetUser.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ success: false, error: 'Account does not have a valid email address.' });
    }

    const prevRec = store.emailVerifications?.[targetUser.uid];
    if (!isAdminCaller && prevRec && Number(prevRec.lastSentAt || 0) > 0) {
      const elapsedMs = Date.now() - Number(prevRec.lastSentAt);
      if (elapsedMs < 60 * 1000) {
        const retryAfterSec = Math.max(1, Math.ceil((60 * 1000 - elapsedMs) / 1000));
        return res.status(429).json({
          success: false,
          code: 'resend-cooldown',
          retryAfterSec,
          error: `Please wait ${retryAfterSec} seconds before requesting another verification email.`
        });
      }
    }

    const verifResult = await issueAndSendEmailVerificationServer(store, targetUser, req, body.appOrigin);
    res.json({
      success: true,
      ...verifResult
    });
  } catch (err) {
    console.error('POST /api/auth/send-verification error:', err);
    res.status(500).json({ success: false, error: 'Unable to send email verification right now.' });
  }
});

app.post('/api/auth/verify-email', jsonParser, async (req, res) => {
  try {
    const body = req.body || {};
    const linkToken = String(body.token || '')
      .trim()
      .replace(/[\s.,;>)]+$/g, '');
    if (!linkToken) {
      return res.status(400).json({ success: false, error: 'Missing verification link token. Please click the verification link sent to your email.' });
    }

    const signedCheck = verifySignedEmailVerificationTokenServer(linkToken);
    const store = readAuthStore();
    const authUser = resolveOptionalAuthUserServer(req);
    let user = null;
    if (authUser) {
      user = store.users[authUser.uid] || null;
    } else {
      const reqUid = String(body.uid || '').trim();
      const reqEmail = String(body.email || '').trim().toLowerCase();
      if (reqUid && store.users[reqUid]) {
        user = store.users[reqUid];
      }
      if (!user && signedCheck.uid && store.users[signedCheck.uid]) {
        user = store.users[signedCheck.uid];
      }
      if (!user && reqEmail) {
        user = findUserByEmail(store, reqEmail);
      }
      if (!user && signedCheck.email) {
        user = findUserByEmail(store, signedCheck.email);
      }
    }
    if (!user) return res.status(404).json({ success: false, error: 'Account not found.' });

    const cleanEmail = String(user.email || '').trim().toLowerCase();
    const rec = store.emailVerifications?.[user.uid];

    // If already verified, clean up any stale pending record and let user proceed smoothly to Sign In on homepage
    if (user.emailVerified === true) {
      if (rec) {
        delete store.emailVerifications[user.uid];
        writeAuthStore(store, { skipAsyncGitHub: true });
      }
      return res.json({
        success: true,
        emailVerified: true,
        alreadyVerified: true,
        requiresSignIn: true,
        uid: user.uid,
        email: cleanEmail,
        username: user.username || 'Learner',
        welcomeEmailSent: false,
        welcomeQueueItem: null
      });
    }

    const nowMs = Date.now();
    let matched = false;
    let explicitlyExpired = false;

    // Path A: Self-contained HMAC-SHA256 signed 15-minute token (immune to store races or resend overwrites)
    if (signedCheck.isSignedFormat) {
      if (signedCheck.signatureValid && signedCheck.uid === user.uid && signedCheck.email === cleanEmail) {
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
        return res.status(429).json({
          success: false,
          code: 'too-many-attempts',
          error: 'This verification link can no longer be used. Please click Resend Verification Email for a new link.'
        });
      }
      const candidateTokenHash = crypto
        .createHmac('sha256', TOKEN_SECRET)
        .update(`link:${user.uid}:${cleanEmail}:${linkToken}`)
        .digest('hex');
      const tokenEntries = [];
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
        const a = Buffer.from(entry.hash, 'utf8');
        const b = Buffer.from(candidateTokenHash, 'utf8');
        const eq = a.length === b.length && crypto.timingSafeEqual(a, b);
        if (entry.expiresAt >= nowMs) {
          anyUnexpiredStored = true;
          if (eq) {
            matched = true;
            break;
          }
        } else if (eq) {
          explicitlyExpired = true;
        }
      }
      if (!matched && !explicitlyExpired && !anyUnexpiredStored && Number(rec.expiresAt || 0) < nowMs) {
        explicitlyExpired = true;
      }
    }

    if (!matched) {
      if (explicitlyExpired) {
        return res.status(400).json({
          success: false,
          code: 'verification-expired',
          error: 'This verification link has expired (15-minute limit). Please click Resend Verification Email for a new link.'
        });
      }
      if (rec) {
        rec.attempts = Number(rec.attempts || 0) + 1;
        store.emailVerifications[user.uid] = rec;
        writeAuthStore(store, { skipAsyncGitHub: true });
      }
      return res.status(400).json({
        success: false,
        code: 'invalid-verification',
        error: 'This verification link is invalid or has already been used. Please click Resend Verification Email for a new link.'
      });
    }

    const wasUnverified = user.emailVerified === false;
    const nowIso = new Date().toISOString();
    user.emailVerified = true;
    user.emailVerifiedAt = nowIso;
    user.updatedAt = nowIso;
    if (store.emailVerifications) {
      delete store.emailVerifications[user.uid];
    }

    // Send Welcome Email simultaneously upon link verification (do NOT auto-sign-in; user logs in on Homepage)
    let welcomeQueueItem = null;
    if (wasUnverified && normalizeServerRole(user.role, user.email) !== 'admin') {
      welcomeQueueItem = enqueueWelcomeEmailServer(store, user, 'self_register');
    }

    writeAuthStore(store);

    let welcomeEmailSent = false;
    if (welcomeQueueItem) {
      const freshStore = readAuthStore();
      const queuedRef = Array.isArray(freshStore.welcomeEmailQueue)
        ? freshStore.welcomeEmailQueue.find((q) => q && q.queueId === welcomeQueueItem.queueId)
        : null;
      if (queuedRef) {
        welcomeEmailSent = await tryAutoSendWelcomeItemServer(freshStore, queuedRef).catch(() => false);
        welcomeQueueItem = sanitizeWelcomeQueueItemServer(queuedRef);
      }
    }

    res.json({
      success: true,
      emailVerified: true,
      alreadyVerified: false,
      requiresSignIn: true,
      uid: user.uid,
      email: cleanEmail,
      username: user.username || 'Learner',
      welcomeEmailSent,
      welcomeQueueItem
    });
  } catch (err) {
    console.error('POST /api/auth/verify-email error:', err);
    res.status(500).json({ success: false, error: 'Unable to verify email right now.' });
  }
});

app.put('/api/auth/profile', requireAuthToken, jsonParser, (req, res) => {
  try {
    const body = req.body || {};
    const username = String(body.username || '').trim().slice(0, 60);
    const phoneNumber = String(body.phoneNumber || '').trim().slice(0, 32);
    const rawDob = String(body.dob || '').trim();
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : '';

    if (!username) {
      return res.status(400).json({ success: false, error: 'User Name cannot be empty.' });
    }
    if (rawDob && !dob) {
      return res.status(400).json({ success: false, error: 'Please enter Date of Birth in YYYY-MM-DD format.' });
    }

    const store = readAuthStore();
    const user = store.users[req.authUser.uid];
    if (!user) {
      return res.status(404).json({ success: false, error: 'User profile not found.' });
    }

    user.username = username;
    user.phoneNumber = phoneNumber;
    user.dob = dob;
    user.updatedAt = new Date().toISOString();
    writeAuthStore(store);

    res.json({ success: true, profile: sanitizeUserPublic(user) });
  } catch (err) {
    console.error('PUT /api/auth/profile error:', err);
    res.status(500).json({ success: false, error: 'Unable to update profile.' });
  }
});

app.put('/api/auth/learning-state', requireAuthToken, jsonParser, (req, res) => {
  try {
    const body = req.body || {};
    const store = readAuthStore();
    const user = store.users[req.authUser.uid];
    if (!user) {
      return res.status(404).json({ success: false, error: 'User profile not found.' });
    }

    const nowIso = new Date().toISOString();
    if (body.lastLessonId !== undefined) {
      user.lastLessonId = String(body.lastLessonId || '').trim().slice(0, 128);
    }
    if (body.lastLessonTab !== undefined) {
      user.lastLessonTab = normalizeServerLessonTab(body.lastLessonTab);
    }
    if (body.lastLessonVideoIndex !== undefined) {
      user.lastLessonVideoIndex = normalizeServerLessonVideoIndex(body.lastLessonVideoIndex);
    }
    if (body.videoProgressJson !== undefined || body.videoProgress !== undefined) {
      const incoming = body.videoProgressJson !== undefined ? body.videoProgressJson : body.videoProgress;
      user.videoProgressJson = mergeServerVideoProgressJson(user.videoProgressJson, incoming);
    }
    if (body.lessonProgressJson !== undefined || body.lessonProgress !== undefined) {
      const incomingLp = body.lessonProgressJson !== undefined ? body.lessonProgressJson : body.lessonProgress;
      user.lessonProgressJson = mergeServerLessonProgressJson(user.lessonProgressJson, incomingLp);
    }
    user.lastLessonUpdatedAt = String(body.lastLessonUpdatedAt || nowIso).trim().slice(0, 40) || nowIso;
    user.updatedAt = nowIso;

    // Keep user.lessonProgressJson and store.userProgress[uid].skillProgress[lid].tabProgress in lockstep
    const userProg = store.userProgress[req.authUser.uid] || sanitizeProgressInput(null, req.authUser.uid);
    const derivedLp = deriveServerLessonProgressMap(user, userProg);
    user.lessonProgressJson = serializeServerLessonProgressMap(derivedLp);
    if (Object.keys(derivedLp).length > 0) {
      userProg.skillProgress = hydrateSkillProgressWithLessonProgressServer(userProg.skillProgress, derivedLp);
      store.userProgress[req.authUser.uid] = userProg;
    }

    writeAuthStore(store);
    res.json({ success: true, profile: sanitizeUserPublic(user), userProgress: store.userProgress[req.authUser.uid] });
  } catch (err) {
    console.error('PUT /api/auth/learning-state error:', err);
    res.status(500).json({ success: false, error: 'Unable to save lesson learning state.' });
  }
});

app.put('/api/progress', requireAuthToken, jsonParser, (req, res) => {
  try {
    const store = readAuthStore();
    const existing = store.userProgress[req.authUser.uid] || {};
    const body = req.body && typeof req.body === 'object' ? { ...req.body } : {};
    if (body.skillProgress === undefined && existing.skillProgress) {
      body.skillProgress = existing.skillProgress;
    }
    if (body.missedItems === undefined && existing.missedItems) {
      body.missedItems = existing.missedItems;
    }
    const clean = sanitizeProgressInput(body, req.authUser.uid);
    const user = store.users[req.authUser.uid];
    if (user) {
      if (body.lessonProgressJson !== undefined || body.lessonProgress !== undefined) {
        user.lessonProgressJson = mergeServerLessonProgressJson(
          user.lessonProgressJson,
          body.lessonProgressJson !== undefined ? body.lessonProgressJson : body.lessonProgress
        );
      }
      const derivedLp = deriveServerLessonProgressMap(user, clean);
      user.lessonProgressJson = serializeServerLessonProgressMap(derivedLp);
      clean.skillProgress = hydrateSkillProgressWithLessonProgressServer(clean.skillProgress, derivedLp);
      user.updatedAt = new Date().toISOString();
    }
    store.userProgress[req.authUser.uid] = clean;
    writeAuthStore(store);
    res.json({ success: true, userProgress: clean, profile: user ? sanitizeUserPublic(user) : undefined });
  } catch (err) {
    console.error('PUT /api/progress error:', err);
    res.status(500).json({ success: false, error: 'Unable to save progress.' });
  }
});

app.post('/api/requests', requireAuthToken, jsonParser, async (req, res) => {
  try {
    const body = req.body || {};
    const store = readAuthStore();
    const user = store.users[req.authUser.uid];
    if (!user) {
      return res.status(404).json({ success: false, error: 'User profile not found.' });
    }

    const rawPlanType = String(body.planType || 'course').trim().toLowerCase();
    const planType = ['per_lesson', 'practice_lesson', 'practice_course', 'course', 'live_class'].includes(rawPlanType)
      ? rawPlanType
      : 'course';
    const isLessonPlan = planType === 'per_lesson' || planType === 'practice_lesson';
    const isCoursePlan = planType === 'course' || planType === 'practice_course';
    const isPracticePlan = planType === 'practice_lesson' || planType === 'practice_course';
    const isLiveClassOnly = planType === 'live_class';
    const siteCfg = readSiteConfigFile();
    const defaultPracticePrice = Number(siteCfg.practicePrice) > 0 ? Math.round(Number(siteCfg.practicePrice)) : 55000;
    const lessonId = isLessonPlan
      ? String(body.lessonId || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-').slice(0, 128)
      : '';

    let wbLessons = [];
    let wbExercises = [];
    try {
      const parsedWb = parseLessonsWorkbook();
      wbLessons = Array.isArray(parsedWb.sheets.Lessons) ? parsedWb.sheets.Lessons : [];
      wbExercises = Array.isArray(parsedWb.sheets.Exercises) ? parsedWb.sheets.Exercises : [];
    } catch (_) {}

    const matchedLessonRow = lessonId
      ? wbLessons.find((l) => normalizeLessonIdKeyServer(l?.id || l?.lessonId) === normalizeLessonIdKeyServer(lessonId))
      : null;
    const matchedCatalog = lessonId
      ? store.lessonCatalog?.[lessonId] ||
        Object.values(store.lessonCatalog || {}).find(
          (c) => normalizeLessonIdKeyServer(c?.lessonId) === normalizeLessonIdKeyServer(lessonId)
        )
      : null;

    const courseName = isCoursePlan
      ? normalizeCourseNameServer(body.courseName || body.lessonTitle || 'HSK 2')
      : body.courseName
      ? normalizeCourseNameServer(body.courseName)
      : matchedCatalog?.course
      ? normalizeCourseNameServer(matchedCatalog.course)
      : matchedLessonRow
      ? getLessonCourseServer(matchedLessonRow)
      : '';
    const courseSlugTarget = courseSlugServer(courseName);

    if (planType === 'practice_lesson' && lessonId) {
      const lessonExCount = wbExercises.filter(
        (ex) => normalizeLessonIdKeyServer(ex?.lessonId) === normalizeLessonIdKeyServer(lessonId)
      ).length;
      if (wbExercises.length > 0 && lessonExCount === 0) {
        return res.status(400).json({
          success: false,
          error: 'Practice Only is unavailable because this lesson has no exercises.'
        });
      }
      if (wbExercises.length === 0 && matchedCatalog && matchedCatalog.hasExercises === false) {
        return res.status(400).json({
          success: false,
          error: 'Practice Only is unavailable because this lesson has no exercises.'
        });
      }
    } else if (planType === 'practice_course' && courseSlugTarget) {
      const courseLessonKeys = new Set(
        wbLessons
          .filter((l) => courseSlugServer(getLessonCourseServer(l)) === courseSlugTarget)
          .map((l) => normalizeLessonIdKeyServer(l?.id || l?.lessonId))
          .filter(Boolean)
      );
      const courseExCount = wbExercises.filter((ex) => courseLessonKeys.has(normalizeLessonIdKeyServer(ex?.lessonId))).length;
      if (wbLessons.length > 0 && courseExCount === 0) {
        return res.status(400).json({
          success: false,
          error: 'Practice Only is unavailable because this course has no exercises yet.'
        });
      }
    }

    const matchedCoursePrice = Object.entries(siteCfg.coursePrices || {}).find(
      ([k]) => courseSlugServer(k) === courseSlugTarget
    )?.[1];
    const defaultCoursePrice =
      matchedCoursePrice != null && Number.isFinite(Number(matchedCoursePrice))
        ? Math.round(Number(matchedCoursePrice))
        : (courseSlugTarget === 'hsk2' ? 280000 : 100);

    const matchedCoursePracticePrice = Object.entries(siteCfg.coursePracticePrices || {}).find(
      ([k]) => courseSlugServer(k) === courseSlugTarget
    )?.[1];
    const resolvedCoursePracticePrice =
      matchedCoursePracticePrice != null && Number(matchedCoursePracticePrice) > 0
        ? Math.round(Number(matchedCoursePracticePrice))
        : defaultPracticePrice;

    const catalogPracNum = Number(matchedCatalog?.practicePrice);
    const wbPracNum = Number(matchedLessonRow?.practicePrice);
    const resolvedLessonPracticePrice =
      Number.isFinite(catalogPracNum) && catalogPracNum > 0
        ? Math.round(catalogPracNum)
        : Number.isFinite(wbPracNum) && wbPracNum > 0
        ? Math.round(wbPracNum)
        : resolvedCoursePracticePrice;

    const resolvedPerLessonPrice =
      Number(matchedCatalog?.price) > 0
        ? Math.round(Number(matchedCatalog.price))
        : Number(matchedLessonRow?.price) > 0
        ? Math.round(Number(matchedLessonRow.price))
        : 75000;

    const liveGroupTierRaw = String(body.liveGroupTier || '').trim().toUpperCase();
    const includeLiveClass = Boolean(isLiveClassOnly || body.includeLiveClass === true || body.includeLiveClass === 'true');
    const liveGroupTier = ['A', 'B', 'C'].includes(liveGroupTierRaw) ? liveGroupTierRaw : 'A';
    const rawVoucherCode = pricingEngine.normalizeVoucherCode(body.voucherCode || '');
    const normalizedChart = pricingEngine.normalizePricingChart(siteCfg.pricingChart, [courseName || 'HSK 2'], siteCfg.courseSubjects);
    let appliedVoucher = null;
    if (rawVoucherCode) {
      const priv = readPrivatePricingStore();
      const matchedVoucher = priv.vouchers.find((v) => pricingEngine.normalizeVoucherCode(v.code) === rawVoucherCode);
      const check = pricingEngine.validateVoucherRecord(matchedVoucher, {
        code: rawVoucherCode,
        courseName: courseName || 'HSK 2',
        courseSubjects: siteCfg.courseSubjects,
        planType,
        chart: normalizedChart
      });
      if (!check.valid) {
        return res.status(400).json({ success: false, error: check.message });
      }
      appliedVoucher = { code: check.code, discountType: check.discountType, discountPct: check.discountPct };
    }

    const calc = pricingEngine.calculateCheckoutPrice({
      chart: normalizedChart,
      courseName: courseName || 'HSK 2',
      courseSubjects: siteCfg.courseSubjects,
      planType,
      appliedVoucher,
      includeLiveClass,
      liveGroupTier,
      lessonPriceOverride: isLessonPlan && !isPracticePlan && Number(matchedCatalog?.price || matchedLessonRow?.price) > 0
        ? Number(matchedCatalog?.price || matchedLessonRow?.price)
        : 0,
      lessonPracticePriceOverride: isLessonPlan && isPracticePlan && Number(matchedCatalog?.practicePrice || matchedLessonRow?.practicePrice) > 0
        ? Number(matchedCatalog?.practicePrice || matchedLessonRow?.practicePrice)
        : 0
    });

    const planMeta = {
      per_lesson: { name: 'Lesson Pass', amountLabel: `${resolvedPerLessonPrice.toLocaleString('en-US')} Kyat / lesson` },
      practice_lesson: {
        name: `${String(body.lessonTitle || matchedCatalog?.title || 'Lesson').trim()} (Practice Only)`,
        amountLabel: `${resolvedLessonPracticePrice.toLocaleString('en-US')} Kyat / lesson`
      },
      course: { name: `${courseName || 'HSK 2'} Course Pass`, amountLabel: `${defaultCoursePrice.toLocaleString('en-US')} Kyat / course` },
      practice_course: {
        name: `${courseName || 'HSK 2'} Course (Practice Only)`,
        amountLabel: `${resolvedCoursePracticePrice.toLocaleString('en-US')} Kyat / course`
      },
      live_class: {
        name: `${courseName || 'HSK 1'} Live Class (${calc.liveGroupLabel || 'Group A'})`,
        amountLabel: calc.totalAmount > 0 ? calc.totalAmountLabel : `${resolvedPerLessonPrice.toLocaleString('en-US')} Kyat`
      }
    }[planType];

    const lessonTitle = isLessonPlan
      ? String(
          body.lessonTitle ||
            (isPracticePlan ? 'Practice Only Lesson' : 'Paid Lesson Unlock')
        )
          .trim()
          .slice(0, 160)
      : String(body.lessonTitle || planMeta.name).trim().slice(0, 160);
    const amountLabel = calc.totalAmount > 0
      ? String(calc.totalAmountLabel).slice(0, 60)
      : String(body.amountLabel || planMeta.amountLabel).trim().slice(0, 60);
    const contactChannel = body.contactChannel === 'email' ? 'email' : body.contactChannel === 'viber' ? 'viber' : 'telegram';
    const contactHandle = String(body.contactHandle || user.phoneNumber || user.email || '').trim().slice(0, 80);
    const note = String(body.note || '').trim().slice(0, 400);

    if (!contactHandle) {
      return res.status(400).json({ success: false, error: 'Please provide your email or Telegram contact handle.' });
    }

    const candidateReqId = String(body.requestId || '').trim();
    let requestId = /^req_[a-zA-Z0-9_-]{4,64}$/.test(candidateReqId)
      ? candidateReqId
      : `req_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    const existingReq = store.subscriptionRequests.find((r) => r.requestId === requestId);
    if (existingReq) {
      if (existingReq.userId === user.uid) {
        const myRequests = store.subscriptionRequests.filter((r) => r.userId === user.uid);
        return res.status(201).json({ success: true, request: existingReq, myRequests });
      }
      requestId = `req_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    }

    const nowIso = new Date().toISOString();
    const requestItem = {
      requestId,
      userId: user.uid,
      username: user.username,
      userEmail: user.email,
      userPhone: user.phoneNumber || '',
      planType,
      lessonId,
      courseName: courseName || calc.courseName || 'HSK 2',
      lessonTitle,
      amountLabel,
      contactChannel,
      contactHandle,
      note,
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
    };

    store.subscriptionRequests.unshift(requestItem);
    const pendingJson = syncUserPendingUnlocksServer(store, user.uid);
    const reqQueueItem = enqueueEmailTemplateServer(store, {
      uid: user.uid,
      recipientEmail: user.email,
      recipientName: user.username,
      role: user.role,
      templateId: 'membership_request',
      source: 'membership_request',
      context: {
        planTitle: lessonTitle,
        amountLabel,
        requestId
      }
    });
    writeAuthStore(store);

    const membershipRequestEmailSent = false;
    if (reqQueueItem) {
      void tryAutoSendWelcomeItemServer(store, reqQueueItem, {
        templateId: 'membership_request',
        context: reqQueueItem.context
      }).catch(() => false);
    }

    const myRequests = store.subscriptionRequests.filter((r) => r.userId === user.uid);
    const freshProfile = store.users[user.uid] ? sanitizeUserPublic(store.users[user.uid]) : null;
    if (freshProfile) freshProfile.pendingUnlockRequestsJson = pendingJson;
    const renewedToken = signAuthToken(user, req.authSessionId || '');
    res.status(201).json({
      success: true,
      token: renewedToken,
      request: requestItem,
      myRequests,
      ...(freshProfile ? { profile: freshProfile } : {}),
      membershipRequestEmailSent,
      membershipRequestQueueItem: reqQueueItem ? sanitizeWelcomeQueueItemServer(reqQueueItem) : null
    });
  } catch (err) {
    console.error('POST /api/requests error:', err);
    res.status(500).json({ success: false, error: 'Unable to submit subscription request.' });
  }
});

app.delete('/api/requests/:requestId', requireAuthToken, (req, res) => {
  try {
    const requestId = String(req.params.requestId || '').trim();
    const store = readAuthStore();
    const idx = store.subscriptionRequests.findIndex((r) => r.requestId === requestId);
    if (idx < 0) {
      return res.status(404).json({ success: false, error: 'Subscription request not found.' });
    }
    const target = store.subscriptionRequests[idx];
    const isAdmin = req.authUser.role === 'admin';
    if (target.userId !== req.authUser.uid && !isAdmin) {
      return res.status(403).json({ success: false, error: 'Not authorized to cancel this request.' });
    }
    if (target.status !== 'pending' && !isAdmin) {
      return res.status(400).json({ success: false, error: 'Only pending requests can be cancelled.' });
    }

    store.subscriptionRequests.splice(idx, 1);
    const ownerUid = String(target.userId || req.authUser.uid);
    const ownerPendingJson = syncUserPendingUnlocksServer(store, ownerUid);
    writeAuthStore(store);
    const myRequests = store.subscriptionRequests.filter((r) => r.userId === req.authUser.uid);
    const freshProfile = store.users[req.authUser.uid] ? sanitizeUserPublic(store.users[req.authUser.uid]) : null;
    if (freshProfile && freshProfile.uid === ownerUid) {
      freshProfile.pendingUnlockRequestsJson = ownerPendingJson;
    }
    res.json({ success: true, myRequests, ...(freshProfile ? { profile: freshProfile } : {}) });
  } catch (err) {
    console.error('DELETE /api/requests/:requestId error:', err);
    res.status(500).json({ success: false, error: 'Unable to cancel request.' });
  }
});

// --- Protected Admin Endpoints ---

// Legacy raw workbook upload (used by curriculum Excel uploader)
app.post('/api/upload-excel', requireAdminAnyPermission([['lessons', 'create'], ['lessons', 'edit'], ['stories', 'create'], ['stories', 'edit']]), express.raw({ type: '*/*', limit: '25mb' }), (req, res) => {
  try {
    const excelPath = path.join(__dirname, 'data', 'lessons.xlsx');
    if (!req.body || req.body.length === 0) {
      return res.status(400).json({ success: false, error: 'No Excel file provided.' });
    }

    const testWorkbook = XLSX.read(req.body, { type: 'buffer' });
    if (!testWorkbook.SheetNames || !testWorkbook.SheetNames.length) {
      return res.status(400).json({ success: false, error: 'Invalid Excel workbook.' });
    }

    fs.writeFileSync(excelPath, req.body);
    syncLessonsJson();
    const data = parseLessonsWorkbook();
    const lessonCatalog = syncCatalogFromLessonsRows(data.sheets.Lessons || [], req.authUser?.uid || 'admin');

    res.json({
      success: true,
      message: 'data/lessons.xlsx updated successfully!',
      sheetNames: data.sheetNames,
      sheets: data.sheets,
      lessonCatalog
    });
  } catch (err) {
    console.error('API upload-excel error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Update homepage / contact / featured config cache on disk
const SITE_CONFIG_ANY_PERMISSIONS_SERVER = [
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
];
const handleAdminSiteConfigSave = async (req, res) => {
  try {
    const existing = readSiteConfigFile();
    const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
    const rbac = req.adminRbac;
    const filteredBody = {};
    let allowedChangedCount = 0;
    const deniedChanged = [];
    for (const [k, v] of Object.entries(rawBody)) {
      if (k === '_pendingServerSync' || k === '_savedLocallyOnly') continue;
      if (!rbac || rbac.isSuperAdmin || isSiteConfigFieldAllowedForRbacServer(k, rbac)) {
        filteredBody[k] = v;
        if (JSON.stringify(existing[k]) !== JSON.stringify(v)) {
          allowedChangedCount++;
        }
      } else if (JSON.stringify(existing[k]) !== JSON.stringify(v)) {
        deniedChanged.push(k);
      }
    }
    if (deniedChanged.length > 0 && allowedChangedCount === 0) {
      return res.status(403).json({
        success: false,
        code: 'permission-denied',
        error: `Permission denied: your role cannot modify site configuration field(s): ${deniedChanged.join(', ')}.`
      });
    }
    const mergedInput = { ...existing, ...filteredBody };
    const clean = sanitizeSiteConfigInput(mergedInput);
    clean.updatedAt = new Date().toISOString();
    const serialized = JSON.stringify(clean, null, 2);
    fs.writeFileSync(SITE_CONFIG_PATH, serialized, 'utf8');
    const ghRes = await commitBufferToGitHubNode(
      'data/site-config.json',
      Buffer.from(serialized, 'utf8'),
      'Update site-config.json'
    ).catch((e) => ({ ok: false, error: e?.message || '' }));
    res.json({ success: true, config: clean, githubSync: ghRes });
  } catch (err) {
    console.error('API admin site-config error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
};
app.put('/api/admin/site-config', requireAdminAnyPermission(SITE_CONFIG_ANY_PERMISSIONS_SERVER), jsonParser, handleAdminSiteConfigSave);
app.post('/api/admin/site-config', requireAdminAnyPermission(SITE_CONFIG_ANY_PERMISSIONS_SERVER), jsonParser, handleAdminSiteConfigSave);
app.put('/api/site-config', requireAdminAnyPermission(SITE_CONFIG_ANY_PERMISSIONS_SERVER), jsonParser, handleAdminSiteConfigSave);
app.post('/api/site-config', requireAdminAnyPermission(SITE_CONFIG_ANY_PERMISSIONS_SERVER), jsonParser, handleAdminSiteConfigSave);

// =============================================================================
// Private Pricing Margins (Teacher Salary / Jiede Profit) & Voucher Registry
// Admin-only storage — NEVER returned in /api/site-config or static assets.
// =============================================================================
const PRIVATE_MARGINS_PATH = path.join(DATA_DIR, 'private-pricing-margins.json');

function sanitizeTeacherMarginEntry(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const nn = (v) => {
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

function sanitizeVoucherEntry(raw, fallbackId) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const code = pricingEngine.normalizeVoucherCode(src.code || '');
  if (!code) return null;
  const nowIso = new Date().toISOString();
  const maxUsesNum = Number(src.maxUses);
  const usedCountNum = Number(src.usedCount);
  return {
    id: String(src.id || fallbackId || `vch_${crypto.randomBytes(4).toString('hex')}`).trim().slice(0, 64),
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

function readPrivatePricingStore() {
  try {
    if (fs.existsSync(PRIVATE_MARGINS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(PRIVATE_MARGINS_PATH, 'utf8'));
      const rawMargins = parsed && typeof parsed.teacherMargins === 'object' && parsed.teacherMargins ? parsed.teacherMargins : {};
      const teacherMargins = {};
      for (const [k, v] of Object.entries(rawMargins)) {
        const key = String(k || '').trim();
        if (key) teacherMargins[key] = sanitizeTeacherMarginEntry(v);
      }
      const rawVouchers = Array.isArray(parsed?.vouchers) ? parsed.vouchers : [];
      const vouchers = rawVouchers.map((v) => sanitizeVoucherEntry(v)).filter(Boolean);
      return {
        teacherMargins,
        vouchers,
        updatedAt: String(parsed?.updatedAt || '')
      };
    }
  } catch (err) {
    console.warn('Could not read private-pricing-margins.json:', err.message);
  }
  const defaults = {};
  for (const [k, v] of Object.entries(pricingEngine.DEFAULT_STARTER_TEACHER_MARGINS)) {
    defaults[k] = sanitizeTeacherMarginEntry(v);
  }
  return { teacherMargins: defaults, vouchers: [], updatedAt: '' };
}

function writePrivatePricingStore(nextStore) {
  const clean = {
    teacherMargins: nextStore.teacherMargins || {},
    vouchers: Array.isArray(nextStore.vouchers) ? nextStore.vouchers : [],
    updatedAt: new Date().toISOString()
  };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(PRIVATE_MARGINS_PATH, JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

function incrementVoucherUsageServer(code) {
  const norm = pricingEngine.normalizeVoucherCode(code);
  if (!norm) return;
  const store = readPrivatePricingStore();
  const v = store.vouchers.find((item) => pricingEngine.normalizeVoucherCode(item.code) === norm);
  if (v) {
    v.usedCount = (Number(v.usedCount) || 0) + 1;
    v.updatedAt = new Date().toISOString();
    writePrivatePricingStore(store);
  }
}

app.get(
  '/api/admin/pricing-margins',
  requireAdminAnyPermission([
    ['pricing', 'view'],
    ['pricing', 'edit'],
    ['pricing', 'viewMargins'],
    ['pricing', 'editMargins'],
    ['pricing', 'manageVouchers']
  ]),
  (req, res) => {
    try {
      const priv = readPrivatePricingStore();
      const canViewMargins =
        hasRbacPermissionServer(req.adminRbac, 'pricing', 'viewMargins') ||
        hasRbacPermissionServer(req.adminRbac, 'pricing', 'editMargins');
      const canViewVouchers =
        hasRbacPermissionServer(req.adminRbac, 'pricing', 'manageVouchers') ||
        hasRbacPermissionServer(req.adminRbac, 'pricing', 'view');
      res.json({
        success: true,
        teacherMargins: canViewMargins ? priv.teacherMargins : {},
        vouchers: canViewVouchers ? priv.vouchers : [],
        updatedAt: priv.updatedAt
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message || 'Failed to load pricing margins.' });
    }
  }
);

app.put('/api/admin/pricing-margins', requireAdminPermission('pricing', 'editMargins'), jsonParser, (req, res) => {
  try {
    const priv = readPrivatePricingStore();
    const rawMargins = req.body && typeof req.body.teacherMargins === 'object' && req.body.teacherMargins ? req.body.teacherMargins : {};
    const nextMargins = {};
    for (const [k, v] of Object.entries(rawMargins)) {
      const cleanKey = String(k || '').trim().slice(0, 80);
      if (!cleanKey) continue;
      nextMargins[cleanKey] = sanitizeTeacherMarginEntry(v);
    }
    const saved = writePrivatePricingStore({ ...priv, teacherMargins: nextMargins });
    const canViewVouchers =
      hasRbacPermissionServer(req.adminRbac, 'pricing', 'manageVouchers') ||
      hasRbacPermissionServer(req.adminRbac, 'pricing', 'view');
    res.json({
      success: true,
      teacherMargins: saved.teacherMargins,
      vouchers: canViewVouchers ? saved.vouchers : [],
      updatedAt: saved.updatedAt
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message || 'Failed to save pricing margins.' });
  }
});

app.post('/api/admin/vouchers', requireAdminPermission('pricing', 'manageVouchers'), jsonParser, (req, res) => {
  try {
    const priv = readPrivatePricingStore();
    const entry = sanitizeVoucherEntry(req.body || {});
    if (!entry) {
      return res.status(400).json({ success: false, error: 'Please enter a valid voucher code (letters, numbers, dash, underscore).' });
    }
    if (priv.vouchers.some((v) => pricingEngine.normalizeVoucherCode(v.code) === entry.code)) {
      return res.status(409).json({ success: false, error: `Voucher code ${entry.code} already exists.` });
    }
    priv.vouchers.unshift(entry);
    const saved = writePrivatePricingStore(priv);
    res.status(201).json({ success: true, voucher: entry, vouchers: saved.vouchers });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message || 'Failed to create voucher.' });
  }
});

app.put('/api/admin/vouchers/:id', requireAdminPermission('pricing', 'manageVouchers'), jsonParser, (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const priv = readPrivatePricingStore();
    const idx = priv.vouchers.findIndex((v) => v.id === id);
    if (idx < 0) return res.status(404).json({ success: false, error: 'Voucher not found.' });
    const merged = sanitizeVoucherEntry({ ...priv.vouchers[idx], ...(req.body || {}), id }, id);
    if (!merged) return res.status(400).json({ success: false, error: 'Invalid voucher code.' });
    if (priv.vouchers.some((v, i) => i !== idx && pricingEngine.normalizeVoucherCode(v.code) === merged.code)) {
      return res.status(409).json({ success: false, error: `Voucher code ${merged.code} already exists.` });
    }
    merged.createdAt = priv.vouchers[idx].createdAt;
    priv.vouchers[idx] = merged;
    const saved = writePrivatePricingStore(priv);
    res.json({ success: true, voucher: merged, vouchers: saved.vouchers });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message || 'Failed to update voucher.' });
  }
});

app.delete('/api/admin/vouchers/:id', requireAdminPermission('pricing', 'manageVouchers'), (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const priv = readPrivatePricingStore();
    const next = priv.vouchers.filter((v) => v.id !== id);
    if (next.length === priv.vouchers.length) {
      return res.status(404).json({ success: false, error: 'Voucher not found.' });
    }
    const saved = writePrivatePricingStore({ ...priv, vouchers: next });
    res.json({ success: true, vouchers: saved.vouchers });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message || 'Failed to delete voucher.' });
  }
});

app.post('/api/pricing/validate-voucher', jsonParser, (req, res) => {
  try {
    const code = pricingEngine.normalizeVoucherCode(req.body?.code || '');
    const courseName = String(req.body?.courseName || '').trim();
    const planType = String(req.body?.planType || 'course').trim().toLowerCase();
    const siteCfg = readSiteConfigFile();
    const chart = pricingEngine.normalizePricingChart(siteCfg.pricingChart, courseName ? [courseName] : [], siteCfg.courseSubjects);
    const priv = readPrivatePricingStore();
    const matched = priv.vouchers.find((v) => pricingEngine.normalizeVoucherCode(v.code) === code);
    const result = pricingEngine.validateVoucherRecord(matched, { code, courseName, courseSubjects: siteCfg.courseSubjects, planType, chart });
    return res.status(result.valid ? 200 : 400).json(result);
  } catch (err) {
    return res.status(500).json({ valid: false, message: 'Could not validate voucher code right now.' });
  }
});

// Create a new course in site-config
app.post('/api/admin/courses', requireAdminPermission('lessons', 'manageCourses'), jsonParser, (req, res) => {
  try {
    const rawName = String(req.body?.name || '').trim();
    if (!rawName) {
      return res.status(400).json({ success: false, error: 'Course name is required.' });
    }
    const normName = normalizeCourseNameServer(rawName);
    const targetSlug = courseSlugServer(normName);
    if (!targetSlug) {
      return res.status(400).json({ success: false, error: 'Course name must contain valid letters or numbers.' });
    }
    const rawPrice = typeof req.body?.price === 'string' ? req.body.price.replace(/,/g, '').trim() : req.body?.price;
    const priceNum = Number(rawPrice);
    const price = rawPrice !== undefined && rawPrice !== null && rawPrice !== '' && Number.isFinite(priceNum) && priceNum >= 0
      ? Math.round(priceNum)
      : (targetSlug === 'hsk2' ? 280000 : 100);

    const rawPracticePrice =
      typeof req.body?.practicePrice === 'string'
        ? req.body.practicePrice.replace(/,/g, '').trim()
        : req.body?.practicePrice;
    const pracNum = Number(rawPracticePrice);

    const currentCfg = readSiteConfigFile();
    const defaultPrac = Number(currentCfg.practicePrice) > 0 ? Math.round(Number(currentCfg.practicePrice)) : 55000;
    const practicePrice =
      rawPracticePrice !== undefined && rawPracticePrice !== null && rawPracticePrice !== '' && Number.isFinite(pracNum) && pracNum > 0
        ? Math.round(pracNum)
        : defaultPrac;
    let lessonsRows = [];
    try {
      lessonsRows = parseLessonsWorkbook().sheets.Lessons || [];
    } catch (_) {}

    const existingNames = new Set((currentCfg.courses || []).map(courseSlugServer));
    lessonsRows.forEach((l) => existingNames.add(courseSlugServer(getLessonCourseServer(l))));

    if (existingNames.has(targetSlug)) {
      return res.status(409).json({ success: false, error: `Course "${normName}" already exists.` });
    }

    const nextCourses = [...(currentCfg.courses || []), normName];
    const nextPrices = { ...(currentCfg.coursePrices || {}), [normName]: price };
    const nextPracticePrices = { ...(currentCfg.coursePracticePrices || {}), [normName]: practicePrice };
    const nextIntroVideos = { ...(currentCfg.courseIntroVideos || {}) };
    const cleanIntroVideo = typeof req.body?.introVideoUrl === 'string' ? req.body.introVideoUrl.trim().slice(0, 1000) : '';
    if (cleanIntroVideo) {
      nextIntroVideos[normName] = cleanIntroVideo;
    }
    const showInLessonPage = req.body && req.body.showInLessonPage === true;
    const nextHiddenCourses = (currentCfg.hiddenCourses || []).filter((c) => courseSlugServer(c) !== targetSlug);
    if (!showInLessonPage) {
      nextHiddenCourses.push(normName);
    }
    const cleanCfg = sanitizeSiteConfigInput({
      ...currentCfg,
      courses: nextCourses,
      coursePrices: nextPrices,
      coursePracticePrices: nextPracticePrices,
      courseIntroVideos: nextIntroVideos,
      hiddenCourses: nextHiddenCourses
    });
    fs.writeFileSync(SITE_CONFIG_PATH, JSON.stringify(cleanCfg, null, 2), 'utf8');
    res.status(201).json({ success: true, course: { name: normName, price, practicePrice, introVideoUrl: cleanIntroVideo, showInLessonPage, lessonCount: 0 }, config: cleanCfg });
  } catch (err) {
    console.error('POST /api/admin/courses error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Edit / Rename a course with automatic cascade across lessons, catalog & user subscriptions
app.put('/api/admin/courses/:courseName', requireAdminPermission('lessons', 'manageCourses'), jsonParser, (req, res) => {
  try {
    const oldRaw = decodeURIComponent(String(req.params.courseName || '').trim());
    if (!oldRaw) {
      return res.status(400).json({ success: false, error: 'Original course name is required.' });
    }
    const oldNorm = normalizeCourseNameServer(oldRaw);
    const oldSlug = courseSlugServer(oldNorm);

    const newRaw = String(req.body?.newName !== undefined ? req.body.newName : oldNorm).trim();
    if (!newRaw) {
      return res.status(400).json({ success: false, error: 'New course name cannot be empty.' });
    }
    const newNorm = normalizeCourseNameServer(newRaw);
    const newSlug = courseSlugServer(newNorm);
    if (!newSlug) {
      return res.status(400).json({ success: false, error: 'Course name must contain valid letters or numbers.' });
    }

    const currentCfg = readSiteConfigFile();
    const excelPath = path.join(__dirname, 'data', 'lessons.xlsx');
    const lessonsWb = fs.existsSync(excelPath) ? parseLessonsWorkbook() : { sheets: { Lessons: [] } };
    const lessonsRows = Array.isArray(lessonsWb.sheets.Lessons) ? lessonsWb.sheets.Lessons : [];

    // Check collision only when renaming to a different slug
    if (newSlug !== oldSlug) {
      const existingSlugs = new Set((currentCfg.courses || []).map(courseSlugServer));
      lessonsRows.forEach((l) => existingSlugs.add(courseSlugServer(getLessonCourseServer(l))));
      if (existingSlugs.has(newSlug)) {
        return res.status(409).json({
          success: false,
          error: `Course "${newNorm}" already exists. Choose a unique course name.`
        });
      }
    }

    const prevPrice =
      Object.entries(currentCfg.coursePrices || {}).find(([k]) => courseSlugServer(k) === oldSlug)?.[1] ?? (oldSlug === 'hsk2' ? 280000 : 100);
    const rawReqPrice = typeof req.body?.price === 'string' ? req.body.price.replace(/,/g, '').trim() : req.body?.price;
    const priceNum = rawReqPrice !== undefined && rawReqPrice !== null && rawReqPrice !== '' ? Number(rawReqPrice) : Number(prevPrice);
    const nextPrice = Number.isFinite(priceNum) && priceNum >= 0 ? Math.round(priceNum) : Math.round(Number(prevPrice) || 280000);

    // 1. Update site-config courses & coursePrices
    const updatedCourses = [];
    const seenSlugs = new Set();
    let replacedOld = false;
    (currentCfg.courses || []).forEach((c) => {
      const s = courseSlugServer(c);
      if (s === oldSlug) {
        if (!seenSlugs.has(newSlug)) {
          seenSlugs.add(newSlug);
          updatedCourses.push(newNorm);
        }
        replacedOld = true;
      } else if (s && !seenSlugs.has(s)) {
        seenSlugs.add(s);
        updatedCourses.push(c);
      }
    });
    if (!replacedOld && !seenSlugs.has(newSlug)) {
      updatedCourses.push(newNorm);
    }

    const prevPracticePrice =
      Object.entries(currentCfg.coursePracticePrices || {}).find(([k]) => courseSlugServer(k) === oldSlug)?.[1] ??
      (Number(currentCfg.practicePrice) > 0 ? Math.round(Number(currentCfg.practicePrice)) : 55000);
    const rawReqPracticePrice =
      typeof req.body?.practicePrice === 'string'
        ? req.body.practicePrice.replace(/,/g, '').trim()
        : req.body?.practicePrice;
    const pracPriceNum =
      rawReqPracticePrice !== undefined && rawReqPracticePrice !== null && rawReqPracticePrice !== ''
        ? Number(rawReqPracticePrice)
        : Number(prevPracticePrice);
    const nextPracticePrice =
      Number.isFinite(pracPriceNum) && pracPriceNum > 0
        ? Math.round(pracPriceNum)
        : Math.round(Number(prevPracticePrice) || 55000);

    const nextPrices = {};
    Object.entries(currentCfg.coursePrices || {}).forEach(([k, v]) => {
      if (courseSlugServer(k) !== oldSlug && courseSlugServer(k) !== newSlug) {
        nextPrices[k] = v;
      }
    });
    nextPrices[newNorm] = nextPrice;

    const nextPracticePrices = {};
    Object.entries(currentCfg.coursePracticePrices || {}).forEach(([k, v]) => {
      if (courseSlugServer(k) !== oldSlug && courseSlugServer(k) !== newSlug) {
        nextPracticePrices[k] = v;
      }
    });
    nextPracticePrices[newNorm] = nextPracticePrice;

    let prevIntroVideo = '';
    const nextIntroVideos = {};
    Object.entries(currentCfg.courseIntroVideos || {}).forEach(([k, v]) => {
      const kSlug = courseSlugServer(k);
      const cleanVal = typeof v === 'string' ? v.trim().slice(0, 1000) : '';
      if (kSlug === oldSlug) {
        if (cleanVal) prevIntroVideo = cleanVal;
        return;
      }
      if (kSlug === newSlug) return;
      if (cleanVal) nextIntroVideos[k] = cleanVal;
    });
    const resolvedIntroVideo =
      req.body && Object.prototype.hasOwnProperty.call(req.body, 'introVideoUrl')
        ? String(req.body.introVideoUrl || '').trim().slice(0, 1000)
        : prevIntroVideo;
    if (resolvedIntroVideo) {
      nextIntroVideos[newNorm] = resolvedIntroVideo;
    }

    const prevHiddenList = Array.isArray(currentCfg.hiddenCourses) ? currentCfg.hiddenCourses : [];
    const wasHidden = prevHiddenList.some((c) => courseSlugServer(c) === oldSlug);
    const resolvedShowInLessonPage =
      req.body && typeof req.body.showInLessonPage === 'boolean' ? req.body.showInLessonPage : !wasHidden;
    const nextHiddenCourses = prevHiddenList.filter((c) => {
      const s = courseSlugServer(c);
      return s !== oldSlug && s !== newSlug;
    });
    if (!resolvedShowInLessonPage) {
      nextHiddenCourses.push(newNorm);
    }

    const cleanCfg = sanitizeSiteConfigInput({
      ...currentCfg,
      courses: updatedCourses,
      coursePrices: nextPrices,
      coursePracticePrices: nextPracticePrices,
      courseIntroVideos: nextIntroVideos,
      hiddenCourses: nextHiddenCourses
    });
    fs.writeFileSync(SITE_CONFIG_PATH, JSON.stringify(cleanCfg, null, 2), 'utf8');

    // 2. Cascade rename across Lessons in lessons.xlsx & lessons.json
    let updatedLessonsResult = null;
    const renamedLessonIds = new Set();
    if (newNorm !== oldNorm || newSlug !== oldSlug) {
      const nextLessonsRows = lessonsRows.map((l) => {
        if (courseSlugServer(getLessonCourseServer(l)) === oldSlug) {
          if (l.id) renamedLessonIds.add(String(l.id).trim().toLowerCase());
          const curLevel = String(l.level || '').trim();
          return {
            ...l,
            course: newNorm,
            category: newNorm,
            categoryKey: newSlug || 'course',
            categoryNum: newNorm,
            level: !curLevel || courseSlugServer(curLevel) === oldSlug ? newNorm : curLevel
          };
        }
        return l;
      });
      if (fs.existsSync(excelPath)) {
        updatedLessonsResult = writeUpdatedWorkbook(
          excelPath,
          { Lessons: nextLessonsRows },
          ['Lessons', 'Exercises', 'Writing', 'Vocabulary', 'Games', 'Pronunciation', 'Bonus']
        );
        syncLessonsJson();
      }
    }

    // 3. Cascade rename across auth-store.json (lessonCatalog, user subscribedCourses & practiceCourses, requests)
    const store = readAuthStore();
    if (newNorm !== oldNorm || newSlug !== oldSlug) {
      Object.values(store.lessonCatalog || {}).forEach((item) => {
        if (!item) return;
        const itemIdLow = String(item.lessonId || '').trim().toLowerCase();
        if (courseSlugServer(item.course) === oldSlug || renamedLessonIds.has(itemIdLow)) {
          item.course = newNorm;
          item.updatedAt = new Date().toISOString();
        }
      });

      const remapCourseArray = (arr) =>
        Array.from(
          new Set(
            (Array.isArray(arr) ? arr : [])
              .map((c) => (courseSlugServer(c) === oldSlug ? newNorm : normalizeCourseNameServer(c)))
              .filter(Boolean)
          )
        ).slice(0, 50);

      Object.values(store.users || {}).forEach((u) => {
        if (!u) return;
        u.subscribedCourses = remapCourseArray(u.subscribedCourses);
        u.practiceCourses = remapCourseArray(u.practiceCourses);
        u.updatedAt = new Date().toISOString();
      });

      (store.subscriptionRequests || []).forEach((r) => {
        if (!r) return;
        if (courseSlugServer(r.courseName) === oldSlug) {
          r.courseName = newNorm;
          if (r.planType === 'practice_course') {
            r.lessonTitle = `${newNorm} Course (Practice Only)`;
          } else if (r.planType === 'course') {
            r.lessonTitle = `${newNorm} Course Pass`;
          }
          r.updatedAt = new Date().toISOString();
        }
      });

      writeAuthStore(store);
    }

    const allUsers = Object.values(store.users || {}).map(sanitizeUserPublic);
    const allRequests = [...(store.subscriptionRequests || [])];

    res.json({
      success: true,
      config: cleanCfg,
      lessonsSheets: updatedLessonsResult ? updatedLessonsResult.sheets : null,
      lessonCatalog: store.lessonCatalog || {},
      allUsers,
      allRequests
    });
  } catch (err) {
    console.error('PUT /api/admin/courses/:courseName error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Delete a course (strictly blocked if any lessons belong to the course)
app.delete('/api/admin/courses/:courseName', requireAdminPermission('lessons', 'manageCourses'), (req, res) => {
  try {
    const rawName = decodeURIComponent(String(req.params.courseName || '').trim());
    if (!rawName) {
      return res.status(400).json({ success: false, error: 'Course name is required.' });
    }
    const normName = normalizeCourseNameServer(rawName);
    const targetSlug = courseSlugServer(normName);

    let lessonsRows = [];
    try {
      lessonsRows = parseLessonsWorkbook().sheets.Lessons || [];
    } catch (_) {}

    const assignedCount = lessonsRows.filter((l) => courseSlugServer(getLessonCourseServer(l)) === targetSlug).length;
    if (assignedCount > 0) {
      return res.status(409).json({
        success: false,
        error: `Cannot delete "${normName}" because ${assignedCount} lesson(s) are still under this course. Move or delete those lessons first.`
      });
    }

    const currentCfg = readSiteConfigFile();
    const nextCourses = (currentCfg.courses || []).filter((c) => courseSlugServer(c) !== targetSlug);
    const nextPrices = {};
    Object.entries(currentCfg.coursePrices || {}).forEach(([k, v]) => {
      if (courseSlugServer(k) !== targetSlug) {
        nextPrices[k] = v;
      }
    });
    const nextPracticePrices = {};
    Object.entries(currentCfg.coursePracticePrices || {}).forEach(([k, v]) => {
      if (courseSlugServer(k) !== targetSlug) {
        nextPracticePrices[k] = v;
      }
    });
    const nextIntroVideos = {};
    Object.entries(currentCfg.courseIntroVideos || {}).forEach(([k, v]) => {
      if (courseSlugServer(k) !== targetSlug && typeof v === 'string' && v.trim()) {
        nextIntroVideos[k] = v.trim().slice(0, 1000);
      }
    });

    const nextHiddenCourses = (currentCfg.hiddenCourses || []).filter((c) => courseSlugServer(c) !== targetSlug);

    const cleanCfg = sanitizeSiteConfigInput({
      ...currentCfg,
      courses: nextCourses,
      coursePrices: nextPrices,
      coursePracticePrices: nextPracticePrices,
      courseIntroVideos: nextIntroVideos,
      hiddenCourses: nextHiddenCourses
    });
    fs.writeFileSync(SITE_CONFIG_PATH, JSON.stringify(cleanCfg, null, 2), 'utf8');
    res.json({ success: true, config: cleanCfg });
  } catch (err) {
    console.error('DELETE /api/admin/courses/:courseName error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Multer configuration for local media uploads (images, videos, audio)
const ALLOWED_MEDIA = {
  '.jpg': 'images',
  '.jpeg': 'images',
  '.png': 'images',
  '.webp': 'images',
  '.gif': 'images',
  '.svg': 'images',
  '.mp4': 'videos',
  '.webm': 'videos',
  '.mov': 'videos',
  '.m4v': 'videos',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.pdf': 'documents',
  '.doc': 'documents',
  '.docx': 'documents',
  '.txt': 'documents',
  '.rtf': 'documents',
  '.odt': 'documents',
  '.zip': 'documents'
};

const mediaStorage = multer.diskStorage({
  destination(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const bucket = ALLOWED_MEDIA[ext];
    if (!bucket) {
      return cb(new Error('Unsupported file extension.'));
    }
    const targetDir = DIRECT_ASSET_SUBDIRS[bucket] || DIRECT_ASSET_SUBDIRS.images;
    fs.mkdirSync(targetDir, { recursive: true });
    cb(null, targetDir);
  },
  filename(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const base = path
      .basename(file.originalname || 'media', ext)
      .toLowerCase()
      .replace(/[^a-z0-9_\-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'media';
    const stamp = Date.now();
    const rand = Math.random().toString(36).slice(2, 6);
    cb(null, `${base}-${stamp}-${rand}${ext}`);
  }
});

const uploadMediaMiddleware = multer({
  storage: mediaStorage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_MEDIA[ext]) {
      return cb(new Error(`File type ${ext || 'unknown'} is not permitted. Upload image, video, or audio files.`));
    }
    cb(null, true);
  }
});

const MAX_EXPRESS_CHUNKED_BYTES = 50 * 1024 * 1024;
const EXPRESS_CHUNK_BYTES = 256 * 1024;
const EXPRESS_UPLOAD_STAGING_DIR = path.join(__dirname, 'assets', 'uploads', '.staging');
const expressChunkSessions = new Map();

app.post(['/api/admin/upload-media/init', '/api/teacher/upload-media/init'], requireTeacherOrAdminAnyPermission(MEDIA_UPLOAD_PERMISSIONS_SERVER), jsonParser, (req, res) => {
  try {
    const filename = String(req.body?.filename || '').trim();
    const size = Number(req.body?.size) || 0;
    const ext = path.extname(filename).toLowerCase();
    const mediaType = ALLOWED_MEDIA[ext];
    if (!filename || size <= 0) {
      return res.status(400).json({ success: false, error: 'Valid filename and file size are required.' });
    }
    if (!mediaType) {
      return res.status(400).json({ success: false, error: `File type ${ext || 'unknown'} is not permitted.` });
    }
    if (size > MAX_EXPRESS_CHUNKED_BYTES) {
      const mb = (size / (1024 * 1024)).toFixed(2);
      return res.status(413).json({ success: false, error: `File "${filename}" (${mb} MB) exceeds the 50 MB upload limit.` });
    }
    const base =
      path
        .basename(filename, ext)
        .toLowerCase()
        .replace(/[^a-z0-9_\-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'media';
    const mediaId = `${base}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const finalFilename = `${base}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}${ext}`;
    const chunkCount = Math.max(1, Math.ceil(size / EXPRESS_CHUNK_BYTES));
    const stageDir = path.join(EXPRESS_UPLOAD_STAGING_DIR, mediaId);
    fs.mkdirSync(stageDir, { recursive: true });
    expressChunkSessions.set(mediaId, {
      mediaId,
      filename: finalFilename,
      mediaType,
      size,
      chunkSize: EXPRESS_CHUNK_BYTES,
      chunkCount,
      stageDir,
      received: new Set()
    });
    return res.json({
      success: true,
      mediaId,
      filename: finalFilename,
      mediaType,
      chunkSize: EXPRESS_CHUNK_BYTES,
      chunkCount,
      maxUploadBytes: MAX_EXPRESS_CHUNKED_BYTES,
      storage: 'local-disk'
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || 'Chunk init failed.' });
  }
});

app.put(
  ['/api/admin/upload-media/chunk', '/api/teacher/upload-media/chunk'],
  requireTeacherOrAdminAnyPermission(MEDIA_UPLOAD_PERMISSIONS_SERVER),
  express.raw({ type: () => true, limit: '8mb' }),
  (req, res) => {
    try {
      const mediaId = String(req.query.mediaId || '').trim();
      const idx = Number(req.query.index);
      const session = expressChunkSessions.get(mediaId);
      if (!session) {
        return res.status(404).json({ success: false, error: 'Upload session not found.' });
      }
      if (!Number.isInteger(idx) || idx < 0 || idx >= session.chunkCount) {
        return res.status(400).json({ success: false, error: `Chunk index ${req.query.index} is out of range.` });
      }
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
      if (!buf.length) {
        return res.status(400).json({ success: false, error: 'Empty chunk payload.' });
      }
      fs.writeFileSync(path.join(session.stageDir, `${idx}.part`), buf);
      session.received.add(idx);
      return res.json({ success: true, mediaId, index: idx, receivedBytes: buf.length });
    } catch (err) {
      return res.status(500).json({ success: false, error: err?.message || 'Chunk upload failed.' });
    }
  }
);

app.post(['/api/admin/upload-media/complete', '/api/teacher/upload-media/complete'], requireTeacherOrAdminAnyPermission(MEDIA_UPLOAD_PERMISSIONS_SERVER), jsonParser, (req, res) => {
  try {
    const mediaId = String(req.body?.mediaId || '').trim();
    const session = expressChunkSessions.get(mediaId);
    if (!session) {
      return res.status(404).json({ success: false, error: 'Upload session not found.' });
    }
    for (let i = 0; i < session.chunkCount; i++) {
      if (!session.received.has(i)) {
        return res.status(400).json({ success: false, error: `Upload incomplete: missing chunk #${i}.` });
      }
    }
    const targetDir = DIRECT_ASSET_SUBDIRS[session.mediaType] || DIRECT_ASSET_SUBDIRS.images;
    fs.mkdirSync(targetDir, { recursive: true });
    const destPath = path.join(targetDir, session.filename);
    const outStream = fs.createWriteStream(destPath);
    for (let i = 0; i < session.chunkCount; i++) {
      const chunkBuf = fs.readFileSync(path.join(session.stageDir, `${i}.part`));
      outStream.write(chunkBuf);
    }
    outStream.end();
    outStream.on('finish', async () => {
      fs.rmSync(session.stageDir, { recursive: true, force: true });
      expressChunkSessions.delete(mediaId);
      const ghFolder = MEDIA_BUCKET_PUBLIC_FOLDER[session.mediaType] || 'images';
      const canonicalPath = `assets/${ghFolder}/${session.filename}`;
      let ghRes = { ok: false, skipped: true };
      if (process.env.GITHUB_TOKEN && session.size <= NODE_MAX_GITHUB_UPLOAD_BYTES) {
        try {
          const finalBuf = fs.readFileSync(destPath);
          ghRes = await commitBufferToGitHubNode(canonicalPath, finalBuf, `Upload media: ${canonicalPath}`);
        } catch (ghErr) {
          ghRes = { ok: false, error: ghErr?.message || '' };
        }
      } else if (session.size > NODE_MAX_GITHUB_UPLOAD_BYTES) {
        ghRes = { ok: false, skipped: true, overLimit: true, reason: 'Exceeds 25 MB GitHub API limit.' };
      }
      res.json({
        success: true,
        url: canonicalPath,
        relativeUrl: canonicalPath,
        githubPath: ghRes.ok ? canonicalPath : '',
        githubUrl: ghRes.ok ? ghRes.githubUrl : '',
        cloudflareUrl: canonicalPath,
        mediaType: session.mediaType,
        filename: session.filename,
        size: session.size,
        githubSynced: Boolean(ghRes.ok),
        githubSkipped: Boolean(ghRes.skipped),
        overGithubLimit: Boolean(ghRes.overLimit),
        githubError: ghRes.ok || ghRes.skipped ? '' : String(ghRes.error || ''),
        storage: ghRes.ok ? 'github+cloudflare' : 'local-disk'
      });
    });
    outStream.on('error', (writeErr) => {
      res.status(500).json({ success: false, error: writeErr?.message || 'Failed writing final media file.' });
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || 'Upload completion failed.' });
  }
});

app.all(['/api/admin/upload-media/abort', '/api/teacher/upload-media/abort'], requireTeacherOrAdminAnyPermission(MEDIA_UPLOAD_PERMISSIONS_SERVER), jsonParser, (req, res) => {
  const mediaId = String(req.body?.mediaId || req.query.mediaId || '').trim();
  const session = expressChunkSessions.get(mediaId);
  if (session) {
    try {
      fs.rmSync(session.stageDir, { recursive: true, force: true });
    } catch (_) {}
    expressChunkSessions.delete(mediaId);
  }
  return res.json({ success: true });
});

const NODE_AUTO_AUDIO_FILENAME_RE = /^(?:lesson-vocab|lesson-pron|lesson-ex|story-line|story-vocab|story-ex)-.+-[a-f0-9]{8}\.mp3$/i;

function normalizeNodeAudioAssetRel(rawUrl) {
  let s = String(rawUrl || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      s = u.pathname || '';
    } catch (_) {}
  }
  s = s.replace(/\\/g, '/').replace(/^\/+/, '').split('?')[0].split('#')[0];
  if (s.startsWith('api/media-by-path/')) {
    s = s.slice('api/media-by-path/'.length);
  }
  try {
    s = decodeURIComponent(s);
  } catch (_) {}
  return s;
}

function collectNodeReferencedAudioBasenames() {
  const used = new Set();
  const scanValue = (val) => {
    if (!val) return;
    if (typeof val === 'string') {
      const rel = normalizeNodeAudioAssetRel(val);
      if (/^assets\/audio\/[^/]+\.mp3$/i.test(rel)) {
        used.add(path.basename(rel).toLowerCase());
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) scanValue(item);
      return;
    }
    if (typeof val === 'object') {
      for (const v of Object.values(val)) scanValue(v);
    }
  };
  for (const relJson of ['lessons.json', 'stories.json', 'reels_stories.json', 'site-config.json', 'mock-exams.json', 'presentations.json']) {
    const full = path.join(DATA_DIR, relJson);
    if (!fs.existsSync(full)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      scanValue(parsed);
    } catch (_) {}
  }
  return used;
}

function pruneUnusedAutoAudioNode() {
  const audioDir = path.join(__dirname, 'assets', 'audio');
  if (!fs.existsSync(audioDir)) return [];
  const usedNames = collectNodeReferencedAudioBasenames();
  if (usedNames.size === 0) return [];
  const removed = [];
  for (const entry of fs.readdirSync(audioDir)) {
    if (!NODE_AUTO_AUDIO_FILENAME_RE.test(entry)) continue;
    if (usedNames.has(entry.toLowerCase())) continue;
    const full = path.join(audioDir, entry);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        fs.unlinkSync(full);
        removed.push(`assets/audio/${entry}`);
      }
    } catch (_) {}
  }
  return removed;
}

async function generateSingleAdminAudioNode(rawItem) {
  const item = rawItem && typeof rawItem === 'object' ? rawItem : {};
  const text = String(item.text || '').trim();
  if (!text) {
    return { ok: false, skipped: true, reason: 'Empty Mandarin text.' };
  }
  const prefix = String(item.prefix || 'lesson-pron').trim() || 'lesson-pron';
  const lessonId = String(item.lessonId || 'item').trim() || 'item';
  const order = item.order !== undefined ? item.order : 0;
  const voice = normalizeVoiceKey(item.voice, 'female');
  const rate = item.rate ? String(item.rate).trim() : DEFAULT_RATE;

  const meta = await buildDeterministicAudioMeta({ prefix, lessonId, order, text, voice, rate });
  const audioDir = path.join(__dirname, 'assets', 'audio');
  fs.mkdirSync(audioDir, { recursive: true });
  const diskPath = path.join(audioDir, meta.filename);

  let reused = false;
  let buf = null;
  try {
    if (fs.existsSync(diskPath)) {
      const st = fs.statSync(diskPath);
      if (st.isFile() && st.size > 128) {
        reused = true;
        buf = fs.readFileSync(diskPath);
      }
    }
  } catch (_) {}

  if (!reused) {
    const rawBytes = await synthesizeEdgeTtsMp3(meta.text, meta.voiceKey, meta.rate);
    buf = Buffer.from(rawBytes);
    const tmpPath = `${diskPath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmpPath, buf, { mode: 0o644 });
    fs.renameSync(tmpPath, diskPath);
    try {
      fs.chmodSync(diskPath, 0o644);
    } catch (_) {}
  }

  let ghRes = { ok: false, skipped: true };
  if (process.env.GITHUB_TOKEN && buf && (!reused || item.forceGithubSync)) {
    try {
      ghRes = await commitBufferToGitHubNode(
        meta.repoPath,
        buf,
        `Generate Mandarin audio: ${meta.repoPath}`
      );
    } catch (ghErr) {
      ghRes = { ok: false, error: ghErr?.message || '' };
    }
  }

  return {
    ok: true,
    reused,
    url: meta.repoPath,
    repoPath: meta.repoPath,
    filename: meta.filename,
    voice: meta.voiceKey,
    voiceName: meta.voiceName,
    rate: meta.rate,
    size: buf ? buf.length : 0,
    githubSynced: Boolean(ghRes.ok),
    githubUrl: ghRes.ok ? ghRes.githubUrl : '',
    storage: ghRes.ok ? 'github+local' : 'local-disk'
  };
}

app.post('/api/admin/generate-audio', requireAdminAnyPermission([['stories', 'generateAudio'], ['lessons', 'generateAudio']]), jsonParser, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const isBatch = Array.isArray(body.items);
    const rawItems = isBatch ? body.items.slice(0, 80) : [body];
    if (!rawItems.length) {
      return res.status(400).json({ success: false, error: 'No audio generation items supplied.' });
    }

    const results = new Array(rawItems.length);
    let cursor = 0;
    const workerCount = Math.min(3, rawItems.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= rawItems.length) break;
          const item = rawItems[idx];
          try {
            const out = await generateSingleAdminAudioNode(item);
            results[idx] = { index: idx, id: item?.id ?? null, ...out };
          } catch (err) {
            results[idx] = {
              index: idx,
              id: item?.id ?? null,
              ok: false,
              error: err?.message || 'Audio synthesis failed.'
            };
          }
        }
      })
    );

    if (!isBatch) {
      const first = results[0] || { ok: false, error: 'Audio synthesis failed.' };
      if (!first.ok) {
        return res.status(first.skipped ? 400 : 502).json({
          success: false,
          error: first.error || first.reason || 'Audio synthesis failed.',
          results
        });
      }
      return res.json({
        success: true,
        ...first,
        results
      });
    }

    const generatedCount = results.filter((r) => r && r.ok && !r.reused).length;
    const reusedCount = results.filter((r) => r && r.ok && r.reused).length;
    const failedCount = results.filter((r) => !r || (!r.ok && !r.skipped)).length;
    return res.json({
      success: true,
      generatedCount,
      reusedCount,
      failedCount,
      results
    });
  } catch (err) {
    console.error('POST /api/admin/generate-audio error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Audio generation failed.' });
  }
});

app.post('/api/admin/upload-media', requireAdminAnyPermission(MEDIA_UPLOAD_PERMISSIONS_SERVER), (req, res) => {
  uploadMediaMiddleware.single('file')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ success: false, error: err.message || 'Media upload failed.' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No media file attached.' });
    }
    const ext = path.extname(req.file.originalname || '').toLowerCase();
    const mediaType = ALLOWED_MEDIA[ext] || 'images';
    const ghFolder = MEDIA_BUCKET_PUBLIC_FOLDER[mediaType] || 'images';
    const canonicalPath = `assets/${ghFolder}/${req.file.filename}`;
    let ghRes = { ok: false, skipped: true };
    if (process.env.GITHUB_TOKEN && req.file.size <= NODE_MAX_GITHUB_UPLOAD_BYTES) {
      try {
        const buf = fs.readFileSync(req.file.path);
        ghRes = await commitBufferToGitHubNode(canonicalPath, buf, `Upload media: ${canonicalPath}`);
      } catch (ghErr) {
        ghRes = { ok: false, error: ghErr?.message || '' };
      }
    }
    res.json({
      success: true,
      url: canonicalPath,
      relativeUrl: canonicalPath,
      githubPath: ghRes.ok ? canonicalPath : '',
      githubUrl: ghRes.ok ? ghRes.githubUrl : '',
      cloudflareUrl: canonicalPath,
      mediaType,
      filename: req.file.filename,
      size: req.file.size,
      githubSynced: Boolean(ghRes.ok),
      githubSkipped: Boolean(ghRes.skipped),
      overGithubLimit: Boolean(ghRes.overLimit),
      githubError: ghRes.ok || ghRes.skipped ? '' : String(ghRes.error || ''),
      storage: ghRes.ok ? 'github+cloudflare' : 'local-disk'
    });
  });
});

app.get('/api/media-by-path/*', (req, res) => {
  try {
    const rawRel = String(req.params[0] || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rawRel || rawRel.includes('..') || !/^(assets|data)\//i.test(rawRel)) {
      return res.status(400).json({ success: false, error: 'Invalid media path.' });
    }
    const assetsRoot = path.resolve(__dirname, 'assets');
    const directCandidate = path.resolve(__dirname, rawRel);
    if (directCandidate.startsWith(assetsRoot + path.sep) && fs.existsSync(directCandidate) && fs.statSync(directCandidate).isFile()) {
      return res.sendFile(directCandidate);
    }
    // Check assets/uploads/* mirror by filename
    const fname = path.basename(rawRel);
    for (const sub of ['images', 'videos', 'audio', 'documents']) {
      const uploadCandidate = path.resolve(assetsRoot, 'uploads', sub, fname);
      if (uploadCandidate.startsWith(assetsRoot + path.sep) && fs.existsSync(uploadCandidate) && fs.statSync(uploadCandidate).isFile()) {
        return res.sendFile(uploadCandidate);
      }
    }
    return res.status(404).json({ success: false, error: 'Media file not found.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || 'Media lookup failed.' });
  }
});

app.get('/api/media-index', (req, res) => {
  res.json({
    success: true,
    repo: NODE_GITHUB_REPO,
    branch: NODE_GITHUB_BRANCH,
    publicBaseUrl: NODE_GITHUB_PUBLIC_BASE_URL,
    items: []
  });
});

app.get('/api/admin/media-library', requireAdminAnyPermission(MEDIA_LIBRARY_VIEW_PERMISSIONS_SERVER), (req, res) => {
  try {
    const items = [];
    const scanDir = (dirPath, urlPrefix, kindOverride) => {
      if (!fs.existsSync(dirPath)) return;
      for (const entry of fs.readdirSync(dirPath)) {
        const full = path.join(dirPath, entry);
        let stat;
        try {
          stat = fs.statSync(full);
        } catch (_) {
          continue;
        }
        if (!stat.isFile()) continue;
        const ext = path.extname(entry).toLowerCase();
        const mediaBucket = ALLOWED_MEDIA[ext];
        if (!mediaBucket) continue;
        const kind = kindOverride || (mediaBucket === 'videos' ? 'video' : mediaBucket === 'audio' ? 'audio' : mediaBucket === 'documents' ? 'document' : 'image');
        items.push({
          url: `${urlPrefix}/${entry}`,
          name: entry,
          kind,
          size: stat.size,
          source: urlPrefix.includes('uploads') ? 'uploaded' : 'repository'
        });
      }
    };
    scanDir(path.join(__dirname, 'assets', 'video'), 'assets/video', 'video');
    scanDir(path.join(__dirname, 'assets', 'images'), 'assets/images', 'image');
    scanDir(path.join(__dirname, 'assets', 'audio'), 'assets/audio', 'audio');
    scanDir(path.join(__dirname, 'assets', 'documents'), 'assets/documents', 'document');
    scanDir(UPLOAD_SUBDIRS.videos, 'assets/uploads/videos', 'video');
    scanDir(UPLOAD_SUBDIRS.images, 'assets/uploads/images', 'image');
    scanDir(UPLOAD_SUBDIRS.audio, 'assets/uploads/audio', 'audio');
    scanDir(UPLOAD_SUBDIRS.documents, 'assets/uploads/documents', 'document');
    res.json({ success: true, items });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function syncCatalogFromLessonsRows(lessonRows, adminUid, exercisesRows) {
  const store = readAuthStore();
  const prevCatalogKeys = Object.keys(store.lessonCatalog || {});
  const nowIso = new Date().toISOString();
  const nextCatalog = {};
  const validMap = new Map();

  let exRows = Array.isArray(exercisesRows) ? exercisesRows : null;
  if (!exRows) {
    try {
      const excelPath = path.join(__dirname, 'data', 'lessons.xlsx');
      if (fs.existsSync(excelPath)) {
        exRows = parseLessonsWorkbook().sheets.Exercises || [];
      }
    } catch (_) {}
  }
  const exCountMap = new Map();
  if (Array.isArray(exRows)) {
    for (const ex of exRows) {
      const ek = normalizeLessonIdKeyServer(ex?.lessonId || '');
      if (ek) exCountMap.set(ek, (exCountMap.get(ek) || 0) + 1);
    }
  }

  for (const row of lessonRows || []) {
    const rawId = String(row?.id || row?.lessonId || '').trim();
    const lessonId = rawId
      .replace(/[^a-zA-Z0-9_\-]+/g, '-')
      .slice(0, 128);
    if (!lessonId) continue;
    const normKey = normalizeLessonIdKeyServer(lessonId);
    if (normKey) validMap.set(normKey, lessonId);
    const accessType = String(row.accessType || '').trim().toLowerCase() === 'paid' ? 'paid' : 'free';
    const rawPrice = Number(row.price);
    const price =
      accessType === 'free'
        ? 0
        : Math.min(10000000, Math.max(0, Number.isFinite(rawPrice) ? rawPrice : 0));
    const rawPracticePrice = Number(row.practicePrice);
    const practicePrice =
      accessType === 'free'
        ? 0
        : Math.min(10000000, Math.max(0, Number.isFinite(rawPracticePrice) && rawPracticePrice > 0 ? Math.round(rawPracticePrice) : 0));
    const hasExercises = Array.isArray(exRows) ? (exCountMap.get(normKey) || 0) > 0 : true;
    const rawShow = row.showInLessonPage ?? row.show_in_lesson_page ?? row['Show in Lesson Page'];
    const showInLessonPage =
      rawShow === undefined || rawShow === null || String(rawShow).trim() === ''
        ? true
        : rawShow !== false &&
          Number(rawShow) !== 0 &&
          !['false', '0', 'no', 'off', 'hidden', 'draft'].includes(String(rawShow).trim().toLowerCase());
    const rawXp = Number(String(row.xp ?? row.xpPoints ?? row.xp_points ?? 0).replace(/,/g, '').trim());
    const xp = Number.isFinite(rawXp) && rawXp >= 0 ? Math.min(1000000, Math.round(rawXp)) : 0;
    nextCatalog[lessonId] = {
      lessonId,
      title: String(row.title || lessonId).trim().slice(0, 160) || lessonId,
      course: normalizeCourseNameServer(row.course || row.category || 'HSK 2'),
      accessType,
      price,
      practicePrice,
      xp,
      hasExercises,
      showInLessonPage,
      updatedBy: adminUid || 'admin',
      updatedAt: nowIso
    };
  }
  const removedIds = prevCatalogKeys.filter((k) => !validMap.has(normalizeLessonIdKeyServer(k)));
  store.lessonCatalog = nextCatalog;
  reconcileAuthStoreWithLessons(store, validMap, null, removedIds);
  writeAuthStore(store);
  return store.lessonCatalog;
}

// Atomic Full-Workbook Sync Endpoint (used by Admin auto-sync for lessons, stories, and reels)
app.put('/api/admin/workbook/:domain', requireAdminAnyPermission([['lessons', 'edit'], ['lessons', 'create'], ['lessons', 'delete'], ['stories', 'edit'], ['stories', 'create'], ['stories', 'delete'], ['reels', 'edit'], ['reels', 'create'], ['reels', 'delete'], ['games', 'edit'], ['games', 'create'], ['games', 'delete']]), jsonParser, (req, res) => {
  try {
    const domain = String(req.params.domain || '').trim().toLowerCase();
    const rawSheets = req.body && req.body.sheets && typeof req.body.sheets === 'object' ? req.body.sheets : null;
    if (!rawSheets) {
      return res.status(400).json({ success: false, error: 'Invalid workbook sheets payload.' });
    }
    const rbacCheck = resolveUserRbacServer(req.adminUser || req.authUser);
    const domainPermMap = {
      lessons: [['lessons', 'edit'], ['lessons', 'create'], ['lessons', 'delete'], ['games', 'edit'], ['games', 'create'], ['games', 'delete']],
      stories: [['stories', 'edit'], ['stories', 'create'], ['stories', 'delete']],
      reels: [['reels', 'edit'], ['reels', 'create'], ['reels', 'delete']],
      games: [['games', 'edit'], ['games', 'create'], ['games', 'delete']]
    };
    const requiredPairs = domainPermMap[domain];
    if (requiredPairs && !rbacCheck.isSuperAdmin && !requiredPairs.some(([m, a]) => hasRbacPermissionServer(rbacCheck, m, a))) {
      return res.status(403).json({ success: false, error: `Permission denied for workbook domain: ${domain}.` });
    }

    if (domain === 'lessons') {
      const updates = {};
      const allowed = ['Lessons', 'Exercises', 'Writing', 'Vocabulary', 'Games', 'Pronunciation', 'Bonus'];
      for (const sName of allowed) {
        if (Array.isArray(rawSheets[sName])) {
          updates[sName] = rawSheets[sName];
        }
      }
      if (!Object.keys(updates).length) {
        return res.status(400).json({ success: false, error: 'No valid lessons workbook sheets supplied.' });
      }
      const excelPath = path.join(__dirname, 'data', 'lessons.xlsx');
      const result = writeUpdatedWorkbook(excelPath, updates, allowed);
      syncLessonsJson();
      const prunedAutoAudio = pruneUnusedAutoAudioNode();
      let lessonCatalog = readAuthStore().lessonCatalog || {};
      if (Array.isArray(updates.Lessons)) {
        lessonCatalog = syncCatalogFromLessonsRows(updates.Lessons, req.authUser.uid, updates.Exercises);
      } else if (Array.isArray(updates.Exercises)) {
        const currentLessons = parseLessonsWorkbook().sheets.Lessons || [];
        lessonCatalog = syncCatalogFromLessonsRows(currentLessons, req.authUser.uid, updates.Exercises);
      }
      return res.json({ success: true, domain, syncedToServer: true, prunedAutoAudioCount: prunedAutoAudio.length, ...result, lessonCatalog });
    }

    if (domain === 'stories') {
      const updates = {};
      const allowed = ['Lessons', 'Story', 'Vocabulary', 'Exercises'];
      for (const sName of allowed) {
        if (Array.isArray(rawSheets[sName])) {
          updates[sName] = rawSheets[sName];
        }
      }
      if (!Object.keys(updates).length) {
        return res.status(400).json({ success: false, error: 'No valid stories workbook sheets supplied.' });
      }
      const excelPath = path.join(__dirname, 'data', 'stories.xlsx');
      const result = writeUpdatedWorkbook(excelPath, updates, allowed);
      syncStoriesJson();
      const prunedAutoAudio = pruneUnusedAutoAudioNode();
      return res.json({ success: true, domain, syncedToServer: true, prunedAutoAudioCount: prunedAutoAudio.length, ...result });
    }

    if (domain === 'reels') {
      if (!Array.isArray(rawSheets.Videos)) {
        return res.status(400).json({ success: false, error: 'Invalid reels Videos sheet.' });
      }
      const excelPath = path.join(__dirname, 'data', 'reels_stories.xlsx');
      const result = writeUpdatedWorkbook(excelPath, { Videos: rawSheets.Videos }, ['Videos']);
      syncReelsStoriesJson();
      return res.json({ success: true, domain, syncedToServer: true, ...result });
    }

    return res.status(400).json({ success: false, error: `Unknown workbook domain: ${domain}` });
  } catch (err) {
    console.error('PUT /api/admin/workbook/:domain error:', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// Save Lessons + Vocabulary + Writing + Exercises + Pronunciation + Bonus (preserving Games)
app.put('/api/admin/content/lessons', requireAdminAnyPermission([['lessons', 'edit'], ['lessons', 'create'], ['lessons', 'delete']]), jsonParser, (req, res) => {
  try {
    const { lessons, vocabulary, writing, exercises, pronunciation, bonus } = req.body || {};
    if (!Array.isArray(lessons)) {
      return res.status(400).json({ success: false, error: 'Invalid lessons payload.' });
    }
    const updates = { Lessons: lessons };
    if (Array.isArray(vocabulary)) updates.Vocabulary = vocabulary;
    if (Array.isArray(writing)) updates.Writing = writing;
    if (Array.isArray(exercises)) updates.Exercises = exercises;
    if (Array.isArray(pronunciation)) updates.Pronunciation = pronunciation;
    if (Array.isArray(bonus)) updates.Bonus = bonus;

    const excelPath = path.join(__dirname, 'data', 'lessons.xlsx');
    const result = writeUpdatedWorkbook(excelPath, updates, [
      'Lessons',
      'Exercises',
      'Writing',
      'Vocabulary',
      'Games',
      'Pronunciation',
      'Bonus'
    ]);
    syncLessonsJson();
    const prunedAutoAudio = pruneUnusedAutoAudioNode();
    const lessonCatalog = syncCatalogFromLessonsRows(lessons, req.authUser.uid, updates.Exercises);
    res.json({ success: true, syncedToServer: true, prunedAutoAudioCount: prunedAutoAudio.length, ...result, lessonCatalog });
  } catch (err) {
    console.error('PUT /api/admin/content/lessons error:', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// Save Stories + Story scenes + Vocabulary (preserving Exercises)
app.put('/api/admin/content/stories', requireAdminAnyPermission([['stories', 'edit'], ['stories', 'create'], ['stories', 'delete']]), jsonParser, (req, res) => {
  try {
    const { lessons, story, vocabulary } = req.body || {};
    if (!Array.isArray(lessons)) {
      return res.status(400).json({ success: false, error: 'Invalid stories payload.' });
    }
    const updates = { Lessons: lessons };
    if (Array.isArray(story)) updates.Story = story;
    if (Array.isArray(vocabulary)) updates.Vocabulary = vocabulary;

    const excelPath = path.join(__dirname, 'data', 'stories.xlsx');
    const result = writeUpdatedWorkbook(excelPath, updates, ['Lessons', 'Story', 'Vocabulary', 'Exercises']);
    syncStoriesJson();
    const prunedAutoAudio = pruneUnusedAutoAudioNode();
    res.json({ success: true, syncedToServer: true, prunedAutoAudioCount: prunedAutoAudio.length, ...result });
  } catch (err) {
    console.error('PUT /api/admin/content/stories error:', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// Save Reels (Videos sheet in reels_stories.xlsx)
app.put('/api/admin/content/reels', requireAdminAnyPermission([['reels', 'edit'], ['reels', 'create'], ['reels', 'delete']]), jsonParser, (req, res) => {
  try {
    const { videos } = req.body || {};
    if (!Array.isArray(videos)) {
      return res.status(400).json({ success: false, error: 'Invalid reels payload.' });
    }
    const excelPath = path.join(__dirname, 'data', 'reels_stories.xlsx');
    const result = writeUpdatedWorkbook(excelPath, { Videos: videos }, ['Videos']);
    syncReelsStoriesJson();
    res.json({ success: true, syncedToServer: true, ...result });
  } catch (err) {
    console.error('PUT /api/admin/content/reels error:', err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// Save Wordwall Games (Games sheet in data/lessons.xlsx)
app.put('/api/admin/content/games', requireAdminAnyPermission([['games', 'edit'], ['games', 'create'], ['games', 'delete']]), jsonParser, (req, res) => {
  try {
    const { games } = req.body || {};
    if (!Array.isArray(games)) {
      return res.status(400).json({ success: false, error: 'Invalid games payload.' });
    }
    const cleanGames = games.map((g, idx) => ({
      id: String(g.id || `game-${String(idx + 1).padStart(2, '0')}`).trim(),
      order: Number(g.order) > 0 ? Number(g.order) : idx + 1,
      title: String(g.title || '').trim(),
      category: String(g.category || 'Interactive Game').trim(),
      badge: String(g.badge || `Game ${idx + 1}`).trim(),
      description: String(g.description || '').trim(),
      embed_code: String(g.embed_code || '').trim(),
      embed_url: String(g.embed_url || '').trim(),
      width: Number(g.width) || 500,
      height: Number(g.height) || 380,
      active: (g.active === false || g.active === 0 || ['false', '0', 'hidden', 'inactive'].includes(String(g.active ?? 'TRUE').trim().toLowerCase())) ? 'FALSE' : 'TRUE'
    }));

    const excelPath = path.join(__dirname, 'data', 'lessons.xlsx');
    const result = writeUpdatedWorkbook(excelPath, { Games: cleanGames }, [
      'Lessons',
      'Exercises',
      'Writing',
      'Vocabulary',
      'Games',
      'Pronunciation',
      'Bonus'
    ]);
    syncLessonsJson();
    res.json({ success: true, syncedToServer: true, ...result });
  } catch (err) {
    console.error('PUT /api/admin/content/games error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Upload Exercises via spreadsheet (.xlsx/.xls/.csv) or parsed rows for Lessons or Stories
const memoryUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

app.post(
  '/api/admin/upload-exercises',
  requireAdminAnyPermission([['lessons', 'create'], ['lessons', 'edit'], ['stories', 'create'], ['stories', 'edit']]),
  (req, res, next) => {
    const ct = String(req.headers['content-type'] || '');
    if (ct.includes('multipart/form-data')) {
      return memoryUpload.single('file')(req, res, next);
    }
    return jsonParser(req, res, next);
  },
  (req, res) => {
    try {
      const target = req.body?.target === 'stories' ? 'stories' : 'lessons';
      const mode = req.body?.mode === 'replace_all' ? 'replace_all' : 'merge_lesson';
      const scopeLessonId = String(req.body?.lessonId || '').trim();

      let rawRows = [];
      if (req.file && req.file.buffer) {
        const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
        const sheetName = wb.SheetNames.includes('Exercises') ? 'Exercises' : wb.SheetNames[0];
        if (!sheetName) {
          return res.status(400).json({ success: false, error: 'Spreadsheet has no sheets.' });
        }
        rawRows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });
      } else if (Array.isArray(req.body?.rows)) {
        rawRows = req.body.rows;
      } else {
        return res.status(400).json({ success: false, error: 'No exercise rows or spreadsheet provided.' });
      }

      const cleanRows = rawRows
        .map((r, i) => {
          const lid = String(r.lessonId || r.LessonId || r['Lesson ID'] || scopeLessonId || '').trim();
          const question = String(r.question || r.Question || '').trim();
          const imageUrl = String(
            r.imageUrl || r.image_url || r.ImageUrl || r['Image URL'] || r.questionImage || r.question_image || ''
          ).trim();
          const videoUrl = String(r.videoUrl || r.VideoUrl || r.video_url || r.video || '').trim();
          const audioUrl = String(r.audioUrl || r.AudioUrl || r.audio_url || r.audio || '').trim();
          const audioText = String(
            r.audioText ||
              r.AudioText ||
              r.audio_text ||
              r.listeningSentence ||
              r.listening_sentence ||
              r.audioSentence ||
              r['Audio Sentence'] ||
              r['Listening Sentence'] ||
              ''
          ).trim();
          const answer = String(r.answer || r.Answer || r.correct || '').trim();
          const exType = String(r.type || r.Type || 'multiple-choice').trim().toLowerCase() || 'multiple-choice';
          const isTextOnly =
            exType === 'listening' ||
            exType === 'multiple-choice' ||
            exType === 'shared-text-match' ||
            exType === 'fill-blank' ||
            exType === 'pinyin-write' ||
            exType === 'write-hanzi' ||
            exType === 'sentence-translate' ||
            exType === 'question-from-answer' ||
            exType === 'describe-picture' ||
            exType === 'speak-make-sentence';
          const isSharedBank =
            exType === 'shared-image-match' ||
            exType === 'shared-text-match' ||
            exType === 'listening-shared-image';
          const isGroupedExercise =
            isSharedBank ||
            exType === 'pinyin-write' ||
            exType === 'write-hanzi' ||
            exType === 'sentence-translate' ||
            exType === 'question-from-answer' ||
            exType === 'describe-picture' ||
            exType === 'speak-make-sentence' ||
            exType === 'component-match';
          if ((!question && !imageUrl && !audioText && !audioUrl && !videoUrl) || !lid) return null;
          return {
            lessonId: lid,
            order: Number(r.order || r.Order) || i + 1,
            type: exType,
            groupId: isGroupedExercise ? String(r.groupId || r.GroupId || r.group_id || '').trim() : '',
            groupTitle: isGroupedExercise ? String(r.groupTitle || r.GroupTitle || r.group_title || '').trim() : '',
            pinyin: String(r.pinyin || r.Pinyin || r.pinyinHint || r.pinyin_hint || '').trim(),
            question,
            imageUrl,
            videoUrl,
            audioUrl,
            audioText,
            audioVoice: (() => {
              const rawVoice = String(r.audioVoice || r.AudioVoice || r.audio_voice || '').trim().toLowerCase();
              return rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
            })(),
            optionA: String(r.optionA ?? r.OptionA ?? '').trim(),
            optionB: String(r.optionB ?? r.OptionB ?? '').trim(),
            optionC: String(r.optionC ?? r.OptionC ?? '').trim(),
            optionD: String(r.optionD ?? r.OptionD ?? '').trim(),
            optionE: String(r.optionE ?? r.OptionE ?? '').trim(),
            optionAImage: isTextOnly ? '' : String(r.optionAImage || r.option_a_image || '').trim(),
            optionBImage: isTextOnly ? '' : String(r.optionBImage || r.option_b_image || '').trim(),
            optionCImage: isTextOnly ? '' : String(r.optionCImage || r.option_c_image || '').trim(),
            optionDImage: isTextOnly ? '' : String(r.optionDImage || r.option_d_image || '').trim(),
            optionEImage: isTextOnly ? '' : String(r.optionEImage || r.option_e_image || '').trim(),
            answer: answer || String(r.optionA ?? '').trim(),
            explanation: String(r.explanation || r.Explanation || '').trim()
          };
        })
        .filter(Boolean);

      if (!cleanRows.length) {
        return res.status(400).json({
          success: false,
          error: 'No valid exercise rows found. Ensure lessonId and question columns are filled.'
        });
      }

      const excelPath = path.join(__dirname, 'data', target === 'stories' ? 'stories.xlsx' : 'lessons.xlsx');
      const existingData = parseWorkbookFile(excelPath, 'Target workbook missing');
      const existingExercises = Array.isArray(existingData.sheets.Exercises) ? existingData.sheets.Exercises : [];

      let nextExercises;
      if (mode === 'replace_all') {
        nextExercises = cleanRows;
      } else {
        const affectedLessonIds = new Set(cleanRows.map((r) => r.lessonId.toLowerCase()));
        if (scopeLessonId) affectedLessonIds.add(scopeLessonId.toLowerCase());
        const kept = existingExercises.filter(
          (ex) => !affectedLessonIds.has(String(ex.lessonId || ex.LessonId || '').trim().toLowerCase())
        );
        nextExercises = [...kept, ...cleanRows];
      }

      const orderedHints =
        target === 'stories'
          ? ['Lessons', 'Story', 'Vocabulary', 'Exercises']
          : ['Lessons', 'Exercises', 'Writing', 'Vocabulary', 'Games', 'Pronunciation', 'Bonus'];

      writeUpdatedWorkbook(excelPath, { Exercises: nextExercises }, orderedHints);
      if (target === 'stories') {
        syncStoriesJson();
      } else {
        syncLessonsJson();
      }

      res.json({
        success: true,
        target,
        mode,
        importedCount: cleanRows.length,
        totalCount: nextExercises.length,
        exercises: nextExercises
      });
    } catch (err) {
      console.error('POST /api/admin/upload-exercises error:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  }
);

// --- Admin Membership, Catalog, Password Reset & SMTP Management Endpoints ---

app.post('/api/admin/requests/:requestId/approve', requireAdminPermission('users', 'approveRequests'), jsonParser, async (req, res) => {
  try {
    const requestId = String(req.params.requestId || '').trim();
    const adminNote = String(req.body?.adminNote || 'Verified via QR payment').trim().slice(0, 300);
    const incomingReq = req.body?.request && typeof req.body.request === 'object' ? req.body.request : null;
    const incomingUser = req.body?.user && typeof req.body.user === 'object' ? req.body.user : null;
    const store = readAuthStore();
    const nowIso = new Date().toISOString();
    let reqDoc = store.subscriptionRequests.find((r) => r.requestId === requestId);
    if (!reqDoc && incomingReq) {
      reqDoc = {
        requestId,
        userId: String(incomingReq.studentUid || incomingReq.userId || incomingUser?.uid || `usr_${Date.now()}`),
        username: String(incomingReq.username || incomingUser?.username || 'Learner').slice(0, 60),
        userEmail: String(incomingReq.userEmail || incomingUser?.email || '').trim().toLowerCase().slice(0, 160),
        userPhone: String(incomingReq.userPhone || incomingUser?.phoneNumber || '').slice(0, 32),
        planType: normalizeServerPlan(incomingReq.planType || 'course'),
        lessonId: String(incomingReq.lessonId || '').slice(0, 128),
        courseName: normalizeCourseNameServer(incomingReq.courseName || 'HSK 2'),
        lessonTitle: String(incomingReq.lessonTitle || 'Course Pass').slice(0, 160),
        amountLabel: String(incomingReq.amountLabel || '').slice(0, 60),
        contactChannel: incomingReq.contactChannel === 'email' ? 'email' : incomingReq.contactChannel === 'viber' ? 'viber' : 'telegram',
        contactHandle: String(incomingReq.contactHandle || '').slice(0, 120),
        note: String(incomingReq.note || '').slice(0, 400),
        status: 'pending',
        adminNote: '',
        createdAt: String(incomingReq.createdAt || nowIso),
        updatedAt: nowIso
      };
      store.subscriptionRequests.unshift(reqDoc);
    }
    if (!reqDoc) {
      return res.status(404).json({ success: false, error: 'Subscription request not found.' });
    }
    const reqEmail = String(reqDoc.userEmail || incomingUser?.email || '').trim().toLowerCase();
    const candidateUid = String(incomingReq?.studentUid || incomingUser?.uid || reqDoc.userId || '').trim();
    let targetUser =
      store.users[reqDoc.userId] ||
      store.users[candidateUid] ||
      Object.values(store.users).find((u) => reqEmail && String(u?.email || '').trim().toLowerCase() === reqEmail);
    if (!targetUser) {
      const uid = candidateUid || reqDoc.userId;
      targetUser = {
        uid,
        username: String(incomingUser?.username || reqDoc.username || (reqEmail ? reqEmail.split('@')[0] : 'Learner')).slice(0, 60),
        email: reqEmail || `${uid}@learner.local`,
        phoneNumber: String(incomingUser?.phoneNumber || reqDoc.userPhone || '').slice(0, 32),
        dob: String(incomingUser?.dob || '').slice(0, 16),
        role: 'student',
        accountStatus: 'active',
        membershipStatus: 'free',
        membershipPlan: 'none',
        membershipExpiresAt: '',
        membershipUpdatedAt: String(incomingUser?.membershipUpdatedAt || ''),
        subscribedLessonIds: Array.isArray(incomingUser?.subscribedLessonIds) ? [...incomingUser.subscribedLessonIds] : [],
        subscribedCourses: Array.isArray(incomingUser?.subscribedCourses) ? [...incomingUser.subscribedCourses] : [],
        practiceLessonIds: Array.isArray(incomingUser?.practiceLessonIds) ? [...incomingUser.practiceLessonIds] : [],
        practiceCourses: Array.isArray(incomingUser?.practiceCourses) ? [...incomingUser.practiceCourses] : [],
        linkedProviders: ['password'],
        mustChangePassword: false,
        passwordHash: String(incomingUser?.passwordHash || ''),
        createdAt: pickEarliestRegistrationIsoServer(incomingUser?.registeredAt, incomingUser?.createdAt, reqDoc?.createdAt, incomingReq?.createdAt),
        updatedAt: nowIso
      };
      store.users[uid] = targetUser;
    }

    let nextPlan = normalizeServerPlan(targetUser.membershipPlan || 'none');
    const nextExpires = targetUser.membershipExpiresAt || '';
    const nextLessons = Array.isArray(targetUser.subscribedLessonIds) ? [...targetUser.subscribedLessonIds] : [];
    const nextCourses = Array.isArray(targetUser.subscribedCourses)
      ? targetUser.subscribedCourses.map(normalizeCourseNameServer)
      : [];
    const nextPracticeLessons = Array.isArray(targetUser.practiceLessonIds) ? [...targetUser.practiceLessonIds] : [];
    const nextPracticeCourses = Array.isArray(targetUser.practiceCourses)
      ? targetUser.practiceCourses.map(normalizeCourseNameServer)
      : [];

    if (reqDoc.planType === 'per_lesson') {
      if (reqDoc.lessonId && !nextLessons.includes(reqDoc.lessonId) && nextLessons.length < 100) {
        nextLessons.push(reqDoc.lessonId);
      }
      if (nextPlan !== 'course') {
        nextPlan = 'per_lesson';
      }
    } else if (reqDoc.planType === 'practice_lesson') {
      if (reqDoc.lessonId && !nextPracticeLessons.includes(reqDoc.lessonId) && nextPracticeLessons.length < 100) {
        nextPracticeLessons.push(reqDoc.lessonId);
      }
      if (nextPlan !== 'course' && nextPlan !== 'per_lesson' && nextPlan !== 'practice_course') {
        nextPlan = 'practice_lesson';
      }
    } else if (reqDoc.planType === 'practice_course') {
      const targetCourse = normalizeCourseNameServer(reqDoc.courseName || reqDoc.lessonTitle || 'HSK 2');
      if (targetCourse && !nextPracticeCourses.includes(targetCourse) && nextPracticeCourses.length < 50) {
        nextPracticeCourses.push(targetCourse);
      }
      if (nextPlan !== 'course') {
        nextPlan = 'practice_course';
      }
    } else if (reqDoc.planType === 'live_class') {
      // Live class group placement is verified by admin separately without overwriting self-paced course passes
    } else {
      const targetCourse = normalizeCourseNameServer(reqDoc.courseName || reqDoc.lessonTitle || 'HSK 2');
      if (targetCourse && !nextCourses.includes(targetCourse) && nextCourses.length < 50) {
        nextCourses.push(targetCourse);
      }
      nextPlan = 'course';
    }

    if (reqDoc.voucherCode) {
      incrementVoucherUsageServer(reqDoc.voucherCode);
    }

    reqDoc.status = 'approved';
    reqDoc.adminNote = adminNote;
    reqDoc.updatedAt = nowIso;

    targetUser.membershipStatus = 'active';
    targetUser.membershipPlan = nextPlan;
    targetUser.membershipExpiresAt = nextExpires;
    targetUser.membershipUpdatedAt = nowIso;
    targetUser.subscribedLessonIds = nextLessons;
    targetUser.subscribedCourses = nextCourses;
    targetUser.practiceLessonIds = nextPracticeLessons;
    targetUser.practiceCourses = nextPracticeCourses;
    targetUser.updatedAt = nowIso;

    const approvalQueueItem = enqueueEmailTemplateServer(store, {
      uid: targetUser.uid,
      recipientEmail: targetUser.email || reqDoc.userEmail,
      recipientName: targetUser.username || reqDoc.username,
      role: targetUser.role,
      templateId: 'membership_approved',
      source: 'membership_approved',
      context: {
        planTitle: reqDoc.lessonTitle || reqDoc.courseName || nextPlan,
        amountLabel: reqDoc.amountLabel || '',
        expiryDate: nextExpires ? String(nextExpires).slice(0, 10) : 'Active',
        requestId
      }
    });

    syncUserPendingUnlocksServer(store, targetUser.uid);
    if (reqDoc.userId && String(reqDoc.userId) !== String(targetUser.uid)) {
      syncUserPendingUnlocksServer(store, String(reqDoc.userId));
    }
    writeAuthStore(store, { skipAsyncGitHub: true });
    let approvalEmailSent = false;
    if (approvalQueueItem) {
      approvalEmailSent = await tryAutoSendWelcomeItemServer(store, approvalQueueItem, {
        templateId: 'membership_approved',
        context: approvalQueueItem.context
      }).catch(() => false);
    }
    const githubSync = await syncUsersFilesToGitHubNode(`Approve subscription request ${requestId}`);

    const allRequests = [...store.subscriptionRequests];
    const allUsers = Object.values(store.users).map((u) => {
      const cu = sanitizeUserPublic(u);
      cu.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsServer(allRequests, cu.uid);
      return cu;
    });
    const cleanTarget = sanitizeUserPublic(targetUser);
    cleanTarget.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsServer(allRequests, cleanTarget.uid);
    res.json({
      success: true,
      request: reqDoc,
      user: cleanTarget,
      allRequests,
      allUsers,
      approvalEmailSent,
      approvalQueueItem: approvalQueueItem ? sanitizeWelcomeQueueItemServer(approvalQueueItem) : null,
      githubSync
    });
  } catch (err) {
    console.error('POST /api/admin/requests/:requestId/approve error:', err);
    res.status(500).json({ success: false, error: 'Failed to approve subscription request.' });
  }
});

app.post('/api/admin/requests/:requestId/reject', requireAdminPermission('users', 'approveRequests'), jsonParser, async (req, res) => {
  try {
    const requestId = String(req.params.requestId || '').trim();
    const adminNote = String(req.body?.adminNote || 'Payment could not be verified').trim().slice(0, 300);
    const incomingReq = req.body?.request && typeof req.body.request === 'object' ? req.body.request : null;
    const store = readAuthStore();
    const nowIso = new Date().toISOString();
    let reqDoc = store.subscriptionRequests.find((r) => r.requestId === requestId);
    if (!reqDoc && incomingReq) {
      reqDoc = {
        requestId,
        userId: String(incomingReq.studentUid || incomingReq.userId || `usr_${Date.now()}`),
        username: String(incomingReq.username || 'Learner').slice(0, 60),
        userEmail: String(incomingReq.userEmail || '').trim().toLowerCase().slice(0, 160),
        userPhone: String(incomingReq.userPhone || '').slice(0, 32),
        planType: normalizeServerPlan(incomingReq.planType || 'course'),
        lessonId: String(incomingReq.lessonId || '').slice(0, 128),
        courseName: normalizeCourseNameServer(incomingReq.courseName || 'HSK 2'),
        lessonTitle: String(incomingReq.lessonTitle || 'Course Pass').slice(0, 160),
        amountLabel: String(incomingReq.amountLabel || '').slice(0, 60),
        contactChannel: incomingReq.contactChannel === 'email' ? 'email' : incomingReq.contactChannel === 'viber' ? 'viber' : 'telegram',
        contactHandle: String(incomingReq.contactHandle || '').slice(0, 120),
        note: String(incomingReq.note || '').slice(0, 400),
        status: 'pending',
        adminNote: '',
        createdAt: String(incomingReq.createdAt || nowIso),
        updatedAt: nowIso
      };
      store.subscriptionRequests.unshift(reqDoc);
    }
    if (!reqDoc) {
      return res.status(404).json({ success: false, error: 'Subscription request not found.' });
    }
    reqDoc.status = 'rejected';
    reqDoc.adminNote = adminNote;
    reqDoc.updatedAt = nowIso;
    const rejectEmail = String(reqDoc.userEmail || '').trim().toLowerCase();
    const matchedByEmail = rejectEmail ? findUserByEmail(store, rejectEmail) : null;
    if (reqDoc.userId) syncUserPendingUnlocksServer(store, String(reqDoc.userId));
    if (matchedByEmail && matchedByEmail.uid !== reqDoc.userId) {
      syncUserPendingUnlocksServer(store, String(matchedByEmail.uid));
    }
    writeAuthStore(store, { skipAsyncGitHub: true });
    const githubSync = await syncUsersFilesToGitHubNode(`Reject subscription request ${requestId}`);

    const allRequests = [...store.subscriptionRequests];
    const allUsers = Object.values(store.users || {}).map((u) => {
      const cu = sanitizeUserPublic(u);
      cu.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsServer(allRequests, cu.uid);
      return cu;
    });
    const updatedUserClean = allUsers.find(
      (u) => u.uid === String(matchedByEmail?.uid || reqDoc.userId) || (rejectEmail && String(u.email || '').toLowerCase() === rejectEmail)
    ) || null;
    res.json({ success: true, request: reqDoc, user: updatedUserClean, allRequests, allUsers, githubSync });
  } catch (err) {
    console.error('POST /api/admin/requests/:requestId/reject error:', err);
    res.status(500).json({ success: false, error: 'Failed to reject subscription request.' });
  }
});

app.get('/api/admin/rbac', requireAdminToken, (req, res) => {
  const cfg = readRbacConfigServer();
  const currentRbac = resolveUserRbacServer(req.adminUser);
  const canSeeFull =
    currentRbac.isSuperAdmin ||
    hasRbacPermissionServer(currentRbac, 'rolesPermissions', 'view') ||
    hasRbacPermissionServer(currentRbac, 'users', 'assignRoles');
  const store = readAuthStore();
  const adminUsers = Object.values(store.users || {})
    .filter((u) => {
      if (!u) return false;
      const em = String(u.email || '').trim().toLowerCase();
      return String(u.role || '').toLowerCase() === 'admin' || em === ADMIN_EMAIL.toLowerCase() || em === 'syndkyaw@gmail.com';
    })
    .map((u) => {
      const em = String(u.email || '').trim().toLowerCase();
      const isOwner = em === ADMIN_EMAIL.toLowerCase() || em === 'syndkyaw@gmail.com';
      return {
        uid: u.uid,
        username: u.username,
        email: u.email,
        accountStatus: u.accountStatus || 'active',
        isOwner,
        assignedRoleId: isOwner ? 'super_admin' : cfg.assignments[u.uid] || '',
        isDefaultFallback: !isOwner && !cfg.assignments[u.uid]
      };
    });
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    success: true,
    currentRbac,
    catalog: { modules: RBAC_MODULE_CATALOG_SERVER, actionLabels: RBAC_ACTION_LABELS_SERVER },
    ...(canSeeFull ? { departments: cfg.departments, roles: cfg.roles, assignments: cfg.assignments, adminUsers, updatedAt: cfg.updatedAt } : {})
  });
});

app.post('/api/admin/rbac/departments', requireAdminPermission('rolesPermissions', 'manageDepartments'), jsonParser, (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const description = String(req.body?.description || '').trim().slice(0, 240);
  if (!name) return res.status(400).json({ success: false, error: 'Department name is required.' });
  const cfg = readRbacConfigServer();
  if (cfg.departments.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    return res.status(409).json({ success: false, error: 'A department with this name already exists.' });
  }
  const nowIso = new Date().toISOString();
  const department = { id: `dept_${crypto.randomBytes(6).toString('hex')}`, name, description, isDefault: false, createdAt: nowIso, updatedAt: nowIso };
  cfg.departments.push(department);
  cfg.updatedAt = nowIso;
  cfg.updatedBy = String(req.adminUser.uid || '');
  const saved = writeRbacConfigServer(cfg);
  res.status(201).json({ success: true, department, departments: saved.departments, roles: saved.roles });
});

app.put('/api/admin/rbac/departments/:id', requireAdminPermission('rolesPermissions', 'manageDepartments'), jsonParser, (req, res) => {
  const deptId = String(req.params.id || '').trim();
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const description = String(req.body?.description || '').trim().slice(0, 240);
  if (!name) return res.status(400).json({ success: false, error: 'Department name is required.' });
  const cfg = readRbacConfigServer();
  const target = cfg.departments.find((d) => d.id === deptId);
  if (!target) return res.status(404).json({ success: false, error: 'Department not found.' });
  if (cfg.departments.some((d) => d.id !== deptId && d.name.toLowerCase() === name.toLowerCase())) {
    return res.status(409).json({ success: false, error: 'Another department already uses this name.' });
  }
  const nowIso = new Date().toISOString();
  target.name = name;
  target.description = description;
  target.updatedAt = nowIso;
  cfg.updatedAt = nowIso;
  cfg.updatedBy = String(req.adminUser.uid || '');
  const saved = writeRbacConfigServer(cfg);
  res.json({ success: true, department: target, departments: saved.departments, roles: saved.roles });
});

app.delete('/api/admin/rbac/departments/:id', requireAdminPermission('rolesPermissions', 'manageDepartments'), jsonParser, (req, res) => {
  const deptId = String(req.params.id || '').trim();
  const reassignTo = String(req.body?.reassignToDepartmentId || req.query?.reassignToDepartmentId || '').trim();
  const cfg = readRbacConfigServer();
  if (cfg.departments.length <= 1) return res.status(400).json({ success: false, error: 'You must keep at least one department.' });
  const idx = cfg.departments.findIndex((d) => d.id === deptId);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Department not found.' });
  const attachedRoles = cfg.roles.filter((r) => r.departmentId === deptId);
  if (attachedRoles.length > 0) {
    if (!reassignTo || reassignTo === deptId || !cfg.departments.some((d) => d.id === reassignTo)) {
      return res.status(400).json({ success: false, error: 'Move or reassign this department’s roles before deleting it.' });
    }
    attachedRoles.forEach((r) => { r.departmentId = reassignTo; r.updatedAt = new Date().toISOString(); });
  }
  cfg.departments.splice(idx, 1);
  cfg.updatedAt = new Date().toISOString();
  cfg.updatedBy = String(req.adminUser.uid || '');
  const saved = writeRbacConfigServer(cfg);
  res.json({ success: true, deletedId: deptId, departments: saved.departments, roles: saved.roles });
});

app.post('/api/admin/rbac/roles', requireAdminPermission('rolesPermissions', 'manageRoles'), jsonParser, (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const description = String(req.body?.description || '').trim().slice(0, 240);
  const departmentId = String(req.body?.departmentId || '').trim();
  if (!name) return res.status(400).json({ success: false, error: 'Role name is required.' });
  const cfg = readRbacConfigServer();
  if (!cfg.departments.some((d) => d.id === departmentId)) return res.status(400).json({ success: false, error: 'Please choose a valid department.' });
  if (cfg.roles.some((r) => r.name.toLowerCase() === name.toLowerCase() && r.departmentId === departmentId)) {
    return res.status(409).json({ success: false, error: 'A role with this name already exists in that department.' });
  }
  const nowIso = new Date().toISOString();
  const role = { id: `role_${crypto.randomBytes(6).toString('hex')}`, name, departmentId, description, permissions: sanitizePermissionsMapServer(req.body?.permissions), isDefault: false, createdAt: nowIso, updatedAt: nowIso };
  cfg.roles.push(role);
  cfg.updatedAt = nowIso;
  cfg.updatedBy = String(req.adminUser.uid || '');
  const saved = writeRbacConfigServer(cfg);
  res.status(201).json({ success: true, role, roles: saved.roles, departments: saved.departments, assignments: saved.assignments });
});

app.put('/api/admin/rbac/roles/:id', requireAdminPermission('rolesPermissions', 'manageRoles'), jsonParser, (req, res) => {
  const roleId = String(req.params.id || '').trim();
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const description = String(req.body?.description || '').trim().slice(0, 240);
  const departmentId = String(req.body?.departmentId || '').trim();
  if (!name) return res.status(400).json({ success: false, error: 'Role name is required.' });
  const cfg = readRbacConfigServer();
  const target = cfg.roles.find((r) => r.id === roleId);
  if (!target) return res.status(404).json({ success: false, error: 'Role not found.' });
  if (!cfg.departments.some((d) => d.id === departmentId)) return res.status(400).json({ success: false, error: 'Please choose a valid department.' });
  if (cfg.roles.some((r) => r.id !== roleId && r.name.toLowerCase() === name.toLowerCase() && r.departmentId === departmentId)) {
    return res.status(409).json({ success: false, error: 'Another role already uses this name in that department.' });
  }
  const nowIso = new Date().toISOString();
  target.name = name;
  target.departmentId = departmentId;
  target.description = description;
  target.permissions = sanitizePermissionsMapServer(req.body?.permissions);
  target.updatedAt = nowIso;
  cfg.updatedAt = nowIso;
  cfg.updatedBy = String(req.adminUser.uid || '');
  const saved = writeRbacConfigServer(cfg);
  res.json({ success: true, role: target, roles: saved.roles, departments: saved.departments, assignments: saved.assignments, currentRbac: resolveUserRbacServer(req.adminUser) });
});

app.delete('/api/admin/rbac/roles/:id', requireAdminPermission('rolesPermissions', 'manageRoles'), (req, res) => {
  const roleId = String(req.params.id || '').trim();
  const cfg = readRbacConfigServer();
  if (cfg.roles.length <= 1) return res.status(400).json({ success: false, error: 'You must keep at least one role.' });
  const idx = cfg.roles.findIndex((r) => r.id === roleId);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Role not found.' });
  if (!req.adminRbac.isSuperAdmin && cfg.assignments[String(req.adminUser.uid || '')] === roleId) {
    return res.status(400).json({ success: false, error: 'You cannot delete the role currently assigned to your own account.' });
  }
  cfg.roles.splice(idx, 1);
  Object.keys(cfg.assignments).forEach((uId) => { if (cfg.assignments[uId] === roleId) delete cfg.assignments[uId]; });
  cfg.updatedAt = new Date().toISOString();
  cfg.updatedBy = String(req.adminUser.uid || '');
  const saved = writeRbacConfigServer(cfg);
  res.json({ success: true, deletedId: roleId, roles: saved.roles, assignments: saved.assignments });
});

app.put('/api/admin/rbac/assignments', requireAdminAnyPermission([['rolesPermissions', 'assignRoles'], ['users', 'assignRoles']]), jsonParser, (req, res) => {
  const targetUid = String(req.body?.uid || '').trim();
  const roleId = String(req.body?.roleId || '').trim();
  if (!targetUid) return res.status(400).json({ success: false, error: 'Target admin user ID is required.' });
  const store = readAuthStore();
  const targetUser = store.users?.[targetUid];
  if (!targetUser) return res.status(404).json({ success: false, error: 'User account not found.' });
  const targetEmail = String(targetUser.email || '').trim().toLowerCase();
  if (targetEmail === ADMIN_EMAIL.toLowerCase() || targetEmail === 'syndkyaw@gmail.com') {
    return res.status(400).json({ success: false, error: 'The primary owner always keeps permanent Super Admin access.' });
  }
  if (String(targetUser.role || '').trim().toLowerCase() !== 'admin') {
    return res.status(400).json({ success: false, error: 'Department roles can only be assigned to Admin accounts.' });
  }
  const cfg = readRbacConfigServer();
  if (roleId) {
    if (!cfg.roles.some((r) => r.id === roleId)) return res.status(404).json({ success: false, error: 'Selected role does not exist.' });
    cfg.assignments[targetUid] = roleId;
  } else {
    delete cfg.assignments[targetUid];
  }
  cfg.updatedAt = new Date().toISOString();
  cfg.updatedBy = String(req.adminUser.uid || '');
  const saved = writeRbacConfigServer(cfg);
  res.json({ success: true, uid: targetUid, roleId: saved.assignments[targetUid] || '', assignments: saved.assignments });
});

app.get('/api/admin/users', requireAdminAnyPermission([['users', 'view'], ['classes', 'view'], ['rolesPermissions', 'view'], ['rolesPermissions', 'assignRoles']]), (req, res) => {
  try {
    const store = readAuthStore();
    const reconciled = reconcileAuthStoreWithLessons(store);
    if (reconciled.changed) {
      writeAuthStore(store);
    }
    const lessonsMeta = getLessonTabsMetaFromLessonsJsonServer();
    const allUsers = Object.values(store.users || {})
      .map((u) => {
        const prog = store.userProgress?.[u.uid] || null;
        const derivedLp = deriveServerLessonProgressMap(u, prog, lessonsMeta);
        u.lessonProgressJson = serializeServerLessonProgressMap(derivedLp);
        u.pendingUnlockRequestsJson = buildPendingUnlocksJsonFromRequestsServer(
          store.subscriptionRequests || [],
          u.uid
        );
        return sanitizeUserPublic(u);
      })
      .sort((a, b) => (a.username || '').localeCompare(b.username || ''));
    const allRequests = [...(store.subscriptionRequests || [])].sort(
      (a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || '')
    );
    const progress = Object.values(store.users || {}).map((u) => {
      const existingProg = store.userProgress?.[u.uid]
        ? sanitizeProgressInput(store.userProgress[u.uid], u.uid)
        : sanitizeProgressInput(null, u.uid);
      const derivedLp = deriveServerLessonProgressMap(u, existingProg, lessonsMeta);
      existingProg.skillProgress = hydrateSkillProgressWithLessonProgressServer(existingProg.skillProgress, derivedLp);
      return existingProg;
    });
    res.json({
      success: true,
      allUsers,
      allRequests,
      progress,
      lessonCatalog: store.lessonCatalog || {}
    });
  } catch (err) {
    console.error('GET /api/admin/users error:', err);
    res.status(500).json({ success: false, error: 'Failed to load users from server.' });
  }
});

app.get('/api/admin/users/export.xlsx', requireAdminPermission('users', 'exportExcel'), (req, res) => {
  try {
    const store = readAuthStore();
    reconcileAuthStoreWithLessons(store);
    syncUsersFilesFromStore(store, { strict: true });
    if (!fs.existsSync(USERS_XLSX_PATH)) {
      return res.status(500).json({ success: false, error: 'users.xlsx workbook could not be generated.' });
    }
    const buf = fs.readFileSync(USERS_XLSX_PATH);
    const userCount = Object.values(store.users || {}).filter((u) => u && u.email && u.uid).length;
    const requestCount = Array.isArray(store.subscriptionRequests) ? store.subscriptionRequests.length : 0;
    const progressCount = Object.keys(store.userProgress || {}).length;
    const catalogCount = Object.keys(store.lessonCatalog || {}).length;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="users.xlsx"');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-User-Count', String(userCount));
    res.setHeader('X-Request-Count', String(requestCount));
    res.setHeader('X-Progress-Count', String(progressCount));
    res.setHeader('X-Catalog-Count', String(catalogCount));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-User-Count, X-Request-Count, X-Progress-Count, X-Catalog-Count');
    return res.send(buf);
  } catch (err) {
    console.error('GET /api/admin/users/export.xlsx error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to export users.xlsx.' });
  }
});

app.post('/api/admin/users/sync', requireAdminAnyPermission([['users', 'edit'], ['users', 'exportExcel']]), jsonParser, async (req, res) => {
  try {
    const body = req.body || {};
    const inUsers = Array.isArray(body.users) ? body.users : [];
    const inRequests = Array.isArray(body.requests) ? body.requests : [];
    const inProgress = Array.isArray(body.progress) ? body.progress : [];
    const inCatalog = Array.isArray(body.lessonCatalog) ? body.lessonCatalog : [];
    const inDeletedUsers = Array.isArray(body.deletedUsers) ? body.deletedUsers : [];
    const store = readAuthStore();
    const nowIso = new Date().toISOString();

    if (inDeletedUsers.length > 0) {
      store.deletedUsers = store.deletedUsers || {};
      for (const d of inDeletedUsers) {
        if (!d) continue;
        const dUid = String(d.uid || '').trim();
        const dEm = String(d.email || '').trim().toLowerCase();
        if (dEm === ADMIN_EMAIL.toLowerCase() || dEm === 'syndkyaw@gmail.com') continue;
        const tomb = { uid: dUid, email: dEm, deletedAt: d.deletedAt || nowIso };
        if (dUid) store.deletedUsers[dUid] = tomb;
        if (dEm) store.deletedUsers[dEm] = tomb;
        if (dUid && store.users[dUid]) delete store.users[dUid];
        if (dUid && store.userProgress?.[dUid]) delete store.userProgress[dUid];
        if (dUid && store.activeSessions?.[dUid]) delete store.activeSessions[dUid];
        if (dUid && store.emailVerifications?.[dUid]) delete store.emailVerifications[dUid];
        if (dEm) {
          for (const k of Object.keys(store.users)) {
            if (store.users[k] && String(store.users[k].email || '').trim().toLowerCase() === dEm) {
              delete store.users[k];
              if (store.userProgress?.[k]) delete store.userProgress[k];
              if (store.activeSessions?.[k]) delete store.activeSessions[k];
              if (store.emailVerifications?.[k]) delete store.emailVerifications[k];
            }
          }
          store.subscriptionRequests = (store.subscriptionRequests || []).filter(
            (r) => String(r.userId || '') !== dUid && String(r.userEmail || '').trim().toLowerCase() !== dEm
          );
        }
      }
    }

    for (const u of inUsers) {
      const email = String(u?.email || '').trim().toLowerCase();
      const uid = String(u?.uid || '').trim();
      if (!email || !uid) continue;
      if (store.deletedUsers && (store.deletedUsers[uid] || store.deletedUsers[email])) {
        if (store.users[uid]) delete store.users[uid];
        continue;
      }
      const existingByUid = store.users[uid];
      const existingByEmail = findUserByEmail(store, email);
      const existing = existingByUid || existingByEmail;
      const exTs = parseMembershipMsServer(existing?.updatedAt);
      const inTs = parseMembershipMsServer(u.updatedAt);
      const earliestCreatedAt = pickEarliestRegistrationIsoServer(existing?.registeredAt, existing?.createdAt, u.registeredAt, u.createdAt);
      const adoptMembership = shouldAdoptIncomingMembershipServer(existing, u);
      const adoptMeta = !existing || inTs >= exTs;
      if (adoptMembership || adoptMeta) {
        const targetUid = existing?.uid || uid;
        const metaBase = adoptMeta || !existing ? u : existing;
        const resolvedRole = normalizeServerRole(metaBase.role, email);
        const isAdm = resolvedRole === 'admin';
        const rawHash = String(u.passwordHash || existing?.passwordHash || '').trim();
        const rawSalt = String(u.passwordSalt || existing?.passwordSalt || (rawHash.startsWith('sha256$') ? rawHash.split('$')[1] || '' : '')).trim();
        const memBase = adoptMembership || !existing ? u : existing;
        const resolvedExp = String(memBase.membershipExpiresAt || '').trim().slice(0, 40);
        const resolvedStatus = evaluateMembershipLifecycleServer(
          memBase.membershipStatus !== undefined
            ? memBase.membershipStatus
            : isAdm ? 'active' : 'free',
          resolvedExp
        ).status;
        const resolvedMemUpdatedAt = String(
          memBase.membershipUpdatedAt ||
            (adoptMembership ? existing?.membershipUpdatedAt : '') ||
            ''
        ).trim().slice(0, 40);
        store.users[targetUid] = {
          uid: targetUid,
          username: String(metaBase.username || existing?.username || email.split('@')[0] || 'Learner').trim().slice(0, 60),
          email,
          phoneNumber: String(metaBase.phoneNumber ?? existing?.phoneNumber ?? '').trim().slice(0, 32),
          dob: String(metaBase.dob ?? existing?.dob ?? '').trim().slice(0, 10),
          role: resolvedRole,
          accountStatus: normalizeAccountStatusServer(metaBase.accountStatus ?? existing?.accountStatus, email),
          membershipStatus: resolvedStatus,
          membershipPlan: normalizeServerPlan(memBase.membershipPlan || 'none'),
          membershipExpiresAt: resolvedExp,
          membershipUpdatedAt: resolvedMemUpdatedAt,
          subscribedLessonIds: Array.isArray(memBase.subscribedLessonIds) ? memBase.subscribedLessonIds.slice(0, 100) : [],
          subscribedCourses: Array.isArray(memBase.subscribedCourses)
            ? Array.from(new Set(memBase.subscribedCourses.map(normalizeCourseNameServer).filter(Boolean))).slice(0, 50)
            : [],
          practiceLessonIds: Array.isArray(memBase.practiceLessonIds) ? memBase.practiceLessonIds.slice(0, 100) : [],
          practiceCourses: Array.isArray(memBase.practiceCourses)
            ? Array.from(new Set(memBase.practiceCourses.map(normalizeCourseNameServer).filter(Boolean))).slice(0, 50)
            : [],
          linkedProviders: ['password'],
          mustChangePassword: Boolean(metaBase.mustChangePassword),
          isNewUser: typeof metaBase.isNewUser === 'boolean' ? metaBase.isNewUser : Boolean(existing?.isNewUser),
          lastLessonId: String(metaBase.lastLessonId ?? existing?.lastLessonId ?? '').trim().slice(0, 128),
          lastLessonTab: normalizeServerLessonTab(metaBase.lastLessonTab ?? existing?.lastLessonTab),
          lastLessonVideoIndex: normalizeServerLessonVideoIndex(metaBase.lastLessonVideoIndex ?? existing?.lastLessonVideoIndex),
          videoProgressJson: mergeServerVideoProgressJson(existing?.videoProgressJson, u.videoProgressJson),
          lessonProgressJson: mergeServerLessonProgressJson(existing?.lessonProgressJson, u.lessonProgressJson),
          lastLessonUpdatedAt: String(metaBase.lastLessonUpdatedAt ?? existing?.lastLessonUpdatedAt ?? '').trim().slice(0, 40),
          passwordSalt: rawSalt,
          passwordHash: rawHash,
          createdAt: earliestCreatedAt,
          updatedAt: String((adoptMeta ? u.updatedAt : existing?.updatedAt) || nowIso)
        };
      } else if (existing && earliestCreatedAt) {
        const curMs = parseRegistrationMsServer(existing.createdAt);
        const earlyMs = parseRegistrationMsServer(earliestCreatedAt);
        if (curMs === 0 || (earlyMs > 0 && earlyMs < curMs)) {
          existing.createdAt = earliestCreatedAt;
        }
      }
    }

    for (const r of inRequests) {
      if (!r?.requestId || !r?.userId) continue;
      const idx = store.subscriptionRequests.findIndex((x) => x.requestId === r.requestId);
      if (idx >= 0) {
        const exTs = Date.parse(String(store.subscriptionRequests[idx].updatedAt || '')) || 0;
        const inTs = Date.parse(String(r.updatedAt || '')) || 0;
        if (inTs >= exTs) store.subscriptionRequests[idx] = { ...store.subscriptionRequests[idx], ...r };
      } else {
        store.subscriptionRequests.push(r);
      }
    }

    for (const p of inProgress) {
      if (!p?.uid) continue;
      store.userProgress[p.uid] = sanitizeProgressInput(p, p.uid);
    }

    for (const c of inCatalog) {
      if (!c?.lessonId) continue;
      store.lessonCatalog[c.lessonId] = {
        lessonId: String(c.lessonId),
        title: String(c.title || c.lessonId),
        course: normalizeCourseNameServer(c.course || 'HSK 2'),
        accessType: c.accessType === 'paid' ? 'paid' : 'free',
        price: Number(c.price) || 0,
        practicePrice: Number(c.practicePrice) || 0,
        xp: Math.max(0, Math.min(1000000, Math.round(Number(c.xp) || 0))),
        hasExercises: c.hasExercises !== false,
        showInLessonPage: c.showInLessonPage !== false && String(c.showInLessonPage).toLowerCase() !== 'false',
        updatedBy: String(c.updatedBy || req.authUser.uid),
        updatedAt: String(c.updatedAt || nowIso)
      };
    }

    writeAuthStore(store, { strict: true, skipAsyncGitHub: true });
    const githubSync = await syncUsersFilesToGitHubNode('Sync users workbook from Admin Portal');
    const allUsers = Object.values(store.users).map(sanitizeUserPublic);
    const allRequests = [...store.subscriptionRequests];
    res.json({
      success: true,
      syncedUsersCount: allUsers.length,
      persistedToDatabase: true,
      persistedToExcel: fs.existsSync(USERS_XLSX_PATH),
      storage: 'node-excel',
      githubSync,
      allUsers,
      allRequests,
      lessonCatalog: store.lessonCatalog || {}
    });
  } catch (err) {
    console.error('POST /api/admin/users/sync error:', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to sync user store.' });
  }
});

const handleAdminUpdateUser = async (req, res) => {
  try {
    const uid = String(req.params.uid || '').trim();
    const body = req.body || {};
    const store = readAuthStore();
    const targetUser = store.users[uid];
    if (!targetUser) {
      return res.status(404).json({ success: false, error: 'User profile not found.' });
    }

    const isPrimaryAdmin = String(targetUser.email || '').trim().toLowerCase() === ADMIN_EMAIL.toLowerCase();
    const isCallerSelf = Boolean(req.authUser && String(req.authUser.uid) === String(targetUser.uid));

    if (typeof body.role === 'string') {
      const requestedRole = body.role.trim().toLowerCase();
      if (['admin', 'teacher', 'student'].includes(requestedRole)) {
        if (isPrimaryAdmin && requestedRole !== 'admin') {
          return res.status(400).json({ success: false, error: 'Primary administrator role cannot be changed.' });
        }
        if (isCallerSelf && requestedRole !== 'admin') {
          return res.status(400).json({ success: false, error: 'You cannot remove your own Administrator role.' });
        }
        targetUser.role = normalizeServerRole(requestedRole, targetUser.email);
      }
    }

    if (typeof body.accountStatus === 'string') {
      const requestedAcc = body.accountStatus.trim().toLowerCase();
      if (requestedAcc === 'active' || requestedAcc === 'inactive') {
        if (isPrimaryAdmin && requestedAcc === 'inactive') {
          return res.status(400).json({ success: false, error: 'Primary administrator account cannot be deactivated.' });
        }
        if (isCallerSelf && requestedAcc === 'inactive') {
          return res.status(400).json({ success: false, error: 'You cannot deactivate your own active Administrator account.' });
        }
        targetUser.accountStatus = requestedAcc;
      }
    } else {
      targetUser.accountStatus = normalizeAccountStatusServer(targetUser.accountStatus, targetUser.email);
    }

    if (typeof body.username === 'string' && body.username.trim()) {
      targetUser.username = body.username.trim().slice(0, 60);
    }
    if (typeof body.email === 'string' && body.email.trim()) {
      const nextEmail = body.email.trim().toLowerCase().slice(0, 160);
      if (isPrimaryAdmin && nextEmail !== ADMIN_EMAIL.toLowerCase()) {
        return res.status(400).json({ success: false, error: 'Primary administrator email cannot be changed.' });
      }
      targetUser.email = nextEmail;
    }
    if (typeof body.phoneNumber === 'string') {
      targetUser.phoneNumber = body.phoneNumber.trim().slice(0, 32);
    }
    if (typeof body.dob === 'string') {
      const cleanDob = body.dob.trim().slice(0, 10);
      if (!cleanDob || /^\d{4}-\d{2}-\d{2}$/.test(cleanDob)) {
        targetUser.dob = cleanDob;
      }
    }
    const hasExplicitExpiry = typeof body.membershipExpiresAt === 'string';
    const hasMembershipPlan = ['none', 'per_lesson', 'course', 'practice_lesson', 'practice_course', 'monthly', 'annual'].includes(body.membershipPlan);
    const hasMembershipMutation =
      hasExplicitExpiry ||
      typeof body.membershipStatus === 'string' ||
      hasMembershipPlan ||
      Array.isArray(body.subscribedLessonIds) ||
      Array.isArray(body.subscribedCourses) ||
      Array.isArray(body.practiceLessonIds) ||
      Array.isArray(body.practiceCourses);

    if (hasExplicitExpiry) {
      targetUser.membershipExpiresAt = body.membershipExpiresAt.trim().slice(0, 40);
    }
    if (typeof body.membershipStatus === 'string') {
      const reqMem = normalizeMembershipStatusServer(body.membershipStatus);
      targetUser.membershipStatus = reqMem;
      if (!hasExplicitExpiry) {
        const expDays = getDaysUntilExpiryServer(targetUser.membershipExpiresAt);
        if (expDays !== null && expDays < 0) {
          if (reqMem === 'grace_period') {
            targetUser.membershipExpiresAt = formatFutureDateYmdServer(3);
          } else if (reqMem === 'active') {
            targetUser.membershipExpiresAt = '';
          }
        }
      }
    }
    if (hasMembershipPlan) {
      targetUser.membershipPlan = normalizeServerPlan(body.membershipPlan);
    }
    if (Array.isArray(body.subscribedLessonIds)) {
      targetUser.subscribedLessonIds = body.subscribedLessonIds
        .map((id) => String(id || '').trim().slice(0, 128))
        .filter(Boolean)
        .slice(0, 100);
    }
    if (Array.isArray(body.subscribedCourses)) {
      targetUser.subscribedCourses = Array.from(
        new Set(body.subscribedCourses.map(normalizeCourseNameServer).filter(Boolean))
      ).slice(0, 50);
    }
    if (Array.isArray(body.practiceLessonIds)) {
      targetUser.practiceLessonIds = body.practiceLessonIds
        .map((id) => String(id || '').trim().slice(0, 128))
        .filter(Boolean)
        .slice(0, 100);
    }
    if (Array.isArray(body.practiceCourses)) {
      targetUser.practiceCourses = Array.from(
        new Set(body.practiceCourses.map(normalizeCourseNameServer).filter(Boolean))
      ).slice(0, 50);
    }
    if (typeof body.isNewUser === 'boolean') {
      targetUser.isNewUser = body.isNewUser;
    }
    const updateIso = new Date().toISOString();
    targetUser.updatedAt = updateIso;
    if (hasMembershipMutation) {
      targetUser.membershipUpdatedAt = updateIso;
    }
    reconcileAuthStoreWithLessons(store);
    writeAuthStore(store, { skipAsyncGitHub: true });
    const githubSync = await syncUsersFilesToGitHubNode(`Update user ${targetUser.email || uid}`);

    const allUsers = Object.values(store.users).map(sanitizeUserPublic);
    res.json({ success: true, user: sanitizeUserPublic(store.users[uid] || targetUser), allUsers, githubSync });
  } catch (err) {
    console.error('PUT /api/admin/users/:uid error:', err);
    res.status(500).json({ success: false, error: 'Failed to update user.' });
  }
};

app.post('/api/admin/users', requireAdminPermission('users', 'create'), jsonParser, async (req, res) => {
  try {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
    const password = String(body.password || '').trim() || generateTempPassword(10);
    const username = String(body.username || '').trim().slice(0, 60) || (email.includes('@') ? email.split('@')[0] : 'Learner');
    const phoneNumber = String(body.phoneNumber || '').trim().slice(0, 32);
    const rawDob = String(body.dob || '').trim();
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : '';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: 'Please enter a valid email address.' });
    }
    const store = readAuthStore();
    if (findUserByEmail(store, email)) {
      return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
    }

    const uid = 'usr_' + crypto.randomBytes(10).toString('hex');
    const { salt, hash } = hashPassword(password);
    const nowIso = new Date().toISOString();
    const expiresAt = String(body.membershipExpiresAt || '').trim().slice(0, 40);
    const initialMemStatus = evaluateMembershipLifecycleServer(body.membershipStatus || 'free', expiresAt).status;

    const newUser = {
      uid,
      username,
      email,
      phoneNumber,
      dob,
      role: normalizeServerRole(body.role, email),
      accountStatus: normalizeAccountStatusServer(body.accountStatus, email),
      membershipStatus: initialMemStatus,
      membershipPlan: normalizeServerPlan(body.membershipPlan || 'none'),
      membershipExpiresAt: expiresAt,
      membershipUpdatedAt: nowIso,
      subscribedLessonIds: Array.isArray(body.subscribedLessonIds) ? body.subscribedLessonIds.slice(0, 100) : [],
      subscribedCourses: Array.isArray(body.subscribedCourses) ? body.subscribedCourses.map(normalizeCourseNameServer).filter(Boolean) : [],
      practiceLessonIds: Array.isArray(body.practiceLessonIds) ? body.practiceLessonIds.slice(0, 100) : [],
      practiceCourses: Array.isArray(body.practiceCourses) ? body.practiceCourses.map(normalizeCourseNameServer).filter(Boolean) : [],
      linkedProviders: ['password'],
      mustChangePassword: Boolean(body.mustChangePassword ?? true),
      passwordSalt: salt,
      passwordHash: hash,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    store.users[uid] = newUser;
    if (!store.userProgress[uid]) {
      store.userProgress[uid] = sanitizeProgressInput(null, uid);
    }
    let welcomeQueueItem = null;
    if (body.queueWelcomeEmail !== false && body.sendWelcomeEmail !== false) {
      welcomeQueueItem = enqueueWelcomeEmailServer(store, newUser, 'admin_create');
    }
    writeAuthStore(store, { skipAsyncGitHub: true });

    let welcomeEmailAutoSent = false;
    if (welcomeQueueItem && body.deferWelcomeSend !== true) {
      welcomeEmailAutoSent = await tryAutoSendWelcomeItemServer(store, welcomeQueueItem, { temporaryPassword: password }).catch(() => false);
    }
    const githubSync = await syncUsersFilesToGitHubNode(`Create user ${email}`);

    const allUsers = Object.values(store.users).map(sanitizeUserPublic);
    res.status(201).json({
      success: true,
      user: sanitizeUserPublic(newUser),
      temporaryPassword: password,
      welcomeQueueItem: welcomeQueueItem ? sanitizeWelcomeQueueItemServer(welcomeQueueItem) : null,
      welcomeEmailAutoSent,
      allUsers,
      githubSync
    });
  } catch (err) {
    console.error('POST /api/admin/users error:', err);
    res.status(500).json({ success: false, error: 'Failed to create user account.' });
  }
});

// Dedicated Force Purge by Email (registered BEFORE /api/admin/users/:uid wildcard POST route!)
app.post('/api/admin/users/purge-by-email', requireAdminPermission('users', 'delete'), jsonParser, async (req, res) => {
  try {
    const emailLower = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailLower)) {
      return res.status(400).json({ success: false, error: 'Please enter a valid email address to purge.' });
    }
    const isPrimaryAdmin = emailLower === ADMIN_EMAIL.toLowerCase() || emailLower === 'syndkyaw@gmail.com';
    const isCallerSelf = Boolean(
      req.authUser && String(req.authUser.email || '').trim().toLowerCase() === emailLower
    );
    if (isPrimaryAdmin) {
      return res.status(400).json({ success: false, error: 'Primary administrator account cannot be purged.' });
    }
    if (isCallerSelf) {
      return res.status(400).json({ success: false, error: 'You cannot purge your own active administrator account.' });
    }

    const store = readAuthStore();
    const uidsToPurge = new Set();
    let removedUserRows = 0;
    for (const k of Object.keys(store.users || {})) {
      if (store.users[k] && String(store.users[k].email || '').trim().toLowerCase() === emailLower) {
        uidsToPurge.add(k);
        if (store.users[k].uid) uidsToPurge.add(String(store.users[k].uid));
        delete store.users[k];
        removedUserRows += 1;
      }
    }
    for (const delUid of uidsToPurge) {
      if (store.users?.[delUid]) delete store.users[delUid];
      if (store.userProgress?.[delUid]) delete store.userProgress[delUid];
      if (store.activeSessions?.[delUid]) delete store.activeSessions[delUid];
    }

    let removedVerifications = 0;
    if (store.emailVerifications && typeof store.emailVerifications === 'object') {
      for (const vk of Object.keys(store.emailVerifications)) {
        const rec = store.emailVerifications[vk];
        if (
          uidsToPurge.has(vk) ||
          (rec && uidsToPurge.has(String(rec.uid || ''))) ||
          (rec && String(rec.email || '').trim().toLowerCase() === emailLower)
        ) {
          delete store.emailVerifications[vk];
          removedVerifications += 1;
        }
      }
    }

    const prevReqsLen = (store.subscriptionRequests || []).length;
    store.subscriptionRequests = (store.subscriptionRequests || []).filter(
      (r) => !uidsToPurge.has(String(r.userId || '')) && String(r.userEmail || '').trim().toLowerCase() !== emailLower
    );
    const removedRequests = prevReqsLen - store.subscriptionRequests.length;

    let removedWelcomeQueue = 0;
    if (Array.isArray(store.welcomeEmailQueue)) {
      const prevWLen = store.welcomeEmailQueue.length;
      store.welcomeEmailQueue = store.welcomeEmailQueue.filter(
        (w) => !uidsToPurge.has(String(w.uid || '')) && String(w.recipientEmail || '').trim().toLowerCase() !== emailLower
      );
      removedWelcomeQueue = prevWLen - store.welcomeEmailQueue.length;
    }

    if (store.activeSessions && typeof store.activeSessions === 'object') {
      for (const sId of Object.keys(store.activeSessions)) {
        const s = store.activeSessions[sId];
        if (!s) continue;
        if (uidsToPurge.has(String(s.userId || s.uid || '')) || String(s.email || '').trim().toLowerCase() === emailLower) {
          delete store.activeSessions[sId];
        }
      }
    }

    // Remove ALL tombstones for this email so it is 100% clear for immediate re-registration
    let removedTombstones = 0;
    if (store.deletedUsers && typeof store.deletedUsers === 'object') {
      for (const dk of Object.keys(store.deletedUsers)) {
        const dv = store.deletedUsers[dk];
        if (
          dk.trim().toLowerCase() === emailLower ||
          uidsToPurge.has(dk) ||
          (dv && (uidsToPurge.has(String(dv.uid || '')) || String(dv.email || '').trim().toLowerCase() === emailLower))
        ) {
          delete store.deletedUsers[dk];
          removedTombstones += 1;
        }
      }
    }

    writeAuthStore(store, { skipAsyncGitHub: true, strict: true });
    const verifyStore = readAuthStore();
    if (findUserByEmail(verifyStore, emailLower)) {
      return res.status(500).json({ success: false, error: 'Database could not confirm full removal of this email. Please retry.' });
    }
    const githubSync = await syncUsersFilesToGitHubNode(`Force purge stuck email ${emailLower}`);
    const allUsers = Object.values(verifyStore.users).map(sanitizeUserPublic);
    res.json({
      success: true,
      purgedEmail: emailLower,
      purgedUids: Array.from(uidsToPurge),
      removedUserRows,
      removedVerifications,
      removedWelcomeQueue,
      removedRequests,
      removedTombstones,
      allUsers,
      githubSync
    });
  } catch (err) {
    console.error('POST /api/admin/users/purge-by-email error:', err);
    res.status(500).json({ success: false, error: 'Failed to purge email address.' });
  }
});

app.put('/api/admin/users/:uid', requireAdminPermission('users', 'edit'), jsonParser, handleAdminUpdateUser);
app.post('/api/admin/users/:uid', requireAdminPermission('users', 'edit'), jsonParser, handleAdminUpdateUser);
app.put('/api/admin/users/:uid/membership', requireAdminPermission('users', 'edit'), jsonParser, handleAdminUpdateUser);
app.post('/api/admin/users/:uid/membership', requireAdminPermission('users', 'edit'), jsonParser, handleAdminUpdateUser);
const handleAdminDeleteUser = async (req, res) => {
  try {
    const uid = String(req.params.uid || '').trim();
    const hintEmail = String(req.body?.email || req.query?.email || (uid.includes('@') ? uid : '')).trim().toLowerCase();
    const store = readAuthStore();
    let targetUser = store.users[uid] || (hintEmail ? findUserByEmail(store, hintEmail) : null) || findUserByEmail(store, uid);
    let emailLower = String(targetUser?.email || hintEmail || '').trim().toLowerCase();
    const isPrimaryAdmin = emailLower === ADMIN_EMAIL.toLowerCase() || emailLower === 'syndkyaw@gmail.com';
    const isCallerSelf = Boolean(
      req.authUser &&
        (String(req.authUser.uid) === String(uid) ||
          (targetUser && String(req.authUser.uid) === String(targetUser.uid)) ||
          (emailLower && String(req.authUser.email || '').trim().toLowerCase() === emailLower))
    );
    if (isPrimaryAdmin || isCallerSelf) {
      return res.status(400).json({ success: false, error: 'Primary administrator or your own active account cannot be deleted.' });
    }

    const uidsToPurge = new Set([uid]);
    if (targetUser && targetUser.uid) uidsToPurge.add(String(targetUser.uid));
    if (emailLower) {
      for (const k of Object.keys(store.users)) {
        if (store.users[k] && String(store.users[k].email || '').trim().toLowerCase() === emailLower) {
          uidsToPurge.add(k);
        }
      }
    }

    let removedUserRows = 0;
    let removedVerifications = 0;
    store.deletedUsers = store.deletedUsers || {};
    const deletedAt = new Date().toISOString();
    const delTomb = { uid: targetUser?.uid || uid, email: emailLower, deletedAt };
    for (const delUid of uidsToPurge) {
      store.deletedUsers[delUid] = { uid: delUid, email: emailLower, deletedAt };
      if (store.users[delUid]) {
        delete store.users[delUid];
        removedUserRows += 1;
      }
      if (store.userProgress && store.userProgress[delUid]) delete store.userProgress[delUid];
      if (store.emailVerifications && store.emailVerifications[delUid]) {
        delete store.emailVerifications[delUid];
        removedVerifications += 1;
      }
      if (store.activeSessions && store.activeSessions[delUid]) delete store.activeSessions[delUid];
    }
    if (emailLower) {
      store.deletedUsers[emailLower] = delTomb;
      if (store.emailVerifications && typeof store.emailVerifications === 'object') {
        for (const vk of Object.keys(store.emailVerifications)) {
          if (String(store.emailVerifications[vk]?.email || '').trim().toLowerCase() === emailLower) {
            delete store.emailVerifications[vk];
            removedVerifications += 1;
          }
        }
      }
    }

    store.subscriptionRequests = (store.subscriptionRequests || []).filter(
      (r) => !uidsToPurge.has(String(r.userId || '')) && (!emailLower || String(r.userEmail || '').trim().toLowerCase() !== emailLower)
    );
    let removedWelcomeQueue = 0;
    if (Array.isArray(store.welcomeEmailQueue)) {
      const prevWLen = store.welcomeEmailQueue.length;
      store.welcomeEmailQueue = store.welcomeEmailQueue.filter(
        (w) => !uidsToPurge.has(String(w.uid || '')) && (!emailLower || String(w.recipientEmail || '').trim().toLowerCase() !== emailLower)
      );
      removedWelcomeQueue = prevWLen - store.welcomeEmailQueue.length;
    }
    if (store.activeSessions) {
      for (const sId of Object.keys(store.activeSessions)) {
        const s = store.activeSessions[sId];
        if (!s) continue;
        if (uidsToPurge.has(String(s.userId || s.uid || '')) || (emailLower && String(s.email || '').trim().toLowerCase() === emailLower)) {
          delete store.activeSessions[sId];
        }
      }
    }

    writeAuthStore(store, { skipAsyncGitHub: true, strict: true });
    const verifyStore = readAuthStore();
    if (verifyStore.users?.[uid] || (emailLower && findUserByEmail(verifyStore, emailLower))) {
      return res.status(500).json({ success: false, error: 'Database could not confirm removal of this account. Please retry.' });
    }
    const githubSync = await syncUsersFilesToGitHubNode(`Permanently delete user ${emailLower || uid}`);
    const allUsers = Object.values(verifyStore.users).map(sanitizeUserPublic);
    res.json({
      success: true,
      deletedUid: uid,
      deletedEmail: emailLower,
      purgedUids: Array.from(uidsToPurge),
      removedUserRows,
      removedVerifications,
      removedWelcomeQueue,
      allUsers,
      githubSync
    });
  } catch (err) {
    console.error('DELETE /api/admin/users/:uid error:', err);
    res.status(500).json({ success: false, error: 'Failed to delete user account.' });
  }
};

app.delete('/api/admin/users/:uid', requireAdminPermission('users', 'delete'), jsonParser, handleAdminDeleteUser);
app.post('/api/admin/users/:uid/delete', requireAdminPermission('users', 'delete'), jsonParser, handleAdminDeleteUser);

app.post('/api/admin/users/:uid/reset-password', requireAdminPermission('users', 'resetPassword'), jsonParser, async (req, res) => {
  try {
    const uid = String(req.params.uid || '').trim();
    const body = req.body || {};
    const store = readAuthStore();
    const targetUser = store.users[uid];
    if (!targetUser) {
      return res.status(404).json({ success: false, error: 'User account not found.' });
    }

    const customPw = typeof body.newPassword === 'string' ? body.newPassword : '';
    const tempPassword = customPw ? customPw : generateTempPassword(12);
    if (tempPassword.length < 6 || tempPassword.length > 128) {
      return res.status(400).json({ success: false, error: 'Password must be between 6 and 128 characters.' });
    }

    const { salt, hash } = hashPassword(tempPassword);
    let emailed = false;
    let emailError = null;

    if (body.sendEmail && isSmtpConfigured()) {
      try {
        await sendSmtpMail({
          to: targetUser.email,
          subject: 'JiedeEdu Password Reset by Administrator',
          text: [
            `Hello ${targetUser.username || 'Learner'},`,
            '',
            'An administrator has reset your JiedeEdu account password.',
            `Your temporary password is: ${tempPassword}`,
            '',
            'Please sign in and update your password inside Account -> Profile & Membership.',
            '',
            '— JiedeEdu Team'
          ].join('\n')
        });
        emailed = true;
      } catch (mailErr) {
        emailError = mailErr instanceof Error ? mailErr.message : 'SMTP delivery failed.';
      }
    }

    targetUser.passwordSalt = salt;
    targetUser.passwordHash = hash;
    targetUser.mustChangePassword = true;
    targetUser.updatedAt = new Date().toISOString();
    writeAuthStore(store);

    const allUsers = Object.values(store.users).map(sanitizeUserPublic);
    res.json({
      success: true,
      emailed,
      emailError,
      temporaryPassword: tempPassword,
      user: sanitizeUserPublic(targetUser),
      allUsers
    });
  } catch (err) {
    console.error('POST /api/admin/users/:uid/reset-password error:', err);
    res.status(500).json({ success: false, error: 'Failed to reset user password.' });
  }
});

app.put('/api/admin/catalog', requireAdminAnyPermission([['lessons', 'create'], ['lessons', 'edit'], ['lessons', 'delete'], ['lessons', 'manageCourses'], ['pricing', 'edit']]), jsonParser, (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const removeIds = Array.isArray(req.body?.removeIds) ? req.body.removeIds : [];
    const replaceAll = Boolean(req.body?.replaceAll);
    const store = readAuthStore();
    const nowIso = new Date().toISOString();

    if (replaceAll) {
      store.lessonCatalog = {};
    }
    for (const rid of removeIds) {
      const cleanRid = String(rid || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-').slice(0, 128);
      if (cleanRid) delete store.lessonCatalog[cleanRid];
    }

    for (const item of items) {
      const lessonId = String(item?.lessonId || '')
        .trim()
        .replace(/[^a-zA-Z0-9_\-]+/g, '-')
        .slice(0, 128);
      if (!lessonId) continue;
      const course = normalizeCourseNameServer(item.course || item.audience || 'HSK 2');
      const accessType = String(item.accessType || '').toLowerCase() === 'paid' ? 'paid' : 'free';
      const rawPrice = Number(item.price);
      const price = accessType === 'free' ? 0 : Math.min(10000000, Math.max(0, Number.isFinite(rawPrice) ? rawPrice : 0));
      const rawPrac = Number(item.practicePrice);
      const practicePrice =
        accessType === 'free'
          ? 0
          : Math.min(10000000, Math.max(0, Number.isFinite(rawPrac) && rawPrac >= 0 ? Math.round(rawPrac) : 0));
      const prevEntry = store.lessonCatalog[lessonId];
      const hasExercises =
        typeof item.hasExercises === 'boolean'
          ? item.hasExercises
          : typeof prevEntry?.hasExercises === 'boolean'
          ? prevEntry.hasExercises
          : true;

      const showInLessonPage =
        item.showInLessonPage === false || String(item.showInLessonPage).toLowerCase() === 'false'
          ? false
          : typeof item.showInLessonPage === 'boolean'
          ? item.showInLessonPage
          : typeof prevEntry?.showInLessonPage === 'boolean'
          ? prevEntry.showInLessonPage
          : true;

      const rawXpItem = item.xp !== undefined ? Number(item.xp) : Number(prevEntry?.xp);
      const xp = Number.isFinite(rawXpItem) && rawXpItem >= 0 ? Math.min(1000000, Math.round(rawXpItem)) : 0;

      store.lessonCatalog[lessonId] = {
        lessonId,
        title: String(item.title || lessonId).trim().slice(0, 160) || lessonId,
        course,
        accessType,
        price,
        practicePrice,
        xp,
        hasExercises,
        showInLessonPage,
        updatedBy: req.authUser.uid,
        updatedAt: nowIso
      };
    }

    reconcileAuthStoreWithLessons(store, null, null, removeIds);
    writeAuthStore(store);

    // Also update matching lesson pricing, XP & visibility in data/lessons.xlsx and data/lessons.json
    try {
      if (items.length > 0) {
        const lSheets = readDomainWorkbookFromDisk('lessons');
        if (lSheets && Array.isArray(lSheets.Lessons)) {
          let lessonsDirty = false;
          for (const l of lSheets.Lessons) {
            const lid = String(l?.id || l?.lessonId || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-');
            const cat = lid ? store.lessonCatalog[lid] : null;
            if (cat) {
              const curShow = l.showInLessonPage === undefined || l.showInLessonPage === '' ? true : l.showInLessonPage !== false && String(l.showInLessonPage).toLowerCase() !== 'false';
              const curXp = Math.max(0, Math.min(1000000, Math.round(Number(l.xp) || 0)));
              if (
                l.accessType !== cat.accessType ||
                Number(l.price) !== Number(cat.price) ||
                Number(l.practicePrice) !== Number(cat.practicePrice) ||
                curXp !== Number(cat.xp || 0) ||
                curShow !== Boolean(cat.showInLessonPage)
              ) {
                l.accessType = cat.accessType;
                l.price = cat.price;
                l.practicePrice = cat.practicePrice;
                l.xp = Number(cat.xp || 0);
                l.showInLessonPage = cat.showInLessonPage ? 'true' : 'false';
                l.updatedAt = nowIso;
                lessonsDirty = true;
              }
            }
          }
          if (lessonsDirty) {
            writeDomainWorkbookToDisk('lessons', lSheets);
          }
        }
      }
    } catch (_) {}

    res.json({ success: true, lessonCatalog: store.lessonCatalog });
  } catch (err) {
    console.error('PUT /api/admin/catalog error:', err);
    res.status(500).json({ success: false, error: 'Failed to save lesson pricing catalog.' });
  }
});

app.get('/api/admin/smtp-status', requireAdminAnyPermission([['welcomeEmail', 'view'], ['welcomeEmail', 'manageSmtp']]), (req, res) => {
  const cfg = getSmtpConfig();
  const maskedUser = cfg.user
    ? cfg.user.replace(/^([^@]{1,2})[^@]*(@.*)$/, '$1***$2')
    : '';
  res.json({
    success: true,
    configured: cfg.configured,
    host: cfg.host || '',
    port: cfg.port,
    secure: cfg.secure,
    userMasked: maskedUser,
    from: cfg.from || ''
  });
});

app.post('/api/admin/test-smtp', requireAdminPermission('welcomeEmail', 'manageSmtp'), jsonParser, async (req, res) => {
  const to = String(req.body?.to || req.authUser.email || ADMIN_EMAIL).trim();
  if (!isSmtpConfigured()) {
    return res.status(503).json({
      success: false,
      error: 'SMTP environment variables (SMTP_HOST, SMTP_USER, SMTP_PASS) are not set on the server.'
    });
  }
  try {
    await sendSmtpMail({
      to,
      subject: 'JiedeEdu SMTP Test Email',
      text: `SMTP delivery test succeeded at ${new Date().toISOString()} from your JiedeEdu Node server.`,
      html: `<p>SMTP delivery test <strong>succeeded</strong> at ${new Date().toISOString()} from your JiedeEdu Node server.</p>`
    });
    res.json({ success: true, message: `Test email sent successfully to ${to}.` });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'SMTP test failed.'
    });
  }
});

// --- Welcome Email Config, Queue & Apps Script / Gmail OAuth Relay ---
app.get('/api/admin/welcome-email', requireAdminPermission('welcomeEmail', 'view'), (req, res) => {
  try {
    const store = readAuthStore();
    const config = toPublicWelcomeEmailConfigServer(store.welcomeEmailConfig);
    const queue = Array.isArray(store.welcomeEmailQueue)
      ? store.welcomeEmailQueue.map(sanitizeWelcomeQueueItemServer).filter((q) => q.queueId && q.recipientEmail)
      : [];
    const pendingCount = queue.filter((q) => q.status === 'pending').length;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      config,
      queue,
      pendingCount
    });
  } catch (err) {
    console.error('GET /api/admin/welcome-email error:', err);
    res.status(500).json({ success: false, error: 'Failed to load welcome email settings.' });
  }
});

app.put('/api/admin/welcome-email/config', requireAdminPermission('welcomeEmail', 'edit'), jsonParser, (req, res) => {
  try {
    const store = readAuthStore();
    const nextConfig = sanitizeWelcomeEmailConfigServer(
      req.body || {},
      req.authUser?.uid || '',
      store.welcomeEmailConfig,
      { strict: true }
    );
    store.welcomeEmailConfig = nextConfig;
    writeAuthStore(store, { skipAsyncGitHub: true });
    res.json({ success: true, config: toPublicWelcomeEmailConfigServer(nextConfig) });
  } catch (err) {
    console.error('PUT /api/admin/welcome-email/config error:', err);
    const status = /must start with/i.test(String(err?.message || '')) ? 400 : 500;
    res.status(status).json({ success: false, error: err?.message || 'Failed to save welcome email template.' });
  }
});

app.post('/api/admin/welcome-email/send', requireAdminPermission('welcomeEmail', 'sendEmail'), jsonParser, async (req, res) => {
  try {
    const body = req.body || {};
    const store = readAuthStore();
    const activeConfig = body.configOverride
      ? sanitizeWelcomeEmailConfigServer(body.configOverride, req.authUser?.uid || '', store.welcomeEmailConfig, { strict: false })
      : sanitizeWelcomeEmailConfigServer(store.welcomeEmailConfig, store.welcomeEmailConfig?.updatedBy || '', store.welcomeEmailConfig, { strict: false });

    const requestedDelivery = body.deliveryMode
      ? normalizeWelcomeDeliveryModeServer(body.deliveryMode)
      : activeConfig.deliveryMode;

    const gmailHeader = String(req.headers['x-gmail-authorization'] || '').trim();
    const gmailAccessToken = gmailHeader.startsWith('Bearer ')
      ? gmailHeader.slice(7).trim()
      : String(req.headers['x-gmail-access-token'] || '').trim();

    const relay = getEffectiveAppsScriptRelayServer(activeConfig);
    const emailjs = getEffectiveEmailJsServer(activeConfig);
    const brevo = getEffectiveBrevoServer(activeConfig);

    if (requestedDelivery === 'emailjs') {
      if (!emailjs.configured) {
        return res.status(400).json({
          success: false,
          code: 'emailjs-not-configured',
          error: 'EmailJS Service ID, Template ID, and Public Key must be saved first.'
        });
      }
    } else if (requestedDelivery === 'brevo') {
      if (!brevo.configured) {
        return res.status(400).json({
          success: false,
          code: 'brevo-not-configured',
          error: 'Brevo API Key and verified sender email must be saved first.'
        });
      }
    } else if (requestedDelivery === 'apps_script') {
      if (!relay.configured) {
        return res.status(400).json({
          success: false,
          code: 'apps-script-not-configured',
          error: 'Apps Script Web App URL and shared secret must be saved first.'
        });
      }
    } else {
      await verifyGmailOAuthSenderToken(gmailAccessToken);
    }

    const sendWithSelectedDelivery = async ({
      toEmail,
      toName,
      fromName,
      subject,
      text,
      html,
      role,
      ctaLabel,
      ctaUrl,
      temporaryPassword,
      templateKey,
      templateName,
      emailjsTemplateIdOverride,
      context
    }) => {
      if (requestedDelivery === 'emailjs') {
        return sendViaEmailJsServer({
          serviceId: emailjs.serviceId,
          templateId: emailjs.templateId,
          templateIdOverride: emailjsTemplateIdOverride,
          publicKey: emailjs.publicKey,
          privateKey: emailjs.privateKey,
          toEmail,
          toName,
          fromName,
          subject,
          text,
          html,
          role,
          ctaLabel: ctaLabel !== undefined ? ctaLabel : activeConfig.ctaLabel,
          ctaUrl: ctaUrl || activeConfig.ctaUrl,
          temporaryPassword,
          templateKey,
          templateName,
          context
        });
      }
      if (requestedDelivery === 'brevo') {
        return sendViaBrevoServer({
          apiKey: brevo.apiKey,
          senderEmail: brevo.senderEmail,
          toEmail,
          toName,
          fromName,
          subject,
          text,
          html
        });
      }
      if (requestedDelivery === 'apps_script') {
        return sendViaAppsScriptRelayServer({
          relayUrl: relay.url,
          relaySecret: relay.secret,
          toEmail,
          fromName,
          subject,
          text,
          html
        });
      }
      return sendViaGmailOAuthApi({
        accessToken: gmailAccessToken,
        toEmail,
        fromName,
        subject,
        text,
        html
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
    const requestedTemplateId = sanitizeTemplateIdServer(body.templateId || 'welcome') || 'welcome';

    if (mode === 'test') {
      const testEmail = stripHeaderControlsServer(body.testEmail || req.authUser?.email || ADMIN_EMAIL, 160).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail)) {
        return res.status(400).json({ success: false, error: 'Please enter a valid recipient email for the test email.' });
      }
      const testName = stripHeaderControlsServer(body.testName || req.authUser?.username || 'Test Learner', 80);
      const rendered = renderWelcomeEmailContentServer(
        activeConfig,
        {
          recipientEmail: testEmail,
          recipientName: testName,
          role: 'student'
        },
        {
          templateId: requestedTemplateId,
          temporaryPassword: '',
          verificationCode: requestedTemplateId === 'email_verification' ? '482915' : '',
          context: body.context && typeof body.context === 'object' ? body.context : {
            planTitle: 'HSK 2 Course Pass',
            amountLabel: '280,000 Kyat / course',
            expiryDate: '2027-06-30',
            requestId: 'req_sample_01'
          }
        }
      );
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
      return res.json({
        success: true,
        mode: 'test',
        templateId: rendered.templateId,
        deliveryMethod: requestedDelivery,
        sentCount: 1,
        failedCount: 0,
        toEmail: testEmail,
        messageId: sent.messageId
      });
    }

    if (mode === 'template_send') {
      const rawRecipients = Array.isArray(body.recipients) ? body.recipients : [];
      const cleanRecipients = rawRecipients
        .map((r) => {
          const email = stripHeaderControlsServer(r?.recipientEmail || r?.email || '', 160).toLowerCase();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
          return {
            uid: stripHeaderControlsServer(r?.uid || '', 128),
            recipientEmail: email,
            recipientName: stripHeaderControlsServer(r?.recipientName || r?.username || email.split('@')[0] || 'Learner', 80) || 'Learner',
            role: normalizeServerRole(r?.role || 'student', email)
          };
        })
        .filter(Boolean)
        .slice(0, 50);

      if (cleanRecipients.length === 0) {
        return res.status(400).json({ success: false, error: 'Select or enter at least one valid recipient email.' });
      }
      if (!Array.isArray(store.welcomeEmailQueue)) store.welcomeEmailQueue = [];
      const customCtx = sanitizeQueueContextServer(body.context);
      const tpl = resolveTemplateFromConfigServer(activeConfig, requestedTemplateId);
      const results = [];
      let sentCount = 0;
      let failedCount = 0;

      for (const r of cleanRecipients) {
        const nowIso = new Date().toISOString();
        let verifLink = '';
        if (tpl.templateId === 'email_verification' && r.uid && store.users[r.uid]) {
          const linkToken = crypto.randomBytes(24).toString('hex');
          const tokenHash = crypto
            .createHmac('sha256', TOKEN_SECRET)
            .update(`link:${r.uid}:${r.recipientEmail}:${linkToken}`)
            .digest('hex');
          const appOrigin = resolveVerificationAppOriginServer(req, req.body?.appOrigin);
          verifLink = `${appOrigin}/?verifyEmail=1&uid=${encodeURIComponent(r.uid)}&email=${encodeURIComponent(r.recipientEmail)}&token=${encodeURIComponent(linkToken)}`;
          if (!store.emailVerifications || typeof store.emailVerifications !== 'object') store.emailVerifications = {};
          store.emailVerifications[r.uid] = {
            codeHash: '',
            tokenHash,
            email: r.recipientEmail,
            attempts: 0,
            lastSentAt: Date.now(),
            expiresAt: Date.now() + 15 * 60 * 1000,
            createdAt: nowIso
          };
        }
        const qItem = sanitizeWelcomeQueueItemServer({
          queueId: `wel_${crypto.randomBytes(8).toString('hex')}`,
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
        store.welcomeEmailQueue.unshift(qItem);
        try {
          const rendered = renderWelcomeEmailContentServer(activeConfig, qItem, {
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
        } catch (sendErr) {
          if (sendErr?.code === 'emailjs-api-disabled' && sentCount === 0 && cleanRecipients.length === 1) {
            qItem.status = 'failed';
            qItem.errorMessage = stripHeaderControlsServer(sendErr.message, 300);
            writeAuthStore(store, { skipAsyncGitHub: true });
            throw sendErr;
          }
          if (sendErr?.statusCode === 401) {
            writeAuthStore(store, { skipAsyncGitHub: true });
            throw sendErr;
          }
          qItem.status = 'failed';
          qItem.errorMessage = stripHeaderControlsServer(sendErr?.message || 'Template send failed.', 300);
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

      if (store.welcomeEmailQueue.length > 500) {
        store.welcomeEmailQueue = store.welcomeEmailQueue.slice(0, 500);
      }
      writeAuthStore(store, { skipAsyncGitHub: true });
      const queue = store.welcomeEmailQueue.map(sanitizeWelcomeQueueItemServer).filter((q) => q.queueId && q.recipientEmail);
      const pendingCount = queue.filter((q) => q.status === 'pending').length;
      if (sentCount === 0 && results.some((r) => r.errorCode === 'emailjs-api-disabled')) {
        return res.status(403).json({
          success: false,
          code: 'emailjs-api-disabled',
          error: results[0].error,
          results,
          queue,
          pendingCount
        });
      }
      return res.json({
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

    if (!Array.isArray(store.welcomeEmailQueue)) store.welcomeEmailQueue = [];
    const requestedIds = Array.isArray(body.queueIds)
      ? body.queueIds.map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    const targets = store.welcomeEmailQueue.filter((item) => {
      if (!item || !item.queueId) return false;
      if (requestedIds.length > 0) return requestedIds.includes(item.queueId);
      return item.status === 'pending';
    });

    if (targets.length === 0) {
      return res.status(400).json({ success: false, error: 'No matching pending emails found in the queue.' });
    }

    const tempPassword = mode === 'single' ? String(body.temporaryPassword || '').trim().slice(0, 128) : '';
    const results = [];
    let sentCount = 0;
    let failedCount = 0;

    for (const item of targets.slice(0, 50)) {
      const nowIso = new Date().toISOString();
      try {
        const rendered = renderWelcomeEmailContentServer(activeConfig, item, {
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
      } catch (sendErr) {
        if (sendErr?.statusCode === 401) {
          if (sentCount > 0 || failedCount > 0) {
            writeAuthStore(store, { skipAsyncGitHub: true });
          }
          throw sendErr;
        }
        item.status = 'failed';
        item.errorMessage = stripHeaderControlsServer(sendErr?.message || 'Email send failed.', 300);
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

    writeAuthStore(store, { skipAsyncGitHub: true });
    const queue = store.welcomeEmailQueue.map(sanitizeWelcomeQueueItemServer).filter((q) => q.queueId && q.recipientEmail);
    const pendingCount = queue.filter((q) => q.status === 'pending').length;

    if (sentCount === 0 && results.some((r) => r.errorCode === 'emailjs-api-disabled')) {
      return res.status(403).json({
        success: false,
        code: 'emailjs-api-disabled',
        error: results.find((r) => r.errorCode === 'emailjs-api-disabled')?.error || 'EmailJS non-browser API access is disabled.',
        results,
        queue,
        pendingCount
      });
    }

    res.json({
      success: sentCount > 0 || failedCount === 0,
      mode,
      deliveryMethod: requestedDelivery,
      sentCount,
      failedCount,
      results,
      queue,
      pendingCount
    });
  } catch (err) {
    const status = Number(err?.statusCode) || 500;
    console.error('POST /api/admin/welcome-email/send error:', err);
    res.status(status).json({
      success: false,
      code: err?.code || 'welcome-email-send-failed',
      error: err instanceof Error ? err.message : 'Failed to send email.'
    });
  }
});

app.post('/api/admin/welcome-email/mark-sent', requireAdminPermission('welcomeEmail', 'sendEmail'), jsonParser, (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const store = readAuthStore();
    if (!Array.isArray(store.welcomeEmailQueue)) store.welcomeEmailQueue = [];
    const nowIso = new Date().toISOString();
    const byId = new Map();
    for (const entry of items) {
      const qid = String(entry?.queueId || '').trim();
      if (qid) byId.set(qid, stripHeaderControlsServer(entry?.messageId || `browser_${Date.now()}`, 160));
    }
    let updated = 0;
    for (const q of store.welcomeEmailQueue) {
      if (q && q.queueId && byId.has(q.queueId)) {
        q.status = 'sent';
        q.gmailMessageId = byId.get(q.queueId);
        q.errorMessage = '';
        q.sentAt = nowIso;
        q.updatedAt = nowIso;
        updated += 1;
      }
    }
    if (updated > 0) writeAuthStore(store, { skipAsyncGitHub: true });
    const queue = store.welcomeEmailQueue.map(sanitizeWelcomeQueueItemServer).filter((q) => q.queueId && q.recipientEmail);
    res.json({
      success: true,
      updated,
      queue,
      pendingCount: queue.filter((q) => q.status === 'pending').length
    });
  } catch (err) {
    console.error('POST /api/admin/welcome-email/mark-sent error:', err);
    res.status(500).json({ success: false, error: 'Failed to update sent status.' });
  }
});

app.post('/api/admin/welcome-email/dismiss', requireAdminPermission('welcomeEmail', 'sendEmail'), jsonParser, (req, res) => {
  try {
    const requestedIds = Array.isArray(req.body?.queueIds)
      ? req.body.queueIds.map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    if (requestedIds.length === 0) {
      return res.status(400).json({ success: false, error: 'Specify at least one queue ID to remove.' });
    }
    const idSet = new Set(requestedIds);
    const store = readAuthStore();
    const before = Array.isArray(store.welcomeEmailQueue) ? store.welcomeEmailQueue : [];
    store.welcomeEmailQueue = before.filter((item) => item && !idSet.has(String(item.queueId || '')));
    writeAuthStore(store, { skipAsyncGitHub: true });
    const queue = store.welcomeEmailQueue.map(sanitizeWelcomeQueueItemServer).filter((q) => q.queueId && q.recipientEmail);
    res.json({
      success: true,
      queue,
      pendingCount: queue.filter((q) => q.status === 'pending').length
    });
  } catch (err) {
    console.error('POST /api/admin/welcome-email/dismiss error:', err);
    res.status(500).json({ success: false, error: 'Failed to remove email queue items.' });
  }
});

app.post('/api/admin/github-test', requireAdminPermission('connection', 'view'), jsonParser, async (_req, res) => {
  const token = String(process.env.GITHUB_TOKEN || '').trim();
  const [owner = 'suyi-kyaw', repo = 'edu-learning-hub'] = NODE_GITHUB_REPO.split('/').filter(Boolean);
  const fullRepo = `${owner}/${repo}`;
  if (!token) {
    return res.json({
      ok: false,
      success: false,
      configured: false,
      repo: fullRepo,
      branch: NODE_GITHUB_BRANCH,
      publicBaseUrl: NODE_GITHUB_PUBLIC_BASE_URL,
      canReadRepo: false,
      canReadBranch: false,
      canWriteCommit: false,
      error: 'GITHUB_TOKEN is not configured on this server environment.'
    });
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'JiedeEdu-Node-Server/1.0',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  let canReadRepo = false;
  let canReadBranch = false;
  try {
    const repoRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { headers });
    canReadRepo = repoRes.ok;
    if (!repoRes.ok) {
      const errData = await repoRes.json().catch(() => null);
      return res.json({
        ok: false,
        success: false,
        configured: true,
        repo: fullRepo,
        branch: NODE_GITHUB_BRANCH,
        canReadRepo: false,
        canReadBranch: false,
        canWriteCommit: false,
        httpStatus: repoRes.status,
        error: errData?.message || `GitHub repo check failed (HTTP ${repoRes.status}).`
      });
    }
    const branchRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(NODE_GITHUB_BRANCH)}`,
      { headers }
    );
    canReadBranch = branchRes.ok;
    if (!branchRes.ok) {
      const errData = await branchRes.json().catch(() => null);
      return res.json({
        ok: false,
        success: false,
        configured: true,
        repo: fullRepo,
        branch: NODE_GITHUB_BRANCH,
        canReadRepo: true,
        canReadBranch: false,
        canWriteCommit: false,
        httpStatus: branchRes.status,
        error: errData?.message || `Branch "${NODE_GITHUB_BRANCH}" not accessible (HTTP ${branchRes.status}).`
      });
    }
    const payload = Buffer.from(
      JSON.stringify(
        {
          ok: true,
          checkedAt: new Date().toISOString(),
          repo: fullRepo,
          branch: NODE_GITHUB_BRANCH,
          source: 'node-server'
        },
        null,
        2
      ),
      'utf8'
    );
    const writeRes = await commitBufferToGitHubNode(
      'data/github-sync-check.json',
      payload,
      'Verify GitHub sync write permissions'
    );
    return res.json({
      ok: Boolean(writeRes.ok),
      success: Boolean(writeRes.ok),
      configured: true,
      repo: fullRepo,
      branch: NODE_GITHUB_BRANCH,
      publicBaseUrl: NODE_GITHUB_PUBLIC_BASE_URL,
      canReadRepo: true,
      canReadBranch: true,
      canWriteCommit: Boolean(writeRes.ok),
      githubUrl: writeRes.githubUrl || '',
      error: writeRes.ok ? '' : writeRes.error || 'GitHub write test failed.'
    });
  } catch (err) {
    return res.json({
      ok: false,
      success: false,
      configured: true,
      repo: fullRepo,
      branch: NODE_GITHUB_BRANCH,
      canReadRepo,
      canReadBranch,
      canWriteCommit: false,
      error: err instanceof Error ? err.message : 'GitHub connectivity test failed.'
    });
  }
});

function scanLocalMediaCleanupAudit(opts = {}) {
  const cmsDataFiles = ['data/site-config.json', 'data/reels_stories.json', 'data/stories.json', 'data/lessons.json'];
  const alwaysProtectedDataFiles = ['data/mock-exams.json', 'data/presentations.json', 'data/reviews.json'];
  const activeUrls = new Set([
    'assets/images/favicon.jpg',
    'assets/images/logo.jpeg',
    'assets/images/logo-01.png',
    'assets/images/default-avatar.svg'
  ]);
  const activeIds = new Set();

  const addActiveRef = (rawVal) => {
    let str = String(rawVal || '').trim();
    if (!str) return;
    if (/^https?:\/\//i.test(str)) {
      try {
        const u = new URL(str);
        str = u.pathname || str;
      } catch (_) {}
    }
    str = str.replace(/\\/g, '/').split('?')[0].split('#')[0].replace(/^\/+/, '');
    if (str.startsWith('api/media-by-path/')) {
      str = str.slice('api/media-by-path/'.length).replace(/^\/+/, '');
    }
    if (!str) return;
    const isMediaApiToken = /^api\/media\//i.test(str);
    const isAssetPath = /^assets\//i.test(str);
    if (isMediaApiToken) {
      const idPart = str.slice('api/media/'.length).split('/')[0] || '';
      if (idPart) {
        activeIds.add(idPart);
        activeIds.add(idPart.toLowerCase());
        try {
          const decId = decodeURIComponent(idPart);
          activeIds.add(decId);
          activeIds.add(decId.toLowerCase());
        } catch (_) {}
      }
      return;
    }
    activeUrls.add(str);
    activeUrls.add(str.toLowerCase());
    let decodedStr = str;
    try {
      decodedStr = decodeURIComponent(str);
      activeUrls.add(decodedStr);
      activeUrls.add(decodedStr.toLowerCase());
    } catch (_) {}
    if (!isAssetPath) {
      // Raw preserveMediaIds token (e.g. Cloudflare mediaId)
      activeIds.add(decodedStr);
      activeIds.add(decodedStr.toLowerCase());
      return;
    }
    const base = decodedStr.split('/').pop() || '';
    const noExt = base.replace(/\.[a-z0-9]+$/i, '');
    // Only index basename as an ID when it carries a unique upload/hash stamp (avoids false matches on generic names like q01.jpg across unrelated folders)
    if (noExt && /-[a-z0-9]{6,}/i.test(noExt)) {
      activeIds.add(base);
      activeIds.add(base.toLowerCase());
      activeIds.add(noExt);
      activeIds.add(noExt.toLowerCase());
    }
  };

  const collectUrlsFromJson = (obj) => {
    if (!obj) return;
    if (typeof obj === 'string') {
      const matches = obj.match(/(?:assets\/[^\s"'<>?#)\\]+|\/?api\/media\/[a-zA-Z0-9_.\-%]+)/g);
      if (matches) matches.forEach(addActiveRef);
    } else if (Array.isArray(obj)) {
      obj.forEach(collectUrlsFromJson);
    } else if (typeof obj === 'object') {
      Object.values(obj).forEach(collectUrlsFromJson);
    }
  };

  const scanJsonFileList = (fileList) => {
    for (const f of fileList) {
      const full = path.join(__dirname, f);
      if (fs.existsSync(full)) {
        try {
          collectUrlsFromJson(JSON.parse(fs.readFileSync(full, 'utf8')));
        } catch (_) {}
      }
    }
  };

  if (Array.isArray(opts.authoritativeActivePaths) && opts.authoritativeActivePaths.length > 0) {
    opts.authoritativeActivePaths.forEach(addActiveRef);
    // Always union non-CMS server stores (Mock Exams, Teacher Presentations, Reviews) so client-scoped scans never orphan them
    scanJsonFileList(alwaysProtectedDataFiles);
  } else {
    scanJsonFileList([...cmsDataFiles, ...alwaysProtectedDataFiles]);
  }
  if (Array.isArray(opts.preserveMediaIds)) {
    opts.preserveMediaIds.forEach(addActiveRef);
  }

  const walkDir = (dir) => {
    let out = [];
    const fullDir = path.join(__dirname, dir);
    if (!fs.existsSync(fullDir)) return out;
    for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
      if (entry.name === '.staging') continue;
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) out = out.concat(walkDir(rel));
      else if (!rel.endsWith('/.gitkeep') && !rel.endsWith('.DS_Store')) out.push(rel);
    }
    return out;
  };
  const fmtBytes = (b) => (b >= 1024 * 1024 ? `${(b / (1024 * 1024)).toFixed(2)} MB` : b >= 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`);
  const catOf = (p) => (p.endsWith('.pdf') ? 'pdf' : /\.(mp4|webm|mov)$/i.test(p) ? 'video' : /\.(mp3|wav|ogg|m4a|aac)$/i.test(p) ? 'audio' : 'image');
  const unusedItems = [];
  const activeItems = [];
  const seenPaths = new Set();
  const byCategory = {
    video: { count: 0, bytes: 0, sizeLabel: '0 B' },
    pdf: { count: 0, bytes: 0, sizeLabel: '0 B' },
    image: { count: 0, bytes: 0, sizeLabel: '0 B' },
    audio: { count: 0, bytes: 0, sizeLabel: '0 B' }
  };
  let totalUnusedBytes = 0;

  const isRelActive = (rel, mediaId = '') => {
    const norm = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const normLower = norm.toLowerCase();
    const base = norm.split('/').pop() || '';
    const baseLower = base.toLowerCase();
    const noExt = base.replace(/\.[a-z0-9]+$/i, '');
    const noExtLower = noExt.toLowerCase();
    if (norm && (activeUrls.has(norm) || activeUrls.has(normLower))) return true;
    if (mediaId && (activeIds.has(mediaId) || activeIds.has(String(mediaId).toLowerCase()))) return true;
    if (base && (activeIds.has(base) || activeIds.has(baseLower))) return true;
    if (noExt && (activeIds.has(noExt) || activeIds.has(noExtLower))) return true;
    return false;
  };

  for (const rel of walkDir('assets')) {
    seenPaths.add(rel);
    const st = fs.statSync(path.join(__dirname, rel));
    const category = catOf(rel);
    const base = rel.split('/').pop() || rel;
    const noExt = base.replace(/\.[a-z0-9]+$/i, '');
    if (isRelActive(rel, noExt)) {
      activeItems.push({ mediaId: noExt, path: rel, category, sizeBytes: st.size, sizeLabel: fmtBytes(st.size) });
    } else {
      unusedItems.push({
        key: rel.toLowerCase(),
        mediaId: noExt,
        name: base,
        path: rel,
        category,
        sizeBytes: st.size,
        sizeLabel: fmtBytes(st.size),
        location: 'both',
        isDuplicate: false,
        duplicateOf: '',
        reason: 'Unattached media file'
      });
      totalUnusedBytes += st.size;
      byCategory[category].count++;
      byCategory[category].bytes += st.size;
    }
  }

  // Also check data/media-index.json entries that may not be on local disk or are tracked by mediaId
  const mediaIdxFile = path.join(__dirname, 'data', 'media-index.json');
  if (fs.existsSync(mediaIdxFile)) {
    try {
      const idxJson = JSON.parse(fs.readFileSync(mediaIdxFile, 'utf8'));
      const items = Array.isArray(idxJson && idxJson.items) ? idxJson.items : [];
      for (const entry of items) {
        const rel = String(entry.githubPath || entry.path || '').replace(/^\/+/, '');
        const id = String(entry.id || entry.mediaId || '').trim();
        if (!rel && !id) continue;
        if (rel && seenPaths.has(rel)) continue;
        seenPaths.add(rel || id);
        const sizeBytes = Math.max(0, Number(entry.sizeBytes || entry.size || 0));
        const category = catOf(rel || entry.filename || id);
        if (isRelActive(rel, id)) {
          activeItems.push({ mediaId: id, path: rel || id, category, sizeBytes, sizeLabel: fmtBytes(sizeBytes) });
        } else {
          unusedItems.push({
            key: (rel || id).toLowerCase(),
            mediaId: id,
            name: entry.filename || (rel ? rel.split('/').pop() : id),
            path: rel || id,
            category,
            sizeBytes,
            sizeLabel: fmtBytes(sizeBytes),
            location: 'both',
            isDuplicate: false,
            duplicateOf: '',
            reason: 'Unattached media entry'
          });
          totalUnusedBytes += sizeBytes;
          byCategory[category].count++;
          byCategory[category].bytes += sizeBytes;
        }
      }
    } catch (_) {}
  }

  for (const k of ['video', 'pdf', 'image', 'audio']) {
    byCategory[k].sizeLabel = fmtBytes(byCategory[k].bytes);
  }
  return {
    unusedItems,
    activeItems,
    summary: {
      totalUnusedCount: unusedItems.length,
      totalUnusedBytes,
      totalUnusedMb: Number((totalUnusedBytes / (1024 * 1024)).toFixed(2)),
      cloudflareUnusedCount: unusedItems.length,
      githubUnusedCount: unusedItems.length,
      activeCount: activeItems.length,
      byCategory
    }
  };
}

app.all('/api/admin/media-cleanup-preview', requireAdminAnyPermission([['connection', 'view'], ['connection', 'manageStorage']]), jsonParser, (req, res) => {
  const audit = scanLocalMediaCleanupAudit(req.body || {});
  return res.json({
    success: true,
    ok: true,
    githubConfigured: Boolean(process.env.GITHUB_TOKEN),
    repo: NODE_GITHUB_REPO,
    branch: NODE_GITHUB_BRANCH,
    ...audit,
    timestamp: new Date().toISOString()
  });
});

app.post('/api/admin/media-cleanup-execute', requireAdminPermission('connection', 'manageStorage'), jsonParser, (req, res) => {
  const body = req.body || {};
  const audit = scanLocalMediaCleanupAudit(body);

  const hasSelectedItems = Array.isArray(body.selectedItems);
  const hasSelectedPaths = Array.isArray(body.selectedPaths);
  const hasSelectedMediaIds = Array.isArray(body.selectedMediaIds);
  const hasSelectedKeys = Array.isArray(body.selectedKeys);
  const isSelective = hasSelectedItems || hasSelectedPaths || hasSelectedMediaIds || hasSelectedKeys;

  const normPath = (v) => String(v || '').trim().replace(/^\/+/, '').toLowerCase();
  const normKey = (v) => String(v || '').trim().toLowerCase();
  const normId = (v) => String(v || '').trim();

  let itemsToDelete = audit.unusedItems;
  if (isSelective) {
    const selectedKeySet = new Set();
    const selectedPathSet = new Set();
    const selectedMediaIdSet = new Set();

    if (hasSelectedItems) {
      for (const entry of body.selectedItems) {
        if (!entry || typeof entry !== 'object') continue;
        const k = normKey(entry.key);
        const p = normPath(entry.path);
        const id = normId(entry.mediaId);
        if (k) selectedKeySet.add(k);
        if (p) {
          selectedPathSet.add(p);
          selectedKeySet.add(p);
        }
        if (id) selectedMediaIdSet.add(id);
      }
    }
    if (hasSelectedKeys) {
      for (const k of body.selectedKeys) {
        const nk = normKey(k);
        if (nk) selectedKeySet.add(nk);
      }
    }
    if (hasSelectedPaths) {
      for (const p of body.selectedPaths) {
        const np = normPath(p);
        if (np) {
          selectedPathSet.add(np);
          selectedKeySet.add(np);
        }
      }
    }
    if (hasSelectedMediaIds) {
      for (const id of body.selectedMediaIds) {
        const nid = normId(id);
        if (nid) selectedMediaIdSet.add(nid);
      }
    }

    itemsToDelete = audit.unusedItems.filter((item) => {
      const k = normKey(item.key);
      const p = normPath(item.path);
      const id = normId(item.mediaId);
      return (
        (k && selectedKeySet.has(k)) ||
        (p && selectedPathSet.has(p)) ||
        (id && selectedMediaIdSet.has(id))
      );
    });
  }

  let deleted = 0;
  const deletedPathSet = new Set();
  const deletedIdSet = new Set();
  let reclaimedBytes = 0;

  for (const item of itemsToDelete) {
    reclaimedBytes += Math.max(0, Number(item.sizeBytes || 0));
    const relPath = String(item.path || '').replace(/^\/+/, '');
    if (relPath && relPath.startsWith('assets/') && !relPath.includes('..')) {
      const full = path.join(__dirname, relPath);
      if (fs.existsSync(full)) {
        try {
          fs.unlinkSync(full);
          deleted++;
        } catch (_) {}
      }
      deletedPathSet.add(relPath);
    }
    if (item.mediaId) deletedIdSet.add(String(item.mediaId));
  }

  let removedFromIndex = 0;
  const mediaIdxFile = path.join(__dirname, 'data', 'media-index.json');
  if (fs.existsSync(mediaIdxFile) && (deletedPathSet.size > 0 || deletedIdSet.size > 0)) {
    try {
      const idxJson = JSON.parse(fs.readFileSync(mediaIdxFile, 'utf8'));
      if (idxJson && Array.isArray(idxJson.items)) {
        const beforeLen = idxJson.items.length;
        idxJson.items = idxJson.items.filter((entry) => {
          const rel = String(entry.githubPath || entry.path || '').replace(/^\/+/, '');
          const id = String(entry.id || entry.mediaId || '').trim();
          return !deletedPathSet.has(rel) && !deletedIdSet.has(id);
        });
        removedFromIndex = Math.max(0, beforeLen - idxJson.items.length);
        if (removedFromIndex > 0) {
          idxJson.updatedAt = new Date().toISOString();
          fs.writeFileSync(mediaIdxFile, JSON.stringify(idxJson, null, 2), 'utf8');
        }
      }
    } catch (_) {}
  }

  const effectiveDeleted = Math.max(deleted, removedFromIndex, itemsToDelete.length);
  const reclaimedMb = Number((reclaimedBytes / (1024 * 1024)).toFixed(2));

  return res.json({
    success: true,
    ok: true,
    selective: isSelective,
    deletedCloudflareCount: deleted || removedFromIndex,
    deletedGitHubCount: deleted,
    totalDeletedCount: itemsToDelete.length > 0 ? effectiveDeleted : 0,
    reclaimedBytes,
    reclaimedMb,
    deletedItems: itemsToDelete,
    githubCommitSha: '',
    timestamp: new Date().toISOString()
  });
});

// Teacher Presentations API (authenticated Teachers & Admins only)
function sanitizeTeacherPresentation(raw, fallbackOwnerUid = '', fallbackOwnerName = '') {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.presentationId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  if (!id || id.length < 3) return null;
  const allowedLevels = new Set(['Raw', 'HSK-Basic', 'HSK01', 'HSK02', 'HSK03', 'HSK04', 'HSK05', 'HSK06']);
  const rawLevel = String(raw.templateLevel || raw.level || 'Raw').trim();
  const normalizedLevel = rawLevel === 'HKS01' ? 'HSK01' : rawLevel;
  const templateLevel = allowedLevels.has(normalizedLevel) ? normalizedLevel : 'Raw';
  let slidesJson = typeof raw.slidesJson === 'string' ? raw.slidesJson : JSON.stringify(Array.isArray(raw.slides) ? raw.slides : []);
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

app.get('/api/teacher/presentations', requireTeacherOrAdminToken, (req, res) => {
  try {
    const summaryMode = String(req.query.summary || '').trim() === '1' || String(req.query.summary || '').trim().toLowerCase() === 'true';
    const store = readPresentationsStore();
    const list = Object.values(store.presentations || {})
      .filter(Boolean)
      .sort((a, b) => (Date.parse(String(b.updatedAt || '')) || 0) - (Date.parse(String(a.updatedAt || '')) || 0))
      .map((p) => {
        if (!summaryMode) return p;
        const { slidesJson, slides, ...meta } = p;
        let count = Number(meta.slideCount ?? meta.slidesCount) || 0;
        if (!count && typeof slidesJson === 'string' && slidesJson.length > 2) {
          try {
            const parsed = JSON.parse(slidesJson);
            if (Array.isArray(parsed)) count = parsed.length;
          } catch (_) {}
        }
        return { ...meta, slideCount: count, summaryOnly: true };
      });
    res.json({ success: true, summary: summaryMode, presentations: list });
  } catch (err) {
    console.error('GET /api/teacher/presentations error:', err);
    res.status(500).json({ success: false, error: 'Failed to load presentations.' });
  }
});

app.get('/api/teacher/presentations/:id', requireTeacherOrAdminToken, (req, res) => {
  try {
    const rawId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{3,128}$/.test(rawId)) {
      return res.status(400).json({ success: false, error: 'Invalid presentation ID.' });
    }
    const store = readPresentationsStore();
    const existing = store.presentations[rawId];
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Presentation not found.' });
    }
    res.json({ success: true, presentation: existing });
  } catch (err) {
    console.error('GET /api/teacher/presentations/:id error:', err);
    res.status(500).json({ success: false, error: 'Failed to load presentation.' });
  }
});

app.put('/api/teacher/presentations/:id', requireTeacherOrAdminToken, jsonParser, (req, res) => {
  try {
    const rawId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{3,128}$/.test(rawId)) {
      return res.status(400).json({ success: false, error: 'Invalid presentation ID.' });
    }
    const store = readPresentationsStore();
    const existing = store.presentations[rawId];
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '');
    if (existing && existing.ownerUid && existing.ownerUid !== callerUid && callerRole !== 'admin') {
      return res.status(403).json({ success: false, error: 'Only the creator or an administrator can modify this presentation.' });
    }
    const sanitized = sanitizeTeacherPresentation(
      {
        ...(req.body || {}),
        id: rawId,
        ownerUid: existing?.ownerUid || callerUid,
        ownerName: existing?.ownerName || req.authUser?.username || 'Teacher',
        createdAt: existing?.createdAt || req.body?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      },
      callerUid,
      req.authUser?.username || 'Teacher'
    );
    if (!sanitized) {
      return res.status(400).json({ success: false, error: 'Invalid presentation data.' });
    }
    store.presentations[rawId] = sanitized;
    writePresentationsStore(store);
    res.json({ success: true, presentation: sanitized });
  } catch (err) {
    console.error('PUT /api/teacher/presentations/:id error:', err);
    res.status(400).json({ success: false, error: err?.message || 'Failed to save presentation.' });
  }
});

app.delete('/api/teacher/presentations/:id', requireTeacherOrAdminToken, (req, res) => {
  try {
    const rawId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{3,128}$/.test(rawId)) {
      return res.status(400).json({ success: false, error: 'Invalid presentation ID.' });
    }
    const store = readPresentationsStore();
    const existing = store.presentations[rawId];
    if (!existing) {
      return res.json({ success: true, deleted: false });
    }
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '');
    if (existing.ownerUid && existing.ownerUid !== callerUid && callerRole !== 'admin') {
      return res.status(403).json({ success: false, error: 'Only the creator or an administrator can delete this presentation.' });
    }
    delete store.presentations[rawId];
    writePresentationsStore(store);
    res.json({ success: true, deleted: true });
  } catch (err) {
    console.error('DELETE /api/teacher/presentations/:id error:', err);
    res.status(500).json({ success: false, error: 'Failed to delete presentation.' });
  }
});

// Public / Student endpoint: strictly returns ONLY slide decks flagged linkToLessonDownload === true
app.get('/api/lessons/slide-downloads', (req, res) => {
  try {
    const requestedLessonId = String(req.query.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
    const store = readPresentationsStore();
    const list = Object.values(store.presentations || {})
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
    res.json({ success: true, decks: list });
  } catch (err) {
    console.error('GET /api/lessons/slide-downloads error:', err);
    res.status(500).json({ success: false, error: 'Failed to load downloadable lesson slides.' });
  }
});

// Teacher Portal Class Batches, Online Class Timetable & PII-Free Student Progress APIs
function sanitizeScheduleSlotsServer(rawSlots) {
  if (!Array.isArray(rawSlots)) return [];
  const out = [];
  const allowedDays = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Daily']);
  for (let i = 0; i < rawSlots.length && out.length < 20; i++) {
    const slot = rawSlots[i];
    if (!slot || typeof slot !== 'object') continue;
    const rawUrl = String(slot.meetingUrl || '').trim().slice(0, 400);
    const safeUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
    const dayRaw = String(slot.dayOfWeek || 'Monday').trim();
    const dayOfWeek = allowedDays.has(dayRaw) ? dayRaw : 'Monday';
    const startTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(slot.startTime || '').trim())
      ? String(slot.startTime).trim()
      : '19:00';
    const endTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(slot.endTime || '').trim())
      ? String(slot.endTime).trim()
      : '20:00';
    out.push({
      id: String(slot.id || `slot_${i + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64),
      dayOfWeek,
      startTime,
      endTime,
      platform: String(slot.platform || 'Zoom').trim().slice(0, 40) || 'Zoom',
      meetingUrl: safeUrl,
      topic: String(slot.topic || '').trim().slice(0, 140),
      roomLabel: String(slot.roomLabel || '').trim().slice(0, 80)
    });
  }
  return out;
}

function normalizeAttendanceStatusServer(rawVal) {
  const s = String(rawVal || '').trim().toLowerCase();
  if (s === 'present' || s === 'active') return 'Present';
  if (s === 'late') return 'Late';
  if (s === 'absent') return 'Absent';
  if (s === 'excused' || s === 'execused') return 'Excused';
  return 'Unmarked';
}

function sanitizeAttendanceMapServer(rawMap, allowedStudentUids) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out;
  const allowedSet = new Set(allowedStudentUids || []);
  for (const [uid, val] of Object.entries(rawMap)) {
    const cleanUid = String(uid || '').trim().slice(0, 128);
    if (!cleanUid || (allowedSet.size > 0 && !allowedSet.has(cleanUid))) continue;
    if (typeof val === 'string') {
      out[cleanUid] = { status: normalizeAttendanceStatusServer(val), updatedAt: new Date().toISOString() };
    } else if (val && typeof val === 'object') {
      out[cleanUid] = {
        status: normalizeAttendanceStatusServer(val.status),
        attendedCount: Math.max(0, Math.min(500, Math.round(Number(val.attendedCount) || 0))),
        totalCount: Math.max(0, Math.min(500, Math.round(Number(val.totalCount) || 0))),
        updatedAt: String(val.updatedAt || new Date().toISOString()).slice(0, 40)
      };
    }
  }
  return out;
}

function sanitizeClassBatchServer(raw, existing, callerUid) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const batchId = String(input.batchId || input.id || existing?.batchId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  if (!batchId || batchId.length < 2) return null;
  const studentUids = Array.isArray(input.studentUids)
    ? Array.from(new Set(input.studentUids.map((u) => String(u || '').trim().slice(0, 128)).filter(Boolean))).slice(0, 100)
    : existing?.studentUids || [];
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
    attendanceByStudent: sanitizeAttendanceMapServer(
      input.attendanceByStudent !== undefined ? input.attendanceByStudent : existing?.attendanceByStudent,
      studentUids
    ),
    scheduleSlots: sanitizeScheduleSlotsServer(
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

function deriveUnlockedLevelsLabelServer(user) {
  const out = [];
  const life = evaluateMembershipLifecycleServer(user?.membershipStatus, user?.membershipExpiresAt);
  const isPaidActive = life.status === 'active' || life.status === 'grace_period';
  if (!isPaidActive) {
    return ['Free Preview'];
  }
  const courses = Array.isArray(user?.subscribedCourses) ? user.subscribedCourses : [];
  const pracCourses = Array.isArray(user?.practiceCourses) ? user.practiceCourses : [];
  const lessonIds = Array.isArray(user?.subscribedLessonIds) ? user.subscribedLessonIds : [];
  const pracLessons = Array.isArray(user?.practiceLessonIds) ? user.practiceLessonIds : [];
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
    out.push(user?.membershipPlan && user.membershipPlan !== 'none' ? String(user.membershipPlan) : 'Active Plan');
  }
  return out.slice(0, 12);
}

function buildPiiFreeStudentSummaryServer(user, progress, assignedBatches) {
  const uid = String(user?.uid || '').trim();
  const prog = sanitizeProgressInput(progress || {}, uid);
  const derivedLp = deriveServerLessonProgressMap(user, prog);
  const lessonProgressJson = serializeServerLessonProgressMap(derivedLp);
  const hydratedSkills = hydrateSkillProgressWithLessonProgressServer(prog.skillProgress, derivedLp);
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
    displayName: String(user?.username || 'Student').trim().slice(0, 80) || 'Student',
    accountStatus: normalizeAccountStatusServer(user?.accountStatus, user?.email),
    batchIds,
    assignedTeacherUids,
    currentStreak: prog.currentStreak,
    bestStreak: prog.bestStreak,
    lastCompletedDate: prog.lastCompletedDate,
    completedLessonIds: prog.completedLessonIds,
    unlockedLevels: deriveUnlockedLevelsLabelServer(user),
    attendanceStatus,
    lastLessonId: String(user?.lastLessonId || '').trim().slice(0, 128),
    lastLessonTab: normalizeServerLessonTab(user?.lastLessonTab),
    lessonProgressJson,
    lastActiveAt: String(user?.lastLessonUpdatedAt || prog.updatedAt || user?.updatedAt || '').slice(0, 40),
    skillProgress: hydratedSkills,
    missedItems: prog.missedItems || [],
    updatedAt: prog.updatedAt || new Date().toISOString()
  };
}

app.get('/api/my-classes', requireAuthToken, (req, res) => {
  try {
    const callerUid = String(req.authUser?.uid || '').trim();
    if (!callerUid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const classesStore = readClassesStore();
    const allBatches = Object.values(classesStore.batches || {}).filter(Boolean);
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
                status: normalizeAttendanceStatusServer(att.status),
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

    res.json({ success: true, batches: myBatches });
  } catch (err) {
    console.error('GET /api/my-classes error:', err);
    res.status(500).json({ success: false, error: 'Failed to load your enrolled classes.' });
  }
});

app.get('/api/teacher/classes', requireTeacherOrAdminToken, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const classesStore = readClassesStore();
    const authStore = readAuthStore();

    const allBatches = Object.values(classesStore.batches || {}).filter(Boolean);
    const visibleBatches =
      callerRole === 'admin'
        ? allBatches
        : allBatches.filter((b) => String(b.teacherUid || '').trim() === callerUid);

    const enrolledUids = new Set();
    visibleBatches.forEach((b) => {
      (Array.isArray(b.studentUids) ? b.studentUids : []).forEach((u) => {
        if (u) enrolledUids.add(String(u).trim());
      });
    });

    // Also include PII-free live summaries for requested Firestore-enrolled UIDs (authorized teachers & admins)
    const rawRequestedUids = String(req.query?.studentUids || '').trim();
    if (rawRequestedUids) {
      rawRequestedUids
        .split(',')
        .map((u) => String(u || '').trim().slice(0, 128))
        .filter(Boolean)
        .slice(0, 200)
        .forEach((u) => enrolledUids.add(u));
    }

    const studentSummaries = [];
    for (const uid of enrolledUids) {
      const user = authStore.users?.[uid];
      if (!user) continue;
      const prog = authStore.userProgress?.[uid] || null;
      const studentBatches = visibleBatches.filter((b) => Array.isArray(b.studentUids) && b.studentUids.includes(uid));
      studentSummaries.push(buildPiiFreeStudentSummaryServer(user, prog, studentBatches));
    }
    studentSummaries.sort((a, b) => a.displayName.localeCompare(b.displayName));

    res.json({
      success: true,
      batches: visibleBatches.sort((a, b) => a.name.localeCompare(b.name)),
      studentSummaries
    });
  } catch (err) {
    console.error('GET /api/teacher/classes error:', err);
    res.status(500).json({ success: false, error: 'Failed to load assigned classes.' });
  }
});

app.put('/api/teacher/classes/:batchId/online-class', requireTeacherOrAdminToken, jsonParser, (req, res) => {
  try {
    const batchId = String(req.params.batchId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const classesStore = readClassesStore();
    const existing = classesStore.batches[batchId];
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Class batch not found.' });
    }
    if (callerRole !== 'admin' && String(existing.teacherUid || '').trim() !== callerUid) {
      return res.status(403).json({ success: false, error: 'You can only update online class details for batches assigned to you.' });
    }
    const nextBatch = sanitizeClassBatchServer(
      {
        ...existing,
        scheduleSlots: req.body?.scheduleSlots !== undefined ? req.body.scheduleSlots : existing.scheduleSlots,
        sessionNotes: req.body?.sessionNotes !== undefined ? req.body.sessionNotes : existing.sessionNotes
      },
      existing,
      callerUid
    );
    classesStore.batches[batchId] = nextBatch;
    writeClassesStore(classesStore);
    res.json({ success: true, batch: nextBatch });
  } catch (err) {
    console.error('PUT /api/teacher/classes/:batchId/online-class error:', err);
    res.status(500).json({ success: false, error: 'Failed to update online class settings.' });
  }
});

app.put('/api/teacher/classes/:batchId/attendance', requireTeacherOrAdminToken, jsonParser, (req, res) => {
  try {
    const batchId = String(req.params.batchId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const classesStore = readClassesStore();
    const existing = classesStore.batches[batchId];
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Class batch not found.' });
    }
    if (callerRole !== 'admin' && String(existing.teacherUid || '').trim() !== callerUid) {
      return res.status(403).json({ success: false, error: 'You can only mark attendance for batches assigned to you.' });
    }
    const enrolled = Array.isArray(existing.studentUids) ? existing.studentUids : [];
    const currentAtt =
      existing.attendanceByStudent && typeof existing.attendanceByStudent === 'object'
        ? { ...existing.attendanceByStudent }
        : {};
    const singleStudentUid = String(req.body?.studentUid || '').trim();
    if (singleStudentUid) {
      if (!enrolled.includes(singleStudentUid)) {
        return res.status(400).json({ success: false, error: 'Student is not enrolled in this batch.' });
      }
      const nextStatus = normalizeAttendanceStatusServer(req.body?.status);
      currentAtt[singleStudentUid] = {
        ...(currentAtt[singleStudentUid] && typeof currentAtt[singleStudentUid] === 'object'
          ? currentAtt[singleStudentUid]
          : {}),
        status: nextStatus,
        updatedAt: new Date().toISOString()
      };
    } else if (req.body?.attendanceByStudent && typeof req.body.attendanceByStudent === 'object') {
      Object.assign(currentAtt, req.body.attendanceByStudent);
    } else {
      return res.status(400).json({ success: false, error: 'Attendance update payload is required.' });
    }
    const nextBatch = sanitizeClassBatchServer(
      {
        ...existing,
        attendanceByStudent: currentAtt
      },
      existing,
      callerUid
    );
    classesStore.batches[batchId] = nextBatch;
    writeClassesStore(classesStore);
    res.json({ success: true, batch: nextBatch });
  } catch (err) {
    console.error('PUT /api/teacher/classes/:batchId/attendance error:', err);
    res.status(500).json({ success: false, error: 'Failed to save class attendance.' });
  }
});

app.get('/api/admin/classes', requireAdminPermission('classes', 'view'), (_req, res) => {
  try {
    const classesStore = readClassesStore();
    const authStore = readAuthStore();
    const allUsers = Object.values(authStore.users || {}).filter(Boolean);
    const batches = Object.values(classesStore.batches || {})
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name));

    const teachers = allUsers
      .filter((u) => {
        const r = normalizeServerRole(u.role, u.email);
        return (r === 'teacher' || r === 'admin') && normalizeAccountStatusServer(u.accountStatus, u.email) !== 'inactive';
      })
      .map((u) => ({
        uid: u.uid,
        displayName: String(u.username || '').trim() || String(u.email || '').split('@')[0] || 'Teacher',
        email: String(u.email || '').trim(),
        role: normalizeServerRole(u.role, u.email)
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));

    const students = allUsers
      .filter((u) => {
        const r = normalizeServerRole(u.role, u.email);
        return r === 'student' && normalizeAccountStatusServer(u.accountStatus, u.email) !== 'inactive';
      })
      .map((u) => ({
        uid: u.uid,
        displayName: String(u.username || '').trim() || String(u.email || '').split('@')[0] || 'Student',
        email: String(u.email || '').trim(),
        accountStatus: 'active',
        unlockedLevels: deriveUnlockedLevelsLabelServer(u)
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));

    res.json({ success: true, batches, teachers, students });
  } catch (err) {
    console.error('GET /api/admin/classes error:', err);
    res.status(500).json({ success: false, error: 'Failed to load class batches.' });
  }
});

app.post('/api/admin/classes', requireAdminPermission('classes', 'create'), jsonParser, (req, res) => {
  try {
    const canAssignMembers = hasRbacPermissionServer(req.adminRbac, 'classes', 'assignMembers');
    const reqTeacherUid = String(req.body?.teacherUid || '').trim();
    const reqStudents = Array.isArray(req.body?.studentUids) ? req.body.studentUids.filter(Boolean) : [];
    if (!canAssignMembers && (reqTeacherUid || reqStudents.length > 0)) {
      return res.status(403).json({
        success: false,
        code: 'permission-denied',
        error: 'Permission denied: missing "classes.assignMembers" access to assign teachers or students.'
      });
    }
    const classesStore = readClassesStore();
    const authStore = readAuthStore();
    const rawId = String(req.body?.batchId || `batch_${Date.now()}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    const teacherUid = canAssignMembers ? reqTeacherUid : '';
    const teacherUser = teacherUid ? authStore.users?.[teacherUid] : null;
    const clean = sanitizeClassBatchServer(
      {
        ...(req.body || {}),
        batchId: rawId,
        teacherUid,
        studentUids: canAssignMembers ? req.body?.studentUids : [],
        teacherName: (canAssignMembers ? req.body?.teacherName : '') || teacherUser?.username || 'Unassigned'
      },
      classesStore.batches[rawId],
      req.authUser?.uid || 'admin'
    );
    if (!clean) {
      return res.status(400).json({ success: false, error: 'Invalid class batch data.' });
    }
    classesStore.batches[clean.batchId] = clean;
    writeClassesStore(classesStore);
    res.json({ success: true, batch: clean });
  } catch (err) {
    console.error('POST /api/admin/classes error:', err);
    res.status(500).json({ success: false, error: 'Failed to create class batch.' });
  }
});

app.put('/api/admin/classes/:batchId', requireAdminAnyPermission([['classes', 'edit'], ['classes', 'assignMembers']]), jsonParser, (req, res) => {
  try {
    const batchId = String(req.params.batchId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    const classesStore = readClassesStore();
    const authStore = readAuthStore();
    const existing = classesStore.batches[batchId];
    const canEditBatch = hasRbacPermissionServer(req.adminRbac, 'classes', 'edit');
    const canAssignMembers = hasRbacPermissionServer(req.adminRbac, 'classes', 'assignMembers');
    const existingTeacherUid = String(existing?.teacherUid || '').trim();
    const nextTeacherUid = req.body?.teacherUid !== undefined ? String(req.body.teacherUid || '').trim() : existingTeacherUid;
    const existingStudentsJson = JSON.stringify((existing?.studentUids || []).slice().sort());
    const nextStudentsArr = Array.isArray(req.body?.studentUids) ? req.body.studentUids.map((s) => String(s || '').trim()).filter(Boolean) : (existing?.studentUids || []);
    const nextStudentsJson = JSON.stringify(nextStudentsArr.slice().sort());
    const rosterChanged = nextTeacherUid !== existingTeacherUid || (req.body?.studentUids !== undefined && nextStudentsJson !== existingStudentsJson);
    if (!canAssignMembers && rosterChanged) {
      return res.status(403).json({
        success: false,
        code: 'permission-denied',
        error: 'Permission denied: missing "classes.assignMembers" access to modify teachers or students.'
      });
    }
    const teacherUid = canAssignMembers ? nextTeacherUid : existingTeacherUid;
    const teacherUser = teacherUid ? authStore.users?.[teacherUid] : null;
    const mergedBody = canEditBatch
      ? {
          ...(req.body || {}),
          teacherUid,
          studentUids: canAssignMembers ? (req.body?.studentUids ?? existing?.studentUids ?? []) : (existing?.studentUids ?? [])
        }
      : {
          ...(existing || {}),
          teacherUid,
          studentUids: req.body?.studentUids ?? existing?.studentUids ?? [],
          teacherName: req.body?.teacherName
        };
    const clean = sanitizeClassBatchServer(
      {
        ...mergedBody,
        batchId,
        teacherUid,
        teacherName: (canAssignMembers ? req.body?.teacherName : '') || teacherUser?.username || existing?.teacherName || 'Unassigned'
      },
      existing,
      req.authUser?.uid || 'admin'
    );
    if (!clean) {
      return res.status(400).json({ success: false, error: 'Invalid class batch update.' });
    }
    classesStore.batches[batchId] = clean;
    writeClassesStore(classesStore);
    res.json({ success: true, batch: clean });
  } catch (err) {
    console.error('PUT /api/admin/classes/:batchId error:', err);
    res.status(500).json({ success: false, error: 'Failed to update class batch.' });
  }
});

app.delete('/api/admin/classes/:batchId', requireAdminPermission('classes', 'delete'), (req, res) => {
  try {
    const batchId = String(req.params.batchId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    const classesStore = readClassesStore();
    if (!classesStore.batches[batchId]) {
      return res.json({ success: true, deleted: false });
    }
    delete classesStore.batches[batchId];
    writeClassesStore(classesStore);
    res.json({ success: true, deleted: true });
  } catch (err) {
    console.error('DELETE /api/admin/classes/:batchId error:', err);
    res.status(500).json({ success: false, error: 'Failed to delete class batch.' });
  }
});

// Teacher Portal AI Lesson Slide Generator (Server-side Gemini API)
function getTeacherGeminiClient() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
}

let cachedTeacherGeminiAudioClient = null;
let cachedTeacherGeminiAudioKey = '';
function getTeacherGeminiAudioClient() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (cachedTeacherGeminiAudioClient && cachedTeacherGeminiAudioKey === apiKey) {
    return cachedTeacherGeminiAudioClient;
  }
  cachedTeacherGeminiAudioKey = apiKey;
  cachedTeacherGeminiAudioClient = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
  return cachedTeacherGeminiAudioClient;
}

function normalizeTeacherCourseToTemplateLevel(rawCourse) {
  const clean = String(rawCourse || '').trim();
  const hskMatch = clean.match(/\b(?:hsk|hks)[\s_-]*0*([1-6])\b/i);
  if (hskMatch && hskMatch[1]) {
    return `HSK0${hskMatch[1]}`;
  }
  if (/basic/i.test(clean)) return 'HSK-Basic';
  return 'Raw';
}

function sanitizeAiGeneratedSlides(rawSlides, accentTheme, courseLabel) {
  const allowedLayouts = new Set(['cover', 'vocabulary', 'dialogue', 'grammar', 'quiz', 'blank']);
  const allowedThemes = new Set(['jade-studio', 'classic-crimson', 'cobalt-ink', 'warm-paper']);
  const theme = allowedThemes.has(accentTheme) ? accentTheme : 'jade-studio';
  const list = Array.isArray(rawSlides) ? rawSlides.slice(0, 40) : [];
  return list
    .filter((s) => s && typeof s === 'object')
    .map((s, idx) => {
      const rawLayout = String(s.layout || 'blank').trim().toLowerCase();
      const layout = allowedLayouts.has(rawLayout) ? rawLayout : idx === 0 ? 'cover' : 'blank';
      const items = Array.isArray(s.items)
        ? s.items
            .slice(0, 6)
            .filter((it) => it && typeof it === 'object')
            .map((it) => {
              const out = {
                cn: String(it.cn || '').trim().slice(0, 240),
                py: String(it.py || '').trim().slice(0, 240),
                en: String(it.en || '').trim().slice(0, 320)
              };
              const speaker = String(it.speaker || '').trim().slice(0, 48);
              if (layout === 'dialogue' || speaker) {
                out.speaker = speaker || (layout === 'dialogue' ? 'Speaker' : '');
              }
              return out;
            })
            .filter((it) => it.cn || it.py || it.en)
        : [];
      return {
        id: `sl_ai_${Date.now().toString(36)}_${idx}_${crypto.randomBytes(2).toString('hex')}`,
        layout,
        accentTheme: theme,
        kicker: String(s.kicker || `${courseLabel} · Slide ${String(idx + 1).padStart(2, '0')}`).trim().slice(0, 100),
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
}

function extractGroundedSourcesFromInteraction(interaction) {
  const byUrl = new Map();
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  for (const step of steps) {
    if (!step || step.type !== 'model_output') continue;
    const contentBlocks = Array.isArray(step.content) ? step.content : [];
    for (const block of contentBlocks) {
      if (!block || block.type !== 'text') continue;
      const annotations = Array.isArray(block.annotations) ? block.annotations : [];
      for (const ann of annotations) {
        if (!ann || ann.type !== 'url_citation' || !ann.url) continue;
        const cleanUrl = String(ann.url || '').trim();
        if (!/^https?:\/\//i.test(cleanUrl)) continue;
        if (!byUrl.has(cleanUrl)) {
          let hostLabel = '';
          try {
            hostLabel = new URL(cleanUrl).hostname.replace(/^www\./i, '');
          } catch (_) {}
          byUrl.set(cleanUrl, {
            url: cleanUrl,
            title: String(ann.title || hostLabel || 'Web Source').trim().slice(0, 140),
            domain: hostLabel || 'web'
          });
        }
      }
    }
  }
  return Array.from(byUrl.values()).slice(0, 16);
}

function parseAiJsonSafely(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {}
  const stripped = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(stripped);
  } catch (_) {}
  const firstBrace = stripped.indexOf('{');
  const lastBrace = stripped.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      return JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
    } catch (_) {}
  }
  return null;
}

function attachSourcesToSlides(slides, sources, accentTheme, courseLabel) {
  const allowedThemes = new Set(['jade-studio', 'classic-crimson', 'cobalt-ink', 'warm-paper']);
  const theme = allowedThemes.has(accentTheme) ? accentTheme : 'jade-studio';
  const cleanSources = Array.isArray(sources) ? sources.filter((s) => s && /^https?:\/\//i.test(s.url)) : [];
  if (!cleanSources.length) {
    return slides.slice(0, 40);
  }

  const maxContent = 39;
  const contentSlides = slides.slice(0, maxContent);
  const compactRefBlock = cleanSources
    .slice(0, 4)
    .map((s) => `• ${s.title}: ${s.url}`)
    .join('\n');

  contentSlides.forEach((sl, idx) => {
    const existingNotes = String(sl.speakerNotes || '').trim();
    const shouldAddFullRef = idx === 0 || idx === contentSlides.length - 1 || /cultur|fact|history|background|context|etiquette|custom|real-world/i.test(`${sl.kicker} ${sl.heading}`);
    if (shouldAddFullRef && !existingNotes.includes('Sources:')) {
      sl.speakerNotes = `${existingNotes}${existingNotes ? '\n\n' : ''}Sources:\n${compactRefBlock}`.slice(0, 1800);
    }
  });

  const sourcesSlide = {
    id: `sl_ai_src_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
    layout: 'blank',
    accentTheme: theme,
    kicker: `${courseLabel} · References`,
    heading: 'Search Sources & References · 参考来源',
    hanzi: '参考资料',
    pinyin: 'Cānkǎo zīliào',
    meaning: `Grounded web references used to verify vocabulary, cultural context, and real-world examples (${cleanSources.length} source${cleanSources.length === 1 ? '' : 's'}).`,
    items: cleanSources.slice(0, 6).map((s) => ({
      cn: s.title,
      py: s.domain || 'Web Reference',
      en: s.url
    })),
    speakerNotes: `All Web Sources (${cleanSources.length}):\n${cleanSources.map((s, i) => `${i + 1}. ${s.title} — ${s.url}`).join('\n')}`.slice(0, 1800),
    inkStrokes: [],
    typedNotes: []
  };

  return [...contentSlides, sourcesSlide].slice(0, 40);
}

function mapGeminiErrorResponse(err) {
  const status = Number(err?.status || err?.code || 0);
  const rawMsg = String(err?.message || 'Gemini AI request failed.').trim();
  if (status === 402 || /prepayment credits are depleted|prepaid|billing account|credits are depleted/i.test(rawMsg)) {
    return {
      httpStatus: 402,
      error: 'Your Gemini API key is linked to an AI Studio project with depleted prepayment credits ($0 balance). To use the free tier, unlink billing from that project or create a fresh Free Tier API key in Google AI Studio (without billing attached) and update GEMINI_API_KEY in Settings > Secrets (and your Cloudflare Worker secrets for the live site).'
    };
  }
  if (status === 403 || status === 400 || /PERMISSION_DENIED|API_KEY_INVALID|API key not valid/i.test(rawMsg)) {
    return {
      httpStatus: 400,
      error: 'Gemini API key was rejected or is invalid. Please verify GEMINI_API_KEY in Settings > Secrets.'
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg)) {
    return {
      httpStatus: 429,
      error: 'Gemini free-tier rate or quota limit reached. Please wait a minute and try again.'
    };
  }
  if (status === 404 || /NOT_FOUND|not found/i.test(rawMsg)) {
    return {
      httpStatus: 502,
      error: 'Requested Gemini model is temporarily unavailable. Please try again shortly.'
    };
  }
  return {
    httpStatus: 502,
    error: rawMsg.slice(0, 260) || 'AI slide generation failed. Please try again.'
  };
}

app.post('/api/teacher/ai-generate-slides', requireTeacherOrAdminToken, jsonParser, async (req, res) => {
  try {
    const course = String(req.body?.course || '').trim().slice(0, 80);
    const lessonTitle = String(req.body?.lessonTitle || '').trim().slice(0, 160);
    const focusNotes = String(req.body?.focusNotes || '').trim().slice(0, 400);
    const rawTheme = String(req.body?.accentTheme || 'jade-studio').trim();
    const allowedThemes = new Set(['jade-studio', 'classic-crimson', 'cobalt-ink', 'warm-paper']);
    const accentTheme = allowedThemes.has(rawTheme) ? rawTheme : 'jade-studio';
    const rawProvider = String(req.body?.provider || 'cloudflare').trim().toLowerCase();
    const requestedProvider = rawProvider === 'gemini' ? 'gemini' : 'cloudflare';
    const allowFallback = req.body?.allowFallback !== false;

    if (!course || !lessonTitle) {
      return res.status(400).json({
        success: false,
        error: 'Please enter both Course (e.g. HSK2) and Lesson Title (e.g. 还是打车去北大吧).'
      });
    }

    const templateLevel = normalizeTeacherCourseToTemplateLevel(course);
    let fallbackUsed = false;
    let fallbackReason = '';

    // When Cloudflare Workers AI is selected on the local preview server, try the live Worker first.
    if (requestedProvider === 'cloudflare') {
      const workerCandidates = [
        String(process.env.CLOUDFLARE_WORKER_URL || '').trim().replace(/\/+$/, ''),
        'https://api.jiede-edu.com',
        'https://edu-learning-hub.suyi-huper.workers.dev'
      ].filter((u, idx, arr) => u && /^https:\/\//i.test(u) && arr.indexOf(u) === idx);
      const authHeader = String(req.headers.authorization || '').trim();
      let lastCfErr = 'Could not connect to Cloudflare Workers AI.';

      for (const baseUrl of workerCandidates) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 75000);
        try {
          const cfResp = await fetch(`${baseUrl}/api/teacher/ai-generate-slides`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(authHeader ? { Authorization: authHeader } : {})
            },
            body: JSON.stringify({
              course,
              lessonTitle,
              focusNotes,
              accentTheme,
              provider: 'cloudflare',
              allowFallback: false
            }),
            signal: controller.signal
          });
          clearTimeout(timer);
          const cfData = await cfResp.json().catch(() => null);
          if (cfResp.ok && cfData?.success && cfData?.deck && Array.isArray(cfData.deck.slides) && cfData.deck.slides.length >= 3) {
            return res.json({
              success: true,
              providerUsed: 'cloudflare',
              fallbackUsed: false,
              fallbackReason: '',
              deck: {
                ...cfData.deck,
                providerUsed: 'cloudflare',
                fallbackUsed: false,
                fallbackReason: ''
              },
              sources: Array.isArray(cfData.sources) ? cfData.sources : []
            });
          }
          lastCfErr = String(cfData?.error || `Worker responded HTTP ${cfResp.status}`).trim().slice(0, 220);
        } catch (cfErr) {
          clearTimeout(timer);
          lastCfErr = cfErr?.name === 'AbortError'
            ? 'Cloudflare Workers AI request timed out.'
            : String(cfErr?.message || 'Unable to reach Cloudflare Worker.').trim().slice(0, 220);
        }
      }

      if (!allowFallback) {
        return res.status(502).json({ success: false, error: lastCfErr });
      }
      fallbackUsed = true;
      fallbackReason = lastCfErr;
      console.warn('Cloudflare AI slide generation failed, falling back to Gemini:', lastCfErr);
    }

    const ai = getTeacherGeminiClient();
    if (!ai) {
      const missingKeyMsg = 'Server Gemini API key (GEMINI_API_KEY) is not configured. Add it in Settings > Secrets and restart.';
      return res.status(503).json({
        success: false,
        error: fallbackUsed ? `Cloudflare AI failed (${fallbackReason}). Gemini fallback unavailable: ${missingKeyMsg}` : missingKeyMsg
      });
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
                description: '2 to 5 structured cards/lines (vocabulary, dialogue turns, grammar examples, cultural facts, drills, or quiz options).',
                items: {
                  type: 'object',
                  properties: {
                    speaker: { type: 'string', description: 'Speaker name for dialogue turns, empty otherwise.' },
                    cn: { type: 'string', description: 'Simplified Chinese word, line, cultural term, or quiz option.' },
                    py: { type: 'string', description: 'Tone-marked Pinyin (or option label + pinyin for quiz).' },
                    en: { type: 'string', description: 'English translation, factual note, or explanation.' }
                  },
                  required: ['cn', 'py', 'en']
                }
              },
              speakerNotes: {
                type: 'string',
                description: 'Teacher speaking cues, classroom pacing tips, and answer keys for quiz slides.'
              }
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
      'Recommended full-lesson arc:',
      '1) cover: Lesson Cover (title, pinyin, English theme)',
      '2) blank: Warm-Up Discussion & Learning Goals',
      '3-6) vocabulary: Core Vocabulary, Key Phrases, Collocations & Useful Extensions (3-4 words per slide)',
      '7) blank: Pronunciation, Tone & Listening Tips',
      '8-10) blank: Cultural Context, Etiquette & Real-World Usage Notes',
      '11-12) dialogue: Situational Dialogue Part 1 & Part 2 (realistic natural conversations with speaker labels)',
      '13-15) grammar: Grammar Focus Patterns, Usage Contrasts & Common Learner Mistakes',
      '16-17) blank: Guided Pair Practice, Substitution Drills & Role-Play Scenarios',
      '18-20) quiz: Multiple Comprehension, Fill-in-the-Blank & Sentence-Building Mini-Quizzes (with 4 options A/B/C/D and full answer key + explanation in speakerNotes)',
      '21-24+) blank: Extra Drills, Review Checklist, Key Takeaways & Take-Home Practice Assignment.',
      'Valid slide layout values are strictly: cover, vocabulary, dialogue, grammar, quiz, blank.',
      'Provide practical presenter teaching tips in speakerNotes on every slide.'
    ].join('\n');

    const extractOutputText = (interaction) => {
      if (typeof interaction?.output_text === 'string' && interaction.output_text.trim()) {
        return interaction.output_text;
      }
      const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
      const chunks = [];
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

    const runFreeGeminiInteraction = async (promptText) => {
      let lastErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await ai.interactions.create({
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
        } catch (err) {
          lastErr = err;
          const status = Number(err?.status || err?.code || 0);
          const msg = String(err?.message || '');
          // Never retry billing/auth/client errors.
          if (status === 402 || /prepayment credits|billing account/i.test(msg) || (status >= 400 && status < 500 && status !== 429)) {
            throw err;
          }
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 900));
          }
        }
      }
      throw lastErr || new Error('Empty response from Gemini Interactions API.');
    };

    const primaryPrompt = [
      `Course: ${course}`,
      `Lesson Title: ${lessonTitle}`,
      focusNotes ? `Teacher Focus Instructions: ${focusNotes}` : '',
      'Create a comprehensive, classroom-ready Mandarin lesson deck using authentic Chinese usage, cultural context, etiquette, idioms, and common learner pitfalls related to this lesson.',
      'Generate AT LEAST 20 and up to 30 slides in this single response. Include Hanzi, tone-marked Pinyin, English explanations, cultural notes, extra speaking drills, and multiple quizzes with answer keys in speakerNotes.'
    ]
      .filter(Boolean)
      .join('\n');

    let interaction;
    try {
      interaction = await runFreeGeminiInteraction(primaryPrompt);
    } catch (gemErr) {
      const mapped = mapGeminiErrorResponse(gemErr);
      return res.status(mapped.httpStatus).json({
        success: false,
        error: fallbackUsed ? `Cloudflare AI failed (${fallbackReason}). Gemini fallback also failed: ${mapped.error}` : mapped.error
      });
    }

    const parsed = parseAiJsonSafely(extractOutputText(interaction));
    if (!parsed || !Array.isArray(parsed.slides)) {
      const msg = 'Gemini returned an unreadable slide response. Please try generating again.';
      return res.status(502).json({
        success: false,
        error: fallbackUsed ? `Cloudflare AI failed (${fallbackReason}). ${msg}` : msg
      });
    }

    const combinedRawSlides = parsed.slides.filter((s) => s && typeof s === 'object');
    const finalSlides = sanitizeAiGeneratedSlides(combinedRawSlides, accentTheme, course);
    if (finalSlides.length < 3) {
      const msg = 'Generated slide output was incomplete. Please try generating again.';
      return res.status(502).json({
        success: false,
        error: fallbackUsed ? `Cloudflare AI failed (${fallbackReason}). ${msg}` : msg
      });
    }

    const deckTitle = String(parsed?.deckTitle || `${course} · ${lessonTitle}`).trim().slice(0, 160);
    const subject = String(parsed?.subject || `${course} AI Lesson Deck`).trim().slice(0, 160);

    res.json({
      success: true,
      providerUsed: 'gemini',
      fallbackUsed,
      fallbackReason: fallbackUsed ? fallbackReason : '',
      deck: {
        title: deckTitle,
        templateLevel,
        subject,
        course,
        lessonTitle,
        providerUsed: 'gemini',
        fallbackUsed,
        fallbackReason: fallbackUsed ? fallbackReason : '',
        sources: [],
        slides: finalSlides
      },
      sources: []
    });
  } catch (err) {
    console.error('POST /api/teacher/ai-generate-slides error:', err);
    const mapped = mapGeminiErrorResponse(err);
    res.status(mapped.httpStatus).json({ success: false, error: mapped.error });
  }
});

// Teacher Portal Media Upload (Images & Audio for Slides, protected by Teacher/Admin auth)
const TEACHER_MEDIA_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg',
  '.mp3', '.wav', '.ogg', '.m4a', '.aac'
]);

const uploadTeacherMediaMiddleware = multer({
  storage: mediaStorage,
  limits: { fileSize: 60 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    let ext = path.extname(file.originalname || '').toLowerCase();
    if (!ext && file.mimetype) {
      const mimeMap = {
        'image/png': '.png',
        'image/jpeg': '.jpg',
        'image/webp': '.webp',
        'image/gif': '.gif',
        'image/svg+xml': '.svg',
        'audio/mpeg': '.mp3',
        'audio/mp3': '.mp3',
        'audio/wav': '.wav',
        'audio/x-wav': '.wav',
        'audio/ogg': '.ogg',
        'audio/mp4': '.m4a',
        'audio/aac': '.aac'
      };
      ext = mimeMap[String(file.mimetype).toLowerCase()] || '';
      if (ext) file.originalname = `${path.basename(file.originalname || 'pasted-media')}${ext}`;
    }
    if (!TEACHER_MEDIA_EXTENSIONS.has(ext)) {
      return cb(new Error(`Unsupported slide media type "${ext || file.mimetype || 'unknown'}". Use JPG, PNG, WebP, GIF, SVG, MP3, WAV, OGG, M4A, or AAC.`));
    }
    cb(null, true);
  }
});

app.post('/api/teacher/upload-media', requireTeacherOrAdminAnyPermission(MEDIA_UPLOAD_PERMISSIONS_SERVER), (req, res) => {
  uploadTeacherMediaMiddleware.single('file')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ success: false, error: err.message || 'Slide media upload failed.' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No image or audio file attached.' });
    }
    const ext = path.extname(req.file.filename || req.file.originalname || '').toLowerCase();
    const mediaType = ALLOWED_MEDIA[ext] === 'audio' ? 'audio' : 'images';
    const ghFolder = mediaType === 'audio' ? 'audio' : 'images';
    const canonicalPath = `assets/${ghFolder}/${req.file.filename}`;
    let ghRes = { ok: false, skipped: true };
    if (process.env.GITHUB_TOKEN && req.file.size <= NODE_MAX_GITHUB_UPLOAD_BYTES) {
      try {
        const buf = fs.readFileSync(req.file.path);
        ghRes = await commitBufferToGitHubNode(canonicalPath, buf, `Teacher media: ${canonicalPath}`);
      } catch (ghErr) {
        ghRes = { ok: false, error: ghErr?.message || '' };
      }
    }
    return res.json({
      success: true,
      url: canonicalPath,
      relativeUrl: canonicalPath,
      githubPath: ghRes.ok ? canonicalPath : '',
      githubUrl: ghRes.ok ? ghRes.githubUrl : '',
      cloudflareUrl: canonicalPath,
      mediaType,
      filename: req.file.filename,
      size: req.file.size,
      githubSynced: Boolean(ghRes.ok),
      githubSkipped: Boolean(ghRes.skipped),
      storage: ghRes.ok ? 'github+cloudflare' : 'local-disk'
    });
  });
});

// Teacher Portal .pptx PowerPoint Importer (extracts editable text boxes, shapes, images & audio)
const pptImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 40 * 1024 * 1024 }
});

const pptXmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  processEntities: false,
  trimValues: false
});

function asArray(val) {
  if (val == null) return [];
  return Array.isArray(val) ? val : [val];
}

function clampPct(n, min = 0, max = 100) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Number(Math.min(max, Math.max(min, v)).toFixed(2));
}

function mapPptFontFamily(typeface) {
  const f = String(typeface || '').toLowerCase();
  if (!f) return 'sans';
  if (/kaiti|kai|stkaiti|dfkai|标楷|楷体/.test(f)) return 'kaiti';
  if (/song|simsun|stsong|serif|times|georgia|noto serif|明|宋/.test(f)) return 'serif';
  if (/mono|consolas|courier|menlo|code/.test(f)) return 'mono';
  return 'sans';
}

function extractPptHexColor(fillNode) {
  if (!fillNode || typeof fillNode !== 'object') return '';
  const srgb = fillNode.srgbClr?.['@_val'];
  if (typeof srgb === 'string' && /^[0-9a-fA-F]{6}$/.test(srgb.trim())) {
    return `#${srgb.trim().toLowerCase()}`;
  }
  const schemeVal = String(fillNode.schemeClr?.['@_val'] || '').toLowerCase();
  if (schemeVal === 'bg1' || schemeVal === 'lt1') return '#ffffff';
  if (schemeVal === 'tx1' || schemeVal === 'dk1') return '#0f172a';
  if (schemeVal === 'accent1') return '#0d9488';
  if (schemeVal === 'accent2') return '#dc2626';
  if (schemeVal === 'accent3') return '#2563eb';
  return '';
}

function mapPptShapeKind(prst) {
  const p = String(prst || '').toLowerCase();
  if (p === 'ellipse') return 'circle';
  if (p.includes('roundrect') || p === 'snip2samerect') return 'rounded';
  if (p.includes('arrow')) return 'arrow';
  if (p.includes('callout')) return 'callout';
  if (p === 'line' || p.includes('connector')) return 'line';
  return 'rect';
}

function resolveZipRelTarget(baseFolder, target) {
  const raw = String(target || '').trim().replace(/\\/g, '/');
  if (!raw || raw.startsWith('http://') || raw.startsWith('https://')) return '';
  const joined = path.posix.normalize(raw.startsWith('/') ? raw.slice(1) : `${baseFolder}/${raw}`);
  if (!joined || joined.startsWith('..') || joined.includes('/../')) return '';
  return joined;
}

async function saveImportedPptMediaEntry(zip, zipPath, allowedType, savedMediaCache) {
  if (!zipPath) return '';
  if (savedMediaCache.has(zipPath)) return savedMediaCache.get(zipPath);
  const entry = zip.file(zipPath);
  if (!entry) return '';
  const ext = path.extname(zipPath).toLowerCase();
  if (allowedType === 'image' && !['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return '';
  if (allowedType === 'audio' && !['.mp3', '.wav', '.ogg', '.m4a', '.aac'].includes(ext)) return '';
  const buf = await entry.async('nodebuffer');
  if (!buf || buf.length === 0 || buf.length > 20 * 1024 * 1024) return '';

  const folderBucket = allowedType === 'audio' ? 'audio' : 'images';
  const targetDir = DIRECT_ASSET_SUBDIRS[folderBucket];
  fs.mkdirSync(targetDir, { recursive: true });
  const baseName =
    path
      .basename(zipPath, ext)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'ppt-media';
  const outName = `${baseName}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}${ext}`;
  const outPath = path.resolve(targetDir, outName);
  if (!outPath.startsWith(path.resolve(targetDir) + path.sep)) return '';
  fs.writeFileSync(outPath, buf);
  const relUrl = `assets/${folderBucket}/${outName}`;
  savedMediaCache.set(zipPath, relUrl);
  return relUrl;
}

function parsePptTextBody(txBody) {
  if (!txBody || typeof txBody !== 'object') return null;
  const paragraphs = asArray(txBody.p);
  if (!paragraphs.length) return null;

  const lines = [];
  let firstSizePt = 0;
  let firstColor = '';
  let firstFont = 'sans';
  let isBold = false;
  let isItalic = false;
  let isUnderline = false;
  let align = 'left';

  paragraphs.forEach((p, pIdx) => {
    if (!p || typeof p !== 'object') return;
    if (pIdx === 0 && p.pPr?.['@_algn']) {
      const algn = String(p.pPr['@_algn']).toLowerCase();
      if (algn === 'ctr') align = 'center';
      else if (algn === 'r') align = 'right';
    }
    const runs = asArray(p.r);
    let lineText = '';
    runs.forEach((r) => {
      if (!r || typeof r !== 'object') return;
      const tVal = typeof r.t === 'object' ? (r.t?.['#text'] ?? '') : (r.t ?? '');
      const tStr = String(tVal || '');
      lineText += tStr;
      const rPr = r.rPr;
      if (rPr && typeof rPr === 'object' && tStr.trim()) {
        if (!firstSizePt && rPr['@_sz']) {
          const szVal = Number(rPr['@_sz']);
          if (Number.isFinite(szVal) && szVal > 0) firstSizePt = Math.round(szVal / 100);
        }
        if (!firstColor && rPr.solidFill) {
          firstColor = extractPptHexColor(rPr.solidFill);
        }
        if (firstFont === 'sans') {
          const tf = rPr.ea?.['@_typeface'] || rPr.latin?.['@_typeface'] || '';
          firstFont = mapPptFontFamily(tf);
        }
        if (rPr['@_b'] === '1' || rPr['@_b'] === 1 || rPr['@_b'] === true) isBold = true;
        if (rPr['@_i'] === '1' || rPr['@_i'] === 1 || rPr['@_i'] === true) isItalic = true;
        if (rPr['@_u'] && String(rPr['@_u']).toLowerCase() !== 'none') isUnderline = true;
      }
    });
    if (p.fld && p.fld.t) {
      lineText += String(typeof p.fld.t === 'object' ? p.fld.t['#text'] || '' : p.fld.t);
    }
    lines.push(lineText);
  });

  const text = lines.join('\n').trim();
  if (!text) return null;
  return {
    text,
    fontSizePt: Math.min(84, Math.max(11, firstSizePt || 20)),
    color: firstColor || '#0f172a',
    fontFamily: firstFont,
    bold: isBold,
    italic: isItalic,
    underline: isUnderline,
    align
  };
}

app.post('/api/teacher/import-ppt', requireTeacherOrAdminToken, (req, res) => {
  pptImportUpload.single('file')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ success: false, error: err.message || 'PowerPoint upload failed.' });
    }
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ success: false, error: 'Please choose a .pptx file to upload.' });
    }

    const origName = String(req.file.originalname || 'presentation.pptx').trim();
    const ext = path.extname(origName).toLowerCase();
    if (ext === '.ppt') {
      return res.status(400).json({
        success: false,
        error: 'Legacy binary .ppt files are not directly editable. Please save as .pptx or export as .pdf in PowerPoint / Keynote / Google Slides and upload again.'
      });
    }
    if (ext !== '.pptx') {
      return res.status(400).json({
        success: false,
        error: 'Unsupported file format. Please upload a .pptx or .pdf file.'
      });
    }

    try {
      const zip = await JSZip.loadAsync(req.file.buffer);
      let slideWidth = 12192000;
      let slideHeight = 6858000;

      const presEntry = zip.file('ppt/presentation.xml');
      const orderedSlidePaths = [];
      if (presEntry) {
        const presXml = await presEntry.async('string');
        const presObj = pptXmlParser.parse(presXml);
        const sldSz = presObj?.presentation?.sldSz;
        if (sldSz) {
          const cx = Number(sldSz['@_cx']);
          const cy = Number(sldSz['@_cy']);
          if (Number.isFinite(cx) && cx > 0) slideWidth = cx;
          if (Number.isFinite(cy) && cy > 0) slideHeight = cy;
        }

        const presRelsEntry = zip.file('ppt/_rels/presentation.xml.rels');
        const presRelMap = {};
        if (presRelsEntry) {
          const relObj = pptXmlParser.parse(await presRelsEntry.async('string'));
          asArray(relObj?.Relationships?.Relationship).forEach((rel) => {
            if (rel?.['@_Id'] && rel?.['@_Target']) {
              presRelMap[String(rel['@_Id'])] = resolveZipRelTarget('ppt', String(rel['@_Target']));
            }
          });
        }
        const orderedRIds = [];
        const sldIdRegex = /<(?:\w+:)?sldId\b[^>]*\b(?:r:id|rId)=["']([^"']+)["']/gi;
        let sMatch;
        while ((sMatch = sldIdRegex.exec(presXml)) !== null) {
          if (sMatch[1] && presRelMap[sMatch[1]]) {
            orderedSlidePaths.push(presRelMap[sMatch[1]]);
          }
          orderedRIds.push(sMatch[1]);
        }
        void orderedRIds;
      }

      if (orderedSlidePaths.length === 0) {
        Object.keys(zip.files)
          .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
          .sort((a, b) => {
            const na = Number((a.match(/slide(\d+)\.xml/i) || [])[1] || 0);
            const nb = Number((b.match(/slide(\d+)\.xml/i) || [])[1] || 0);
            return na - nb;
          })
          .forEach((p) => orderedSlidePaths.push(p));
      }

      const limitedSlides = orderedSlidePaths.slice(0, 60);
      if (limitedSlides.length === 0) {
        return res.status(400).json({ success: false, error: 'No slides were found inside this .pptx file.' });
      }

      const savedMediaCache = new Map();
      const importedSlides = [];

      for (let sIdx = 0; sIdx < limitedSlides.length; sIdx++) {
        const slidePath = limitedSlides[sIdx];
        const slideEntry = zip.file(slidePath);
        if (!slideEntry) continue;
        const slideXml = await slideEntry.async('string');
        if (slideXml.length > 5 * 1024 * 1024) continue;
        const slideObj = pptXmlParser.parse(slideXml);
        const sld = slideObj?.sld;
        if (!sld) continue;

        const slideDir = path.posix.dirname(slidePath);
        const slideBase = path.posix.basename(slidePath);
        const relsEntry = zip.file(`${slideDir}/_rels/${slideBase}.rels`);
        const relsMap = {};
        if (relsEntry) {
          const relObj = pptXmlParser.parse(await relsEntry.async('string'));
          asArray(relObj?.Relationships?.Relationship).forEach((rel) => {
            if (rel?.['@_Id'] && rel?.['@_Target']) {
              relsMap[String(rel['@_Id'])] = {
                type: String(rel['@_Type'] || ''),
                target: resolveZipRelTarget(slideDir, String(rel['@_Target']))
              };
            }
          });
        }

        const bgHex = extractPptHexColor(sld?.cSld?.bg?.bgPr?.solidFill);
        const elements = [];
        let zCursor = 1;

        function nextTransform(xfrmNode, parentBox) {
          const pOffX = parentBox ? parentBox.offX : 0;
          const pOffY = parentBox ? parentBox.offY : 0;
          const offX = Number(xfrmNode?.off?.['@_x'] ?? 0) + pOffX;
          const offY = Number(xfrmNode?.off?.['@_y'] ?? 0) + pOffY;
          const extX = Number(xfrmNode?.ext?.['@_cx'] ?? 0);
          const extY = Number(xfrmNode?.ext?.['@_cy'] ?? 0);
          if (!Number.isFinite(extX) || !Number.isFinite(extY) || extX <= 0 || extY <= 0) return null;
          return {
            xPct: clampPct((offX / slideWidth) * 100, 0, 96),
            yPct: clampPct((offY / slideHeight) * 100, 0, 96),
            wPct: clampPct((extX / slideWidth) * 100, 4, 100),
            hPct: clampPct((extY / slideHeight) * 100, 3, 100)
          };
        }

        let fallbackPlaceholderOffset = 0;

        async function walkTree(treeNode, parentBox) {
          if (!treeNode || typeof treeNode !== 'object') return;

          // 1. Pictures
          for (const pic of asArray(treeNode.pic)) {
            const embedId = String(pic?.blipFill?.blip?.['@_embed'] || '');
            const relInfo = relsMap[embedId];
            if (!relInfo || !relInfo.target) continue;
            const imgUrl = await saveImportedPptMediaEntry(zip, relInfo.target, 'image', savedMediaCache);
            if (!imgUrl) continue;
            const box = nextTransform(pic?.spPr?.xfrm, parentBox) || { xPct: 12, yPct: 16, wPct: 48, hPct: 54 };
            elements.push({
              id: `el_img_${sIdx}_${zCursor}`,
              type: 'image',
              xPct: box.xPct,
              yPct: box.yPct,
              wPct: box.wPct,
              hPct: box.hPct,
              zIndex: zCursor++,
              src: imgUrl,
              alt: String(pic?.nvPicPr?.cNvPr?.['@_descr'] || pic?.nvPicPr?.cNvPr?.['@_name'] || 'Slide image').slice(0, 140),
              objectFit: 'contain',
              borderRadius: 6,
              opacity: 1
            });
          }

          // 2. Text boxes & Shapes
          for (const sp of asArray(treeNode.sp)) {
            const phType = String(sp?.nvSpPr?.nvPr?.ph?.['@_type'] || '').toLowerCase();
            let box = nextTransform(sp?.spPr?.xfrm, parentBox);
            const parsedText = parsePptTextBody(sp?.txBody);
            if (!box && parsedText) {
              if (phType.includes('title') && !phType.includes('sub')) {
                box = { xPct: 7, yPct: 8, wPct: 86, hPct: 16 };
              } else {
                const topY = Math.min(72, 26 + fallbackPlaceholderOffset * 20);
                fallbackPlaceholderOffset += 1;
                box = { xPct: 7, yPct: topY, wPct: 86, hPct: 24 };
              }
            }
            if (!box) continue;

            const fillColor = extractPptHexColor(sp?.spPr?.solidFill);
            const strokeColor = extractPptHexColor(sp?.spPr?.ln?.solidFill);
            const prst = sp?.spPr?.prstGeom?.['@_prst'] || '';
            const shapeKind = mapPptShapeKind(prst);
            const isGeometryShape = Boolean(
              fillColor ||
                strokeColor ||
                (prst && shapeKind !== 'rect')
            );

            if (isGeometryShape) {
              elements.push({
                id: `el_shp_${sIdx}_${zCursor}`,
                type: 'shape',
                shapeKind,
                xPct: box.xPct,
                yPct: box.yPct,
                wPct: box.wPct,
                hPct: shapeKind === 'line' ? Math.max(2, box.hPct) : box.hPct,
                zIndex: zCursor++,
                fillColor: fillColor || (shapeKind === 'line' ? 'transparent' : '#f1f5f9'),
                strokeColor: strokeColor || '#64748b',
                strokeWidth: Math.max(1, Math.min(8, Math.round(Number(sp?.spPr?.ln?.['@_w'] || 12700) / 12700) || 2)),
                text: parsedText ? parsedText.text : '',
                fontFamily: parsedText ? parsedText.fontFamily : 'sans',
                fontSizePt: parsedText ? parsedText.fontSizePt : 18,
                color: parsedText ? parsedText.color : '#0f172a',
                bold: parsedText ? parsedText.bold : false,
                italic: parsedText ? parsedText.italic : false,
                underline: parsedText ? parsedText.underline : false,
                align: parsedText ? parsedText.align : 'center'
              });
            } else if (parsedText) {
              elements.push({
                id: `el_txt_${sIdx}_${zCursor}`,
                type: 'textbox',
                xPct: box.xPct,
                yPct: box.yPct,
                wPct: box.wPct,
                hPct: box.hPct,
                zIndex: zCursor++,
                text: parsedText.text,
                fontFamily: parsedText.fontFamily,
                fontSizePt: phType.includes('title') && parsedText.fontSizePt < 24 ? 32 : parsedText.fontSizePt,
                color: parsedText.color,
                backgroundColor: 'transparent',
                bold: parsedText.bold || phType.includes('title'),
                italic: parsedText.italic,
                underline: parsedText.underline,
                align: parsedText.align
              });
            }
          }

          // 3. Connectors
          for (const cxn of asArray(treeNode.cxnSp)) {
            const box = nextTransform(cxn?.spPr?.xfrm, parentBox);
            if (!box) continue;
            elements.push({
              id: `el_ln_${sIdx}_${zCursor}`,
              type: 'shape',
              shapeKind: 'line',
              xPct: box.xPct,
              yPct: box.yPct,
              wPct: box.wPct,
              hPct: Math.max(2.5, box.hPct),
              zIndex: zCursor++,
              fillColor: 'transparent',
              strokeColor: extractPptHexColor(cxn?.spPr?.ln?.solidFill) || '#334155',
              strokeWidth: 2,
              text: '',
              fontFamily: 'sans',
              fontSizePt: 16,
              color: '#0f172a',
              align: 'center'
            });
          }

          // 4. Nested Groups
          for (const grp of asArray(treeNode.grpSp)) {
            const grpXfrm = grp?.grpSpPr?.xfrm;
            const grpBox = grpXfrm
              ? {
                  offX: Number(grpXfrm.off?.['@_x'] ?? 0) - Number(grpXfrm.chOff?.['@_x'] ?? 0) + (parentBox ? parentBox.offX : 0),
                  offY: Number(grpXfrm.off?.['@_y'] ?? 0) - Number(grpXfrm.chOff?.['@_y'] ?? 0) + (parentBox ? parentBox.offY : 0)
                }
              : parentBox;
            await walkTree(grp, grpBox);
          }
        }

        await walkTree(sld?.cSld?.spTree, null);

        // Extract any embedded audio clips linked from this slide
        let speakerNotes = '';
        for (const rel of Object.values(relsMap)) {
          if (!rel || !rel.target) continue;
          if (/notesSlide/i.test(rel.type) || /notesSlides\//i.test(rel.target)) {
            const noteEntry = zip.file(rel.target);
            if (noteEntry) {
              const noteObj = pptXmlParser.parse(await noteEntry.async('string'));
              const spList = asArray(noteObj?.notes?.cSld?.spTree?.sp);
              for (const nSp of spList) {
                const ph = String(nSp?.nvSpPr?.nvPr?.ph?.['@_type'] || '').toLowerCase();
                if (ph === 'sldimg' || ph === 'sldnum') continue;
                const parsedNote = parsePptTextBody(nSp?.txBody);
                if (parsedNote?.text) {
                  speakerNotes += (speakerNotes ? '\n' : '') + parsedNote.text;
                }
              }
            }
          } else if (/\.(mp3|wav|m4a|ogg|aac)$/i.test(rel.target)) {
            const audioUrl = await saveImportedPptMediaEntry(zip, rel.target, 'audio', savedMediaCache);
            if (audioUrl) {
              elements.push({
                id: `el_aud_${sIdx}_${zCursor}`,
                type: 'audio',
                xPct: 6,
                yPct: 82,
                wPct: 44,
                hPct: 12,
                zIndex: zCursor++,
                src: audioUrl,
                title: path.basename(rel.target).slice(0, 60)
              });
            }
          }
        }

        const firstTextEl = elements.find((el) => el.type === 'textbox' && el.text);
        importedSlides.push({
          id: `sl_ppt_${Date.now().toString(36)}_${sIdx}`,
          layout: 'blank',
          canvasMode: 'freeform',
          accentTheme: 'warm-paper',
          backgroundColor: bgHex || '#ffffff',
          kicker: `Slide ${String(sIdx + 1).padStart(2, '0')}`,
          heading: firstTextEl ? firstTextEl.text.split('\n')[0].slice(0, 100) : `Slide ${sIdx + 1}`,
          hanzi: '',
          pinyin: '',
          meaning: '',
          items: [],
          elements,
          speakerNotes: speakerNotes.slice(0, 900),
          inkStrokes: [],
          typedNotes: []
        });
      }

      if (importedSlides.length === 0) {
        return res.status(400).json({ success: false, error: 'Could not extract readable slides from this .pptx file.' });
      }

      const cleanTitle = origName.replace(/\.pptx$/i, '').trim().slice(0, 140) || 'Imported PowerPoint';
      return res.json({
        success: true,
        deck: {
          title: cleanTitle,
          templateLevel: 'Raw',
          subject: `Imported from ${origName}`,
          slides: importedSlides
        }
      });
    } catch (parseErr) {
      console.error('POST /api/teacher/import-ppt error:', parseErr);
      return res.status(400).json({
        success: false,
        error: parseErr?.message || 'Could not parse this .pptx file. Ensure it is a valid PowerPoint (.pptx) archive.'
      });
    }
  });
});

// Block HTTP static access to sensitive server files, auth data stores, secrets, and backend source
app.use((req, res, next) => {
  const norm = String(req.path || '').toLowerCase();
  if (
    norm === '/server.js' ||
    norm === '/package.json' ||
    norm === '/package-lock.json' ||
    norm === '/bun.lock' ||
    norm === '/firebase-applet-config.json' ||
    norm === '/firebase-blueprint.json' ||
    norm === '/firestore.rules' ||
    norm === '/security_spec.md' ||
    norm === '/eslint.config.mjs' ||
    norm === '/data/presentations.json' ||
    norm === '/data/private-pricing-margins.json' ||
    norm.startsWith('/.env') ||
    norm.startsWith('/.git') ||
    norm.startsWith('/.aistudio') ||
    norm.startsWith('/src/') ||
    norm.startsWith('/node_modules/') ||
    norm.startsWith('/data/auth-')
  ) {
    return res.status(404).end();
  }
  next();
});

// =============================================================================
// Course Mock Exam System (Listening, Reading, Writing + Timed Grading)
// =============================================================================
const MOCK_EXAMS_PATH = path.join(DATA_DIR, 'mock-exams.json');
const MOCK_EXAM_ATTEMPTS_PATH = path.join(DATA_DIR, 'mock-exam-attempts.json');

const MOCK_EXAM_ACCESS_POLICIES = new Set(['any_signed_in', 'lesson_buyers', 'course_buyers']);
const MOCK_EXAM_WRITING_MODES = new Set(['ai_and_teacher', 'teacher_only']);

function normalizeMockExamAccessPolicyServer(val) {
  const clean = String(val || 'any_signed_in').trim().toLowerCase();
  return MOCK_EXAM_ACCESS_POLICIES.has(clean) ? clean : 'any_signed_in';
}

function normalizeMockExamWritingModeServer(val) {
  const clean = String(val || 'ai_and_teacher').trim().toLowerCase();
  return MOCK_EXAM_WRITING_MODES.has(clean) ? clean : 'ai_and_teacher';
}

function sanitizeMockExamMediaUrlServer(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^(https?:\/\/|\/|assets\/|api\/)/i.test(s)) return s.slice(0, 600);
  return '';
}

function normalizeAcceptedAnswersListServer(raw) {
  if (Array.isArray(raw)) {
    return Array.from(
      new Set(
        raw
          .map((item) => String(item || '').trim().slice(0, 400))
          .filter(Boolean)
      )
    ).slice(0, 30);
  }
  const str = String(raw || '').trim();
  if (!str) return [];
  return Array.from(
    new Set(
      str
        .split(/\r?\n|\|/)
        .map((s) => s.trim().slice(0, 400))
        .filter(Boolean)
    )
  ).slice(0, 30);
}

function normalizeMockExamOptionServer(raw) {
  if (raw && typeof raw === 'object') {
    return {
      text: String(raw.text ?? raw.label ?? '').trim().slice(0, 400),
      imageUrl: sanitizeMockExamMediaUrlServer(raw.imageUrl)
    };
  }
  return {
    text: String(raw || '').trim().slice(0, 400),
    imageUrl: ''
  };
}

function formatMockExamOptionDisplayServer(opt, idx, type) {
  const normalized = normalizeMockExamOptionServer(opt);
  if (type === 'true_false') {
    if (normalized.text) return normalized.text;
    return idx === 0 ? 'Right (✓)' : 'Wrong (✗)';
  }
  const letter = String.fromCharCode(65 + Math.max(0, Math.min(25, idx)));
  if (normalized.text) return `${letter}. ${normalized.text}`;
  if (normalized.imageUrl) return `${letter} (Image)`;
  return letter;
}

function normalizeOrderItemsListServer(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item || '').trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 24);
  }
  const str = String(raw || '').trim();
  if (!str) return [];
  return str
    .split(/[\/／|\r\n]+/)
    .map((s) => s.trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 24);
}

function normalizeCompleteSentenceGradingModeServer(raw) {
  const clean = String(raw || 'auto_or_ai').trim().toLowerCase();
  if (clean === 'auto_only' || clean === 'ai_or_teacher' || clean === 'auto_or_ai') return clean;
  return 'auto_or_ai';
}

function normalizeMockExamQuestionServer(raw, sectionKey, idx) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const id = String(src.id || `q_${sectionKey}_${Date.now().toString(36)}_${idx}_${crypto.randomBytes(2).toString('hex')}`)
    .trim()
    .slice(0, 96);
  const rawPoints = Number(src.points);
  const points = Number.isFinite(rawPoints) ? Math.max(0.5, Math.min(100, Math.round(rawPoints * 2) / 2)) : sectionKey === 'writing' ? 5 : 2;
  const prompt = String(src.prompt || src.question || '').trim().slice(0, 2000);
  const promptImageUrl = sanitizeMockExamMediaUrlServer(src.promptImageUrl);
  const explanation = String(src.explanation || '').trim().slice(0, 1500);

  if (sectionKey === 'listening' || sectionKey === 'reading') {
    const rawType = String(src.type || 'mcq').trim().toLowerCase();
    let type = 'mcq';
    if (rawType === 'true_false') type = 'true_false';
    else if (rawType === 'top_choice_group') type = 'top_choice_group';
    else if (sectionKey === 'reading' && rawType === 'fill_blank') type = 'fill_blank';

    if (type === 'top_choice_group') {
      let topChoices = (Array.isArray(src.topChoices) ? src.topChoices : [{ text: '', imageUrl: '' }, { text: '', imageUrl: '' }, { text: '', imageUrl: '' }, { text: '', imageUrl: '' }])
        .map(normalizeMockExamOptionServer)
        .slice(0, 10);
      while (topChoices.length < 2) topChoices.push({ text: '', imageUrl: '' });
      const maxChoiceIdx = Math.max(0, topChoices.length - 1);
      const rawSubs = Array.isArray(src.subQuestions) && src.subQuestions.length > 0 ? src.subQuestions : [{}];
      const subQuestions = rawSubs.slice(0, 20).map((subRaw, subIdx) => {
        const sub = subRaw && typeof subRaw === 'object' ? subRaw : {};
        const subId = String(sub.id || `${id}_sub_${subIdx}_${crypto.randomBytes(2).toString('hex')}`)
          .trim()
          .slice(0, 96);
        const subPtsRaw = Number(sub.points);
        const subPoints = Number.isFinite(subPtsRaw) ? Math.max(0.5, Math.min(100, Math.round(subPtsRaw * 2) / 2)) : 2;
        const parsedCi = Math.round(Number(sub.correctOptionIndex));
        const correctOptionIndex = Number.isFinite(parsedCi) ? Math.max(0, Math.min(maxChoiceIdx, parsedCi)) : 0;
        const parsedRep = Math.round(Number(sub.maxReplays));
        const maxReplays = Number.isFinite(parsedRep) ? Math.max(0, Math.min(20, parsedRep)) : 2;
        if (sectionKey === 'listening') {
          return {
            id: subId,
            prompt: String(sub.prompt || '').trim().slice(0, 2000),
            promptImageUrl: sanitizeMockExamMediaUrlServer(sub.promptImageUrl),
            promptPinyin: String(sub.promptPinyin || '').trim().slice(0, 600),
            audioUrl: sanitizeMockExamMediaUrlServer(sub.audioUrl),
            ttsText: String(sub.ttsText || '').trim().slice(0, 2000),
            maxReplays,
            transcript: String(sub.transcript || '').trim().slice(0, 3000),
            correctOptionIndex,
            points: subPoints,
            explanation: String(sub.explanation || '').trim().slice(0, 1500)
          };
        }
        return {
          id: subId,
          passage: String(sub.passage || '').trim().slice(0, 5000),
          prompt: String(sub.prompt || '').trim().slice(0, 2000),
          promptImageUrl: sanitizeMockExamMediaUrlServer(sub.promptImageUrl),
          correctOptionIndex,
          points: subPoints,
          explanation: String(sub.explanation || '').trim().slice(0, 1500)
        };
      });
      const groupPoints = Math.round(subQuestions.reduce((acc, s) => acc + (Number(s.points) || 0), 0) * 10) / 10;
      return {
        id,
        section: sectionKey,
        type: 'top_choice_group',
        title: String(src.title || '').trim().slice(0, 180),
        instructions: String(src.instructions || '').trim().slice(0, 1200),
        topChoices,
        subQuestions,
        points: groupPoints
      };
    }

    if (type === 'true_false') {
      const options = [
        { text: 'Right (✓)', imageUrl: '' },
        { text: 'Wrong (✗)', imageUrl: '' }
      ];
      const parsedCorrect = Math.round(Number(src.correctOptionIndex));
      const correctOptionIndex = Number.isFinite(parsedCorrect) && parsedCorrect === 1 ? 1 : 0;
      if (sectionKey === 'listening') {
        const parsedReplays = Math.round(Number(src.maxReplays));
        const maxReplays = Number.isFinite(parsedReplays) ? Math.max(0, Math.min(20, parsedReplays)) : 2;
        return {
          id,
          section: 'listening',
          type: 'true_false',
          prompt,
          promptImageUrl,
          promptPinyin: String(src.promptPinyin || '').trim().slice(0, 600),
          audioUrl: sanitizeMockExamMediaUrlServer(src.audioUrl),
          ttsText: String(src.ttsText || '').trim().slice(0, 2000),
          maxReplays,
          transcript: String(src.transcript || '').trim().slice(0, 3000),
          options,
          correctOptionIndex,
          points,
          explanation
        };
      }
      return {
        id,
        section: 'reading',
        type: 'true_false',
        passage: String(src.passage || '').trim().slice(0, 5000),
        prompt,
        promptImageUrl,
        options,
        correctOptionIndex,
        acceptedAnswers: [],
        points,
        explanation
      };
    }

    if (sectionKey === 'reading' && type === 'fill_blank') {
      return {
        id,
        section: 'reading',
        type: 'fill_blank',
        passage: String(src.passage || '').trim().slice(0, 5000),
        prompt,
        promptImageUrl,
        options: [],
        correctOptionIndex: 0,
        acceptedAnswers: normalizeAcceptedAnswersListServer(src.acceptedAnswers),
        points,
        explanation
      };
    }

    // Standard MCQ with text and/or image options
    let options = (Array.isArray(src.options) ? src.options : ['', '', '', ''])
      .map(normalizeMockExamOptionServer)
      .slice(0, 6);
    while (options.length < 2) options.push({ text: '', imageUrl: '' });
    const maxIdx = Math.max(0, options.length - 1);
    const parsedCorrect = Math.round(Number(src.correctOptionIndex));
    const correctOptionIndex = Number.isFinite(parsedCorrect) ? Math.max(0, Math.min(maxIdx, parsedCorrect)) : 0;

    if (sectionKey === 'listening') {
      const parsedReplays = Math.round(Number(src.maxReplays));
      const maxReplays = Number.isFinite(parsedReplays) ? Math.max(0, Math.min(20, parsedReplays)) : 2;
      return {
        id,
        section: 'listening',
        type: 'mcq',
        prompt,
        promptImageUrl,
        promptPinyin: String(src.promptPinyin || '').trim().slice(0, 600),
        audioUrl: sanitizeMockExamMediaUrlServer(src.audioUrl),
        ttsText: String(src.ttsText || '').trim().slice(0, 2000),
        maxReplays,
        transcript: String(src.transcript || '').trim().slice(0, 3000),
        options,
        correctOptionIndex,
        points,
        explanation
      };
    }

    return {
      id,
      section: 'reading',
      type: 'mcq',
      passage: String(src.passage || '').trim().slice(0, 5000),
      prompt,
      promptImageUrl,
      options,
      correctOptionIndex,
      acceptedAnswers: [],
      points,
      explanation
    };
  }

  // Writing section: pinyin_to_hanzi | sentence_order | complete_sentence | free_writing | legacy auto_short
  const rawType = String(src.type || 'pinyin_to_hanzi').trim().toLowerCase();
  let type = 'pinyin_to_hanzi';
  if (rawType === 'pinyin_to_hanzi' || rawType === 'sentence_order' || rawType === 'complete_sentence' || rawType === 'free_writing' || rawType === 'auto_short') {
    type = rawType;
  }
  const acceptedAnswers = type === 'free_writing' ? [] : normalizeAcceptedAnswersListServer(src.acceptedAnswers);
  const orderItems = type === 'sentence_order' ? normalizeOrderItemsListServer(src.orderItems) : [];
  const targetPinyin = type === 'pinyin_to_hanzi' ? String(src.targetPinyin || '').trim().slice(0, 120) : '';
  const gradingMode = type === 'complete_sentence' ? normalizeCompleteSentenceGradingModeServer(src.gradingMode) : 'auto_only';
  const parsedMin = Math.round(Number(src.minChars));
  const parsedMax = Math.round(Number(src.maxChars));
  const minChars = Number.isFinite(parsedMin) ? Math.max(0, Math.min(2000, parsedMin)) : 0;
  const maxChars = Number.isFinite(parsedMax) ? Math.max(20, Math.min(5000, parsedMax)) : type === 'free_writing' ? 1200 : 300;

  return {
    id,
    section: 'writing',
    type,
    prompt,
    promptImageUrl,
    targetPinyin,
    orderItems,
    gradingMode,
    referenceHint: String(src.referenceHint || '').trim().slice(0, 800),
    acceptedAnswers,
    rubric: String(src.rubric || '').trim().slice(0, 2000),
    minChars,
    maxChars,
    points,
    explanation
  };
}

function normalizeMockExamSectionsServer(rawSections) {
  const src = rawSections && typeof rawSections === 'object' ? rawSections : {};
  const buildSection = (key, defaultTitle) => {
    const sec = src[key] && typeof src[key] === 'object' ? src[key] : {};
    const questions = Array.isArray(sec.questions)
      ? sec.questions.slice(0, 80).map((q, idx) => normalizeMockExamQuestionServer(q, key, idx))
      : [];
    const out = {
      title: String(sec.title || defaultTitle).trim().slice(0, 120) || defaultTitle,
      instructions: String(sec.instructions || '').trim().slice(0, 1200),
      questions
    };
    if (key === 'listening') {
      out.audioUrl = sanitizeMockExamMediaUrlServer(sec.audioUrl);
    }
    return out;
  };

  return {
    listening: buildSection('listening', 'Listening'),
    reading: buildSection('reading', 'Reading'),
    writing: buildSection('writing', 'Writing')
  };
}

function computeMockExamMetricsServer(sections) {
  const calcSec = (qs) => {
    let pts = 0;
    let count = 0;
    for (const q of Array.isArray(qs) ? qs : []) {
      if (q && q.type === 'top_choice_group' && Array.isArray(q.subQuestions)) {
        count += q.subQuestions.length;
        for (const sub of q.subQuestions) {
          pts += Number(sub?.points) || 0;
        }
      } else {
        count += 1;
        pts += Number(q?.points) || 0;
      }
    }
    return { pts: Math.round(pts * 10) / 10, count };
  };
  const l = calcSec(sections?.listening?.questions);
  const r = calcSec(sections?.reading?.questions);
  const w = calcSec(sections?.writing?.questions);
  const totalPoints = Math.round((l.pts + r.pts + w.pts) * 10) / 10;
  return {
    totalPoints,
    sectionPoints: { listening: l.pts, reading: r.pts, writing: w.pts },
    questionCounts: {
      listening: l.count,
      reading: r.count,
      writing: w.count,
      total: l.count + r.count + w.count
    }
  };
}

function normalizeMockExamRecordServer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const nowIso = new Date().toISOString();
  const id = String(raw.id || `exam_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`)
    .trim()
    .slice(0, 96);
  const title = String(raw.title || '').trim().slice(0, 180);
  if (!title) return null;
  const course = normalizeCourseNameServer(raw.course || 'HSK 2') || 'HSK 2';
  const durationNum = Math.round(Number(raw.durationMinutes));
  const durationMinutes = Number.isFinite(durationNum) ? Math.max(1, Math.min(240, durationNum)) : 45;
  const passNum = Math.round(Number(raw.passScorePercent));
  const passScorePercent = Number.isFinite(passNum) ? Math.max(0, Math.min(100, passNum)) : 60;
  const showInLessonPage = Boolean(
    raw.showInLessonPage === true ||
      raw.showInLessonPage === 1 ||
      String(raw.showInLessonPage || '').toLowerCase() === 'true'
  );
  const accessPolicy = normalizeMockExamAccessPolicyServer(raw.accessPolicy);
  const writingGradingMode = normalizeMockExamWritingModeServer(raw.writingGradingMode);
  const sections = normalizeMockExamSectionsServer(raw.sections);
  const metrics = computeMockExamMetricsServer(sections);

  return {
    id,
    title,
    course,
    description: String(raw.description || '').trim().slice(0, 800),
    instructions: String(raw.instructions || '').trim().slice(0, 2000),
    durationMinutes,
    passScorePercent,
    showInLessonPage,
    accessPolicy,
    writingGradingMode,
    sections,
    totalPoints: metrics.totalPoints,
    sectionPoints: metrics.sectionPoints,
    questionCounts: metrics.questionCounts,
    createdByUid: String(raw.createdByUid || '').trim().slice(0, 128),
    createdByName: String(raw.createdByName || 'Teacher').trim().slice(0, 120),
    createdAt: String(raw.createdAt || nowIso).trim(),
    updatedAt: String(raw.updatedAt || nowIso).trim()
  };
}

function readMockExamsFile() {
  try {
    if (fs.existsSync(MOCK_EXAMS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(MOCK_EXAMS_PATH, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.exams) ? parsed.exams : [];
      return list
        .map(normalizeMockExamRecordServer)
        .filter(Boolean)
        .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
    }
  } catch (err) {
    console.warn('Could not read data/mock-exams.json:', err.message);
  }
  return [];
}

function writeMockExamsFile(list) {
  const clean = (Array.isArray(list) ? list : [])
    .map(normalizeMockExamRecordServer)
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
  const payload = JSON.stringify({ updatedAt: new Date().toISOString(), exams: clean }, null, 2);
  fs.writeFileSync(MOCK_EXAMS_PATH, payload, 'utf8');
  return { exams: clean, serialized: payload };
}

function readMockExamAttemptsFile() {
  try {
    if (fs.existsSync(MOCK_EXAM_ATTEMPTS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(MOCK_EXAM_ATTEMPTS_PATH, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.attempts) ? parsed.attempts : [];
      return list
        .filter((a) => a && typeof a === 'object' && a.id && a.examId)
        .sort((a, b) => Date.parse(b.submittedAt || 0) - Date.parse(a.submittedAt || 0));
    }
  } catch (err) {
    console.warn('Could not read data/mock-exam-attempts.json:', err.message);
  }
  return [];
}

function writeMockExamAttemptsFile(list) {
  const clean = (Array.isArray(list) ? list : [])
    .filter((a) => a && typeof a === 'object' && a.id && a.examId)
    .sort((a, b) => Date.parse(b.submittedAt || 0) - Date.parse(a.submittedAt || 0));
  const payload = JSON.stringify({ updatedAt: new Date().toISOString(), attempts: clean }, null, 2);
  fs.writeFileSync(MOCK_EXAM_ATTEMPTS_PATH, payload, 'utf8');
  return { attempts: clean, serialized: payload };
}

function stripMockExamAnswerKeysServer(exam) {
  if (!exam) return null;
  const cleanQuestion = (q) => {
    if (q.type === 'top_choice_group') {
      return {
        id: q.id,
        section: q.section,
        type: 'top_choice_group',
        title: q.title || '',
        instructions: q.instructions || '',
        topChoices: Array.isArray(q.topChoices) ? q.topChoices : [],
        subQuestions: (Array.isArray(q.subQuestions) ? q.subQuestions : []).map((sub) =>
          q.section === 'listening'
            ? {
                id: sub.id,
                prompt: sub.prompt || '',
                promptImageUrl: sub.promptImageUrl || '',
                promptPinyin: sub.promptPinyin || '',
                audioUrl: sub.audioUrl || '',
                ttsText: sub.ttsText || '',
                maxReplays: sub.maxReplays,
                points: sub.points
              }
            : {
                id: sub.id,
                passage: sub.passage || '',
                prompt: sub.prompt || '',
                promptImageUrl: sub.promptImageUrl || '',
                points: sub.points
              }
        ),
        points: q.points
      };
    }
    if (q.section === 'listening') {
      return {
        id: q.id,
        section: 'listening',
        type: q.type,
        prompt: q.prompt,
        promptImageUrl: q.promptImageUrl || '',
        promptPinyin: q.promptPinyin,
        audioUrl: q.audioUrl,
        ttsText: q.ttsText,
        maxReplays: q.maxReplays,
        options: Array.isArray(q.options) ? q.options : [],
        points: q.points
      };
    }
    if (q.section === 'reading') {
      return {
        id: q.id,
        section: 'reading',
        type: q.type,
        passage: q.passage,
        prompt: q.prompt,
        promptImageUrl: q.promptImageUrl || '',
        options: Array.isArray(q.options) ? q.options : [],
        points: q.points
      };
    }
    return {
      id: q.id,
      section: 'writing',
      type: q.type,
      prompt: q.prompt,
      promptImageUrl: q.promptImageUrl || '',
      targetPinyin: q.targetPinyin || '',
      orderItems: Array.isArray(q.orderItems) ? q.orderItems : [],
      gradingMode: q.gradingMode || 'auto_only',
      referenceHint: q.referenceHint,
      minChars: q.minChars,
      maxChars: q.maxChars,
      points: q.points
    };
  };

  return {
    id: exam.id,
    title: exam.title,
    course: exam.course,
    description: exam.description,
    instructions: exam.instructions,
    durationMinutes: exam.durationMinutes,
    passScorePercent: exam.passScorePercent,
    showInLessonPage: exam.showInLessonPage,
    accessPolicy: exam.accessPolicy,
    writingGradingMode: exam.writingGradingMode,
    totalPoints: exam.totalPoints,
    sectionPoints: exam.sectionPoints,
    questionCounts: exam.questionCounts,
    sections: {
      listening: {
        title: exam.sections.listening.title,
        instructions: exam.sections.listening.instructions,
        audioUrl: exam.sections.listening.audioUrl || '',
        questions: exam.sections.listening.questions.map(cleanQuestion)
      },
      reading: {
        title: exam.sections.reading.title,
        instructions: exam.sections.reading.instructions,
        questions: exam.sections.reading.questions.map(cleanQuestion)
      },
      writing: {
        title: exam.sections.writing.title,
        instructions: exam.sections.writing.instructions,
        questions: exam.sections.writing.questions.map(cleanQuestion)
      }
    },
    updatedAt: exam.updatedAt
  };
}

function summarizeMockExamForStudentServer(exam, eligibility, studentAttempts) {
  const mine = (Array.isArray(studentAttempts) ? studentAttempts : []).filter((a) => a.examId === exam.id);
  const latest = mine[0] || null;
  let best = null;
  for (const a of mine) {
    if (!best || (Number(a.percentage) || 0) > (Number(best.percentage) || 0)) {
      best = a;
    }
  }
  return {
    id: exam.id,
    title: exam.title,
    course: exam.course,
    description: exam.description,
    instructions: exam.instructions,
    durationMinutes: exam.durationMinutes,
    passScorePercent: exam.passScorePercent,
    accessPolicy: exam.accessPolicy,
    writingGradingMode: exam.writingGradingMode,
    totalPoints: exam.totalPoints,
    sectionPoints: exam.sectionPoints,
    questionCounts: exam.questionCounts,
    hasFullListeningAudio: Boolean(exam.sections?.listening?.audioUrl),
    updatedAt: exam.updatedAt,
    eligibility,
    attemptCount: mine.length,
    latestAttempt: latest
      ? {
          id: latest.id,
          submittedAt: latest.submittedAt,
          totalScore: latest.totalScore,
          maxScore: latest.maxScore,
          percentage: latest.percentage,
          passed: latest.passed,
          status: latest.status
        }
      : null,
    bestPercentage: best ? best.percentage : null
  };
}

function collectLessonCourseMapServer(authStore) {
  const map = new Map();
  if (authStore && authStore.lessonCatalog && typeof authStore.lessonCatalog === 'object') {
    for (const [key, item] of Object.entries(authStore.lessonCatalog)) {
      const lid = String(item?.lessonId || key || '').trim().toLowerCase();
      const course = courseSlugServer(item?.course || 'HSK 2');
      if (lid && course) map.set(lid, course);
    }
  }
  try {
    const lessonsJsonPath = path.join(DATA_DIR, 'lessons.json');
    if (fs.existsSync(lessonsJsonPath)) {
      const parsed = JSON.parse(fs.readFileSync(lessonsJsonPath, 'utf8'));
      const rows = Array.isArray(parsed?.sheets?.Lessons)
        ? parsed.sheets.Lessons
        : Array.isArray(parsed?.Lessons)
        ? parsed.Lessons
        : [];
      for (const row of rows) {
        const lid = String(row?.id || '').trim().toLowerCase();
        const course = courseSlugServer(row?.course || row?.level || 'HSK 2');
        if (lid && course) map.set(lid, course);
      }
    }
  } catch (_) {}
  return map;
}

function collectAvailableCoursesForMockExamServer(authStore, exams) {
  const out = [];
  const seen = new Set();
  const addCourse = (raw) => {
    const norm = normalizeCourseNameServer(raw);
    const slug = courseSlugServer(norm);
    if (!norm || !slug || seen.has(slug)) return;
    seen.add(slug);
    out.push(norm);
  };
  addCourse('HSK 2');
  try {
    const cfg = typeof readSiteConfigFile === 'function' ? readSiteConfigFile() : null;
    if (cfg && Array.isArray(cfg.courses)) {
      cfg.courses.forEach(addCourse);
    }
  } catch (_) {}
  if (authStore && authStore.lessonCatalog && typeof authStore.lessonCatalog === 'object') {
    Object.values(authStore.lessonCatalog).forEach((item) => addCourse(item?.course));
  }
  try {
    const lessonsJsonPath = path.join(DATA_DIR, 'lessons.json');
    if (fs.existsSync(lessonsJsonPath)) {
      const parsed = JSON.parse(fs.readFileSync(lessonsJsonPath, 'utf8'));
      const rows = Array.isArray(parsed?.sheets?.Lessons)
        ? parsed.sheets.Lessons
        : Array.isArray(parsed?.Lessons)
        ? parsed.Lessons
        : [];
      rows.forEach((row) => addCourse(row?.course || row?.level));
    }
  } catch (_) {}
  (Array.isArray(exams) ? exams : []).forEach((ex) => addCourse(ex?.course));
  return out;
}

function evaluateMockExamAccessServer(exam, user, authStore) {
  const policy = normalizeMockExamAccessPolicyServer(exam?.accessPolicy);
  if (!user) {
    return {
      eligible: false,
      policy,
      reasonCode: 'sign_in_required',
      reason: 'Sign in with your student account to take this mock exam.'
    };
  }
  const role = normalizeServerRole(user.role, user.email);
  if (role === 'admin' || role === 'teacher') {
    return {
      eligible: true,
      policy,
      reasonCode: 'staff',
      reason: 'Staff preview access'
    };
  }
  if (policy === 'any_signed_in') {
    return {
      eligible: true,
      policy,
      reasonCode: 'any_signed_in',
      reason: 'Open to all signed-in students'
    };
  }

  const lifecycle = evaluateMembershipLifecycleServer(user.membershipStatus, user.membershipExpiresAt);
  const hasAllAccess = lifecycle.status === 'active' || lifecycle.status === 'grace_period';
  const targetSlug = courseSlugServer(exam?.course || 'HSK 2');
  const ownedCourses = new Set(
    [
      ...(Array.isArray(user.subscribedCourses) ? user.subscribedCourses : []),
      ...(Array.isArray(user.practiceCourses) ? user.practiceCourses : [])
    ]
      .map((c) => courseSlugServer(c))
      .filter(Boolean)
  );
  const hasFullCourse = hasAllAccess || (targetSlug && ownedCourses.has(targetSlug));

  if (hasFullCourse) {
    return {
      eligible: true,
      policy,
      reasonCode: 'course_owned',
      reason: 'Unlocked via course ownership'
    };
  }

  if (policy === 'course_buyers') {
    return {
      eligible: false,
      policy,
      reasonCode: 'course_purchase_required',
      reason: `Available to students who have purchased the ${exam.course} course.`
    };
  }

  // policy === 'lesson_buyers'
  const lessonCourseMap = collectLessonCourseMapServer(authStore);
  const ownedLessonIds = [
    ...(Array.isArray(user.subscribedLessonIds) ? user.subscribedLessonIds : []),
    ...(Array.isArray(user.practiceLessonIds) ? user.practiceLessonIds : [])
  ]
    .map((id) => String(id || '').trim().toLowerCase())
    .filter(Boolean);

  const hasCourseLesson = ownedLessonIds.some((lid) => {
    const mappedCourse = lessonCourseMap.get(lid);
    if (mappedCourse && targetSlug) return mappedCourse === targetSlug;
    return targetSlug ? courseSlugServer(lid).includes(targetSlug) : false;
  });

  if (hasCourseLesson) {
    return {
      eligible: true,
      policy,
      reasonCode: 'lesson_owned',
      reason: 'Unlocked via lesson purchase'
    };
  }

  return {
    eligible: false,
    policy,
    reasonCode: 'lesson_purchase_required',
    reason: `Available to students who have purchased a lesson or the full ${exam.course} course.`
  };
}

function normalizeAnswerForComparisonServer(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[\u3000\s]+/g, ' ')
    .replace(/[，、]/g, ',')
    .replace(/[。．]/g, '.')
    .replace(/[！]/g, '!')
    .replace(/[？]/g, '?')
    .replace(/[；]/g, ';')
    .replace(/[：]/g, ':')
    .replace(/[.!?。！？]+$/g, '')
    .trim();
}

function isAcceptedTextAnswerServer(studentText, acceptedList) {
  const normStudent = normalizeAnswerForComparisonServer(studentText);
  if (!normStudent) return false;
  const compactStudent = normStudent.replace(/\s+/g, '');
  const list = Array.isArray(acceptedList) ? acceptedList : [];
  return list.some((acc) => {
    const normAcc = normalizeAnswerForComparisonServer(acc);
    if (!normAcc) return false;
    if (normStudent === normAcc) return true;
    // Allow matching Chinese sentences with or without spaces between characters
    if (/[\u4e00-\u9fa5]/.test(normAcc) && compactStudent === normAcc.replace(/\s+/g, '')) {
      return true;
    }
    return false;
  });
}

async function gradeFreeWritingWithGeminiServer(question, studentText, exam) {
  const maxPoints = Number(question?.points) || 5;
  const answer = String(studentText || '').trim();
  if (!answer) {
    return {
      ok: true,
      score: 0,
      gradingSource: 'auto',
      needsTeacherReview: false,
      aiFeedback: 'No response was submitted for this writing prompt.',
      aiStrengths: '',
      aiImprovements: ''
    };
  }

  const ai = getTeacherGeminiClient();
  if (!ai) {
    return {
      ok: false,
      score: 0,
      gradingSource: 'pending_teacher',
      needsTeacherReview: true,
      aiFeedback: '',
      aiStrengths: '',
      aiImprovements: '',
      note: 'AI grading service is not configured on the server. Queued for teacher review.'
    };
  }

  try {
    const systemInstruction = [
      'You are an experienced Mandarin Chinese (HSK) examiner grading a student free-writing mock exam response.',
      'Grade fairly, constructively, and consistently against the prompt, course level, and rubric.',
      `Score strictly between 0 and ${maxPoints} (in increments of 0.5).`,
      'Evaluate task completion, Mandarin grammar/vocabulary accuracy, character correctness, and naturalness.',
      'Keep feedback concise, encouraging, and specific in clear English (quoting short Chinese phrases where helpful).'
    ].join('\n');

    const userPrompt = [
      `Course: ${exam?.course || 'Mandarin'}`,
      `Exam: ${exam?.title || 'Mock Exam'}`,
      `Task Type: ${question.type === 'complete_sentence' ? 'Completing Short Sentence' : 'Free Writing'}`,
      `Writing Prompt: ${question.prompt || ''}`,
      question.referenceHint ? `Reference Hint / Keywords: ${question.referenceHint}` : '',
      Array.isArray(question.acceptedAnswers) && question.acceptedAnswers.length > 0
        ? `Sample Acceptable Answer(s): ${question.acceptedAnswers.join(' / ')}`
        : '',
      question.rubric ? `Teacher Grading Rubric: ${question.rubric}` : '',
      question.minChars > 0 ? `Suggested minimum characters: ${question.minChars}` : '',
      `Maximum Points: ${maxPoints}`,
      `Student Response:\n"""\n${answer.slice(0, 3000)}\n"""`
    ]
      .filter(Boolean)
      .join('\n');

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        score: {
          type: Type.NUMBER,
          description: `Awarded score from 0 to ${maxPoints}.`
        },
        feedback: {
          type: Type.STRING,
          description: 'Concise overall grading comment (2-3 sentences).'
        },
        strengths: {
          type: Type.STRING,
          description: 'What the student did well (1-2 sentences).'
        },
        improvements: {
          type: Type.STRING,
          description: 'Key grammar, character, or phrasing suggestions (1-2 sentences).'
        }
      },
      required: ['score', 'feedback']
    };

    const result = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: userPrompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema
      }
    });

    const rawText = String(result?.text || '').trim();
    const parsed = JSON.parse(rawText);
    const rawScore = Number(parsed?.score);
    const clampedScore = Number.isFinite(rawScore)
      ? Math.max(0, Math.min(maxPoints, Math.round(rawScore * 2) / 2))
      : 0;

    return {
      ok: true,
      score: clampedScore,
      gradingSource: 'ai',
      needsTeacherReview: false,
      aiFeedback: String(parsed?.feedback || '').trim().slice(0, 1200),
      aiStrengths: String(parsed?.strengths || '').trim().slice(0, 600),
      aiImprovements: String(parsed?.improvements || '').trim().slice(0, 600)
    };
  } catch (err) {
    console.warn('Gemini free-writing grading error:', err?.message || err);
    return {
      ok: false,
      score: 0,
      gradingSource: 'pending_teacher',
      needsTeacherReview: true,
      aiFeedback: '',
      aiStrengths: '',
      aiImprovements: '',
      note: 'AI grading was temporarily unavailable. Queued for teacher grading.'
    };
  }
}

function recalculateAttemptSummaryServer(attempt) {
  const items = Array.isArray(attempt?.grading?.items) ? attempt.grading.items : [];
  const totals = {
    listening: { score: 0, max: 0 },
    reading: { score: 0, max: 0 },
    writing: { score: 0, max: 0 }
  };
  let pendingCount = 0;

  for (const item of items) {
    const sec = item.section === 'listening' || item.section === 'reading' ? item.section : 'writing';
    const maxPts = Number(item.maxPoints) || 0;
    const pts = Number(item.score) || 0;
    totals[sec].max = Math.round((totals[sec].max + maxPts) * 10) / 10;
    totals[sec].score = Math.round((totals[sec].score + pts) * 10) / 10;
    if (item.needsTeacherReview) pendingCount++;
  }

  const totalScore = Math.round((totals.listening.score + totals.reading.score + totals.writing.score) * 10) / 10;
  const maxScore = Math.round((totals.listening.max + totals.reading.max + totals.writing.max) * 10) / 10;
  const percentage = maxScore > 0 ? Math.round((totalScore / maxScore) * 1000) / 10 : 0;
  const passScorePercent = Number(attempt.passScorePercent ?? 60);
  const status = pendingCount > 0 ? 'pending_teacher_review' : 'graded';
  const passed = status === 'graded' ? percentage >= passScorePercent : false;

  attempt.listeningScore = totals.listening.score;
  attempt.listeningMax = totals.listening.max;
  attempt.readingScore = totals.reading.score;
  attempt.readingMax = totals.reading.max;
  attempt.writingScore = totals.writing.score;
  attempt.writingMax = totals.writing.max;
  attempt.totalScore = totalScore;
  attempt.maxScore = maxScore;
  attempt.percentage = percentage;
  attempt.passed = passed;
  attempt.status = status;
  attempt.pendingReviewCount = pendingCount;
  return attempt;
}

async function gradeMockExamSubmissionServer(exam, rawAnswers) {
  const answers = rawAnswers && typeof rawAnswers === 'object' ? rawAnswers : {};
  const items = [];

  const gradeChoiceItem = (sectionKey, qObj, rawAns, opts, meta = {}) => {
    const choiceList = (Array.isArray(opts) ? opts : []).map(normalizeMockExamOptionServer);
    const hasSelection = rawAns !== undefined && rawAns !== null && rawAns !== '';
    const selectedIdx = hasSelection ? Math.round(Number(rawAns)) : -1;
    const isCorrect = Number.isFinite(selectedIdx) && selectedIdx === qObj.correctOptionIndex;
    const studentOpt = Number.isFinite(selectedIdx) && selectedIdx >= 0 && selectedIdx < choiceList.length ? choiceList[selectedIdx] : null;
    const correctOpt = qObj.correctOptionIndex >= 0 && qObj.correctOptionIndex < choiceList.length ? choiceList[qObj.correctOptionIndex] : null;
    const qType = meta.type || qObj.type || 'mcq';

    items.push({
      questionId: qObj.id,
      section: sectionKey,
      type: qType,
      groupId: meta.groupId || '',
      groupTitle: meta.groupTitle || '',
      passage: qObj.passage || '',
      prompt: qObj.prompt || '',
      promptImageUrl: qObj.promptImageUrl || '',
      promptPinyin: qObj.promptPinyin || '',
      audioUrl: qObj.audioUrl || '',
      ttsText: qObj.ttsText || '',
      transcript: qObj.transcript || '',
      options: choiceList,
      studentAnswer: hasSelection ? selectedIdx : null,
      studentAnswerDisplay: studentOpt ? formatMockExamOptionDisplayServer(studentOpt, selectedIdx, qType) : '',
      studentOptionImageUrl: studentOpt?.imageUrl || '',
      correctOptionIndex: qObj.correctOptionIndex,
      correctAnswerDisplay: correctOpt ? formatMockExamOptionDisplayServer(correctOpt, qObj.correctOptionIndex, qType) : '',
      correctOptionImageUrl: correctOpt?.imageUrl || '',
      isCorrect,
      score: isCorrect ? qObj.points : 0,
      maxPoints: qObj.points,
      gradingSource: 'auto',
      needsTeacherReview: false,
      explanation: qObj.explanation || '',
      aiFeedback: '',
      aiStrengths: '',
      aiImprovements: '',
      teacherFeedback: ''
    });
  };

  // 1. Listening
  for (const q of exam.sections.listening.questions) {
    if (q.type === 'top_choice_group') {
      for (const sub of Array.isArray(q.subQuestions) ? q.subQuestions : []) {
        gradeChoiceItem('listening', sub, answers[sub.id], q.topChoices, {
          type: 'top_choice_group',
          groupId: q.id,
          groupTitle: q.title || 'Shared Choice Bank'
        });
      }
    } else {
      gradeChoiceItem('listening', q, answers[q.id], q.options);
    }
  }

  // 2. Reading
  for (const q of exam.sections.reading.questions) {
    if (q.type === 'top_choice_group') {
      for (const sub of Array.isArray(q.subQuestions) ? q.subQuestions : []) {
        gradeChoiceItem('reading', sub, answers[sub.id], q.topChoices, {
          type: 'top_choice_group',
          groupId: q.id,
          groupTitle: q.title || 'Shared Choice Bank'
        });
      }
    } else if (q.type === 'mcq' || q.type === 'true_false') {
      gradeChoiceItem('reading', q, answers[q.id], q.options);
    } else {
      const studentText = String(answers[q.id] || '').trim().slice(0, 1000);
      const isCorrect = isAcceptedTextAnswerServer(studentText, q.acceptedAnswers);
      items.push({
        questionId: q.id,
        section: 'reading',
        type: 'fill_blank',
        passage: q.passage || '',
        prompt: q.prompt,
        promptImageUrl: q.promptImageUrl || '',
        studentAnswer: studentText,
        studentAnswerDisplay: studentText,
        acceptedAnswers: q.acceptedAnswers || [],
        correctAnswerDisplay: (q.acceptedAnswers || []).join(' / '),
        isCorrect,
        score: isCorrect ? q.points : 0,
        maxPoints: q.points,
        gradingSource: 'auto',
        needsTeacherReview: false,
        explanation: q.explanation || '',
        aiFeedback: '',
        aiStrengths: '',
        aiImprovements: '',
        teacherFeedback: ''
      });
    }
  }

  // 3. Writing
  for (const q of exam.sections.writing.questions) {
    const studentText = String(answers[q.id] || '').trim().slice(0, 4000);
    if (q.type === 'pinyin_to_hanzi' || q.type === 'sentence_order' || q.type === 'auto_short') {
      const isCorrect = isAcceptedTextAnswerServer(studentText, q.acceptedAnswers);
      items.push({
        questionId: q.id,
        section: 'writing',
        type: q.type,
        prompt: q.prompt,
        promptImageUrl: q.promptImageUrl || '',
        targetPinyin: q.targetPinyin || '',
        orderItems: Array.isArray(q.orderItems) ? q.orderItems : [],
        referenceHint: q.referenceHint || '',
        studentAnswer: studentText,
        studentAnswerDisplay: studentText,
        acceptedAnswers: q.acceptedAnswers || [],
        correctAnswerDisplay: (q.acceptedAnswers || []).join(' / '),
        isCorrect,
        score: isCorrect ? q.points : 0,
        maxPoints: q.points,
        gradingSource: 'auto',
        needsTeacherReview: false,
        explanation: q.explanation || '',
        aiFeedback: '',
        aiStrengths: '',
        aiImprovements: '',
        teacherFeedback: ''
      });
    } else if (q.type === 'complete_sentence') {
      const gMode = normalizeCompleteSentenceGradingModeServer(q.gradingMode);
      const accList = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers : [];
      if (!studentText) {
        items.push({
          questionId: q.id,
          section: 'writing',
          type: 'complete_sentence',
          gradingMode: gMode,
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl || '',
          referenceHint: q.referenceHint || '',
          rubric: q.rubric || '',
          acceptedAnswers: accList,
          correctAnswerDisplay: accList.join(' / '),
          studentAnswer: '',
          studentAnswerDisplay: '',
          isCorrect: false,
          score: 0,
          maxPoints: q.points,
          gradingSource: 'auto',
          needsTeacherReview: false,
          explanation: q.explanation || '',
          aiFeedback: 'No response submitted.',
          aiStrengths: '',
          aiImprovements: '',
          teacherFeedback: ''
        });
      } else if (gMode !== 'ai_or_teacher' && accList.length > 0 && isAcceptedTextAnswerServer(studentText, accList)) {
        items.push({
          questionId: q.id,
          section: 'writing',
          type: 'complete_sentence',
          gradingMode: gMode,
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl || '',
          referenceHint: q.referenceHint || '',
          rubric: q.rubric || '',
          acceptedAnswers: accList,
          correctAnswerDisplay: accList.join(' / '),
          studentAnswer: studentText,
          studentAnswerDisplay: studentText,
          isCorrect: true,
          score: q.points,
          maxPoints: q.points,
          gradingSource: 'auto',
          needsTeacherReview: false,
          explanation: q.explanation || '',
          aiFeedback: '',
          aiStrengths: '',
          aiImprovements: '',
          teacherFeedback: ''
        });
      } else if (gMode === 'auto_only') {
        items.push({
          questionId: q.id,
          section: 'writing',
          type: 'complete_sentence',
          gradingMode: gMode,
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl || '',
          referenceHint: q.referenceHint || '',
          rubric: q.rubric || '',
          acceptedAnswers: accList,
          correctAnswerDisplay: accList.join(' / '),
          studentAnswer: studentText,
          studentAnswerDisplay: studentText,
          isCorrect: false,
          score: 0,
          maxPoints: q.points,
          gradingSource: 'auto',
          needsTeacherReview: false,
          explanation: q.explanation || '',
          aiFeedback: '',
          aiStrengths: '',
          aiImprovements: '',
          teacherFeedback: ''
        });
      } else if (exam.writingGradingMode === 'ai_and_teacher') {
        const aiRes = await gradeFreeWritingWithGeminiServer(q, studentText, exam);
        items.push({
          questionId: q.id,
          section: 'writing',
          type: 'complete_sentence',
          gradingMode: gMode,
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl || '',
          referenceHint: q.referenceHint || '',
          rubric: q.rubric || '',
          acceptedAnswers: accList,
          correctAnswerDisplay: accList.join(' / '),
          studentAnswer: studentText,
          studentAnswerDisplay: studentText,
          isCorrect: aiRes.ok ? aiRes.score >= q.points * 0.6 : false,
          score: aiRes.score,
          maxPoints: q.points,
          gradingSource: aiRes.gradingSource,
          needsTeacherReview: aiRes.needsTeacherReview,
          explanation: q.explanation || '',
          aiFeedback: aiRes.aiFeedback || aiRes.note || '',
          aiStrengths: aiRes.aiStrengths || '',
          aiImprovements: aiRes.aiImprovements || '',
          teacherFeedback: ''
        });
      } else {
        items.push({
          questionId: q.id,
          section: 'writing',
          type: 'complete_sentence',
          gradingMode: gMode,
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl || '',
          referenceHint: q.referenceHint || '',
          rubric: q.rubric || '',
          acceptedAnswers: accList,
          correctAnswerDisplay: accList.join(' / '),
          studentAnswer: studentText,
          studentAnswerDisplay: studentText,
          isCorrect: false,
          score: 0,
          maxPoints: q.points,
          gradingSource: 'pending_teacher',
          needsTeacherReview: true,
          explanation: q.explanation || '',
          aiFeedback: 'Submitted. Waiting for teacher grading.',
          aiStrengths: '',
          aiImprovements: '',
          teacherFeedback: ''
        });
      }
    } else {
      // free_writing
      if (!studentText) {
        items.push({
          questionId: q.id,
          section: 'writing',
          type: 'free_writing',
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl || '',
          referenceHint: q.referenceHint || '',
          rubric: q.rubric || '',
          studentAnswer: '',
          studentAnswerDisplay: '',
          isCorrect: false,
          score: 0,
          maxPoints: q.points,
          gradingSource: 'auto',
          needsTeacherReview: false,
          explanation: q.explanation || '',
          aiFeedback: 'No response submitted.',
          aiStrengths: '',
          aiImprovements: '',
          teacherFeedback: ''
        });
      } else if (exam.writingGradingMode === 'ai_and_teacher') {
        const aiRes = await gradeFreeWritingWithGeminiServer(q, studentText, exam);
        items.push({
          questionId: q.id,
          section: 'writing',
          type: 'free_writing',
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl || '',
          referenceHint: q.referenceHint || '',
          rubric: q.rubric || '',
          studentAnswer: studentText,
          studentAnswerDisplay: studentText,
          isCorrect: aiRes.ok ? aiRes.score >= q.points * 0.6 : false,
          score: aiRes.score,
          maxPoints: q.points,
          gradingSource: aiRes.gradingSource,
          needsTeacherReview: aiRes.needsTeacherReview,
          explanation: q.explanation || '',
          aiFeedback: aiRes.aiFeedback || aiRes.note || '',
          aiStrengths: aiRes.aiStrengths || '',
          aiImprovements: aiRes.aiImprovements || '',
          teacherFeedback: ''
        });
      } else {
        items.push({
          questionId: q.id,
          section: 'writing',
          type: 'free_writing',
          prompt: q.prompt,
          promptImageUrl: q.promptImageUrl || '',
          referenceHint: q.referenceHint || '',
          rubric: q.rubric || '',
          studentAnswer: studentText,
          studentAnswerDisplay: studentText,
          isCorrect: false,
          score: 0,
          maxPoints: q.points,
          gradingSource: 'pending_teacher',
          needsTeacherReview: true,
          explanation: q.explanation || '',
          aiFeedback: 'Submitted. Waiting for teacher grading.',
          aiStrengths: '',
          aiImprovements: '',
          teacherFeedback: ''
        });
      }
    }
  }

  return { items, teacherSummaryNote: '' };
}

// --- Teacher & Admin Mock Exam Management APIs ---
app.get('/api/teacher/mock-exams', requireTeacherOrAdminPermission('mockExams', 'view'), (req, res) => {
  try {
    const exams = readMockExamsFile();
    const attempts = readMockExamAttemptsFile();
    const authStore = readAuthStore();
    const availableCourses = collectAvailableCoursesForMockExamServer(authStore, exams);
    const attemptStats = {};
    for (const a of attempts) {
      if (!attemptStats[a.examId]) {
        attemptStats[a.examId] = { total: 0, pending: 0 };
      }
      attemptStats[a.examId].total++;
      if (a.status === 'pending_teacher_review') {
        attemptStats[a.examId].pending++;
      }
    }
    const enriched = exams.map((ex) => ({
      ...ex,
      attemptCount: attemptStats[ex.id]?.total || 0,
      pendingGradingCount: attemptStats[ex.id]?.pending || 0
    }));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      success: true,
      exams: enriched,
      availableCourses,
      pendingGradingTotal: attempts.filter((a) => a.status === 'pending_teacher_review').length,
      totalAttempts: attempts.length
    });
  } catch (err) {
    console.error('GET /api/teacher/mock-exams error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load mock exams.' });
  }
});

app.post('/api/teacher/mock-exams', requireTeacherOrAdminPermission('mockExams', 'create'), jsonParser, (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const isAdmin = req.authUser?.role === 'admin';
    const nowIso = new Date().toISOString();
    const record = normalizeMockExamRecordServer({
      ...body,
      id: `exam_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      // Only Admins may set custom purchase/access policies; teachers default to any_signed_in
      accessPolicy: isAdmin ? body.accessPolicy : 'any_signed_in',
      createdByUid: String(req.authUser?.uid || ''),
      createdByName: String(req.authUser?.username || req.authUser?.email || 'Teacher'),
      createdAt: nowIso,
      updatedAt: nowIso
    });
    if (!record) {
      return res.status(400).json({ success: false, error: 'Please provide a valid exam title.' });
    }
    const exams = readMockExamsFile();
    exams.unshift(record);
    const { serialized } = writeMockExamsFile(exams);
    commitBufferToGitHubNode('data/mock-exams.json', Buffer.from(serialized, 'utf8'), `Create mock exam: ${record.title}`).catch(() => {});
    return res.status(201).json({ success: true, exam: record });
  } catch (err) {
    console.error('POST /api/teacher/mock-exams error:', err);
    return res.status(500).json({ success: false, error: 'Failed to create mock exam.' });
  }
});

app.put('/api/teacher/mock-exams/:examId', requireTeacherOrAdminPermission('mockExams', 'edit'), jsonParser, (req, res) => {
  try {
    const examId = String(req.params.examId || '').trim();
    const exams = readMockExamsFile();
    const idx = exams.findIndex((ex) => ex.id === examId);
    if (idx < 0) {
      return res.status(404).json({ success: false, error: 'Mock exam not found.' });
    }
    const existing = exams[idx];
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const isAdmin = req.authUser?.role === 'admin';

    const updated = normalizeMockExamRecordServer({
      ...existing,
      ...body,
      id: existing.id,
      // Enforce Admin-only control over accessPolicy
      accessPolicy: isAdmin ? (body.accessPolicy ?? existing.accessPolicy) : existing.accessPolicy,
      createdByUid: existing.createdByUid,
      createdByName: existing.createdByName,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString()
    });
    if (!updated) {
      return res.status(400).json({ success: false, error: 'Invalid mock exam details.' });
    }
    exams[idx] = updated;
    const { serialized } = writeMockExamsFile(exams);
    commitBufferToGitHubNode('data/mock-exams.json', Buffer.from(serialized, 'utf8'), `Update mock exam: ${updated.title}`).catch(() => {});
    return res.json({ success: true, exam: updated });
  } catch (err) {
    console.error('PUT /api/teacher/mock-exams/:examId error:', err);
    return res.status(500).json({ success: false, error: 'Failed to update mock exam.' });
  }
});

app.delete('/api/teacher/mock-exams/:examId', requireTeacherOrAdminPermission('mockExams', 'delete'), (req, res) => {
  try {
    const examId = String(req.params.examId || '').trim();
    const exams = readMockExamsFile();
    const nextExams = exams.filter((ex) => ex.id !== examId);
    if (nextExams.length === exams.length) {
      return res.status(404).json({ success: false, error: 'Mock exam not found.' });
    }
    const { serialized } = writeMockExamsFile(nextExams);
    commitBufferToGitHubNode('data/mock-exams.json', Buffer.from(serialized, 'utf8'), `Delete mock exam ${examId}`).catch(() => {});

    const attempts = readMockExamAttemptsFile();
    const nextAttempts = attempts.filter((a) => a.examId !== examId);
    if (nextAttempts.length !== attempts.length) {
      const { serialized: attSerialized } = writeMockExamAttemptsFile(nextAttempts);
      commitBufferToGitHubNode('data/mock-exam-attempts.json', Buffer.from(attSerialized, 'utf8'), `Prune attempts for deleted mock exam ${examId}`).catch(() => {});
    }

    return res.json({ success: true, deleted: true, examId });
  } catch (err) {
    console.error('DELETE /api/teacher/mock-exams/:examId error:', err);
    return res.status(500).json({ success: false, error: 'Failed to delete mock exam.' });
  }
});

app.get('/api/teacher/mock-exam-attempts', requireTeacherOrAdminAnyPermission([['mockExams', 'view'], ['mockExams', 'gradeAttempts']]), (req, res) => {
  try {
    const examIdFilter = String(req.query.examId || '').trim();
    let attempts = readMockExamAttemptsFile();
    if (examIdFilter) {
      attempts = attempts.filter((a) => a.examId === examIdFilter);
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, attempts });
  } catch (err) {
    console.error('GET /api/teacher/mock-exam-attempts error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load student attempts.' });
  }
});

app.put('/api/teacher/mock-exam-attempts/:attemptId/grade', requireTeacherOrAdminPermission('mockExams', 'gradeAttempts'), jsonParser, (req, res) => {
  try {
    const attemptId = String(req.params.attemptId || '').trim();
    const attempts = readMockExamAttemptsFile();
    const idx = attempts.findIndex((a) => a.id === attemptId);
    if (idx < 0) {
      return res.status(404).json({ success: false, error: 'Student attempt not found.' });
    }
    const attempt = attempts[idx];
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const questionGrades = body.questionGrades && typeof body.questionGrades === 'object' ? body.questionGrades : {};

    if (!attempt.grading || !Array.isArray(attempt.grading.items)) {
      return res.status(400).json({ success: false, error: 'Attempt grading data is missing.' });
    }

    for (const item of attempt.grading.items) {
      const patch = questionGrades[item.questionId];
      if (!patch || typeof patch !== 'object') continue;
      if (patch.score !== undefined && patch.score !== null && patch.score !== '') {
        const parsedScore = Number(patch.score);
        if (Number.isFinite(parsedScore)) {
          const maxPts = Number(item.maxPoints) || 0;
          item.score = Math.max(0, Math.min(maxPts, Math.round(parsedScore * 2) / 2));
          item.isCorrect = maxPts > 0 ? item.score >= maxPts * 0.6 : false;
          item.gradingSource = 'teacher';
          item.needsTeacherReview = false;
        }
      }
      if (patch.teacherFeedback !== undefined) {
        item.teacherFeedback = String(patch.teacherFeedback || '').trim().slice(0, 1500);
      }
    }

    if (body.teacherSummaryNote !== undefined) {
      attempt.grading.teacherSummaryNote = String(body.teacherSummaryNote || '').trim().slice(0, 1500);
    }

    attempt.gradedByUid = String(req.authUser?.uid || '');
    attempt.gradedByName = String(req.authUser?.username || req.authUser?.email || 'Teacher');
    attempt.gradedAt = new Date().toISOString();
    recalculateAttemptSummaryServer(attempt);

    attempts[idx] = attempt;
    const { serialized } = writeMockExamAttemptsFile(attempts);
    commitBufferToGitHubNode('data/mock-exam-attempts.json', Buffer.from(serialized, 'utf8'), `Grade mock exam attempt ${attemptId}`).catch(() => {});

    return res.json({ success: true, attempt });
  } catch (err) {
    console.error('PUT /api/teacher/mock-exam-attempts/:attemptId/grade error:', err);
    return res.status(500).json({ success: false, error: 'Failed to save manual grades.' });
  }
});

app.post('/api/teacher/mock-exam-attempts/:attemptId/ai-grade', requireTeacherOrAdminPermission('mockExams', 'gradeAttempts'), async (req, res) => {
  try {
    const attemptId = String(req.params.attemptId || '').trim();
    const attempts = readMockExamAttemptsFile();
    const idx = attempts.findIndex((a) => a.id === attemptId);
    if (idx < 0) {
      return res.status(404).json({ success: false, error: 'Student attempt not found.' });
    }
    const attempt = attempts[idx];
    const exams = readMockExamsFile();
    const exam = exams.find((e) => e.id === attempt.examId) || { title: attempt.examTitle, course: attempt.course };
    const items = Array.isArray(attempt?.grading?.items) ? attempt.grading.items : [];
    const aiEligibleItems = items.filter(
      (it) =>
        it.section === 'writing' &&
        String(it.studentAnswer || '').trim() &&
        (it.type === 'free_writing' ||
          (it.type === 'complete_sentence' && it.gradingMode !== 'auto_only' && it.gradingSource !== 'auto'))
    );

    if (aiEligibleItems.length === 0) {
      return res.status(400).json({ success: false, error: 'No AI-gradable writing responses found in this attempt.' });
    }

    let gradedCount = 0;
    for (const item of aiEligibleItems) {
      const qRef = {
        type: item.type,
        prompt: item.prompt,
        referenceHint: item.referenceHint,
        acceptedAnswers: item.acceptedAnswers,
        rubric: item.rubric,
        points: item.maxPoints
      };
      const aiRes = await gradeFreeWritingWithGeminiServer(qRef, item.studentAnswer, exam);
      if (aiRes.ok) {
        item.score = aiRes.score;
        item.isCorrect = item.maxPoints > 0 ? aiRes.score >= item.maxPoints * 0.6 : false;
        item.gradingSource = 'ai';
        item.needsTeacherReview = false;
        item.aiFeedback = aiRes.aiFeedback;
        item.aiStrengths = aiRes.aiStrengths;
        item.aiImprovements = aiRes.aiImprovements;
        gradedCount++;
      }
    }

    if (gradedCount === 0) {
      return res.status(503).json({
        success: false,
        error: 'AI grading could not complete right now. Please verify GEMINI_API_KEY or enter grades manually.'
      });
    }

    attempt.gradedByUid = String(req.authUser?.uid || '');
    attempt.gradedByName = `AI (triggered by ${req.authUser?.username || 'Teacher'})`;
    attempt.gradedAt = new Date().toISOString();
    recalculateAttemptSummaryServer(attempt);

    attempts[idx] = attempt;
    const { serialized } = writeMockExamAttemptsFile(attempts);
    commitBufferToGitHubNode('data/mock-exam-attempts.json', Buffer.from(serialized, 'utf8'), `AI grade mock exam attempt ${attemptId}`).catch(() => {});

    return res.json({ success: true, attempt, gradedCount });
  } catch (err) {
    console.error('POST /api/teacher/mock-exam-attempts/:attemptId/ai-grade error:', err);
    return res.status(500).json({ success: false, error: 'AI grading request failed.' });
  }
});

// --- Teacher Extra Exercises & Student Answers / Open-Answer Grading (Batch-Scoped) ---
function normExLessonKeyServer(val) {
  return String(val || '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
}
function isSameExLessonIdServer(a, b) {
  const na = normExLessonKeyServer(a);
  const nb = normExLessonKeyServer(b);
  if (!na || !nb) return false;
  return na === nb || na === `lesson${nb}` || nb === `lesson${na}`;
}
function safeExMediaUrlServer(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^(javascript|vbscript|data):/i.test(s)) return '';
  if (/^https?:\/\//i.test(s) || s.startsWith('/') || /^assets\//i.test(s) || /^\/?api\//i.test(s)) {
    return s.slice(0, 1200);
  }
  return '';
}
function normalizeExSkillServer(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'listening' || s === 'reading' || s === 'writing' || s === 'speaking') return s;
  if (s === 'pronunciation') return 'speaking';
  return 'reading';
}
function sanitizeExtraExerciseServer(body, existing) {
  const skill = normalizeExSkillServer(body?.skill ?? existing?.skill ?? 'reading');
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
    'describe-picture',
    'speak-make-sentence',
    'pronunciation',
    'open-response'
  ]);
  const rawType = String(body?.type ?? existing?.type ?? (skill === 'listening' ? 'listening' : skill === 'speaking' ? 'pronunciation' : skill === 'writing' ? 'pinyin-write' : 'multiple-choice'))
    .trim()
    .toLowerCase();
  const type = allowedTypes.has(rawType) ? rawType : skill === 'listening' ? 'listening' : skill === 'speaking' ? 'pronunciation' : 'multiple-choice';
  const isAiGradedWriting = type === 'sentence-translate' || type === 'question-from-answer' || type === 'describe-picture';
  const isAiGradedSpeaking = type === 'speak-make-sentence';
  const isOpenAnswer = isAiGradedWriting || isAiGradedSpeaking ? false : body?.isOpenAnswer !== undefined ? Boolean(body.isOpenAnswer) : Boolean(existing?.isOpenAnswer || type === 'open-response');
  const defaultMaxPts = isAiGradedWriting || isAiGradedSpeaking ? 100 : isOpenAnswer ? 10 : 1;
  const maxPointsRaw = Number(body?.maxPoints ?? existing?.maxPoints ?? defaultMaxPts);
  const maxPoints = Number.isFinite(maxPointsRaw) && maxPointsRaw > 0 ? Math.min(1000, Math.round(maxPointsRaw * 10) / 10) : defaultMaxPts;
  const pickStr = (k, maxLen = 1200) => {
    const v = body && body[k] !== undefined ? body[k] : existing && existing[k] !== undefined ? existing[k] : '';
    return String(v || '').trim().slice(0, maxLen);
  };
  return {
    skill,
    type,
    groupId: pickStr('groupId', 120),
    groupTitle: pickStr('groupTitle', 200),
    order: Math.max(1, Number(body?.order ?? body?.orderNum ?? existing?.order ?? 1) || 1),
    orderNum: Math.max(1, Number(body?.order ?? body?.orderNum ?? existing?.order ?? 1) || 1),
    showInLessonPage: body?.showInLessonPage !== undefined ? Boolean(body.showInLessonPage) : existing ? Boolean(existing.showInLessonPage) : true,
    isOpenAnswer,
    maxPoints,
    rubricHint: pickStr('rubricHint', 1200),
    question: pickStr('question', 2000),
    pinyin: pickStr('pinyin', 600),
    audioUrl: safeExMediaUrlServer(body?.audioUrl !== undefined ? body.audioUrl : existing?.audioUrl),
    audioText: pickStr('audioText', 1000),
    audioVoice: pickStr('audioVoice', 20) === 'male' ? 'male' : 'female',
    imageUrl: safeExMediaUrlServer(body?.imageUrl !== undefined ? body.imageUrl : existing?.imageUrl),
    videoUrl: safeExMediaUrlServer(body?.videoUrl !== undefined ? body.videoUrl : existing?.videoUrl),
    optionA: pickStr('optionA', 500),
    optionB: pickStr('optionB', 500),
    optionC: pickStr('optionC', 500),
    optionD: pickStr('optionD', 500),
    optionE: pickStr('optionE', 500),
    optionAImage: safeExMediaUrlServer(body?.optionAImage !== undefined ? body.optionAImage : existing?.optionAImage),
    optionBImage: safeExMediaUrlServer(body?.optionBImage !== undefined ? body.optionBImage : existing?.optionBImage),
    optionCImage: safeExMediaUrlServer(body?.optionCImage !== undefined ? body.optionCImage : existing?.optionCImage),
    optionDImage: safeExMediaUrlServer(body?.optionDImage !== undefined ? body.optionDImage : existing?.optionDImage),
    optionEImage: safeExMediaUrlServer(body?.optionEImage !== undefined ? body.optionEImage : existing?.optionEImage),
    correctAnswer: pickStr('correctAnswer', 500),
    explanation: pickStr('explanation', 1500),
    components: pickStr('components', 600),
    targetText: pickStr('targetText', 600),
    meaning: pickStr('meaning', 600),
    coachTip: pickStr('coachTip', 800),
    exerciseSource: 'extra',
    isExtra: true
  };
}

app.get('/api/teacher/extra-exercises', requireTeacherOrAdminToken, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const batchFilter = String(req.query?.batchId || '').trim();
    const lessonFilter = String(req.query?.lessonId || '').trim();
    const skillFilter = String(req.query?.skill || '').trim().toLowerCase();
    const classesStore = readClassesStore();
    const allBatches = Object.values(classesStore.batches || {}).filter(Boolean);
    const visibleBatchIds = new Set(
      (callerRole === 'admin' ? allBatches : allBatches.filter((b) => String(b.teacherUid || '').trim() === callerUid)).map((b) => String(b.batchId))
    );
    const store = readExtraExercisesStore();
    const exercises = Object.values(store.exercises || {})
      .filter((it) => {
        if (!it || !visibleBatchIds.has(String(it.batchId || ''))) return false;
        if (batchFilter && batchFilter !== 'all' && String(it.batchId) !== batchFilter) return false;
        if (lessonFilter && lessonFilter !== 'all' && !isSameExLessonIdServer(it.lessonId, lessonFilter)) return false;
        if (skillFilter && skillFilter !== 'all' && String(it.skill) !== skillFilter) return false;
        return true;
      })
      .sort((a, b) => (Number(a.orderNum || a.order) || 1) - (Number(b.orderNum || b.order) || 1) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    return res.json({ success: true, exercises });
  } catch (err) {
    console.error('GET /api/teacher/extra-exercises error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load extra exercises.' });
  }
});

app.post('/api/teacher/extra-exercises', requireTeacherOrAdminToken, jsonParser, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const batchId = String(req.body?.batchId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    const lessonId = String(req.body?.lessonId || '').trim().slice(0, 120);
    if (!batchId || !lessonId) return res.status(400).json({ success: false, error: 'Batch and Lesson are required.' });
    const classesStore = readClassesStore();
    const batch = classesStore.batches?.[batchId];
    if (!batch) return res.status(404).json({ success: false, error: 'Assigned class batch not found.' });
    if (callerRole !== 'admin' && String(batch.teacherUid || '').trim() !== callerUid) {
      return res.status(403).json({ success: false, error: 'You can only add extra exercises for batches assigned to you.' });
    }
    const clean = sanitizeExtraExerciseServer(req.body || {});
    if (!clean.question && !clean.imageUrl && !clean.targetText && !clean.audioText) {
      return res.status(400).json({ success: false, error: 'Please enter a question prompt, picture, listening sentence, or speaking text.' });
    }
    const id = `txex_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    const record = {
      ...clean,
      id,
      batchId,
      lessonId,
      teacherUid: callerUid,
      createdByName: String(req.authUser?.username || req.authUser?.displayName || 'Teacher').trim().slice(0, 80),
      createdAt: now,
      updatedAt: now
    };
    const store = readExtraExercisesStore();
    store.exercises[id] = record;
    writeExtraExercisesStore(store);
    return res.status(201).json({ success: true, exercise: record });
  } catch (err) {
    console.error('POST /api/teacher/extra-exercises error:', err);
    return res.status(500).json({ success: false, error: 'Failed to create extra exercise.' });
  }
});

app.put('/api/teacher/extra-exercises/:id', requireTeacherOrAdminToken, jsonParser, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const id = String(req.params.id || '').trim();
    const store = readExtraExercisesStore();
    const existing = store.exercises?.[id];
    if (!existing) return res.status(404).json({ success: false, error: 'Extra exercise not found.' });
    const classesStore = readClassesStore();
    const batch = classesStore.batches?.[existing.batchId];
    if (callerRole !== 'admin' && (!batch || String(batch.teacherUid || '').trim() !== callerUid)) {
      return res.status(403).json({ success: false, error: 'You can only edit extra exercises for batches assigned to you.' });
    }
    const clean = sanitizeExtraExerciseServer(req.body || {}, existing);
    const updated = {
      ...existing,
      ...clean,
      lessonId: req.body?.lessonId !== undefined ? String(req.body.lessonId).trim().slice(0, 120) || existing.lessonId : existing.lessonId,
      updatedAt: new Date().toISOString()
    };
    store.exercises[id] = updated;
    writeExtraExercisesStore(store);
    return res.json({ success: true, exercise: updated });
  } catch (err) {
    console.error('PUT /api/teacher/extra-exercises/:id error:', err);
    return res.status(500).json({ success: false, error: 'Failed to update extra exercise.' });
  }
});

app.delete('/api/teacher/extra-exercises/:id', requireTeacherOrAdminToken, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const id = String(req.params.id || '').trim();
    const store = readExtraExercisesStore();
    const existing = store.exercises?.[id];
    if (!existing) return res.status(404).json({ success: false, error: 'Extra exercise not found.' });
    const classesStore = readClassesStore();
    const batch = classesStore.batches?.[existing.batchId];
    if (callerRole !== 'admin' && (!batch || String(batch.teacherUid || '').trim() !== callerUid)) {
      return res.status(403).json({ success: false, error: 'You can only delete extra exercises for batches assigned to you.' });
    }
    delete store.exercises[id];
    writeExtraExercisesStore(store);
    return res.json({ success: true, deletedId: id });
  } catch (err) {
    console.error('DELETE /api/teacher/extra-exercises/:id error:', err);
    return res.status(500).json({ success: false, error: 'Failed to delete extra exercise.' });
  }
});

app.get('/api/lessons/:lessonId/extra-exercises', requireAuthToken, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const lessonId = String(req.params.lessonId || '').trim();
    const classesStore = readClassesStore();
    const allowedBatchIds = new Set();
    Object.values(classesStore.batches || {}).forEach((b) => {
      if (!b) return;
      if (callerRole === 'admin') allowedBatchIds.add(String(b.batchId));
      else if (callerRole === 'teacher' && String(b.teacherUid || '').trim() === callerUid) allowedBatchIds.add(String(b.batchId));
      else if (Array.isArray(b.studentUids) && b.studentUids.includes(callerUid)) allowedBatchIds.add(String(b.batchId));
    });
    const exStore = readExtraExercisesStore();
    const exercises = Object.values(exStore.exercises || {})
      .filter((it) => {
        if (!it || !allowedBatchIds.has(String(it.batchId || ''))) return false;
        if (!isSameExLessonIdServer(it.lessonId, lessonId)) return false;
        if (callerRole !== 'admin' && callerRole !== 'teacher' && !it.showInLessonPage) return false;
        return true;
      })
      .sort((a, b) => (Number(a.orderNum || a.order) || 1) - (Number(b.orderNum || b.order) || 1));
    const subStore = readExerciseSubmissionsStore();
    const submissions = Object.values(subStore.submissions || {})
      .filter((s) => s && String(s.studentUid) === callerUid && isSameExLessonIdServer(s.lessonId, lessonId))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return res.json({ success: true, exercises, submissions });
  } catch (err) {
    console.error('GET /api/lessons/:lessonId/extra-exercises error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load batch extra exercises.' });
  }
});

app.get('/api/lessons/:lessonId/my-submissions', requireAuthToken, (req, res) => {
  try {
    const callerUid = String(req.authUser?.uid || '').trim();
    const lessonId = String(req.params.lessonId || '').trim();
    const subStore = readExerciseSubmissionsStore();
    const submissions = Object.values(subStore.submissions || {})
      .filter((s) => s && String(s.studentUid) === callerUid && isSameExLessonIdServer(s.lessonId, lessonId))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return res.json({ success: true, submissions });
  } catch (err) {
    console.error('GET /api/lessons/:lessonId/my-submissions error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load submissions.' });
  }
});

app.post('/api/lessons/:lessonId/exercise-submissions', requireAuthToken, jsonParser, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const callerName = String(req.authUser?.username || req.authUser?.displayName || req.authUser?.email || 'Student').trim().slice(0, 100);
    const lessonId = String(req.params.lessonId || '').trim();
    const body = req.body || {};
    const exerciseId = String(body.exerciseId || '').trim().slice(0, 160);
    if (!exerciseId) return res.status(400).json({ success: false, error: 'exerciseId is required.' });
    const exerciseSource = String(body.exerciseSource || 'standard').trim().toLowerCase() === 'extra' ? 'extra' : 'standard';
    const classesStore = readClassesStore();
    const studentBatches = Object.values(classesStore.batches || {}).filter((b) => b && Array.isArray(b.studentUids) && b.studentUids.includes(callerUid));
    let batchId = '';
    if (exerciseSource === 'extra') {
      const exStore = readExtraExercisesStore();
      const extraRec = exStore.exercises?.[exerciseId];
      if (!extraRec) return res.status(404).json({ success: false, error: 'Extra exercise not found.' });
      batchId = String(extraRec.batchId || '');
      const enrolled = studentBatches.some((b) => String(b.batchId) === batchId);
      if (!enrolled && callerRole !== 'admin' && callerRole !== 'teacher') {
        return res.status(403).json({ success: false, error: 'You are not enrolled in the batch for this extra exercise.' });
      }
    } else {
      const matched = studentBatches.find((b) => b.lessonId && isSameExLessonIdServer(b.lessonId, lessonId)) || studentBatches[0] || null;
      batchId = matched ? String(matched.batchId || '') : '';
    }
    const skill = normalizeExSkillServer(body.skill || 'reading');
    const exerciseType = String(body.exerciseType || '').trim().slice(0, 60);
    const isSentenceTranslate = exerciseType.toLowerCase() === 'sentence-translate';
    const isOpenAnswer = isSentenceTranslate ? false : Boolean(body.isOpenAnswer);
    const defaultMaxPts = isSentenceTranslate ? 100 : isOpenAnswer ? 10 : 1;
    const maxPointsRaw = Number(body.maxPoints ?? defaultMaxPts);
    const maxPoints = Number.isFinite(maxPointsRaw) && maxPointsRaw > 0 ? Math.min(1000, Math.round(maxPointsRaw * 10) / 10) : defaultMaxPts;
    const isCorrect = body.isCorrect === undefined || body.isCorrect === null ? null : Boolean(body.isCorrect);
    const pronRaw = body.pronunciationScore === undefined || body.pronunciationScore === null ? null : Number(body.pronunciationScore);
    const pronunciationScore = pronRaw !== null && Number.isFinite(pronRaw) ? Math.max(0, Math.min(100, Math.round(pronRaw))) : null;
    const scorePctRaw = body.scorePct === undefined || body.scorePct === null ? null : Number(body.scorePct);
    const scorePct = scorePctRaw !== null && Number.isFinite(scorePctRaw) ? Math.max(0, Math.min(100, Math.round(scorePctRaw))) : null;
    const autoScore = isOpenAnswer
      ? 0
      : scorePct !== null
      ? Math.round((scorePct / 100) * maxPoints * 10) / 10
      : pronunciationScore !== null
      ? Math.round((pronunciationScore / 100) * maxPoints * 10) / 10
      : isCorrect
      ? maxPoints
      : 0;
    const now = new Date().toISOString();
    const deterministicId = `exsub_${callerUid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}_${normExLessonKeyServer(lessonId).slice(0, 32)}_${exerciseSource}_${exerciseId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)}`;
    const subStore = readExerciseSubmissionsStore();
    const prev = subStore.submissions?.[deterministicId];
    const requestedStatus = String(body.status || '').trim().toLowerCase();
    const resolvedStatus =
      requestedStatus === 'pending_review' || requestedStatus === 'auto_graded'
        ? requestedStatus
        : isOpenAnswer
        ? 'pending_review'
        : 'auto_graded';
    const saved = {
      id: deterministicId,
      studentUid: callerUid,
      studentName: callerName,
      batchId,
      lessonId,
      lessonTitle: String(body.lessonTitle || '').trim().slice(0, 200),
      exerciseSource,
      exerciseId,
      skill,
      exerciseType,
      questionSnapshot: String(body.questionSnapshot || '').trim().slice(0, 800),
      referenceAnswer: String(body.referenceAnswer || '').trim().slice(0, 1000),
      acceptedAnswers: String(body.acceptedAnswers || '').trim().slice(0, 1500),
      studentAnswer: String(body.studentAnswer ?? '').trim().slice(0, 4000),
      selectedOption: String(body.selectedOption ?? '').trim().slice(0, 500),
      pronunciationScore,
      isCorrect,
      autoScore,
      maxPoints,
      isOpenAnswer,
      status: resolvedStatus,
      verdict: String(body.verdict || '').trim().slice(0, 40),
      scorePct,
      gradingSource: String(body.gradingSource || (isOpenAnswer ? 'pending_teacher' : 'auto')).trim().slice(0, 40),
      aiVerdict: String(body.aiVerdict || '').trim().slice(0, 40),
      aiScorePct: body.aiScorePct !== undefined && body.aiScorePct !== null && Number.isFinite(Number(body.aiScorePct)) ? Math.max(0, Math.min(100, Math.round(Number(body.aiScorePct)))) : null,
      aiFeedback: String(body.aiFeedback || '').trim().slice(0, 1500),
      aiSuggestion: String(body.aiSuggestion || '').trim().slice(0, 600),
      aiGradedAt: String(body.aiGradedAt || '').trim().slice(0, 60),
      teacherScore: null,
      teacherFeedback: '',
      gradedByUid: '',
      gradedByName: '',
      gradedAt: '',
      submittedAt: prev?.submittedAt || now,
      updatedAt: now
    };
    subStore.submissions[deterministicId] = saved;
    writeExerciseSubmissionsStore(subStore);
    return res.json({ success: true, submission: saved });
  } catch (err) {
    console.error('POST /api/lessons/:lessonId/exercise-submissions error:', err);
    return res.status(500).json({ success: false, error: 'Failed to save student answer.' });
  }
});

app.get('/api/teacher/student-answers', requireTeacherOrAdminToken, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const batchFilter = String(req.query?.batchId || '').trim();
    const lessonFilter = String(req.query?.lessonId || '').trim();
    const skillFilter = String(req.query?.skill || '').trim().toLowerCase();
    const sourceFilter = String(req.query?.source || '').trim().toLowerCase();
    const statusFilter = String(req.query?.status || '').trim().toLowerCase();
    const searchQ = String(req.query?.search || '').trim().toLowerCase();
    const classesStore = readClassesStore();
    const allBatches = Object.values(classesStore.batches || {}).filter(Boolean);
    const visibleBatches = callerRole === 'admin' ? allBatches : allBatches.filter((b) => String(b.teacherUid || '').trim() === callerUid);
    const visibleBatchIds = new Set(visibleBatches.map((b) => String(b.batchId)));
    const enrolledStudentIds = new Set();
    visibleBatches.forEach((b) => (Array.isArray(b.studentUids) ? b.studentUids : []).forEach((u) => enrolledStudentIds.add(String(u))));
    const subStore = readExerciseSubmissionsStore();
    const scopedAll = Object.values(subStore.submissions || {})
      .filter((s) => {
        if (!s) return false;
        if (callerRole === 'admin') return true;
        return visibleBatchIds.has(String(s.batchId || '')) || enrolledStudentIds.has(String(s.studentUid || ''));
      })
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const filtered = scopedAll.filter((s) => {
      if (batchFilter && batchFilter !== 'all') {
        const targetBatch = visibleBatches.find((b) => String(b.batchId) === batchFilter);
        const inTarget = String(s.batchId) === batchFilter || (targetBatch && Array.isArray(targetBatch.studentUids) && targetBatch.studentUids.includes(s.studentUid));
        if (!inTarget) return false;
      }
      if (lessonFilter && lessonFilter !== 'all' && !isSameExLessonIdServer(s.lessonId, lessonFilter)) return false;
      if (skillFilter && skillFilter !== 'all' && String(s.skill) !== skillFilter) return false;
      if (sourceFilter && sourceFilter !== 'all' && String(s.exerciseSource) !== sourceFilter) return false;
      if (statusFilter && statusFilter !== 'all' && String(s.status) !== statusFilter) return false;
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
    scopedAll.forEach((s) => {
      if (s.status === 'pending_review') pendingReview++;
      else if (s.status === 'graded') graded++;
      else autoGraded++;
      const earned = s.teacherScore !== null && s.teacherScore !== undefined ? s.teacherScore : s.isOpenAnswer ? null : s.autoScore;
      if (earned !== null && Number(s.maxPoints) > 0) {
        scoreSum += Math.max(0, Math.min(100, (Number(earned) / Number(s.maxPoints)) * 100));
        scoreCount++;
      }
    });
    return res.json({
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
  } catch (err) {
    console.error('GET /api/teacher/student-answers error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load student answers.' });
  }
});

app.put('/api/teacher/student-answers/:id/grade', requireTeacherOrAdminToken, jsonParser, (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const callerName = String(req.authUser?.username || req.authUser?.displayName || 'Teacher').trim().slice(0, 80);
    const subId = String(req.params.id || '').trim();
    const subStore = readExerciseSubmissionsStore();
    const existing = subStore.submissions?.[subId];
    if (!existing) return res.status(404).json({ success: false, error: 'Student answer submission not found.' });
    if (callerRole !== 'admin') {
      const classesStore = readClassesStore();
      const teacherBatches = Object.values(classesStore.batches || {}).filter((b) => b && String(b.teacherUid || '').trim() === callerUid);
      const allowed = teacherBatches.some(
        (b) => String(b.batchId) === String(existing.batchId) || (Array.isArray(b.studentUids) && b.studentUids.includes(existing.studentUid))
      );
      if (!allowed) return res.status(403).json({ success: false, error: 'You can only grade answers for students in your assigned batches.' });
    }
    const maxPts = Number(existing.maxPoints) > 0 ? Number(existing.maxPoints) : 1;
    const rawPctInput = req.body?.scorePct;
    const hasPctInput = rawPctInput !== undefined && rawPctInput !== null && rawPctInput !== '' && Number.isFinite(Number(rawPctInput));
    let rawScore = Number(req.body?.teacherScore);
    let scorePct = null;
    if (hasPctInput) {
      scorePct = Math.max(0, Math.min(100, Math.round(Number(rawPctInput))));
      if (!Number.isFinite(rawScore) || req.body?.teacherScore === undefined || req.body?.teacherScore === null || req.body?.teacherScore === '') {
        rawScore = (scorePct / 100) * maxPts;
      }
    }
    if (!Number.isFinite(rawScore) || rawScore < 0 || rawScore > maxPts) {
      return res.status(400).json({ success: false, error: `Score must be between 0 and ${maxPts}.` });
    }
    const teacherScore = Math.round(rawScore * 10) / 10;
    if (scorePct === null) {
      scorePct = Math.max(0, Math.min(100, Math.round((teacherScore / maxPts) * 100)));
    }
    const rawVerdict = String(req.body?.verdict || '').trim().toLowerCase();
    const verdict =
      rawVerdict === 'correct' || rawVerdict === 'partially_correct' || rawVerdict === 'incorrect'
        ? rawVerdict
        : scorePct >= 85
        ? 'correct'
        : scorePct >= 40
        ? 'partially_correct'
        : 'incorrect';
    const teacherFeedback = String(req.body?.teacherFeedback ?? '').trim().slice(0, 2000);
    const now = new Date().toISOString();
    const updated = {
      ...existing,
      status: 'graded',
      teacherScore,
      teacherFeedback,
      scorePct,
      verdict,
      isCorrect: verdict === 'correct',
      gradingSource: 'teacher_override',
      gradedByUid: callerUid,
      gradedByName: callerName,
      gradedAt: now,
      updatedAt: now
    };
    subStore.submissions[subId] = updated;
    writeExerciseSubmissionsStore(subStore);
    return res.json({ success: true, submission: updated });
  } catch (err) {
    console.error('PUT /api/teacher/student-answers/:id/grade error:', err);
    return res.status(500).json({ success: false, error: 'Failed to save grade.' });
  }
});

// --- English Sentence Translation Grading (Exact Match + Server-Side Gemini AI + AI Override) ---
function normalizeTranslationForExactMatchServer(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[.!?。！？,;:]+$/g, '')
    .replace(/[,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitTranslationVariantsServer(primaryRef, extraVariants) {
  const out = [];
  const pushStr = (raw) => {
    String(raw || '')
      .split(/\s*(?:\|\||\||;;|\n)\s*/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) => {
        if (!out.includes(s)) out.push(s);
      });
  };
  pushStr(primaryRef);
  if (Array.isArray(extraVariants)) {
    extraVariants.forEach(pushStr);
  } else {
    pushStr(extraVariants);
  }
  return out;
}

function normalizeTranslationVerdictServer(rawVerdict, scorePct) {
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
}

function extractGeminiInteractionTextServer(interaction) {
  if (!interaction || typeof interaction !== 'object') return '';
  if (typeof interaction.output_text === 'string' && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }
  const chunks = [];
  const collectItems = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item) continue;
      if (item.type === 'thought') continue;
      if (typeof item.text === 'string' && item.text) chunks.push(item.text);
      else if (Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part && part.type !== 'thought' && typeof part.text === 'string') chunks.push(part.text);
        }
      }
    }
  };
  collectItems(interaction.steps);
  if (!chunks.length) collectItems(interaction.outputs);
  return chunks.join('').trim();
}

async function loadPictureBytesForGeminiServer(rawImageUrl) {
  try {
    const raw = String(rawImageUrl || '').trim();
    if (!raw) return null;
    const guessMime = (p) => {
      const low = String(p || '').split('?')[0].toLowerCase();
      if (low.endsWith('.png')) return 'image/png';
      if (low.endsWith('.webp')) return 'image/webp';
      if (low.endsWith('.gif')) return 'image/gif';
      return 'image/jpeg';
    };
    const dataMatch = raw.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
    if (dataMatch) {
      const b64 = dataMatch[2].replace(/\s+/g, '');
      if (b64.length > 6 * 1024 * 1024) return null;
      return {
        type: 'image',
        mime_type: dataMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataMatch[1].toLowerCase(),
        data: b64
      };
    }
    const cleanRel = raw.replace(/^\/+/, '').split('?')[0];
    if (cleanRel.startsWith('assets/')) {
      const assetsRoot = path.resolve(__dirname, 'assets');
      const fullPath = path.resolve(__dirname, cleanRel);
      if (fullPath.startsWith(assetsRoot + path.sep) && fs.existsSync(fullPath)) {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && stat.size > 0 && stat.size <= 4 * 1024 * 1024) {
          const buf = fs.readFileSync(fullPath);
          return {
            type: 'image',
            mime_type: guessMime(fullPath),
            data: buf.toString('base64')
          };
        }
      }
    }
    if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw);
      if (u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        try {
          const r = await fetch(raw, { signal: ctrl.signal });
          if (r.ok) {
            const ct = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
            if (ct.startsWith('image/')) {
              const ab = await r.arrayBuffer();
              if (ab.byteLength > 0 && ab.byteLength <= 4 * 1024 * 1024) {
                return {
                  type: 'image',
                  mime_type: ct === 'image/jpg' ? 'image/jpeg' : ct,
                  data: Buffer.from(ab).toString('base64')
                };
              }
            }
          }
        } finally {
          clearTimeout(timer);
        }
      }
    }
  } catch (_) {}
  return null;
}

async function gradeSentenceTranslationWithGeminiServer({
  exerciseType = 'sentence-translate',
  sourceSentence,
  referenceAnswer,
  acceptedAnswers,
  hint,
  imageUrl,
  targetLanguage,
  studentAnswer
}) {
  const normType = String(exerciseType || '').trim().toLowerCase();
  const isQuestionFromAnswer = normType === 'question-from-answer';
  const isDescribePicture = normType === 'describe-picture';
  const cleanStudent = String(studentAnswer || '').trim();
  const variants = splitTranslationVariantsServer(referenceAnswer, acceptedAnswers);
  const primaryRef = variants[0] || String(referenceAnswer || '').trim();
  const langLabel =
    String(targetLanguage || '').trim().toLowerCase() === 'chinese'
      ? 'Chinese'
      : String(targetLanguage || '').trim().toLowerCase() === 'english'
      ? 'English'
      : /[\u4e00-\u9fff]/.test(primaryRef)
      ? 'Chinese'
      : 'English';

  if (!cleanStudent) {
    return {
      ok: true,
      verdict: 'incorrect',
      scorePct: 0,
      isCorrect: false,
      gradingSource: 'exact_match',
      aiFeedback: isQuestionFromAnswer
        ? 'Please type your question before checking.'
        : isDescribePicture
        ? 'Please write a sentence describing the picture before checking.'
        : 'Please type your English translation before checking.',
      aiSuggestion: primaryRef
    };
  }

  const ai = getTeacherGeminiClient();
  if (!ai) {
    return {
      ok: false,
      aiUnavailable: true,
      error: 'AI grading service is not configured on the server (GEMINI_API_KEY missing). Your answer has been queued for teacher review.'
    };
  }

  const translationSchema = {
    type: 'object',
    properties: {
      verdict: {
        type: 'string',
        enum: ['correct', 'partially_correct', 'incorrect'],
        description: 'Overall grading verdict: correct (85-100%), partially_correct (35-84%), or incorrect (0-34%).'
      },
      scorePct: {
        type: 'integer',
        description: 'Percentage score from 0 to 100.'
      },
      feedback: {
        type: 'string',
        description: 'Concise, encouraging 1-2 sentence explanation of accuracy, grammar, or vocabulary.'
      },
      suggestedTranslation: {
        type: 'string',
        description: isQuestionFromAnswer
          ? 'A natural, grammatically correct English question for the given answer (or empty string if the student question is already natural and correct).'
          : isDescribePicture
          ? `A natural, grammatically correct ${langLabel} sentence describing the picture (or empty string if the student sentence is already natural and accurate).`
          : 'Natural reference English translation (or empty string if the student answer is already natural and correct).'
      }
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
        'Keep feedback clear, concise (1-2 sentences), and encouraging in plain English.'
      ].join('\n')
    : isDescribePicture
    ? [
        `You are a fair, supportive language teacher grading a "Describe the pictures." ${langLabel} writing exercise.`,
        `The student is shown a picture (and optional keywords/prompt) and must write a natural, grammatically correct ${langLabel} sentence describing the picture.`,
        'Compare the student sentence against BOTH the picture (when attached) and the instructor Reference Answer(s) and optional keywords/prompt.',
        `Accept valid, natural ${langLabel} descriptions that accurately describe what is shown in the picture and match the intent of the reference sentence as "correct" (85-100%), even if the wording or synonyms differ slightly.`,
        'Award "partially_correct" (35-84%) when the sentence describes the right general idea but has grammar, tense, character/spelling, missing keyword, or phrasing mistakes.',
        'Award "incorrect" (0-34%) when the sentence does not match the picture/reference meaning, is unrelated, or is incomprehensible.',
        'Keep feedback clear, concise (1-2 sentences), and encouraging in plain English.'
      ].join('\n')
    : [
        'You are a fair, supportive English language teacher grading a student sentence-translation exercise.',
        'The source sentence may be in ANY language (such as Myanmar/Burmese, Chinese, Japanese, etc.), and the student is translating it into natural English.',
        'Compare the student translation against BOTH the source sentence meaning and the instructor reference English translation(s).',
        'Accept valid natural English synonyms, contractions (e.g. "I\'m" vs "I am"), and equivalent word order as "correct" (85-100%).',
        'Award "partially_correct" (35-84%) when the core idea is understood but there are tense, grammar, missing-word, or phrasing errors.',
        'Award "incorrect" (0-34%) when the meaning is wrong, unrelated, or incomprehensible.',
        'Keep feedback clear, concise (1-2 sentences), and encouraging in plain English.'
      ].join('\n');

  const promptText = isQuestionFromAnswer
    ? [
        `Given Answer (shown to student): ${String(sourceSentence || '').trim()}`,
        primaryRef ? `Primary Reference Question: ${primaryRef}` : '',
        variants.length > 1 ? `Other Accepted Questions: ${variants.slice(1).join(' | ')}` : '',
        `Student Written Question: ${cleanStudent}`
      ]
        .filter(Boolean)
        .join('\n')
    : isDescribePicture
    ? [
        `Target Language: ${langLabel}`,
        String(sourceSentence || '').trim() ? `Optional Keywords / Prompt (shown to student): ${String(sourceSentence || '').trim()}` : '',
        primaryRef ? `Instructor Model Sentence: ${primaryRef}` : '',
        variants.length > 1 ? `Other Accepted Sentences: ${variants.slice(1).join(' | ')}` : '',
        hint ? `Teacher Note / Rubric: ${String(hint).trim()}` : '',
        `Student Sentence: ${cleanStudent}`
      ]
        .filter(Boolean)
        .join('\n')
    : [
        `Source Sentence: ${String(sourceSentence || '').trim()}`,
        `Primary Reference English Answer: ${primaryRef}`,
        variants.length > 1 ? `Other Accepted English Answers: ${variants.slice(1).join(' | ')}` : '',
        hint ? `Teacher Hint / Rubric: ${String(hint).trim()}` : '',
        `Student English Translation: ${cleanStudent}`
      ]
        .filter(Boolean)
        .join('\n');

  const imagePart = isDescribePicture && imageUrl ? await loadPictureBytesForGeminiServer(imageUrl) : null;
  const interactionInput = imagePart ? [imagePart, { type: 'text', text: promptText }] : promptText;

  try {
    let interaction = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        interaction = await ai.interactions.create({
          model: 'gemini-helium',
          input: interactionInput,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: translationSchema
          }
        });
        break;
      } catch (err) {
        lastErr = err;
        const status = Number(err?.status || err?.code || 0);
        const msg = String(err?.message || '');
        if (status === 402 || /prepayment credits|billing account/i.test(msg) || (status >= 400 && status < 500 && status !== 429)) {
          throw err;
        }
        if (attempt === 0) await new Promise((r) => setTimeout(r, 700));
      }
    }
    if (!interaction) throw lastErr || new Error('Empty response from Gemini Interactions API.');

    const parsed = parseAiJsonSafely(extractGeminiInteractionTextServer(interaction));
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Could not parse AI grading JSON response.');
    }
    const normalized = normalizeTranslationVerdictServer(parsed.verdict, parsed.scorePct);
    return {
      ok: true,
      verdict: normalized.verdict,
      scorePct: normalized.scorePct,
      isCorrect: normalized.verdict === 'correct',
      gradingSource: 'ai_graded',
      aiFeedback:
        String(parsed.feedback || '').trim().slice(0, 1200) ||
        (normalized.verdict === 'correct'
          ? isQuestionFromAnswer
            ? 'Well-formed question!'
            : isDescribePicture
            ? 'Great sentence describing the picture!'
            : 'Accurate translation!'
          : isQuestionFromAnswer
          ? 'Review the question grammar and tense for this answer.'
          : isDescribePicture
          ? 'Review the model sentence and picture details.'
          : 'Review the reference translation and grammar.'),
      aiSuggestion: String(parsed.suggestedTranslation || '').trim().slice(0, 600)
    };
  } catch (err) {
    const mapped = mapGeminiErrorResponse(err);
    console.warn('Gemini writing grading error:', mapped.error || err?.message);
    return {
      ok: false,
      aiUnavailable: true,
      httpStatus: mapped.httpStatus || 502,
      error: mapped.error || 'AI grading service is temporarily unavailable.'
    };
  }
}

app.post('/api/exercises/grade-translation', jsonParser, async (req, res) => {
  try {
    const body = req.body || {};
    const rawExType = String(body.exerciseType || body.type || 'sentence-translate').trim().toLowerCase();
    const exerciseType =
      rawExType === 'question-from-answer'
        ? 'question-from-answer'
        : rawExType === 'describe-picture'
        ? 'describe-picture'
        : 'sentence-translate';
    const isQuestionFromAnswer = exerciseType === 'question-from-answer';
    const isDescribePicture = exerciseType === 'describe-picture';
    const sourceSentence = String(body.sourceSentence || body.question || '').trim().slice(0, 2000);
    const referenceAnswer = String(body.referenceAnswer || body.answer || '').trim().slice(0, 1000);
    const acceptedAnswers = String(body.acceptedAnswers || '').trim().slice(0, 1500);
    const hint = isQuestionFromAnswer ? '' : String(body.hint || body.rubricHint || '').trim().slice(0, 800);
    const imageUrl = isDescribePicture ? safeExMediaUrlServer(body.imageUrl || '') : '';
    const targetLanguage = String(body.targetLanguage || '').trim().toLowerCase().slice(0, 32);
    const studentAnswer = String(body.studentAnswer || '').trim().slice(0, 4000);
    const forceAi = Boolean(body.forceAi);
    const maxPointsRaw = Number(body.maxPoints ?? 100);
    const maxPoints = Number.isFinite(maxPointsRaw) && maxPointsRaw > 0 ? Math.min(1000, Math.round(maxPointsRaw * 10) / 10) : 100;

    if (!studentAnswer) {
      return res.status(400).json({
        success: false,
        error: isQuestionFromAnswer
          ? 'Please enter a question before checking.'
          : isDescribePicture
          ? 'Please write a sentence describing the picture before checking.'
          : 'Please enter a translation before checking.'
      });
    }
    if (isQuestionFromAnswer) {
      if (!sourceSentence) {
        return res.status(400).json({ success: false, error: 'Given answer text is not configured for this exercise.' });
      }
    } else if (!referenceAnswer && !acceptedAnswers) {
      return res.status(400).json({ success: false, error: 'Reference answer is not configured for this exercise.' });
    }

    const variants = splitTranslationVariantsServer(referenceAnswer, acceptedAnswers);
    const normStudent = normalizeTranslationForExactMatchServer(studentAnswer);
    const exactHit = !forceAi && Boolean(normStudent) && variants.some((v) => normalizeTranslationForExactMatchServer(v) === normStudent);

    let grading;
    let aiUnavailable = false;
    let warning = '';
    const now = new Date().toISOString();

    if (exactHit) {
      grading = {
        verdict: 'correct',
        scorePct: 100,
        isCorrect: true,
        gradingSource: 'exact_match',
        aiFeedback: isQuestionFromAnswer
          ? 'Exact match with the expected question!'
          : isDescribePicture
          ? 'Exact match with the model sentence!'
          : 'Exact match with the reference translation!',
        aiSuggestion: '',
        aiGradedAt: ''
      };
    } else {
      const aiRes = await gradeSentenceTranslationWithGeminiServer({
        exerciseType,
        sourceSentence,
        referenceAnswer,
        acceptedAnswers,
        hint,
        imageUrl,
        targetLanguage,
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

    let savedSubmission = null;
    const authUser = resolveOptionalAuthUserServer(req);
    const lessonId = String(body.lessonId || '').trim().slice(0, 120);
    const exerciseId = String(body.exerciseId || '').trim().slice(0, 160);

    if (authUser && lessonId && exerciseId) {
      const callerUid = String(authUser.uid || '').trim();
      const callerName = String(authUser.username || authUser.displayName || authUser.email || 'Student').trim().slice(0, 100);
      const exerciseSource = String(body.exerciseSource || 'standard').trim().toLowerCase() === 'extra' ? 'extra' : 'standard';
      const classesStore = readClassesStore();
      const studentBatches = Object.values(classesStore.batches || {}).filter((b) => b && Array.isArray(b.studentUids) && b.studentUids.includes(callerUid));
      let batchId = '';
      if (exerciseSource === 'extra') {
        const exStore = readExtraExercisesStore();
        const extraRec = exStore.exercises?.[exerciseId];
        batchId = extraRec ? String(extraRec.batchId || '') : '';
      } else {
        const matched = studentBatches.find((b) => b.lessonId && isSameExLessonIdServer(b.lessonId, lessonId)) || studentBatches[0] || null;
        batchId = matched ? String(matched.batchId || '') : '';
      }
      const deterministicId = `exsub_${callerUid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}_${normExLessonKeyServer(lessonId).slice(0, 32)}_${exerciseSource}_${exerciseId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)}`;
      const subStore = readExerciseSubmissionsStore();
      const prev = subStore.submissions?.[deterministicId];
      const autoScore = grading.scorePct !== null ? Math.round((grading.scorePct / 100) * maxPoints * 10) / 10 : 0;
      savedSubmission = {
        id: deterministicId,
        studentUid: callerUid,
        studentName: callerName,
        batchId,
        lessonId,
        lessonTitle: String(body.lessonTitle || '').trim().slice(0, 200),
        exerciseSource,
        exerciseId,
        skill: 'writing',
        exerciseType,
        questionSnapshot: sourceSentence.slice(0, 800),
        imageUrl: imageUrl || String(prev?.imageUrl || ''),
        referenceAnswer: variants[0] || referenceAnswer,
        acceptedAnswers: variants.slice(1).join(' | '),
        studentAnswer,
        selectedOption: '',
        pronunciationScore: null,
        isCorrect: grading.isCorrect,
        autoScore,
        maxPoints,
        isOpenAnswer: false,
        status: aiUnavailable ? 'pending_review' : 'auto_graded',
        verdict: grading.verdict,
        scorePct: grading.scorePct,
        gradingSource: grading.gradingSource,
        aiVerdict: grading.gradingSource === 'ai_graded' ? grading.verdict : '',
        aiScorePct: grading.gradingSource === 'ai_graded' ? grading.scorePct : null,
        aiFeedback: grading.aiFeedback,
        aiSuggestion: grading.aiSuggestion,
        aiGradedAt: grading.aiGradedAt,
        teacherScore: null,
        teacherFeedback: '',
        gradedByUid: '',
        gradedByName: '',
        gradedAt: '',
        submittedAt: prev?.submittedAt || now,
        updatedAt: now
      };
      subStore.submissions[deterministicId] = savedSubmission;
      writeExerciseSubmissionsStore(subStore);
    }

    return res.json({
      success: true,
      grading,
      submission: savedSubmission,
      aiUnavailable,
      warning
    });
  } catch (err) {
    console.error('POST /api/exercises/grade-translation error:', err);
    return res.status(500).json({ success: false, error: 'Failed to grade translation.' });
  }
});

// --- Speaking Exercise: Make Sentences With Target Words (Audio Archive + Gemini Multimodal Grading) ---
function parseSpeakingTargetWordsServer(raw) {
  return String(raw || '')
    .split(/[,，、;/|\n]+/)
    .map((w) => w.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function normalizeSpeakingAudioMimeServer(rawMime) {
  const clean = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (clean === 'audio/webm' || clean === 'video/webm') return { mimeType: 'audio/webm', ext: 'webm' };
  if (clean === 'audio/ogg' || clean === 'audio/opus') return { mimeType: 'audio/ogg', ext: 'ogg' };
  if (clean === 'audio/mp4' || clean === 'audio/m4a' || clean === 'audio/x-m4a' || clean === 'audio/aac') {
    return { mimeType: 'audio/mp4', ext: 'm4a' };
  }
  if (clean === 'audio/wav' || clean === 'audio/x-wav' || clean === 'audio/wave') return { mimeType: 'audio/wav', ext: 'wav' };
  if (clean === 'audio/mpeg' || clean === 'audio/mp3') return { mimeType: 'audio/mp3', ext: 'mp3' };
  return { mimeType: 'audio/webm', ext: 'webm' };
}

function decodeBase64AudioPayloadServer(rawAudioBase64, rawMimeType) {
  let mime = String(rawMimeType || '').trim();
  let b64 = String(rawAudioBase64 || '').trim();
  const dataMatch = b64.match(/^data:([^;,\s]+)(?:;[^,]*)?,([\s\S]+)$/i);
  if (dataMatch) {
    if (!mime) mime = dataMatch[1];
    b64 = dataMatch[2];
  }
  b64 = b64.replace(/\s+/g, '');
  if (!b64) return { ok: false, error: 'Recorded audio is empty.' };
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) return { ok: false, error: 'Could not decode recorded audio.' };
  if (buf.length > 10 * 1024 * 1024) {
    return { ok: false, error: 'Recording is too large (max 10 MB). Please record a shorter sentence.' };
  }
  const norm = normalizeSpeakingAudioMimeServer(mime);
  return { ok: true, buffer: buf, base64: buf.toString('base64'), mimeType: norm.mimeType, ext: norm.ext };
}

function saveStudentSpeakingAudioFileServer(audioBuf, ext, studentTag) {
  const safeTag = String(studentTag || 'anon').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 28) || 'anon';
  const fileName = `speak-${safeTag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.${ext || 'webm'}`;
  const targetDir = UPLOAD_SUBDIRS.audio;
  fs.mkdirSync(targetDir, { recursive: true });
  const absPath = path.join(targetDir, fileName);
  fs.writeFileSync(absPath, audioBuf);
  return `assets/uploads/audio/${fileName}`;
}

async function loadSpeakingAudioBytesForGeminiServer(rawAudioUrl) {
  const clean = String(rawAudioUrl || '').trim();
  if (!clean) return null;
  if (clean.startsWith('data:')) {
    const decoded = decodeBase64AudioPayloadServer(clean, '');
    return decoded.ok ? { type: 'audio', mime_type: decoded.mimeType, data: decoded.base64 } : null;
  }
  const relClean = clean.replace(/^\/+/, '').split('?')[0];
  if (relClean.startsWith('assets/')) {
    const safeRoot = path.resolve(__dirname, 'assets');
    const absPath = path.resolve(__dirname, relClean);
    if (absPath.startsWith(safeRoot) && fs.existsSync(absPath)) {
      try {
        const stat = fs.statSync(absPath);
        if (stat.isFile() && stat.size > 0 && stat.size <= 10 * 1024 * 1024) {
          const buf = fs.readFileSync(absPath);
          const ext = path.extname(absPath).toLowerCase();
          const mimeGuess =
            ext === '.m4a' || ext === '.mp4' ? 'audio/mp4' : ext === '.ogg' ? 'audio/ogg' : ext === '.wav' ? 'audio/wav' : ext === '.mp3' ? 'audio/mp3' : 'audio/webm';
          return { type: 'audio', mime_type: mimeGuess, data: buf.toString('base64') };
        }
      } catch (_) {}
    }
  }
  if (/^https?:\/\//i.test(clean)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      const resp = await fetch(clean, { signal: controller.signal });
      clearTimeout(timer);
      if (resp.ok) {
        const arr = await resp.arrayBuffer();
        if (arr.byteLength > 0 && arr.byteLength <= 10 * 1024 * 1024) {
          const norm = normalizeSpeakingAudioMimeServer(resp.headers.get('content-type') || '');
          return { type: 'audio', mime_type: norm.mimeType, data: Buffer.from(arr).toString('base64') };
        }
      }
    } catch (_) {}
  }
  return null;
}

async function gradeSpeakingSentenceWithGeminiServer({
  targetWordsText,
  sampleSentence,
  tip,
  targetLanguage,
  audioBase64,
  audioMimeType,
  studentAudioUrl
}) {
  const ai = getTeacherGeminiClient();
  const audioAi = getTeacherGeminiAudioClient();
  if (!ai || !audioAi) {
    return {
      ok: false,
      aiUnavailable: true,
      httpStatus: 503,
      error: 'AI grading is temporarily unavailable. Your recording has been saved for teacher review.'
    };
  }

  let audioPart = null;
  if (audioBase64) {
    const norm = normalizeSpeakingAudioMimeServer(audioMimeType);
    audioPart = { type: 'audio', mime_type: norm.mimeType, data: String(audioBase64).replace(/\s+/g, '') };
  } else if (studentAudioUrl) {
    audioPart = await loadSpeakingAudioBytesForGeminiServer(studentAudioUrl);
  }
  if (!audioPart) {
    return {
      ok: false,
      aiUnavailable: true,
      httpStatus: 400,
      error: 'Recorded audio could not be loaded for AI grading.'
    };
  }

  const targetWords = parseSpeakingTargetWordsServer(targetWordsText);
  const inferredChinese = String(targetLanguage || '').toLowerCase() === 'chinese' || /[\u4e00-\u9fa5]/.test(String(targetWordsText || ''));
  const langLabel = inferredChinese ? 'Mandarin Chinese' : 'English';

  // Stage 1: Blind speech-to-text via gemini-3.5-transcribe (v1beta) with NO target words or sample sentence
  // so silent or off-topic recordings cannot trigger hallucinated sentences.
  let verifiedTranscript = '';
  try {
    const sttInteraction = await audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        audioPart,
        { type: 'text', text: 'Transcribe this audio verbatim. Return empty text if silent or no speech.' }
      ],
      store: false
    });
    verifiedTranscript = String(sttInteraction?.output_text || extractGeminiInteractionTextServer(sttInteraction) || '')
      .trim()
      .slice(0, 2000);
  } catch (sttErr) {
    const mapped = mapGeminiErrorResponse(sttErr);
    console.warn('Gemini speaking transcription error:', mapped.error || sttErr?.message);
    return {
      ok: false,
      aiUnavailable: true,
      httpStatus: mapped.httpStatus || 502,
      error: mapped.error || 'AI transcription service is temporarily unavailable.'
    };
  }

  if (!verifiedTranscript) {
    return {
      ok: true,
      transcript: '',
      usedWords: [],
      missingWords: targetWords.slice(0, 20),
      verdict: 'incorrect',
      scorePct: 0,
      isCorrect: false,
      gradingSource: 'ai_graded',
      aiFeedback: 'No clear speech was detected in the recording. Please record your sentence clearly and try again.',
      aiSuggestion: String(sampleSentence || '').trim().slice(0, 600)
    };
  }

  // Stage 2: Grade the verified spoken transcript against required target words & language grammar
  const speakingSchema = {
    type: 'object',
    properties: {
      usedWords: {
        type: 'array',
        items: { type: 'string' },
        description: 'Target words from the prompt that appear in the transcript (accepting natural grammar inflections like sang/singing for sing).'
      },
      missingWords: {
        type: 'array',
        items: { type: 'string' },
        description: 'Target words from the prompt that are missing or misused in the transcript.'
      },
      verdict: {
        type: 'string',
        enum: ['correct', 'partially_correct', 'incorrect'],
        description: 'correct if the spoken transcript forms natural, clear sentence(s) using ALL required target word(s); partially_correct if some words are missing or there are grammar errors; incorrect if unrelated or unusable.'
      },
      scorePct: {
        type: 'integer',
        description: 'Percentage score from 0 to 100 evaluating word usage, grammar, and naturalness.'
      },
      feedback: {
        type: 'string',
        description: 'Concise, encouraging 1-2 sentence explanation covering word usage and grammar.'
      },
      suggestedSentence: {
        type: 'string',
        description: `A natural, grammatically correct ${langLabel} sentence using the target word(s) (or empty string if the student already spoke a great sentence).`
      }
    },
    required: ['usedWords', 'missingWords', 'verdict', 'scorePct', 'feedback', 'suggestedSentence']
  };

  const systemInstruction = [
    `You are a fair, supportive language teacher grading a "Make sentences with the following words" ${langLabel} speaking exercise.`,
    'You are given the exact verbatim transcript from speech recognition of the student recording.',
    '1. Check whether the student used EVERY required target word from the prompt (accepting valid grammatical inflections in English, e.g. "sing / sang / singing / sings", or natural usage in Chinese).',
    '2. Evaluate grammar, sentence completeness, and naturalness of what the student actually said.',
    'Award "correct" (85-100%) ONLY when ALL required target words are used naturally in grammatically sound sentence(s).',
    'Award "partially_correct" (35-84%) when the student makes a genuine attempt but misses some target words or has noticeable grammar errors.',
    'Award "incorrect" (0-34%) when the transcript is off-topic, nonsensical, or does not use the target word(s).',
    'Keep feedback encouraging and concise (1-2 sentences) in plain English.'
  ].join('\n');

  const promptText = [
    `Target Language: ${langLabel}`,
    `Required Target Word(s): ${targetWords.length ? targetWords.join(', ') : String(targetWordsText || '').trim()}`,
    `Student Spoken Transcript: "${verifiedTranscript}"`,
    tip ? `Optional Instructor Tip: ${tip}` : '',
    'Grade the student spoken transcript strictly against the required target word(s) and return the JSON.'
  ]
    .filter(Boolean)
    .join('\n');

  try {
    let interaction = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        interaction = await ai.interactions.create({
          model: 'gemini-helium',
          input: [{ type: 'text', text: promptText }],
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: speakingSchema
          }
        });
        break;
      } catch (err) {
        lastErr = err;
        const status = Number(err?.status || err?.code || 0);
        const msg = String(err?.message || '');
        if (status === 402 || /prepayment credits|billing account/i.test(msg) || (status >= 400 && status < 500 && status !== 429)) {
          throw err;
        }
        if (attempt === 0) await new Promise((r) => setTimeout(r, 700));
      }
    }
    if (!interaction) throw lastErr || new Error('Empty response from Gemini Interactions API.');

    const parsed = parseAiJsonSafely(extractGeminiInteractionTextServer(interaction));
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Could not parse AI speaking grading JSON response.');
    }
    const normalized = normalizeTranslationVerdictServer(parsed.verdict, parsed.scorePct);
    const usedWords = Array.isArray(parsed.usedWords)
      ? parsed.usedWords.map((w) => String(w || '').trim()).filter(Boolean).slice(0, 20)
      : [];
    const missingWords = Array.isArray(parsed.missingWords)
      ? parsed.missingWords.map((w) => String(w || '').trim()).filter(Boolean).slice(0, 20)
      : [];
    return {
      ok: true,
      transcript: verifiedTranscript,
      usedWords,
      missingWords,
      verdict: normalized.verdict,
      scorePct: normalized.scorePct,
      isCorrect: normalized.verdict === 'correct',
      gradingSource: 'ai_graded',
      aiFeedback:
        String(parsed.feedback || '').trim().slice(0, 1200) ||
        (normalized.verdict === 'correct'
          ? 'Great spoken sentence using the target words!'
          : 'Try including all target words clearly in a complete sentence.'),
      aiSuggestion: String(parsed.suggestedSentence || '').trim().slice(0, 600)
    };
  } catch (err) {
    const mapped = mapGeminiErrorResponse(err);
    console.warn('Gemini speaking grading error:', mapped.error || err?.message);
    return {
      ok: false,
      aiUnavailable: true,
      httpStatus: mapped.httpStatus || 502,
      error: mapped.error || 'AI grading service is temporarily unavailable.'
    };
  }
}

app.post('/api/exercises/grade-speaking', jsonParser, async (req, res) => {
  try {
    const body = req.body || {};
    const targetWordsText = String(body.targetWords || body.sourceSentence || body.question || '').trim().slice(0, 1200);
    const sampleSentence = String(body.sampleSentence || body.referenceAnswer || body.answer || '').trim().slice(0, 1000);
    const tip = String(body.tip || body.explanation || body.hint || '').trim().slice(0, 800);
    const targetLanguage = String(body.targetLanguage || '').trim().toLowerCase().slice(0, 32);
    const maxPointsRaw = Number(body.maxPoints ?? 100);
    const maxPoints = Number.isFinite(maxPointsRaw) && maxPointsRaw > 0 ? Math.min(1000, Math.round(maxPointsRaw * 10) / 10) : 100;

    if (!targetWordsText) {
      return res.status(400).json({ success: false, error: 'Target word(s) are not configured for this speaking exercise.' });
    }
    const decoded = decodeBase64AudioPayloadServer(body.audioBase64, body.audioMimeType);
    if (!decoded.ok) {
      return res.status(400).json({ success: false, error: decoded.error || 'Please record your spoken sentence first.' });
    }

    const authUser = resolveOptionalAuthUserServer(req);
    const studentTag = authUser?.uid || 'guest';
    let studentAudioUrl = '';
    try {
      studentAudioUrl = saveStudentSpeakingAudioFileServer(decoded.buffer, decoded.ext, studentTag);
    } catch (saveErr) {
      console.warn('Could not persist student speaking audio file:', saveErr?.message);
    }

    const now = new Date().toISOString();
    const aiRes = await gradeSpeakingSentenceWithGeminiServer({
      targetWordsText,
      sampleSentence,
      tip,
      targetLanguage,
      audioBase64: decoded.base64,
      audioMimeType: decoded.mimeType,
      studentAudioUrl
    });

    let grading;
    let aiUnavailable = false;
    let warning = '';
    if (aiRes.ok) {
      grading = {
        transcript: aiRes.transcript,
        usedWords: aiRes.usedWords,
        missingWords: aiRes.missingWords,
        verdict: aiRes.verdict,
        scorePct: aiRes.scorePct,
        isCorrect: aiRes.isCorrect,
        gradingSource: 'ai_graded',
        aiFeedback: aiRes.aiFeedback,
        aiSuggestion: aiRes.aiSuggestion,
        aiGradedAt: now,
        studentAudioUrl
      };
    } else {
      aiUnavailable = true;
      warning = aiRes.error || 'AI grading is temporarily unavailable. Your recording has been saved for teacher review.';
      grading = {
        transcript: '',
        usedWords: [],
        missingWords: [],
        verdict: 'pending',
        scorePct: null,
        isCorrect: null,
        gradingSource: 'pending_teacher',
        aiFeedback: '',
        aiSuggestion: '',
        aiGradedAt: '',
        studentAudioUrl
      };
    }

    let savedSubmission = null;
    const lessonId = String(body.lessonId || '').trim().slice(0, 120);
    const exerciseId = String(body.exerciseId || '').trim().slice(0, 160);

    if (authUser && lessonId && exerciseId) {
      const callerUid = String(authUser.uid || '').trim();
      const callerName = String(authUser.username || authUser.displayName || authUser.email || 'Student').trim().slice(0, 100);
      const exerciseSource = String(body.exerciseSource || 'standard').trim().toLowerCase() === 'extra' ? 'extra' : 'standard';
      const classesStore = readClassesStore();
      const studentBatches = Object.values(classesStore.batches || {}).filter((b) => b && Array.isArray(b.studentUids) && b.studentUids.includes(callerUid));
      let batchId = '';
      if (exerciseSource === 'extra') {
        const exStore = readExtraExercisesStore();
        const extraRec = exStore.exercises?.[exerciseId];
        batchId = extraRec ? String(extraRec.batchId || '') : '';
      } else {
        const matched = studentBatches.find((b) => b.lessonId && isSameExLessonIdServer(b.lessonId, lessonId)) || studentBatches[0] || null;
        batchId = matched ? String(matched.batchId || '') : '';
      }
      const deterministicId = `exsub_${callerUid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}_${normExLessonKeyServer(lessonId).slice(0, 32)}_${exerciseSource}_${exerciseId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)}`;
      const subStore = readExerciseSubmissionsStore();
      const prev = subStore.submissions?.[deterministicId];
      const autoScore = grading.scorePct !== null ? Math.round((grading.scorePct / 100) * maxPoints * 10) / 10 : 0;
      savedSubmission = {
        id: deterministicId,
        studentUid: callerUid,
        studentName: callerName,
        batchId,
        lessonId,
        lessonTitle: String(body.lessonTitle || '').trim().slice(0, 200),
        exerciseSource,
        exerciseId,
        skill: 'speaking',
        exerciseType: 'speak-make-sentence',
        questionSnapshot: targetWordsText.slice(0, 800),
        studentAudioUrl: studentAudioUrl || String(prev?.studentAudioUrl || ''),
        referenceAnswer: sampleSentence,
        acceptedAnswers: '',
        studentAnswer: grading.transcript || (studentAudioUrl ? '[Audio recording submitted]' : ''),
        selectedOption: '',
        pronunciationScore: grading.scorePct,
        usedWords: grading.usedWords,
        missingWords: grading.missingWords,
        isCorrect: grading.isCorrect,
        autoScore,
        maxPoints,
        isOpenAnswer: false,
        status: aiUnavailable ? 'pending_review' : 'auto_graded',
        verdict: grading.verdict,
        scorePct: grading.scorePct,
        gradingSource: grading.gradingSource,
        aiVerdict: grading.gradingSource === 'ai_graded' ? grading.verdict : '',
        aiScorePct: grading.gradingSource === 'ai_graded' ? grading.scorePct : null,
        aiFeedback: grading.aiFeedback,
        aiSuggestion: grading.aiSuggestion,
        aiGradedAt: grading.aiGradedAt,
        teacherScore: null,
        teacherFeedback: '',
        gradedByUid: '',
        gradedByName: '',
        gradedAt: '',
        submittedAt: prev?.submittedAt || now,
        updatedAt: now
      };
      subStore.submissions[deterministicId] = savedSubmission;
      writeExerciseSubmissionsStore(subStore);
    }

    return res.json({
      success: true,
      grading,
      submission: savedSubmission,
      studentAudioUrl,
      aiUnavailable,
      warning
    });
  } catch (err) {
    console.error('POST /api/exercises/grade-speaking error:', err);
    return res.status(500).json({ success: false, error: 'Failed to grade speaking recording.' });
  }
});

app.post('/api/teacher/student-answers/:id/ai-grade', requireTeacherOrAdminToken, jsonParser, async (req, res) => {
  try {
    const callerRole = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const callerUid = String(req.authUser?.uid || '').trim();
    const subId = String(req.params.id || '').trim();
    const subStore = readExerciseSubmissionsStore();
    const existing = subStore.submissions?.[subId];
    if (!existing) return res.status(404).json({ success: false, error: 'Student answer submission not found.' });
    if (callerRole !== 'admin') {
      const classesStore = readClassesStore();
      const teacherBatches = Object.values(classesStore.batches || {}).filter((b) => b && String(b.teacherUid || '').trim() === callerUid);
      const allowed = teacherBatches.some(
        (b) => String(b.batchId) === String(existing.batchId) || (Array.isArray(b.studentUids) && b.studentUids.includes(existing.studentUid))
      );
      if (!allowed) return res.status(403).json({ success: false, error: 'You can only grade answers for students in your assigned batches.' });
    }

    const isSpeakMakeSentence = String(existing.exerciseType || '').toLowerCase() === 'speak-make-sentence';
    const referenceAnswer = String(req.body?.referenceAnswer ?? existing.referenceAnswer ?? '').trim();
    const acceptedAnswers = String(req.body?.acceptedAnswers ?? existing.acceptedAnswers ?? '').trim();

    const aiRes = isSpeakMakeSentence
      ? await gradeSpeakingSentenceWithGeminiServer({
          targetWordsText: existing.questionSnapshot || '',
          sampleSentence: referenceAnswer,
          tip: String(req.body?.hint || '').trim(),
          targetLanguage: String(req.body?.targetLanguage || '').trim(),
          studentAudioUrl: String(req.body?.studentAudioUrl ?? existing.studentAudioUrl ?? '').trim()
        })
      : await gradeSentenceTranslationWithGeminiServer({
          exerciseType: existing.exerciseType || 'sentence-translate',
          sourceSentence: existing.questionSnapshot || '',
          referenceAnswer,
          acceptedAnswers,
          hint: String(req.body?.hint || '').trim(),
          imageUrl: String(req.body?.imageUrl ?? existing.imageUrl ?? '').trim(),
          studentAnswer: existing.studentAnswer || ''
        });

    if (!aiRes.ok) {
      return res.status(aiRes.httpStatus || 503).json({
        success: false,
        error: aiRes.error || 'AI grading service is unavailable.'
      });
    }

    const maxPts = Number(existing.maxPoints) > 0 ? Number(existing.maxPoints) : 100;
    const aiPoints = Math.round((aiRes.scorePct / 100) * maxPts * 10) / 10;
    const now = new Date().toISOString();
    const updated = {
      ...existing,
      referenceAnswer: referenceAnswer || existing.referenceAnswer || '',
      acceptedAnswers: acceptedAnswers || existing.acceptedAnswers || '',
      studentAnswer: isSpeakMakeSentence && aiRes.transcript ? aiRes.transcript : existing.studentAnswer,
      usedWords: isSpeakMakeSentence ? (aiRes.usedWords || []) : existing.usedWords,
      missingWords: isSpeakMakeSentence ? (aiRes.missingWords || []) : existing.missingWords,
      pronunciationScore: isSpeakMakeSentence ? aiRes.scorePct : existing.pronunciationScore,
      status: 'auto_graded',
      verdict: aiRes.verdict,
      scorePct: aiRes.scorePct,
      isCorrect: aiRes.isCorrect,
      autoScore: aiPoints,
      gradingSource: 'ai_override',
      aiVerdict: aiRes.verdict,
      aiScorePct: aiRes.scorePct,
      aiFeedback: aiRes.aiFeedback,
      aiSuggestion: aiRes.aiSuggestion,
      aiGradedAt: now,
      teacherScore: null,
      gradedByUid: '',
      gradedByName: '',
      gradedAt: '',
      updatedAt: now
    };
    subStore.submissions[subId] = updated;
    writeExerciseSubmissionsStore(subStore);
    return res.json({ success: true, submission: updated, grading: aiRes });
  } catch (err) {
    console.error('POST /api/teacher/student-answers/:id/ai-grade error:', err);
    return res.status(500).json({ success: false, error: 'Failed to run AI grading.' });
  }
});

// --- Student & Public Mock Exam APIs ---
app.get('/api/mock-exams', (req, res) => {
  try {
    const courseQuery = String(req.query.course || '').trim();
    const courseSlugFilter = courseQuery ? courseSlugServer(courseQuery) : '';
    const authUser = resolveOptionalAuthUserServer(req);
    const authStore = readAuthStore();
    const allVisible = readMockExamsFile().filter((ex) => ex.showInLessonPage === true);

    const byCourse = {};
    const courses = [];
    const seenCourse = new Set();
    for (const ex of allVisible) {
      const slug = courseSlugServer(ex.course);
      byCourse[slug] = (byCourse[slug] || 0) + 1;
      byCourse[ex.course] = (byCourse[ex.course] || 0) + 1;
      if (slug && !seenCourse.has(slug)) {
        seenCourse.add(slug);
        courses.push({ name: ex.course, slug, count: 0 });
      }
    }
    courses.forEach((c) => {
      c.count = byCourse[c.slug] || 0;
    });

    const filtered = courseSlugFilter
      ? allVisible.filter((ex) => courseSlugServer(ex.course) === courseSlugFilter)
      : allVisible;

    const studentAttempts = authUser
      ? readMockExamAttemptsFile().filter((a) => a.studentUid === authUser.uid)
      : [];

    const exams = filtered.map((ex) => {
      const eligibility = evaluateMockExamAccessServer(ex, authUser, authStore);
      return summarizeMockExamForStudentServer(ex, eligibility, studentAttempts);
    });

    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      success: true,
      exams,
      courses,
      byCourse
    });
  } catch (err) {
    console.error('GET /api/mock-exams error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load mock exams.' });
  }
});

app.get('/api/mock-exams/:examId/take', requireAuthToken, (req, res) => {
  try {
    const examId = String(req.params.examId || '').trim();
    const exams = readMockExamsFile();
    const exam = exams.find((ex) => ex.id === examId);
    if (!exam) {
      return res.status(404).json({ success: false, error: 'Mock exam not found.' });
    }
    const role = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const isStaff = role === 'admin' || role === 'teacher';
    if (!exam.showInLessonPage && !isStaff) {
      return res.status(403).json({ success: false, error: 'This mock exam is not currently published for students.' });
    }
    const authStore = readAuthStore();
    const eligibility = evaluateMockExamAccessServer(exam, req.authUser, authStore);
    if (!eligibility.eligible) {
      return res.status(403).json({
        success: false,
        code: eligibility.reasonCode,
        error: eligibility.reason
      });
    }

    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      success: true,
      exam: stripMockExamAnswerKeysServer(exam),
      serverNow: new Date().toISOString()
    });
  } catch (err) {
    console.error('GET /api/mock-exams/:examId/take error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load mock exam paper.' });
  }
});

app.post('/api/mock-exams/:examId/submit', requireAuthToken, jsonParser, async (req, res) => {
  try {
    const examId = String(req.params.examId || '').trim();
    const exams = readMockExamsFile();
    const exam = exams.find((ex) => ex.id === examId);
    if (!exam) {
      return res.status(404).json({ success: false, error: 'Mock exam not found.' });
    }
    const role = normalizeServerRole(req.authUser?.role, req.authUser?.email);
    const isStaff = role === 'admin' || role === 'teacher';
    if (!exam.showInLessonPage && !isStaff) {
      return res.status(403).json({ success: false, error: 'This mock exam is not currently open for submissions.' });
    }
    const authStore = readAuthStore();
    const eligibility = evaluateMockExamAccessServer(exam, req.authUser, authStore);
    if (!eligibility.eligible) {
      return res.status(403).json({
        success: false,
        code: eligibility.reasonCode,
        error: eligibility.reason
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const answers = body.answers && typeof body.answers === 'object' ? body.answers : {};
    const nowIso = new Date().toISOString();
    const startedAtRaw = String(body.startedAt || '').trim();
    const startedMs = Date.parse(startedAtRaw);
    const maxAllowedSec = Math.max(60, exam.durationMinutes * 60);
    let elapsedSeconds = Number.isFinite(startedMs)
      ? Math.max(1, Math.round((Date.now() - startedMs) / 1000))
      : Math.max(1, Math.round(Number(body.elapsedSeconds) || 1));
    const autoSubmitted = Boolean(body.autoSubmitted) || elapsedSeconds >= maxAllowedSec;
    elapsedSeconds = Math.min(elapsedSeconds, maxAllowedSec);

    const grading = await gradeMockExamSubmissionServer(exam, answers);
    const emailPrefix = String(req.authUser?.email || '').includes('@')
      ? String(req.authUser.email).split('@')[0]
      : '';
    const attempt = recalculateAttemptSummaryServer({
      id: `att_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      examId: exam.id,
      examTitle: exam.title,
      course: exam.course,
      studentUid: String(req.authUser?.uid || ''),
      studentName: String(req.authUser?.username || emailPrefix || 'Student').trim().slice(0, 100),
      studentEmail: String(req.authUser?.email || '').trim().slice(0, 160),
      startedAt: Number.isFinite(startedMs) ? new Date(startedMs).toISOString() : nowIso,
      submittedAt: nowIso,
      elapsedSeconds,
      durationMinutes: exam.durationMinutes,
      autoSubmitted,
      passScorePercent: exam.passScorePercent,
      answers,
      grading,
      gradedByUid: '',
      gradedByName: '',
      gradedAt: ''
    });

    const existing = readMockExamAttemptsFile();
    existing.unshift(attempt);
    const { serialized } = writeMockExamAttemptsFile(existing);
    commitBufferToGitHubNode('data/mock-exam-attempts.json', Buffer.from(serialized, 'utf8'), `Submit mock exam attempt: ${exam.title}`).catch(() => {});

    return res.status(201).json({ success: true, attempt });
  } catch (err) {
    console.error('POST /api/mock-exams/:examId/submit error:', err);
    return res.status(500).json({ success: false, error: 'Could not grade and save your mock exam right now.' });
  }
});

app.get('/api/my-mock-exam-attempts', requireAuthToken, (req, res) => {
  try {
    const examIdFilter = String(req.query.examId || '').trim();
    const uid = String(req.authUser?.uid || '');
    let attempts = readMockExamAttemptsFile().filter((a) => a.studentUid === uid);
    if (examIdFilter) {
      attempts = attempts.filter((a) => a.examId === examIdFilter);
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, attempts });
  } catch (err) {
    console.error('GET /api/my-mock-exam-attempts error:', err);
    return res.status(500).json({ success: false, error: 'Failed to load your exam attempts.' });
  }
});

const CLEAN_PAGE_ROUTES = {
  '/story': 'story.html',
  '/admin': 'admin.html',
  '/teacher': 'teacher.html',
  '/subjects': 'subjects.html',
  '/lessons': 'lessons.html',
  '/reels': 'reels.html',
  '/games': 'games.html',
  '/mock-exam': 'mock-exam.html',
  '/mock-exams': 'mock-exam.html'
};

// Redirect trailing-slash clean page URLs (e.g. /admin/ -> /admin) so relative script/asset URLs resolve from root
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    const rawPath = String(req.path || '');
    if (rawPath.length > 1 && rawPath.endsWith('/')) {
      const stripped = rawPath.replace(/\/+$/, '');
      if (Object.prototype.hasOwnProperty.call(CLEAN_PAGE_ROUTES, stripped)) {
        const qsIdx = req.originalUrl.indexOf('?');
        const qs = qsIdx >= 0 ? req.originalUrl.slice(qsIdx) : '';
        return res.redirect(302, stripped + qs);
      }
    }
  }
  next();
});

// Serve static files from /audio directly mapped to assets/audio (for /audio/q01.mp3 style paths)
app.use(
  '/audio',
  express.static(path.join(__dirname, 'assets', 'audio'), {
    setHeaders(res) {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    }
  })
);

// Self-healing Firebase browser bundle builder: ensures /vendor/firebase-app.js always
// matches the exact content of src/firebase/client.ts (by SHA-256 digest, never trusting
// filesystem mtime alone) even if static disk snapshots revert between restarts.
let liveFirebaseBundleCache = null;
let liveFirebaseBundleSrcHash = '';

function getFreshFirebaseClientBundle() {
  const srcPath = path.join(__dirname, 'src', 'firebase', 'client.ts');
  const outPath = path.join(__dirname, 'vendor', 'firebase-app.js');
  try {
    const srcText = fs.existsSync(srcPath) ? fs.readFileSync(srcPath, 'utf8') : '';
    const srcHash = srcText
      ? crypto.createHash('sha256').update(srcText, 'utf8').digest('hex').slice(0, 16)
      : '';
    const hashBanner = srcHash ? `/* LP_CLIENT_SRC_SHA256:${srcHash} */\n` : '';

    if (liveFirebaseBundleCache && srcHash && liveFirebaseBundleSrcHash === srcHash) {
      return liveFirebaseBundleCache;
    }

    const outExists = fs.existsSync(outPath);
    const diskText = outExists ? fs.readFileSync(outPath, 'utf8') : '';
    const diskFresh =
      diskText.length > 0 &&
      (!srcHash || diskText.startsWith(hashBanner)) &&
      diskText.includes('verifyEmailRegistration') &&
      diskText.includes('resendVerificationEmail') &&
      diskText.includes('requiresEmailVerification') &&
      diskText.includes('connectGmailSender') &&
      diskText.includes('getGmailSenderStatus') &&
      diskText.includes('sendWelcomeEmailViaGmail');
    if (diskFresh) {
      liveFirebaseBundleCache = Buffer.from(diskText, 'utf8');
      liveFirebaseBundleSrcHash = srcHash;
      return liveFirebaseBundleCache;
    }

    if (srcText) {
      let esbuild = null;
      try {
        esbuild = require('esbuild');
      } catch (_) {
        esbuild = null;
      }
      if (esbuild) {
        const result = esbuild.buildSync({
          entryPoints: [srcPath],
          bundle: true,
          format: 'iife',
          minify: true,
          write: false
        });
        const compiledText = result?.outputFiles?.[0]?.text || '';
        if (compiledText && compiledText.includes('verifyEmailRegistration')) {
          const stampedText = `${hashBanner}${compiledText}`;
          liveFirebaseBundleCache = Buffer.from(stampedText, 'utf8');
          liveFirebaseBundleSrcHash = srcHash;
          try {
            const tmpOut = `${outPath}.tmp.${Date.now()}`;
            fs.writeFileSync(tmpOut, liveFirebaseBundleCache);
            fs.renameSync(tmpOut, outPath);
          } catch (_) {}
          return liveFirebaseBundleCache;
        }
      }
    }
    if (diskText) {
      liveFirebaseBundleCache = Buffer.from(diskText, 'utf8');
      liveFirebaseBundleSrcHash = srcHash;
      return liveFirebaseBundleCache;
    }
  } catch (err) {
    console.warn('Could not rebuild Firebase client bundle on demand:', err?.message || err);
  }
  return liveFirebaseBundleCache;
}

// Pre-heal vendor/firebase-app.js immediately on server boot so stale snapshots never persist on disk
getFreshFirebaseClientBundle();

app.get('/vendor/firebase-app.js', (req, res, next) => {
  const buf = getFreshFirebaseClientBundle();
  if (!buf) return next();
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.send(buf);
});

// Serve local assets/documents uploads if present, otherwise redirect to external static hosting
app.get('/assets/documents/:filename', (req, res, next) => {
  const safeName = path.basename(String(req.params.filename || ''));
  if (!safeName || safeName !== req.params.filename) return next();
  const localPath = path.join(__dirname, 'assets', 'documents', safeName);
  if (fs.existsSync(localPath)) return next();
  const base = String(NODE_GITHUB_PUBLIC_BASE_URL || 'https://www.jiede-edu.com').replace(/\/+$/, '');
  return res.redirect(302, `${base}/assets/documents/${encodeURIComponent(safeName)}`);
});

// Serve static files from root directory (no-cache on code/markup + CORP cross-origin for uploads)
app.use(
  express.static(__dirname, {
    setHeaders(res, filePath) {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      if (/\.mjs$/i.test(filePath)) {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      }
      if (/\.(js|mjs|css|html)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      }
    }
  })
);

// Route handlers for convenient navigation
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

for (const [routePath, fileName] of Object.entries(CLEAN_PAGE_ROUTES)) {
  app.get(routePath, (req, res) => {
    res.sendFile(path.join(__dirname, fileName));
  });
}

// Never return Express's HTML 404 page for /api/* or missing JS/MJS/JSON/static assets
app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, success: false, error: 'Not found' });
});

app.use((req, res) => {
  res.status(404).type('text/plain').send('Not found');
});

try {
  getFreshFirebaseClientBundle();
} catch (_) {}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
});
