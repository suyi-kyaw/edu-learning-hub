/**
 * fast-auth.js — Sub-second Static JSON/Excel-First Sign-In & Non-Blocking Background Sync
 *
 * Pre-warms the lightweight data/users.json (~3.6 KB, zero SheetJS needed) on page load so
 * Admin and Student sign-ins complete in < 1 second on any device (MacBook, iPad Safari, Chrome)
 * without ever stalling for 10+ seconds on Cloudflare Worker cold starts or curriculum loads.
 *
 * After instant local verification, a non-blocking background /api/auth/login acquires the
 * live Cloudflare Worker Bearer token silently. If an account is not yet in data/users.json
 * (or its password was recently changed in Cloudflare D1), falls back to a fast 5s Worker check.
 */
(function (global) {
  'use strict';

  var OVERLAY_STORAGE_KEY = 'linguapath_excel_overlay_v1';
  var SESSION_UID_STORAGE_KEY = 'linguapath_local_session_uid';
  var SESSION_CACHE_KEY = 'linguapath_session_profile_cache_v1';
  var API_TOKEN_STORAGE_KEY = 'linguapath_api_token';
  var SESSION_CREDS_KEY = 'linguapath_session_creds_v1';
  var ADMIN_EMAIL = 'syndkyaw@gmail.com';
  var ACCOUNT_DISABLED_MSG = 'Your account has been deactivated by an administrator. Please contact support for assistance.';
  var STATIC_CACHE_TTL_MS = 60000;

  function normalizeAccountStatusFast(rawStatus, email) {
    if (String(email || '').trim().toLowerCase() === ADMIN_EMAIL.toLowerCase()) return 'active';
    var s = String(rawStatus || '').trim().toLowerCase();
    return (s === 'inactive' || s === 'disabled' || s === 'suspended') ? 'inactive' : 'active';
  }

  function normalizeMembershipStatusFast(rawStatus) {
    var s = String(rawStatus || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (s === 'active') return 'active';
    if (s === 'pending') return 'pending';
    if (s === 'grace_period' || s === 'grace' || s === 'expiring_soon') return 'grace_period';
    if (s === 'inactive' || s === 'expired') return 'inactive';
    return 'free';
  }

  function getDaysUntilExpiryFast(expiresAtStr) {
    var s = String(expiresAtStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    var parts = s.split('-').map(Number);
    var now = new Date();
    var todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    var targetUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    return Math.round((targetUtc - todayUtc) / 86400000);
  }

  function evaluateMembershipLifecycleFast(rawStatus, expiresAtStr) {
    var base = normalizeMembershipStatusFast(rawStatus);
    var days = getDaysUntilExpiryFast(expiresAtStr);
    if (base === 'free' || base === 'pending' || base === 'inactive') {
      return { status: base, daysRemaining: days };
    }
    if (base === 'grace_period') {
      if (days !== null && days < 0) return { status: 'inactive', daysRemaining: days };
      return { status: 'grace_period', daysRemaining: days };
    }
    if (days !== null) {
      if (days < 0) return { status: 'inactive', daysRemaining: days };
      if (days <= 3) return { status: 'grace_period', daysRemaining: days };
    }
    return { status: 'active', daysRemaining: days };
  }

  var staticUsersCache = null;
  var staticUsersLoadedAt = 0;
  var staticPrewarmPromise = null;
  var fastSessionOverride = null;
  var extraSubscribers = [];

  // Pure-JS SHA-256 fallback (works even when crypto.subtle is unavailable on non-HTTPS previews)
  function sha256HexSync(input) {
    var bytes =
      typeof TextEncoder !== 'undefined'
        ? new TextEncoder().encode(String(input || ''))
        : (function (str) {
            var arr = [];
            for (var i = 0; i < str.length; i++) {
              var c = str.charCodeAt(i);
              if (c < 128) arr.push(c);
              else if (c < 2048) arr.push(192 | (c >> 6), 128 | (c & 63));
              else arr.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
            }
            return new Uint8Array(arr);
          })(String(input || ''));

    var K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    var H = [
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ];
    var bitLen = bytes.length * 8;
    var paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    var padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    var view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    var W = new Uint32Array(64);
    for (var offset = 0; offset < paddedLen; offset += 64) {
      for (var t = 0; t < 16; t++) W[t] = view.getUint32(offset + t * 4, false);
      for (var t2 = 16; t2 < 64; t2++) {
        var s0 = ((W[t2 - 15] >>> 7) | (W[t2 - 15] << 25)) ^ ((W[t2 - 15] >>> 18) | (W[t2 - 15] << 14)) ^ (W[t2 - 15] >>> 3);
        var s1 = ((W[t2 - 2] >>> 17) | (W[t2 - 2] << 15)) ^ ((W[t2 - 2] >>> 19) | (W[t2 - 2] << 13)) ^ (W[t2 - 2] >>> 10);
        W[t2] = (W[t2 - 16] + s0 + W[t2 - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (var j = 0; j < 64; j++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var temp1 = (h + S1 + ch + K[j] + W[j]) >>> 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(function (v) { return v.toString(16).padStart(8, '0'); }).join('');
  }

  async function computeSha256Hex(input) {
    try {
      if (global.crypto && global.crypto.subtle && typeof TextEncoder !== 'undefined') {
        var digest = await global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(input || '')));
        return Array.from(new Uint8Array(digest))
          .map(function (b) { return b.toString(16).padStart(2, '0'); })
          .join('');
      }
    } catch (_) {}
    return sha256HexSync(input);
  }

  async function verifyCredentialFast(candidatePassword, storedCredential) {
    var raw = String(storedCredential || '');
    if (!raw) return false;
    var m = raw.match(/^sha256\$([^$]+)\$([a-f0-9]{64})$/i);
    if (m) {
      var computed = await computeSha256Hex(m[1] + ':' + candidatePassword);
      return computed.toLowerCase() === m[2].toLowerCase();
    }
    return candidatePassword === raw;
  }

  function fetchWithFastTimeout(url, init, timeoutMs) {
    var ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 3000;
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    var opts = Object.assign({ cache: 'no-store' }, init || {});
    if (controller) {
      opts.signal = controller.signal;
      timer = setTimeout(function () {
        try { controller.abort(); } catch (_) {}
      }, ms);
    }
    return fetch(url, opts).then(
      function (res) {
        if (timer) clearTimeout(timer);
        return res;
      },
      function (err) {
        if (timer) clearTimeout(timer);
        throw err;
      }
    );
  }

  function parseTsFast(val) {
    if (!val) return 0;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    var s = String(val).trim();
    if (!s) return 0;
    var ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : 0;
  }

  function pickEarliestRegFast() {
    var bestIso = '';
    var bestMs = Infinity;
    for (var i = 0; i < arguments.length; i++) {
      var raw = arguments[i];
      if (!raw) continue;
      var s = String(raw).trim();
      var ms = Date.parse(s);
      if (Number.isFinite(ms) && ms > 0 && ms < bestMs) {
        bestMs = ms;
        bestIso = s;
      }
    }
    return bestIso;
  }

  var DEFAULT_LEARNING_RANKS_FAST = [
    { id: 'starter', name: 'Starter', chineseName: '入门者', xpRequired: 0, icon: '🌱' },
    { id: 'beginner', name: 'Beginner', chineseName: '初学者', xpRequired: 100, icon: '📘' },
    { id: 'steady-learner', name: 'Steady Learner', chineseName: '稳步学者', xpRequired: 300, icon: '🌿' },
    { id: 'rising-speaker', name: 'Rising Speaker', chineseName: '口语新星', xpRequired: 600, icon: '🗣️' },
    { id: 'mandarin-pro', name: 'Mandarin Pro', chineseName: '中文达人', xpRequired: 1000, icon: '👑' }
  ];

  var RANK_CLASSES_FAST = ['rank-starter', 'rank-beginner', 'rank-steady', 'rank-rising', 'rank-pro'];
  var fastLearningRanksCache = null;
  var fastLessonXpMapCache = {};
  var fastLessonTitleMapCache = {};
  var fastXpHydratePromise = null;

  function cloneDefaultRanksFast() {
    return DEFAULT_LEARNING_RANKS_FAST.map(function (r) {
      return { id: r.id, name: r.name, chineseName: r.chineseName, xpRequired: r.xpRequired, icon: r.icon };
    });
  }

  function sanitizeLearningRanksFast(raw) {
    if (!Array.isArray(raw)) return cloneDefaultRanksFast();
    var out = [];
    var seenIds = {};
    var seenXp = {};
    for (var i = 0; i < raw.length; i++) {
      if (out.length >= 30) break;
      var item = raw[i];
      if (!item || typeof item !== 'object') continue;
      var name = String(item.name || item.rank || '').trim().slice(0, 48);
      if (!name) continue;
      var rawXp = Number(String(item.xpRequired !== undefined ? item.xpRequired : (item.xp_required !== undefined ? item.xp_required : (item.minXp !== undefined ? item.minXp : ''))).replace(/,/g, '').trim());
      if (!Number.isFinite(rawXp) || rawXp < 0) continue;
      var xpRequired = Math.max(0, Math.min(1000000, Math.round(rawXp)));
      if (seenXp[xpRequired]) continue;
      var baseId = String(item.id || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
      if (!baseId) {
        baseId = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || ('rank-' + (i + 1));
      }
      var cleanId = baseId;
      var suffix = 2;
      while (seenIds[cleanId]) {
        cleanId = baseId.slice(0, 42) + '-' + suffix++;
      }
      seenIds[cleanId] = true;
      seenXp[xpRequired] = true;
      out.push({
        id: cleanId,
        name: name,
        chineseName: String(item.chineseName || item.chineseRank || item.chinese_name || '').trim().slice(0, 24),
        xpRequired: xpRequired,
        icon: String(item.icon || '').trim().slice(0, 8)
      });
    }
    if (out.length === 0) return cloneDefaultRanksFast();
    out.sort(function (a, b) {
      return a.xpRequired - b.xpRequired;
    });
    return out;
  }

  function resolveActiveLearningRanksFast(ranksOverride, snapOverride) {
    if (Array.isArray(ranksOverride) && ranksOverride.length > 0) {
      return sanitizeLearningRanksFast(ranksOverride);
    }
    if (snapOverride && snapOverride.siteConfig && Array.isArray(snapOverride.siteConfig.learningRanks) && snapOverride.siteConfig.learningRanks.length > 0) {
      return sanitizeLearningRanksFast(snapOverride.siteConfig.learningRanks);
    }
    if (Array.isArray(fastLearningRanksCache) && fastLearningRanksCache.length > 0) {
      return sanitizeLearningRanksFast(fastLearningRanksCache);
    }
    try {
      var ov = readLocalOverlaySafe();
      if (ov && ov.siteConfig && Array.isArray(ov.siteConfig.learningRanks) && ov.siteConfig.learningRanks.length > 0) {
        return sanitizeLearningRanksFast(ov.siteConfig.learningRanks);
      }
    } catch (_) {}
    try {
      if (global.LinguaSiteConfig && Array.isArray(global.LinguaSiteConfig.learningRanks) && global.LinguaSiteConfig.learningRanks.length > 0) {
        return sanitizeLearningRanksFast(global.LinguaSiteConfig.learningRanks);
      }
    } catch (_) {}
    return cloneDefaultRanksFast();
  }

  function ingestLessonXpSourceFast(source) {
    if (!source) return;
    if (Array.isArray(source)) {
      for (var i = 0; i < source.length; i++) {
        var row = source[i];
        if (!row || typeof row !== 'object') continue;
        var id = String(row.id || row.lessonId || row.lesson_id || '').trim();
        var key = normalizeLessonIdKeyFast(id);
        if (!key) continue;
        var xpNum = Number(row.xp !== undefined ? row.xp : (row.xpPoints !== undefined ? row.xpPoints : (row.xp_points !== undefined ? row.xp_points : 0)));
        fastLessonXpMapCache[key] = Number.isFinite(xpNum) && xpNum >= 0 ? Math.min(1000000, Math.round(xpNum)) : 0;
        if (row.title) fastLessonTitleMapCache[key] = String(row.title).trim();
      }
      return;
    }
    if (typeof source === 'object') {
      var keys = Object.keys(source);
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        var item = source[k];
        if (!item || typeof item !== 'object') continue;
        var cid = String(item.lessonId || item.id || k || '').trim();
        var ckey = normalizeLessonIdKeyFast(cid);
        if (!ckey) continue;
        if (item.xp !== undefined || item.xpPoints !== undefined || item.xp_points !== undefined) {
          var cxp = Number(item.xp !== undefined ? item.xp : (item.xpPoints !== undefined ? item.xpPoints : item.xp_points));
          fastLessonXpMapCache[ckey] = Number.isFinite(cxp) && cxp >= 0 ? Math.min(1000000, Math.round(cxp)) : 0;
        }
        if (item.title && !fastLessonTitleMapCache[ckey]) {
          fastLessonTitleMapCache[ckey] = String(item.title).trim();
        }
      }
    }
  }

  function resolveLessonXpFast(lessonId, opts) {
    var key = normalizeLessonIdKeyFast(lessonId);
    if (!key) return 0;
    if (opts && opts.lessonXpMap && typeof opts.lessonXpMap === 'object') {
      if (opts.lessonXpMap[lessonId] !== undefined) return Math.max(0, Math.round(Number(opts.lessonXpMap[lessonId]) || 0));
      if (opts.lessonXpMap[key] !== undefined) return Math.max(0, Math.round(Number(opts.lessonXpMap[key]) || 0));
    }
    if (opts && Array.isArray(opts.lessons)) {
      for (var i = 0; i < opts.lessons.length; i++) {
        var l = opts.lessons[i];
        if (!l) continue;
        if (normalizeLessonIdKeyFast(l.id || l.lessonId || l.lesson_id) === key) {
          var raw = Number(l.xp !== undefined ? l.xp : (l.xpPoints !== undefined ? l.xpPoints : (l.xp_points !== undefined ? l.xp_points : 0)));
          return Number.isFinite(raw) && raw >= 0 ? Math.min(1000000, Math.round(raw)) : 0;
        }
      }
    }
    if (opts && opts.lessonCatalog && typeof opts.lessonCatalog === 'object') {
      var direct = opts.lessonCatalog[lessonId];
      if (direct && direct.xp !== undefined) {
        return Math.max(0, Math.min(1000000, Math.round(Number(direct.xp) || 0)));
      }
      var ckeys = Object.keys(opts.lessonCatalog);
      for (var j = 0; j < ckeys.length; j++) {
        var entry = opts.lessonCatalog[ckeys[j]];
        if (entry && normalizeLessonIdKeyFast(entry.lessonId || entry.id || ckeys[j]) === key && entry.xp !== undefined) {
          return Math.max(0, Math.min(1000000, Math.round(Number(entry.xp) || 0)));
        }
      }
    }
    if (fastLessonXpMapCache[key] !== undefined) {
      return Math.max(0, Math.min(1000000, Math.round(Number(fastLessonXpMapCache[key]) || 0)));
    }
    return 0;
  }

  function getLocalDateStrFast(date) {
    var d = date ? new Date(date) : new Date();
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function getDateDiffDaysFast(d1, d2) {
    if (!d1 || !d2) return Infinity;
    var t1 = Date.parse(String(d1) + 'T00:00:00');
    var t2 = Date.parse(String(d2) + 'T00:00:00');
    if (!Number.isFinite(t1) || !Number.isFinite(t2)) return Infinity;
    return Math.round((t2 - t1) / 86400000);
  }

  function sanitizeDateStrFast(raw) {
    var s = String(raw || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }

  function sanitizeTimeStrFast(raw) {
    var s = String(raw || '').trim();
    return /^([01]\d|2[0-3]):([0-5]\d)$/.test(s) ? s : '18:00';
  }

  function normalizeLessonIdKeyFast(id) {
    return String(id || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function dedupeCompletedLessonIdsFast(ids) {
    var list = Array.isArray(ids) ? ids : [];
    var byKey = {};
    var order = [];
    for (var i = 0; i < list.length; i++) {
      var clean = String(list[i] || '').trim().slice(0, 128);
      if (!clean) continue;
      var k = normalizeLessonIdKeyFast(clean);
      if (!k) continue;
      if (!byKey[k]) {
        order.push(k);
      }
      byKey[k] = clean;
    }
    return order.map(function (k) { return byKey[k]; }).slice(-200);
  }

  function sanitizeSkillProgressFast(rawSkillMap) {
    var out = {};
    if (!rawSkillMap || typeof rawSkillMap !== 'object' || Array.isArray(rawSkillMap)) return out;
    var skillKeys = ['listening', 'reading', 'writing', 'speaking'];
    var validTabs = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
    var keys = Object.keys(rawSkillMap).slice(0, 100);
    for (var i = 0; i < keys.length; i++) {
      var rawLessonId = keys[i];
      var rawEntry = rawSkillMap[rawLessonId];
      var cleanLessonId = String(rawLessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
      if (!cleanLessonId || !rawEntry || typeof rawEntry !== 'object') continue;
      var lessonObj = {};
      for (var s = 0; s < skillKeys.length; s++) {
        var sk = skillKeys[s];
        var src = rawEntry[sk];
        if (!src || typeof src !== 'object') continue;
        var attempted = Math.max(0, Math.min(10000, Math.round(Number(src.attempted) || 0)));
        var correct = Math.max(0, Math.min(attempted || 10000, Math.round(Number(src.correct) || 0)));
        var bestScore = Math.max(0, Math.min(100, Math.round(Number(src.bestScore) || 0)));
        lessonObj[sk] = {
          attempted: attempted,
          correct: correct,
          bestScore: bestScore,
          completed: Boolean(src.completed || bestScore >= 60 || correct > 0),
          updatedAt: String(src.updatedAt || '').trim().slice(0, 40)
        };
      }
      if (rawEntry.tabProgress && typeof rawEntry.tabProgress === 'object' && !Array.isArray(rawEntry.tabProgress)) {
        var tp = rawEntry.tabProgress;
        var seenTab = {};
        var completedTabs = [];
        if (Array.isArray(tp.completedTabs)) {
          for (var t = 0; t < tp.completedTabs.length; t++) {
            var tn = String(tp.completedTabs[t] || '').trim().toLowerCase();
            if (validTabs.indexOf(tn) !== -1 && !seenTab[tn]) {
              seenTab[tn] = true;
              completedTabs.push(tn);
            }
          }
          completedTabs = completedTabs.slice(0, 8);
        }
        var rawHighest = String(tp.highestUnlockedTab || '').trim().toLowerCase();
        var rawLast = String(tp.lastCompletedTab || '').trim().toLowerCase();
        lessonObj.tabProgress = {
          completedTabs: completedTabs,
          highestUnlockedTab: validTabs.indexOf(rawHighest) !== -1 ? rawHighest : (completedTabs[completedTabs.length - 1] || 'video'),
          lastCompletedTab: validTabs.indexOf(rawLast) !== -1 ? rawLast : (completedTabs[completedTabs.length - 1] || ''),
          progressPct: Math.max(0, Math.min(100, Math.round(Number(tp.progressPct) || 0))),
          updatedAt: String(tp.updatedAt || '').trim().slice(0, 40)
        };
      }
      if (Object.keys(lessonObj).length > 0) {
        out[cleanLessonId] = lessonObj;
      }
    }
    return out;
  }

  function sanitizeMissedItemsFast(rawList) {
    if (!Array.isArray(rawList)) return [];
    var byKey = {};
    var order = [];
    for (var i = 0; i < rawList.length; i++) {
      var item = rawList[i];
      if (!item || typeof item !== 'object') continue;
      var text = String(item.text || '').trim().slice(0, 120);
      if (!text) continue;
      var rawSkill = String(item.skill || '').toLowerCase();
      var skill = ['listening', 'reading', 'writing', 'speaking'].indexOf(rawSkill) !== -1 ? rawSkill : 'reading';
      var lessonId = String(item.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
      var key = String(item.key || (lessonId + ':' + skill + ':' + text)).trim().slice(0, 160);
      var prev = byKey[key];
      var count = Math.max(1, Math.min(5000, Math.round(Number(item.count) || 1)));
      if (!prev) order.push(key);
      byKey[key] = {
        key: key,
        text: text,
        pinyin: String(item.pinyin || '').trim().slice(0, 140),
        meaning: String(item.meaning || '').trim().slice(0, 180),
        skill: skill,
        lessonId: lessonId,
        count: prev ? Math.max(prev.count, count) : count,
        lastMissedAt: String(item.lastMissedAt || '').trim().slice(0, 40)
      };
    }
    return order.map(function (k) { return byKey[k]; }).sort(function (a, b) { return b.count - a.count; }).slice(0, 80);
  }

  function createDefaultUserProgressFast(uid) {
    return {
      uid: String(uid || ''),
      currentStreak: 0,
      bestStreak: 0,
      lastCompletedDate: '',
      streakDates: [],
      completedLessonIds: [],
      reminderEnabled: true,
      reminderTime: '18:00',
      lastNotifiedDate: '',
      skillProgress: {},
      missedItems: []
    };
  }

  function normalizeUserProgressFast(raw, uid) {
    var cleanUid = String(uid || (raw && raw.uid) || '');
    if (!raw || typeof raw !== 'object') return createDefaultUserProgressFast(cleanUid);
    var completedLessonIds = dedupeCompletedLessonIdsFast(raw.completedLessonIds);
    var lastCompletedDate = sanitizeDateStrFast(raw.lastCompletedDate);
    var storedStreak = Math.min(10000, Math.max(0, Math.round(Number(raw.currentStreak) || 0)));
    var today = getLocalDateStrFast();
    var effectiveStreak = storedStreak;
    if (completedLessonIds.length === 0 || !lastCompletedDate) {
      effectiveStreak = 0;
      if (completedLessonIds.length === 0) {
        lastCompletedDate = '';
      }
    } else {
      var diff = getDateDiffDaysFast(lastCompletedDate, today);
      if (diff > 1) {
        effectiveStreak = 0;
      } else if (diff === 0 || diff === 1) {
        effectiveStreak = Math.max(1, storedStreak);
      }
    }
    var bestStreak = Math.min(10000, Math.max(effectiveStreak, Math.round(Number(raw.bestStreak) || 0)));
    var streakDatesMap = {};
    var streakDates = [];
    if (Array.isArray(raw.streakDates)) {
      for (var i = 0; i < raw.streakDates.length; i++) {
        var sd = sanitizeDateStrFast(raw.streakDates[i]);
        if (sd && !streakDatesMap[sd]) {
          streakDatesMap[sd] = true;
          streakDates.push(sd);
        }
      }
      streakDates = streakDates.slice(-366);
    }
    return {
      uid: cleanUid,
      currentStreak: effectiveStreak,
      bestStreak: bestStreak,
      lastCompletedDate: lastCompletedDate,
      streakDates: streakDates,
      completedLessonIds: completedLessonIds,
      reminderEnabled: raw.reminderEnabled !== false,
      reminderTime: sanitizeTimeStrFast(raw.reminderTime),
      lastNotifiedDate: sanitizeDateStrFast(raw.lastNotifiedDate),
      skillProgress: sanitizeSkillProgressFast(raw.skillProgress),
      missedItems: sanitizeMissedItemsFast(raw.missedItems),
      updatedAt: raw.updatedAt ? String(raw.updatedAt).trim() : undefined
    };
  }

  function pickBestUserProgressFast(uid) {
    var best = null;
    var bestScore = -1;
    for (var i = 1; i < arguments.length; i++) {
      var cand = arguments[i];
      if (!cand || typeof cand !== 'object') continue;
      var norm = normalizeUserProgressFast(cand, uid);
      var ts = parseTsFast(norm.updatedAt);
      var skillCount = norm.skillProgress ? Object.keys(norm.skillProgress).length : 0;
      var hasActivity =
        norm.completedLessonIds.length > 0 ||
        norm.currentStreak > 0 ||
        norm.bestStreak > 0 ||
        skillCount > 0 ||
        Boolean(norm.lastCompletedDate);
      var score = ts > 0 ? ts : hasActivity ? 1 : 0;
      if (
        !best ||
        score > bestScore ||
        (score === bestScore &&
          (norm.completedLessonIds.length > best.completedLessonIds.length ||
            skillCount > (best.skillProgress ? Object.keys(best.skillProgress).length : 0)))
      ) {
        best = norm;
        bestScore = score;
      }
    }
    return best;
  }

  function getRankInfoFast(totalXpInput, ranksOverride, snapOverride) {
    var xp = typeof totalXpInput === 'number' && Number.isFinite(totalXpInput)
      ? Math.max(0, Math.round(totalXpInput))
      : 0;
    var ranks = resolveActiveLearningRanksFast(ranksOverride, snapOverride);
    var currentIdx = 0;
    for (var i = ranks.length - 1; i >= 0; i--) {
      if (xp >= ranks[i].xpRequired) {
        currentIdx = i;
        break;
      }
    }
    var current = ranks[currentIdx] || ranks[0];
    var nextDef = currentIdx + 1 < ranks.length ? ranks[currentIdx + 1] : null;
    var level = currentIdx + 1;
    var cls = RANK_CLASSES_FAST[Math.min(currentIdx, RANK_CLASSES_FAST.length - 1)] || 'rank-starter';
    var defaultIcons = ['🌱', '📘', '🌿', '🗣️', '👑'];
    var icon = current.icon || defaultIcons[Math.min(currentIdx, defaultIcons.length - 1)] || '⭐';

    var progressPercent = 100;
    var progressText = xp.toLocaleString() + ' XP · Maximum Rank';
    var nextRankName = 'Max Rank';
    var nextRankLabel = 'Max Rank';
    var neededForNext = 0;
    var nextRequired = null;

    if (nextDef) {
      nextRequired = nextDef.xpRequired;
      var prevMin = xp < current.xpRequired ? 0 : current.xpRequired;
      var numerator = Math.max(0, xp - prevMin);
      var denominator = Math.max(1, nextRequired - prevMin);
      progressPercent = Math.max(0, Math.min(100, Math.round((numerator / denominator) * 100)));
      progressText = xp.toLocaleString() + ' / ' + nextRequired.toLocaleString() + ' XP';
      nextRankLabel = nextDef.name;
      nextRankName = 'Next: ' + nextRankLabel;
      neededForNext = Math.max(0, nextRequired - xp);
    }

    return {
      id: current.id,
      level: level,
      rank: current.name,
      name: current.name,
      chineseRank: current.chineseName || '',
      chineseName: current.chineseName || '',
      xpRequired: current.xpRequired,
      minXp: current.xpRequired,
      minCompleted: current.xpRequired,
      icon: icon,
      cls: cls,
      class: cls,
      nextRequired: nextRequired,
      totalXp: xp,
      xp: xp,
      count: xp,
      progressPercent: progressPercent,
      progressText: progressText,
      nextRankName: nextRankName,
      nextRankLabel: nextRankLabel,
      neededForNext: neededForNext,
      xpNeeded: neededForNext,
      isMaxRank: nextRequired === null,
      ranks: ranks.map(function (r, idx) {
        return {
          id: r.id,
          level: idx + 1,
          name: r.name,
          chineseName: r.chineseName || '',
          xpRequired: r.xpRequired,
          icon: r.icon || defaultIcons[Math.min(idx, defaultIcons.length - 1)] || '⭐',
          achieved: xp >= r.xpRequired,
          isCurrent: idx === currentIdx
        };
      })
    };
  }

  function computeUserXpAndRankFast(prog, opts) {
    var safeProg = prog && typeof prog === 'object' ? prog : {};
    var completedIds = dedupeCompletedLessonIdsFast(safeProg.completedLessonIds);
    var completedMap = {};
    for (var i = 0; i < completedIds.length; i++) {
      var ck = normalizeLessonIdKeyFast(completedIds[i]);
      if (ck) completedMap[ck] = completedIds[i];
    }

    var sp = safeProg.skillProgress && typeof safeProg.skillProgress === 'object' ? safeProg.skillProgress : {};
    var lpSources = [sp];
    if (sp.lessonProgress && typeof sp.lessonProgress === 'object') {
      lpSources.push(sp.lessonProgress);
    }

    var combinedByKey = {};
    var orderedKeys = [];
    function ensureKey(rawId) {
      var clean = String(rawId || '').trim();
      var k = normalizeLessonIdKeyFast(clean);
      if (!k) return null;
      if (!combinedByKey[k]) {
        orderedKeys.push(k);
        combinedByKey[k] = { lessonId: clean, progressPct: 0, isCompleted: false };
      }
      return combinedByKey[k];
    }

    for (var c = 0; c < completedIds.length; c++) {
      var recC = ensureKey(completedIds[c]);
      if (recC) {
        recC.isCompleted = true;
        recC.progressPct = 100;
      }
    }

    for (var sIdx = 0; sIdx < lpSources.length; sIdx++) {
      var lp = lpSources[sIdx];
      var lpKeys = Object.keys(lp);
      for (var j = 0; j < lpKeys.length; j++) {
        var lId = lpKeys[j];
        if (lId === 'lessonProgress') continue;
        var entry = lp[lId];
        if (!entry || typeof entry !== 'object') continue;
        var tp = entry.tabProgress && typeof entry.tabProgress === 'object' ? entry.tabProgress : null;
        var pct = 0;
        if (tp && tp.progressPct !== undefined) {
          pct = Math.max(0, Math.min(100, Math.round(Number(tp.progressPct) || 0)));
        } else if (typeof entry.progressPct === 'number') {
          pct = Math.max(0, Math.min(100, Math.round(entry.progressPct)));
        } else {
          continue;
        }
        var recL = ensureKey(lId);
        if (recL) {
          if (pct > recL.progressPct) recL.progressPct = pct;
          if (recL.progressPct >= 100) recL.isCompleted = true;
        }
      }
    }

    var totalXp = 0;
    var lessonXpBreakdown = [];
    for (var m = 0; m < orderedKeys.length; m++) {
      var key = orderedKeys[m];
      var item = combinedByKey[key];
      var pctFinal = item.isCompleted ? 100 : Math.max(0, Math.min(100, Math.round(item.progressPct || 0)));
      var lessonXp = resolveLessonXpFast(item.lessonId, opts);
      var earnedXp = lessonXp > 0 && pctFinal > 0 ? Math.round((lessonXp * pctFinal) / 100) : 0;
      totalXp += earnedXp;
      var title = fastLessonTitleMapCache[key] || item.lessonId;
      if (opts && opts.lessonCatalog && opts.lessonCatalog[item.lessonId] && opts.lessonCatalog[item.lessonId].title) {
        title = String(opts.lessonCatalog[item.lessonId].title);
      }
      lessonXpBreakdown.push({
        lessonId: item.lessonId,
        title: title,
        xp: lessonXp,
        progressPct: pctFinal,
        earnedXp: earnedXp,
        isCompleted: item.isCompleted
      });
    }

    var rank = getRankInfoFast(totalXp, opts && opts.ranks, opts && opts.snap);
    return {
      totalXp: totalXp,
      lessonXpBreakdown: lessonXpBreakdown,
      ranks: rank.ranks,
      rank: rank
    };
  }

  function hydrateXpConfigFromBackendFast(onUpdated) {
    if (fastXpHydratePromise) return fastXpHydratePromise;
    fastXpHydratePromise = (async function () {
      var changed = false;
      var cfgUrls = ['/api/site-config', 'data/site-config.json'];
      try {
        if (global.LinguaBackend && typeof global.LinguaBackend.getApiBaseUrl === 'function') {
          var apiBase = String(global.LinguaBackend.getApiBaseUrl() || '').replace(/\/+$/, '');
          if (apiBase) cfgUrls.unshift(apiBase + '/api/site-config');
        }
      } catch (_) {}
      for (var i = 0; i < cfgUrls.length; i++) {
        try {
          var res = await fetchWithTimeout(cfgUrls[i], { cache: 'no-store' }, 4000);
          if (res && res.ok) {
            var data = await res.json();
            var cfg = data && data.config && typeof data.config === 'object' ? data.config : data;
            if (cfg && Array.isArray(cfg.learningRanks) && cfg.learningRanks.length > 0) {
              fastLearningRanksCache = sanitizeLearningRanksFast(cfg.learningRanks);
              changed = true;
              break;
            }
          }
        } catch (_) {}
      }

      var lessonUrls = ['/api/lessons-data', 'data/lessons.json'];
      try {
        if (global.LinguaBackend && typeof global.LinguaBackend.getApiBaseUrl === 'function') {
          var apiBaseL = String(global.LinguaBackend.getApiBaseUrl() || '').replace(/\/+$/, '');
          if (apiBaseL) lessonUrls.unshift(apiBaseL + '/api/lessons-data');
        }
      } catch (_) {}
      for (var j = 0; j < lessonUrls.length; j++) {
        try {
          var lres = await fetchWithTimeout(lessonUrls[j], { cache: 'no-store' }, 4500);
          if (lres && lres.ok) {
            var ldata = await lres.json();
            var rows = (ldata && ldata.sheets && Array.isArray(ldata.sheets.Lessons))
              ? ldata.sheets.Lessons
              : (Array.isArray(ldata && ldata.lessons) ? ldata.lessons : []);
            if (rows.length > 0) {
              ingestLessonXpSourceFast(rows);
              changed = true;
              break;
            }
          }
        } catch (_) {}
      }
      if (changed && typeof onUpdated === 'function') {
        try { onUpdated(); } catch (_) {}
      }
      return changed;
    })().catch(function () {
      return false;
    });
    return fastXpHydratePromise;
  }

  function normalizeUserRecord(rawU) {
    if (!rawU || typeof rawU !== 'object') return null;
    var profSrc = rawU.profile && typeof rawU.profile === 'object' ? rawU.profile : rawU;
    var email = String(profSrc.email || rawU.email || '').trim().toLowerCase();
    if (!email) return null;
    var uid = String(profSrc.uid || rawU.uid || ('usr_' + email.replace(/[^a-z0-9]/g, '_')));
    var rawHash = String(rawU.passwordHash || profSrc.passwordHash || '').trim();
    var rawSalt = String(rawU.passwordSalt || profSrc.passwordSalt || '').trim();
    var effectiveHash =
      rawHash && !/^sha256\$/i.test(rawHash) && rawSalt
        ? 'sha256$' + rawSalt + '$' + rawHash
        : rawHash;
    var rawRoleStr = String(profSrc.role || '').trim().toLowerCase();
    var role =
      rawRoleStr === 'admin' || email === ADMIN_EMAIL.toLowerCase()
        ? 'admin'
        : rawRoleStr === 'teacher'
        ? 'teacher'
        : 'student';
    var toList = function (v) {
      if (Array.isArray(v)) return v.map(String).filter(Boolean);
      if (typeof v === 'string' && v.trim()) {
        return v.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      }
      return [];
    };
    var accStatus = normalizeAccountStatusFast(profSrc.accountStatus, email);
    var expStr = String(profSrc.membershipExpiresAt || '');
    var life = evaluateMembershipLifecycleFast(profSrc.membershipStatus, expStr);
    var earliestReg = pickEarliestRegFast(profSrc.registeredAt, profSrc.createdAt);
    var memUpdatedAt = String(profSrc.membershipUpdatedAt || '').trim();
    var profile = {
      uid: uid,
      username: String(profSrc.username || profSrc.displayName || email.split('@')[0] || 'Learner'),
      email: email,
      phoneNumber: String(profSrc.phoneNumber || ''),
      dob: String(profSrc.dob || ''),
      role: role,
      accountStatus: accStatus,
      membershipStatus: life.status,
      daysUntilExpiry: life.daysRemaining,
      membershipPlan: String(profSrc.membershipPlan || 'none'),
      membershipExpiresAt: expStr,
      subscribedLessonIds: toList(profSrc.subscribedLessonIds),
      subscribedCourses: toList(profSrc.subscribedCourses),
      practiceLessonIds: toList(profSrc.practiceLessonIds),
      practiceCourses: toList(profSrc.practiceCourses),
      coursePasses: toList(profSrc.coursePasses || profSrc.subscribedCourses),
      linkedProviders: Array.isArray(profSrc.linkedProviders) ? profSrc.linkedProviders : ['password'],
      mustChangePassword: Boolean(profSrc.mustChangePassword === true || String(profSrc.mustChangePassword).toLowerCase() === 'true'),
      isNewUser: Boolean(profSrc.isNewUser === true || String(profSrc.isNewUser).toLowerCase() === 'true'),
      emailVerified: role === 'admin' || !(profSrc.emailVerified === false || String(profSrc.emailVerified ?? '').trim().toLowerCase() === 'false'),
      emailVerifiedAt: String(profSrc.emailVerifiedAt || ''),
      createdAt: earliestReg || String(profSrc.createdAt || ''),
      updatedAt: String(profSrc.updatedAt || '')
    };
    if (earliestReg) profile.registeredAt = earliestReg;
    if (memUpdatedAt) profile.membershipUpdatedAt = memUpdatedAt;
    if (profSrc.lastLessonId !== undefined) profile.lastLessonId = String(profSrc.lastLessonId || '');
    if (profSrc.lastLessonTab !== undefined) profile.lastLessonTab = String(profSrc.lastLessonTab || '');
    if (profSrc.lastLessonVideoIndex !== undefined) profile.lastLessonVideoIndex = Number(profSrc.lastLessonVideoIndex) || 0;
    if (profSrc.videoProgressJson !== undefined) profile.videoProgressJson = String(profSrc.videoProgressJson || '{}');
    if (profSrc.lastLessonUpdatedAt !== undefined) profile.lastLessonUpdatedAt = String(profSrc.lastLessonUpdatedAt || '');
    return {
      uid: uid,
      profile: profile,
      passwordHash: effectiveHash,
      _syncedToBackend: Boolean(rawU._syncedToBackend),
      _adminEditedLocal: Boolean(rawU._adminEditedLocal),
      _pendingGithubSync: Boolean(rawU._pendingGithubSync),
      _pendingProfileSync: Boolean(rawU._pendingProfileSync),
      _pendingLearningStateSync: Boolean(rawU._pendingLearningStateSync),
      _githubSyncedAt: Number(rawU._githubSyncedAt) || 0
    };
  }

  var AUTH_IDB_NAME = 'linguapath_auth_idb_v1';
  var AUTH_IDB_STORE = 'kv';
  var explicitLoggedOut = false;
  var isLoggingOut = false;
  var authSessionEpoch = 0;

  function safeStorageGet(key) {
    try {
      if (global.localStorage) {
        var v = global.localStorage.getItem(key);
        if (v !== null && v !== '') return v;
      }
    } catch (_) {}
    try {
      if (global.sessionStorage) {
        var sv = global.sessionStorage.getItem(key);
        if (sv !== null && sv !== '') {
          try {
            if (global.localStorage) global.localStorage.setItem(key, sv);
          } catch (_) {}
          return sv;
        }
      }
    } catch (_) {}
    return '';
  }

  function safeStorageSet(key, value, mirrorSessionStorage) {
    var str = String(value || '');
    try {
      if (global.localStorage) {
        try {
          global.localStorage.setItem(key, str);
        } catch (_) {
          if (global.LinguaBackend && typeof global.LinguaBackend.evictNonCriticalCaches === 'function') {
            global.LinguaBackend.evictNonCriticalCaches();
          } else {
            ['linguapath_pub_cache_lessons_v2', 'linguapath_pub_cache_stories_v2', 'linguapath_pub_cache_reels_v2'].forEach(function (ck) {
              try { global.localStorage.removeItem(ck); } catch (_e) {}
            });
          }
          global.localStorage.setItem(key, str);
        }
      }
    } catch (_) {}
    if (mirrorSessionStorage) {
      try {
        if (global.sessionStorage) {
          global.sessionStorage.setItem(key, str);
        }
      } catch (_) {}
    }
  }

  function safeStorageRemove(key) {
    try { if (global.localStorage) global.localStorage.removeItem(key); } catch (_) {}
    try { if (global.sessionStorage) global.sessionStorage.removeItem(key); } catch (_) {}
  }

  function openAuthIdb() {
    return new Promise(function (resolve) {
      try {
        if (!global.indexedDB) {
          resolve(null);
          return;
        }
        var req = global.indexedDB.open(AUTH_IDB_NAME, 1);
        req.onupgradeneeded = function () {
          try {
            var db = req.result;
            if (!db.objectStoreNames.contains(AUTH_IDB_STORE)) {
              db.createObjectStore(AUTH_IDB_STORE);
            }
          } catch (_) {}
        };
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { resolve(null); };
      } catch (_) {
        resolve(null);
      }
    });
  }

  function idbPutAuthValue(key, val) {
    return openAuthIdb().then(function (db) {
      if (!db) return;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(AUTH_IDB_STORE, 'readwrite');
          var store = tx.objectStore(AUTH_IDB_STORE);
          if (val === null || val === undefined || val === '') {
            store.delete(key);
          } else {
            store.put(val, key);
          }
          tx.oncomplete = function () { try { db.close(); } catch (_) {} resolve(); };
          tx.onerror = function () { try { db.close(); } catch (_) {} resolve(); };
          tx.onabort = function () { try { db.close(); } catch (_) {} resolve(); };
        } catch (_) {
          try { db.close(); } catch (_e) {}
          resolve();
        }
      });
    }).catch(function () {});
  }

  function idbGetAuthValue(key) {
    return openAuthIdb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(AUTH_IDB_STORE, 'readonly');
          var store = tx.objectStore(AUTH_IDB_STORE);
          var req = store.get(key);
          req.onsuccess = function () {
            var res = req.result;
            try { db.close(); } catch (_) {}
            resolve(res !== undefined ? res : null);
          };
          req.onerror = function () { try { db.close(); } catch (_) {} resolve(null); };
        } catch (_) {
          try { db.close(); } catch (_e) {}
          resolve(null);
        }
      });
    }).catch(function () { return null; });
  }

  function sanitizeOverlayUserForPersist(record) {
    if (!record || !record.profile || !record.profile.uid) return null;
    var rawHash = String(record.passwordHash || '').trim();
    // Never store raw plaintext passwords in auth mirrors
    var safeHash = /^sha256\$[^$]+\$[a-f0-9]{64}$/i.test(rawHash) ? rawHash : '';
    return {
      profile: record.profile,
      passwordHash: safeHash,
      _syncedToBackend: Boolean(record._syncedToBackend),
      _adminEditedLocal: Boolean(record._adminEditedLocal),
      _pendingGithubSync: Boolean(record._pendingGithubSync)
    };
  }

  function mirrorFastAuthToIdb(uid, profile, summary, token, overlayEntry, userProgress) {
    if (explicitLoggedOut || isLoggingOut) return;
    if (uid) void idbPutAuthValue('sessionUid', String(uid));
    if (token) void idbPutAuthValue('apiToken', String(token));
    if (profile && profile.uid && profile.email) {
      var prevSnap = readSessionCacheSafe();
      var preservedProg = userProgress || (prevSnap && prevSnap.profile && prevSnap.profile.uid === profile.uid ? prevSnap.userProgress : undefined);
      var snap = {
        user: summary || buildAuthSummary(profile),
        profile: profile,
        myRequests: prevSnap && prevSnap.profile && prevSnap.profile.uid === profile.uid ? prevSnap.myRequests : undefined,
        userProgress: preservedProg,
        updatedAt: new Date().toISOString()
      };
      safeStorageSet(SESSION_CACHE_KEY, JSON.stringify(snap), true);
      void idbPutAuthValue('sessionCache', snap);
    }
    var safeRec = sanitizeOverlayUserForPersist(overlayEntry || (profile ? { profile: profile, passwordHash: '' } : null));
    if (safeRec) {
      void idbGetAuthValue('overlayUsers').then(function (existing) {
        var map = existing && typeof existing === 'object' ? existing : {};
        var prev = map[safeRec.profile.uid];
        if (!safeRec.passwordHash && prev && prev.passwordHash) {
          safeRec.passwordHash = prev.passwordHash;
        }
        map[safeRec.profile.uid] = safeRec;
        return idbPutAuthValue('overlayUsers', map);
      });
    }
  }

  function clearAllFastAuthStores() {
    explicitLoggedOut = true;
    safeStorageRemove(SESSION_UID_STORAGE_KEY);
    safeStorageRemove(SESSION_CACHE_KEY);
    safeStorageRemove(API_TOKEN_STORAGE_KEY);
    safeStorageRemove(SESSION_CREDS_KEY);
    void idbPutAuthValue('sessionUid', null);
    void idbPutAuthValue('sessionCache', null);
    void idbPutAuthValue('apiToken', null);
  }

  function readLocalOverlaySafe() {
    try {
      var raw = safeStorageGet(OVERLAY_STORAGE_KEY);
      if (!raw) return { users: {}, requests: {}, progress: {}, lessonCatalog: {}, deletedUsers: {} };
      var parsed = JSON.parse(raw);
      return {
        users: (parsed && parsed.users && typeof parsed.users === 'object') ? parsed.users : {},
        requests: (parsed && parsed.requests && typeof parsed.requests === 'object') ? parsed.requests : {},
        progress: (parsed && parsed.progress && typeof parsed.progress === 'object') ? parsed.progress : {},
        lessonCatalog: (parsed && parsed.lessonCatalog && typeof parsed.lessonCatalog === 'object') ? parsed.lessonCatalog : {},
        deletedUsers: (parsed && parsed.deletedUsers && typeof parsed.deletedUsers === 'object') ? parsed.deletedUsers : {},
        siteConfig: parsed && parsed.siteConfig ? parsed.siteConfig : undefined
      };
    } catch (_) {
      return { users: {}, requests: {}, progress: {}, lessonCatalog: {}, deletedUsers: {} };
    }
  }

  function isFastUserDeleted(email, uid, optionalOverlay) {
    try {
      var ov = optionalOverlay || readLocalOverlaySafe();
      var cleanEmail = String(email || '').trim().toLowerCase();
      var cleanUid = String(uid || '').trim();
      var checkMap = function (dMap) {
        if (!dMap || typeof dMap !== 'object') return false;
        if (cleanUid && dMap[cleanUid]) return true;
        if (cleanEmail && dMap[cleanEmail]) return true;
        var vals = Object.values(dMap);
        for (var i = 0; i < vals.length; i++) {
          var e = vals[i];
          if (!e) continue;
          if (cleanUid && e.uid === cleanUid) return true;
          if (cleanEmail && e.email && String(e.email).toLowerCase() === cleanEmail) return true;
        }
        return false;
      };
      if (ov && ov.deletedUsers && checkMap(ov.deletedUsers)) return true;
      if (staticUsersCache && staticUsersCache.deletedUsers && checkMap(staticUsersCache.deletedUsers)) return true;
    } catch (_) {}
    return false;
  }

  function readSessionCacheSafe() {
    try {
      var raw = safeStorageGet(SESSION_CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !parsed.profile || !parsed.profile.uid || !parsed.profile.email) {
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function upsertUserInOverlay(record) {
    if (!record || !record.profile || !record.profile.uid) return;
    try {
      var ov = readLocalOverlaySafe();
      var existing = ov.users[record.profile.uid];
      var mergedProf = existing && existing.profile
        ? mergeFastProfileEntitlementSafe(
            record.profile,
            existing.profile,
            Boolean(existing._adminEditedLocal),
            Boolean(existing._pendingGithubSync)
          )
        : record.profile;
      var pwHash = record.passwordHash || (existing && existing.passwordHash) || '';
      var entry = {
        profile: mergedProf,
        passwordHash: pwHash,
        _syncedToBackend: Boolean(record._syncedToBackend || (existing && existing._syncedToBackend)),
        _adminEditedLocal: Boolean(record._adminEditedLocal || (existing && existing._adminEditedLocal)),
        _pendingGithubSync:
          record._pendingGithubSync !== undefined
            ? Boolean(record._pendingGithubSync)
            : Boolean(existing && existing._pendingGithubSync),
        _githubSyncedAt: Number(record._githubSyncedAt || (existing && existing._githubSyncedAt) || 0),
        _pendingProfileSync: Boolean(record._pendingProfileSync || (existing && existing._pendingProfileSync)),
        _pendingLearningStateSync: Boolean(record._pendingLearningStateSync || (existing && existing._pendingLearningStateSync))
      };
      ov.users[record.profile.uid] = entry;
      safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ov), false);
      mirrorFastAuthToIdb(record.profile.uid, mergedProf, null, null, entry);
    } catch (_) {}
  }

  async function loadFastStaticUsers(forceRefresh) {
    if (!forceRefresh && staticUsersCache && Date.now() - staticUsersLoadedAt < STATIC_CACHE_TTL_MS) {
      return staticUsersCache;
    }
    if (!forceRefresh && staticPrewarmPromise) {
      return staticPrewarmPromise;
    }
    var run = (async function () {
      var lb = global.LinguaBackend || null;
      var ghPublic = (lb && lb.GITHUB_PUBLIC_BASE_URL) || 'https://www.jiede-edu.com';
      var ghRaw = (lb && lb.GITHUB_RAW_BASE_URL) || 'https://raw.githubusercontent.com/suyi-kyaw/edu-learning-hub/main';
      var ts = Date.now();
      var jsonUrls = [
        'data/users.json?t=' + ts,
        ghPublic + '/data/users.json?t=' + ts,
        ghRaw + '/data/users.json?t=' + ts
      ];
      var seen = {};
      for (var i = 0; i < jsonUrls.length; i++) {
        var u = jsonUrls[i];
        if (seen[u]) continue;
        seen[u] = true;
        try {
          var res = await fetchWithFastTimeout(u, { method: 'GET' }, 2500);
          if (!res || !res.ok) continue;
          var ct = String(res.headers && res.headers.get ? res.headers.get('content-type') : '').toLowerCase();
          if (ct.indexOf('text/html') !== -1) continue;
          var data = await res.json().catch(function () { return null; });
          if (!data || typeof data !== 'object') continue;
          var deletedFromData = (data.deletedUsers && typeof data.deletedUsers === 'object') ? data.deletedUsers : {};
          var rawUsers = Array.isArray(data.users)
            ? data.users
            : (data.users && typeof data.users === 'object' ? Object.values(data.users) : []);
          var map = {};
          var ovFast = readLocalOverlaySafe();
          var ovDeletedChanged = false;
          for (var j = 0; j < rawUsers.length; j++) {
            var norm = normalizeUserRecord(rawUsers[j]);
            if (!norm) continue;
            var nEmail = norm.profile.email;
            var nUid = norm.profile.uid;
            var isDeletedOnServer = Boolean(deletedFromData[nUid] || deletedFromData[nEmail]);
            if (!isDeletedOnServer) {
              for (var dkServer in deletedFromData) {
                var dvServer = deletedFromData[dkServer];
                if (dvServer && (dvServer.uid === nUid || (dvServer.email && String(dvServer.email).toLowerCase() === nEmail))) {
                  isDeletedOnServer = true;
                  break;
                }
              }
            }
            if (isDeletedOnServer) continue;
            // If a local tombstone exists but server data has a newer re-registered account for this email, clear the stale local tombstone
            if (ovFast && ovFast.deletedUsers) {
              var localTomb = ovFast.deletedUsers[nEmail] || ovFast.deletedUsers[nUid];
              if (localTomb) {
                var tombMs = Date.parse(String(localTomb.deletedAt || '')) || 0;
                var userMs = Math.max(
                  Date.parse(String(norm.profile.createdAt || '')) || 0,
                  Date.parse(String(norm.profile.updatedAt || '')) || 0
                );
                if (userMs > tombMs && nUid !== localTomb.uid) {
                  delete ovFast.deletedUsers[nEmail];
                  delete ovFast.deletedUsers[nUid];
                  for (var lk in ovFast.deletedUsers) {
                    if (ovFast.deletedUsers[lk] && String(ovFast.deletedUsers[lk].email || '').toLowerCase() === nEmail) {
                      delete ovFast.deletedUsers[lk];
                    }
                  }
                  ovDeletedChanged = true;
                }
              }
            }
            if (!isFastUserDeleted(nEmail, nUid, ovFast)) {
              map[nEmail] = norm;
            }
          }
          if (ovDeletedChanged) {
            safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ovFast), false);
          }
          if (Object.keys(map).length > 0) {
            staticUsersCache = {
              byEmail: map,
              allProfiles: Object.values(map).map(function (r) { return r.profile; }),
              progress: (data.userProgress && typeof data.userProgress === 'object') ? data.userProgress : {},
              requests: Array.isArray(data.subscriptionRequests) ? data.subscriptionRequests : [],
              deletedUsers: Object.assign({}, deletedFromData)
            };
            staticUsersLoadedAt = Date.now();
            return staticUsersCache;
          }
        } catch (_) {}
      }

      // Secondary fast fallback: if SheetJS is ALREADY loaded in window.XLSX, parse data/users.xlsx
      if (global.XLSX) {
        var xlsxUrls = [
          'data/users.xlsx?t=' + ts,
          ghPublic + '/data/users.xlsx?t=' + ts,
          ghRaw + '/data/users.xlsx?t=' + ts
        ];
        for (var k = 0; k < xlsxUrls.length; k++) {
          try {
            var xRes = await fetchWithFastTimeout(xlsxUrls[k], { method: 'GET' }, 3000);
            if (!xRes || !xRes.ok) continue;
            var buf = await xRes.arrayBuffer();
            if (!buf || !buf.byteLength) continue;
            var wb = global.XLSX.read(buf, { type: 'array' });
            var sheetName = wb.SheetNames.find(function (n) { return String(n).toLowerCase() === 'users'; }) || wb.SheetNames[0];
            var rows = sheetName ? global.XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' }) : [];
            var xMap = {};
            for (var rIdx = 0; rIdx < rows.length; rIdx++) {
              var xNorm = normalizeUserRecord(rows[rIdx]);
              if (xNorm && !isFastUserDeleted(xNorm.profile.email, xNorm.profile.uid, ovFast)) {
                xMap[xNorm.profile.email] = xNorm;
              }
            }
            if (Object.keys(xMap).length > 0) {
              staticUsersCache = {
                byEmail: xMap,
                allProfiles: Object.values(xMap).map(function (r) { return r.profile; }),
                progress: {},
                requests: []
              };
              staticUsersLoadedAt = Date.now();
              return staticUsersCache;
            }
          } catch (_) {}
        }
      }
      return staticUsersCache;
    })();
    staticPrewarmPromise = run;
    try {
      return await run;
    } finally {
      if (staticPrewarmPromise === run) staticPrewarmPromise = null;
    }
  }

  function isEntitledFast(p) {
    if (!p) return false;
    if (normalizeAccountStatusFast(p.accountStatus, p.email) === 'inactive') return false;
    var life = evaluateMembershipLifecycleFast(p.membershipStatus, p.membershipExpiresAt);
    if (life.status === 'inactive') return false;
    if (life.status === 'active' || life.status === 'grace_period') return true;
    return (
      (Array.isArray(p.subscribedCourses) && p.subscribedCourses.length > 0) ||
      (Array.isArray(p.subscribedLessonIds) && p.subscribedLessonIds.length > 0) ||
      (Array.isArray(p.practiceCourses) && p.practiceCourses.length > 0) ||
      (Array.isArray(p.practiceLessonIds) && p.practiceLessonIds.length > 0)
    );
  }

  function mergeFastProfileEntitlementSafe(remoteProf, localProf, localIsAdminEdited, localPendingGithubSync) {
    if (!remoteProf) return localProf;
    if (!localProf) return remoteProf;
    var remoteTs = parseTsFast(remoteProf.updatedAt);
    var localTs = parseTsFast(localProf.updatedAt);
    var remoteMemMs = parseTsFast(remoteProf.membershipUpdatedAt);
    var localMemMs = parseTsFast(localProf.membershipUpdatedAt);
    var earliestReg = pickEarliestRegFast(
      remoteProf.registeredAt,
      remoteProf.createdAt,
      localProf.registeredAt,
      localProf.createdAt
    );

    if (localIsAdminEdited) {
      var remoteMemClearlyNewer =
        !localPendingGithubSync &&
        ((localMemMs > 0 && remoteMemMs > localMemMs + 1000) ||
          (localMemMs === 0 && remoteMemMs > 0 && remoteTs > localTs + 1000));
      if (!remoteMemClearlyNewer) {
        return Object.assign({}, localProf, {
          createdAt: earliestReg || localProf.createdAt || remoteProf.createdAt || ''
        }, earliestReg ? { registeredAt: earliestReg } : {});
      }
    }

    var remoteEnt = isEntitledFast(remoteProf);
    var localEnt = isEntitledFast(localProf);
    var keepRemoteEnt = false;
    if (remoteMemMs > 0 && localMemMs > 0 && remoteMemMs !== localMemMs) {
      keepRemoteEnt = remoteMemMs > localMemMs;
    } else if (remoteMemMs > 0 && localMemMs === 0) {
      keepRemoteEnt = (remoteEnt || !localEnt) ? true : (localTs === 0 || remoteMemMs > localTs);
    } else if (localMemMs > 0 && remoteMemMs === 0) {
      keepRemoteEnt = (localEnt || !remoteEnt) ? false : !(remoteTs === 0 || localMemMs > remoteTs);
    } else if (remoteEnt !== localEnt) {
      keepRemoteEnt = remoteEnt;
    } else {
      keepRemoteEnt = remoteTs >= localTs;
    }

    var metaSrc = localTs > remoteTs ? localProf : remoteProf;
    var entSrc = keepRemoteEnt ? remoteProf : localProf;
    var accSrc = remoteMemMs !== localMemMs ? entSrc : (remoteTs >= localTs ? remoteProf : localProf);
    var life = evaluateMembershipLifecycleFast(entSrc.membershipStatus, entSrc.membershipExpiresAt);
    var resolvedMemUpdatedAt = String(
      entSrc.membershipUpdatedAt ||
        (keepRemoteEnt ? localProf.membershipUpdatedAt : remoteProf.membershipUpdatedAt) ||
        ''
    ).trim();
    var merged = Object.assign({}, remoteProf, metaSrc, {
      uid: remoteProf.uid || localProf.uid,
      role:
        remoteProf.role === 'admin' || localProf.role === 'admin'
          ? 'admin'
          : normalizeClientRole(metaSrc.role, metaSrc.email),
      accountStatus: normalizeAccountStatusFast(accSrc.accountStatus, metaSrc.email),
      membershipStatus: life.status,
      daysUntilExpiry: life.daysRemaining,
      membershipPlan: String(entSrc.membershipPlan || 'none'),
      membershipExpiresAt: String(entSrc.membershipExpiresAt || ''),
      subscribedLessonIds: Array.isArray(entSrc.subscribedLessonIds) ? entSrc.subscribedLessonIds.slice() : [],
      subscribedCourses: Array.isArray(entSrc.subscribedCourses) ? entSrc.subscribedCourses.slice() : [],
      practiceLessonIds: Array.isArray(entSrc.practiceLessonIds) ? entSrc.practiceLessonIds.slice() : [],
      practiceCourses: Array.isArray(entSrc.practiceCourses) ? entSrc.practiceCourses.slice() : [],
      coursePasses: Array.isArray(entSrc.coursePasses) ? entSrc.coursePasses.slice() : (Array.isArray(entSrc.subscribedCourses) ? entSrc.subscribedCourses.slice() : []),
      createdAt: earliestReg || metaSrc.createdAt || ''
    });
    if (earliestReg) merged.registeredAt = earliestReg;
    if (resolvedMemUpdatedAt) merged.membershipUpdatedAt = resolvedMemUpdatedAt;
    return merged;
  }

  function findCandidateRecord(email, staticStore) {
    var clean = String(email || '').trim().toLowerCase();
    var ov = readLocalOverlaySafe();
    if (isFastUserDeleted(clean, null, ov)) {
      return null;
    }
    var ovMatch = null;
    Object.values(ov.users || {}).forEach(function (entry) {
      var norm = normalizeUserRecord(entry);
      if (norm && norm.profile.email === clean) {
        if (!isFastUserDeleted(clean, norm.profile.uid, ov)) {
          ovMatch = norm;
        }
      }
    });
    var staticMatch = staticStore && staticStore.byEmail ? staticStore.byEmail[clean] || null : null;
    if (staticMatch && isFastUserDeleted(clean, staticMatch.uid, ov)) {
      staticMatch = null;
    }
    if (ovMatch && staticMatch) {
      var mergedProf = mergeFastProfileEntitlementSafe(
        staticMatch.profile,
        ovMatch.profile,
        Boolean(ovMatch._adminEditedLocal),
        Boolean(ovMatch._pendingGithubSync)
      );
      return {
        uid: staticMatch.uid || ovMatch.uid,
        passwordHash: ovMatch.passwordHash || staticMatch.passwordHash,
        profile: mergedProf,
        _adminEditedLocal: Boolean(ovMatch._adminEditedLocal),
        _pendingGithubSync: Boolean(ovMatch._pendingGithubSync),
        _syncedToBackend: Boolean(ovMatch._syncedToBackend)
      };
    }
    return ovMatch || staticMatch || null;
  }

  function resolveWorkerLoginCandidates() {
    var lb = global.LinguaBackend || null;
    if (lb && typeof lb.getApiBaseCandidates === 'function') {
      var list = lb.getApiBaseCandidates();
      if (Array.isArray(list) && list.length > 0) {
        return list.map(function (base) {
          var clean = String(base || '').replace(/\/+$/, '');
          return { base: clean, url: (clean ? clean : '') + '/api/auth/login' };
        });
      }
    }
    if (lb && typeof lb.apiUrl === 'function') {
      return [{ base: '', url: lb.apiUrl('/api/auth/login') }];
    }
    return [{ base: 'https://edu-learning-hub.suyi-huper.workers.dev', url: 'https://edu-learning-hub.suyi-huper.workers.dev/api/auth/login' }];
  }

  async function fastWorkerLoginRequest(email, password, timeoutMs, passwordHash, explicitBase) {
    var lb = global.LinguaBackend || null;
    var candidates = resolveWorkerLoginCandidates();
    if (explicitBase) {
      var cleanBase = String(explicitBase || '').trim().replace(/\/+$/, '');
      if (cleanBase) {
        candidates = [{ url: cleanBase + '/api/auth/login', base: cleanBase }].concat(candidates);
      }
    }
    var lastErr = null;
    for (var i = 0; i < candidates.length; i++) {
      var cand = candidates[i];
      var perMs = candidates.length > 1 ? Math.min(timeoutMs || 5000, i === 0 ? 3500 : 4000) : (timeoutMs || 5000);
      try {
        var payload = { email: email };
        if (password) payload.password = password;
        if (passwordHash) payload.passwordHash = passwordHash;
        var res = await fetchWithFastTimeout(
          cand.url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          },
          perMs
        );
        var rawText = await res.text().catch(function () { return ''; });
        var ctype = String(res.headers && res.headers.get ? res.headers.get('content-type') : '').toLowerCase();
        var trimmed = rawText.trim();
        if (ctype.indexOf('text/html') !== -1 || /^<(?:!doctype|html)/i.test(trimmed)) {
          continue;
        }
        var data = null;
        try {
          data = trimmed ? JSON.parse(trimmed) : null;
        } catch (_) {
          data = null;
        }
        if (cand.base && lb && typeof lb.markReachableApiOrigin === 'function' && (res.ok || data)) {
          lb.markReachableApiOrigin(cand.base);
        }
        return { ok: Boolean(res.ok), status: res.status, data: data };
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) throw lastErr;
    return { ok: false, status: 503, data: null };
  }

  function normalizeClientRole(rawRole, email) {
    var cleanEmail = String(email || '').trim().toLowerCase();
    if (cleanEmail === ADMIN_EMAIL.toLowerCase()) return 'admin';
    var r = String(rawRole || '').trim().toLowerCase();
    if (r === 'admin') return 'admin';
    if (r === 'teacher') return 'teacher';
    return 'student';
  }

  function buildAuthSummary(profile) {
    return {
      uid: profile.uid,
      email: profile.email,
      displayName: profile.username,
      role: normalizeClientRole(profile.role, profile.email),
      accountStatus: normalizeAccountStatusFast(profile.accountStatus, profile.email),
      mustChangePassword: Boolean(profile.mustChangePassword)
    };
  }

  function installFastAuthWrapper() {
    var api = global.LinguaAuth;
    if (!api || api.__fastAuthInstalled) return;
    api.__fastAuthInstalled = true;
    global.__linguaFastAuthInstalled = true;

    var origGetState = typeof api.getState === 'function' ? api.getState.bind(api) : null;
    var origSubscribe = typeof api.subscribe === 'function' ? api.subscribe.bind(api) : null;
    var origLogout = typeof api.logout === 'function' ? api.logout.bind(api) : null;

    function findHydratedProfile(savedUid, ov, cachedSnap) {
      var directEntry = savedUid && ov.users && ov.users[savedUid] ? normalizeUserRecord(ov.users[savedUid]) : null;
      var snapRec = cachedSnap && cachedSnap.profile ? normalizeUserRecord(cachedSnap.profile) : null;
      var targetEmail = String((directEntry && directEntry.profile.email) || (snapRec && snapRec.profile.email) || '').trim().toLowerCase();
      var ovMatch = directEntry;
      if (!ovMatch && targetEmail) {
        Object.values(ov.users || {}).some(function (u) {
          var normU = normalizeUserRecord(u);
          if (normU && normU.profile && normU.profile.email === targetEmail) {
            ovMatch = normU;
            return true;
          }
          return false;
        });
      }
      if (ovMatch && snapRec && snapRec.profile.email === ovMatch.profile.email) {
        return mergeFastProfileEntitlementSafe(
          snapRec.profile,
          ovMatch.profile,
          Boolean(ovMatch._adminEditedLocal),
          Boolean(ovMatch._pendingGithubSync)
        );
      }
      if (ovMatch && ovMatch.profile) return ovMatch.profile;
      if (snapRec && snapRec.profile) return snapRec.profile;
      return cachedSnap && cachedSnap.profile ? cachedSnap.profile : null;
    }

    function applyHydratedSessionSnapshot(hydratedProfile, ov, cachedSnap) {
      if (!hydratedProfile || !hydratedProfile.uid || !hydratedProfile.email) return false;
      var hydratedRole = normalizeClientRole(hydratedProfile.role, hydratedProfile.email);
      if (hydratedProfile.emailVerified === false && hydratedRole !== 'admin') {
        fastSessionOverride = null;
        clearAllFastAuthStores();
        return false;
      }
      var accStatus = normalizeAccountStatusFast(hydratedProfile.accountStatus, hydratedProfile.email);
      if (accStatus === 'inactive') {
        fastSessionOverride = null;
        clearAllFastAuthStores();
        if (typeof api.forceSignOutDisabledAccount === 'function') {
          void api.forceSignOutDisabledAccount(ACCOUNT_DISABLED_MSG);
        }
        return false;
      }
      var life = evaluateMembershipLifecycleFast(hydratedProfile.membershipStatus, hydratedProfile.membershipExpiresAt);
      var normalizedHydrated = Object.assign({}, hydratedProfile, {
        role: hydratedRole,
        accountStatus: accStatus,
        membershipStatus: life.status,
        daysUntilExpiry: life.daysRemaining
      });
      var savedSummary = buildAuthSummary(normalizedHydrated);
      var savedIsAdmin = savedSummary.role === 'admin';
      var savedIsTeacher = savedIsAdmin || savedSummary.role === 'teacher';
      var ovProfiles = Object.values((ov && ov.users) || {})
        .map(normalizeUserRecord)
        .filter(Boolean)
        .map(function (r) { return r.profile; });
      var bestHydratedProg = pickBestUserProgressFast(
        normalizedHydrated.uid,
        ov && ov.progress && ov.progress[normalizedHydrated.uid],
        cachedSnap && cachedSnap.userProgress,
        staticUsersCache && staticUsersCache.progress && staticUsersCache.progress[normalizedHydrated.uid]
      );
      safeStorageSet(SESSION_UID_STORAGE_KEY, normalizedHydrated.uid, true);
      fastSessionOverride = {
        ready: true,
        user: savedSummary,
        profile: normalizedHydrated,
        isAdmin: savedIsAdmin,
        isTeacher: savedIsTeacher,
        adminClaimed: savedIsAdmin,
        myRequests: cachedSnap && Array.isArray(cachedSnap.myRequests) ? cachedSnap.myRequests : undefined,
        userProgress: bestHydratedProg || undefined,
        allUsers: savedIsAdmin && ovProfiles.length > 0 ? ovProfiles : undefined
      };
      if (typeof api.syncSessionFromExternal === 'function') {
        api.syncSessionFromExternal(fastSessionOverride);
      }
      return true;
    }

    // Immediately hydrate fastSessionOverride from localStorage / sessionStorage using UID or Email match
    try {
      var savedUid = String(safeStorageGet(SESSION_UID_STORAGE_KEY) || '').trim();
      var cachedSnap = readSessionCacheSafe();
      var effectiveUid = savedUid || (cachedSnap && cachedSnap.profile ? String(cachedSnap.profile.uid || '').trim() : '');
      if (effectiveUid) {
        var ov = readLocalOverlaySafe();
        var hydratedProfile = findHydratedProfile(effectiveUid, ov, cachedSnap);
        if (hydratedProfile) {
          applyHydratedSessionSnapshot(hydratedProfile, ov, cachedSnap);
        }
      }
    } catch (_) {}

    // Asynchronous IndexedDB recovery if WebKit evicted localStorage after background tab suspend
    async function recoverFastSessionFromIdb() {
      if (explicitLoggedOut || isLoggingOut) return false;
      var startEpoch = authSessionEpoch;
      var curBase = origGetState ? origGetState() : null;
      var curSyncUid = String(safeStorageGet(SESSION_UID_STORAGE_KEY) || '').trim();
      var curApiTok = String(safeStorageGet(API_TOKEN_STORAGE_KEY) || '').trim();
      if (fastSessionOverride && fastSessionOverride.user && curBase && curBase.user && curSyncUid && curApiTok) {
        return false;
      }
      try {
        var results = await Promise.all([
          idbGetAuthValue('sessionUid'),
          idbGetAuthValue('sessionCache'),
          idbGetAuthValue('apiToken'),
          idbGetAuthValue('overlayUsers')
        ]);
        if (explicitLoggedOut || isLoggingOut || authSessionEpoch !== startEpoch) return false;
        var idbUid = typeof results[0] === 'string' ? results[0].trim() : '';
        var idbSnap = results[1] && typeof results[1] === 'object' ? results[1] : null;
        var idbToken = typeof results[2] === 'string' ? results[2].trim() : '';
        var idbUsers = results[3] && typeof results[3] === 'object' ? results[3] : null;

        if (!idbUid && !(idbSnap && idbSnap.profile && idbSnap.profile.uid)) return false;

        if (idbToken && !safeStorageGet(API_TOKEN_STORAGE_KEY)) {
          safeStorageSet(API_TOKEN_STORAGE_KEY, idbToken, true);
        }
        var ov = readLocalOverlaySafe();
        if (idbUsers) {
          Object.keys(idbUsers).forEach(function (k) {
            if (!ov.users[k] && idbUsers[k] && idbUsers[k].profile) {
              ov.users[k] = idbUsers[k];
            }
          });
          safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ov), false);
        }
        var targetUid = idbUid || (idbSnap && idbSnap.profile ? String(idbSnap.profile.uid).trim() : '');
        if (idbSnap && idbSnap.profile && idbSnap.profile.uid && !readSessionCacheSafe()) {
          safeStorageSet(SESSION_CACHE_KEY, JSON.stringify(idbSnap), true);
        }
        var recoveredProfile = findHydratedProfile(targetUid, ov, idbSnap || readSessionCacheSafe());
        if (recoveredProfile && applyHydratedSessionSnapshot(recoveredProfile, ov, idbSnap || readSessionCacheSafe())) {
          notifyAllListeners();
          return true;
        }
      } catch (_) {}
      return false;
    }

    void recoverFastSessionFromIdb();
    if (typeof global.addEventListener === 'function') {
      var lastResumeCheckAt = 0;
      var lastAccessRefreshAt = 0;
      var onResumeCheck = function () {
        var now = Date.now();
        if (now - lastResumeCheckAt < 1500) return;
        lastResumeCheckAt = now;
        void recoverFastSessionFromIdb();
        if (fastSessionOverride && fastSessionOverride.user) {
          notifyAllListeners();
          if (now - lastAccessRefreshAt > 45000 && typeof api.refreshStudentAccessAndRequests === 'function') {
            lastAccessRefreshAt = now;
            void api.refreshStudentAccessAndRequests({ force: false }).catch(function () {});
          }
        }
      };
      global.addEventListener('pageshow', onResumeCheck);
      global.addEventListener('focus', onResumeCheck);
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') onResumeCheck();
        });
      }
    }

    function computeMergedState() {
      var base = origGetState ? origGetState() : { ready: true, user: null, profile: null, isAdmin: false, isTeacher: false };
      if (explicitLoggedOut || isLoggingOut) {
        return {
          ready: true,
          user: null,
          profile: null,
          userProgress: null,
          isAdmin: false,
          isTeacher: false,
          adminClaimed: Boolean(base && base.adminClaimed),
          myRequests: [],
          allRequests: [],
          allUsers: [],
          allProgress: {},
          lessonCatalog: (base && base.lessonCatalog) || {},
          siteConfig: base && base.siteConfig,
          lastError: base && base.lastError ? base.lastError : null
        };
      }
      if (!fastSessionOverride) return base;
      var fastEmail = (fastSessionOverride.profile && fastSessionOverride.profile.email) || (fastSessionOverride.user && fastSessionOverride.user.email) || '';
      var baseEmail = (base.profile && base.profile.email) || (base.user && base.user.email) || '';
      var fastAcc = normalizeAccountStatusFast(
        (fastSessionOverride.profile && fastSessionOverride.profile.accountStatus) || (fastSessionOverride.user && fastSessionOverride.user.accountStatus),
        fastEmail
      );
      var baseAcc = normalizeAccountStatusFast(
        (base.profile && base.profile.accountStatus) || (base.user && base.user.accountStatus),
        baseEmail
      );
      if (fastAcc === 'inactive' || baseAcc === 'inactive') {
        return {
          ready: true,
          user: null,
          profile: null,
          userProgress: null,
          isAdmin: false,
          isTeacher: false,
          adminClaimed: Boolean(base && base.adminClaimed),
          myRequests: [],
          allRequests: [],
          allUsers: [],
          allProgress: {},
          lessonCatalog: (base && base.lessonCatalog) || {},
          siteConfig: base && base.siteConfig,
          lastError: (base && base.lastError) || ACCOUNT_DISABLED_MSG
        };
      }
      var sameUser = Boolean(
        base &&
        base.user &&
        fastSessionOverride.user &&
        (base.user.uid === fastSessionOverride.user.uid ||
          String(base.user.email || '').toLowerCase() === String(fastSessionOverride.user.email || '').toLowerCase())
      );
      var mergedAdmin = sameUser ? Boolean(fastSessionOverride.isAdmin || base.isAdmin) : Boolean(fastSessionOverride.isAdmin);
      var mergedRole = normalizeClientRole(
        (fastSessionOverride.profile && fastSessionOverride.profile.role) ||
          (fastSessionOverride.user && fastSessionOverride.user.role) ||
          (sameUser && base.profile && base.profile.role) ||
          (sameUser && base.user && base.user.role),
        fastEmail || (sameUser ? baseEmail : '')
      );
      if (mergedRole !== 'admin') {
        mergedAdmin = false;
      }
      var merged = Object.assign({}, base, fastSessionOverride, {
        ready: true,
        isAdmin: mergedAdmin,
        isTeacher: sameUser
          ? Boolean(mergedAdmin || fastSessionOverride.isTeacher || base.isTeacher || mergedRole === 'teacher')
          : Boolean(mergedAdmin || fastSessionOverride.isTeacher || mergedRole === 'teacher')
      });
      if (sameUser && base.profile) {
        merged.profile = mergeFastProfileEntitlementSafe(base.profile, fastSessionOverride.profile, false, false);
      }
      if (merged.profile) {
        var life = evaluateMembershipLifecycleFast(merged.profile.membershipStatus, merged.profile.membershipExpiresAt);
        merged.profile = Object.assign({}, merged.profile, {
          role: mergedRole,
          accountStatus: normalizeAccountStatusFast(merged.profile.accountStatus, merged.profile.email),
          membershipStatus: life.status,
          daysUntilExpiry: life.daysRemaining
        });
      }
      if (sameUser && Array.isArray(base.myRequests)) {
        merged.myRequests = base.myRequests;
      } else if (!sameUser && !Array.isArray(fastSessionOverride.myRequests)) {
        merged.myRequests = [];
      }
      var activeUidForProg = String(
        (merged.user && merged.user.uid) ||
          (merged.profile && merged.profile.uid) ||
          ''
      ).trim();
      if (activeUidForProg) {
        var ovNowProg = readLocalOverlaySafe().progress || {};
        merged.userProgress = pickBestUserProgressFast(
          activeUidForProg,
          sameUser && base ? base.userProgress : null,
          fastSessionOverride.userProgress,
          ovNowProg[activeUidForProg]
        ) || createDefaultUserProgressFast(activeUidForProg);
      } else {
        merged.userProgress = null;
      }
      if (!mergedAdmin) {
        merged.allUsers = [];
        merged.allRequests = [];
        merged.allProgress = {};
      } else {
        // Prefer authoritative base.allUsers from backend over stale fast-login static allUsers,
        // and NEVER hide live authoritative database rows behind stale local browser tombstones!
        var hasAuthoritativeBaseUsers = Array.isArray(base.allUsers) && base.allUsers.length > 0;
        if (hasAuthoritativeBaseUsers) {
          merged.allUsers = base.allUsers;
        } else if (Array.isArray(merged.allUsers)) {
          var ovAllFast = readLocalOverlaySafe();
          merged.allUsers = merged.allUsers.filter(function (u) {
            return !isFastUserDeleted(u && u.email, u && u.uid, ovAllFast);
          });
        }
        if (!fastSessionOverride.allRequests && Array.isArray(base.allRequests)) {
          merged.allRequests = base.allRequests;
        }
        var ovAllProg = readLocalOverlaySafe().progress || {};
        var mergedAllProg = Object.assign({}, (base && base.allProgress) || {}, (fastSessionOverride && fastSessionOverride.allProgress) || {});
        Object.keys(ovAllProg).forEach(function (pUid) {
          var picked = pickBestUserProgressFast(pUid, ovAllProg[pUid], mergedAllProg[pUid]);
          if (picked) mergedAllProg[pUid] = picked;
        });
        merged.allProgress = mergedAllProg;
      }
      return merged;
    }

    function notifyAllListeners() {
      var snap = computeMergedState();
      extraSubscribers.slice().forEach(function (fn) {
        try { fn(snap); } catch (_) {}
      });
      try {
        if (typeof global.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          global.dispatchEvent(new CustomEvent('lingua-auth-change', { detail: snap }));
        }
      } catch (_) {}
    }

    api.getState = function () {
      return computeMergedState();
    };

    if (origSubscribe) {
      api.subscribe = function (listener) {
        if (typeof listener !== 'function') return function () {};
        extraSubscribers.push(listener);
        var unsubOrig = origSubscribe(function (nextBase) {
          if (!explicitLoggedOut && !isLoggingOut && fastSessionOverride && nextBase && nextBase.user && fastSessionOverride.user) {
            var sameUser =
              nextBase.user.uid === fastSessionOverride.user.uid ||
              String(nextBase.user.email || '').toLowerCase() === String(fastSessionOverride.user.email || '').toLowerCase();
            if (sameUser) {
              var nextProfMerged = nextBase.profile
                ? mergeFastProfileEntitlementSafe(nextBase.profile, fastSessionOverride.profile, false, false)
                : fastSessionOverride.profile;
              var mergedProgSub = pickBestUserProgressFast(
                nextBase.user.uid,
                nextBase.userProgress,
                fastSessionOverride.userProgress
              );
              fastSessionOverride = Object.assign({}, fastSessionOverride, {
                user: nextBase.user,
                profile: nextProfMerged,
                myRequests: Array.isArray(nextBase.myRequests) ? nextBase.myRequests : fastSessionOverride.myRequests,
                userProgress: mergedProgSub || fastSessionOverride.userProgress,
                allUsers: Array.isArray(nextBase.allUsers) && nextBase.allUsers.length > 0 ? nextBase.allUsers : fastSessionOverride.allUsers,
                allRequests: Array.isArray(nextBase.allRequests) ? nextBase.allRequests : fastSessionOverride.allRequests,
                allProgress: nextBase.allProgress || fastSessionOverride.allProgress
              });
            }
          }
          try { listener(computeMergedState()); } catch (_) {}
        });
        return function () {
          extraSubscribers = extraSubscribers.filter(function (fn) { return fn !== listener; });
          if (typeof unsubOrig === 'function') unsubOrig();
        };
      };
    }

    if (origLogout) {
      api.logout = async function () {
        authSessionEpoch += 1;
        isLoggingOut = true;
        fastSessionOverride = null;
        clearAllFastAuthStores();
        var logoutPromise = origLogout();
        notifyAllListeners();
        try {
          return await logoutPromise;
        } finally {
          fastSessionOverride = null;
          clearAllFastAuthStores();
          isLoggingOut = false;
          notifyAllListeners();
        }
      };
    }

    var origRegisterWithEmail = typeof api.registerWithEmail === 'function' ? api.registerWithEmail.bind(api) : null;
    if (origRegisterWithEmail) {
      api.registerWithEmail = async function (params, options) {
        explicitLoggedOut = false;
        isLoggingOut = false;
        authSessionEpoch += 1;
        fastSessionOverride = null;
        var cleanEmail = String((params && params.email) || '').trim().toLowerCase();
        // Do NOT clear deletedUsers tombstones before calling origRegisterWithEmail:
        // keeping tombstones intact ensures offline duplicate checks ignore deleted accounts,
        // while online registration consults the authoritative backend first.
        var resProf = await origRegisterWithEmail(params, options);
        if (cleanEmail) {
          var newUid = String((resProf && resProf.uid) || '').trim();
          var ovReg = readLocalOverlaySafe();
          if (ovReg) {
            if (ovReg.deletedUsers) {
              delete ovReg.deletedUsers[cleanEmail];
              if (newUid) delete ovReg.deletedUsers[newUid];
              for (var dK in ovReg.deletedUsers) {
                if (ovReg.deletedUsers[dK] && String(ovReg.deletedUsers[dK].email || '').toLowerCase() === cleanEmail) {
                  delete ovReg.deletedUsers[dK];
                }
              }
            }
            if (ovReg.users && newUid) {
              for (var uK in ovReg.users) {
                if (uK !== newUid && ovReg.users[uK] && ovReg.users[uK].profile && String(ovReg.users[uK].profile.email || '').toLowerCase() === cleanEmail) {
                  delete ovReg.users[uK];
                  if (ovReg.progress) delete ovReg.progress[uK];
                }
              }
            }
            safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ovReg), false);
          }
          if (staticUsersCache) {
            if (staticUsersCache.deletedUsers) {
              delete staticUsersCache.deletedUsers[cleanEmail];
              if (newUid) delete staticUsersCache.deletedUsers[newUid];
              for (var sK in staticUsersCache.deletedUsers) {
                if (staticUsersCache.deletedUsers[sK] && String(staticUsersCache.deletedUsers[sK].email || '').toLowerCase() === cleanEmail) {
                  delete staticUsersCache.deletedUsers[sK];
                }
              }
            }
            if (staticUsersCache.byEmail && staticUsersCache.byEmail[cleanEmail]) {
              delete staticUsersCache.byEmail[cleanEmail];
            }
            if (Array.isArray(staticUsersCache.allProfiles)) {
              staticUsersCache.allProfiles = staticUsersCache.allProfiles.filter(function (p) {
                return !p || String(p.email || '').toLowerCase() !== cleanEmail;
              });
            }
          }
          staticUsersLoadedAt = 0;
        }
        if (resProf && resProf.requiresEmailVerification) {
          fastSessionOverride = null;
        }
        notifyAllListeners();
        return resProf;
      };
    }

    var origVerifyEmailRegistration =
      typeof api.verifyEmailRegistration === 'function' ? api.verifyEmailRegistration.bind(api) : null;
    if (origVerifyEmailRegistration) {
      api.verifyEmailRegistration = async function (params) {
        authSessionEpoch += 1;
        fastSessionOverride = null;
        clearAllFastAuthStores();
        var vRes = await origVerifyEmailRegistration(params);
        staticUsersLoadedAt = 0;
        var verifiedUid = String((vRes && vRes.uid) || (params && params.uid) || '').trim();
        var verifiedEmail = String((vRes && vRes.email) || (params && params.email) || '').trim().toLowerCase();
        if (verifiedUid || verifiedEmail) {
          var ovVer = readLocalOverlaySafe();
          if (ovVer && ovVer.users) {
            var ovChanged = false;
            for (var vK in ovVer.users) {
              var rec = ovVer.users[vK];
              if (
                rec &&
                rec.profile &&
                ((verifiedUid && (vK === verifiedUid || rec.profile.uid === verifiedUid)) ||
                  (verifiedEmail && String(rec.profile.email || '').trim().toLowerCase() === verifiedEmail))
              ) {
                rec.profile.emailVerified = true;
                ovChanged = true;
              }
            }
            if (ovChanged) {
              safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ovVer), false);
            }
          }
          if (staticUsersCache && staticUsersCache.byEmail && verifiedEmail && staticUsersCache.byEmail[verifiedEmail]) {
            if (staticUsersCache.byEmail[verifiedEmail].profile) {
              staticUsersCache.byEmail[verifiedEmail].profile.emailVerified = true;
            }
          }
        }
        fastSessionOverride = null;
        notifyAllListeners();
        return vRes;
      };
    }

    api.loginWithEmail = async function (email, password) {
      var cleanEmail = String(email || '').trim().toLowerCase();
      var rawPassword = String(password || '');
      if (!cleanEmail || !rawPassword) {
        throw new Error('Please enter both your email and password.');
      }

      if (isFastUserDeleted(cleanEmail, null)) {
        throw new Error('Incorrect email or password.');
      }

      // 1. INSTANT PATH (< 1s): Check pre-warmed static data/users.json + local overlay FIRST
      var staticStore = await loadFastStaticUsers(false);
      if (isFastUserDeleted(cleanEmail, null)) {
        throw new Error('Incorrect email or password.');
      }
      var matchedRecord = findCandidateRecord(cleanEmail, staticStore);

      if (matchedRecord && matchedRecord.passwordHash) {
        var validLocal = await verifyCredentialFast(rawPassword, matchedRecord.passwordHash);
        if (validLocal) {
          var localRoleFast = normalizeClientRole(matchedRecord.profile.role, cleanEmail);
          var localNeedsVerify = matchedRecord.profile.emailVerified === false && localRoleFast !== 'admin';
          if (normalizeAccountStatusFast(matchedRecord.profile.accountStatus, cleanEmail) === 'inactive' || localNeedsVerify) {
            var recheck = await fastWorkerLoginRequest(cleanEmail, rawPassword, 4500, matchedRecord.passwordHash).catch(function () { return null; });
            if (recheck && recheck.ok && recheck.data && recheck.data.success && recheck.data.token && recheck.data.user) {
              var activeProf = recheck.data.profile || matchedRecord.profile;
              var activeNorm = normalizeUserRecord({ uid: recheck.data.user.uid, profile: activeProf, passwordHash: matchedRecord.passwordHash, _syncedToBackend: true });
              matchedRecord = activeNorm || matchedRecord;
              safeStorageSet(API_TOKEN_STORAGE_KEY, String(recheck.data.token), true);
            } else if (
              (recheck && recheck.status === 403 && recheck.data && recheck.data.code === 'email-not-verified') ||
              localNeedsVerify
            ) {
              var unvErrFast = new Error(
                (recheck && recheck.data && recheck.data.error) ||
                  'Please verify your email address by clicking the link we sent to your inbox before signing in.'
              );
              unvErrFast.code = 'email-not-verified';
              unvErrFast.requiresEmailVerification = true;
              unvErrFast.uid = (recheck && recheck.data && recheck.data.uid) || matchedRecord.profile.uid;
              unvErrFast.email = (recheck && recheck.data && recheck.data.email) || cleanEmail;
              unvErrFast.username = (recheck && recheck.data && recheck.data.username) || matchedRecord.profile.username || '';
              throw unvErrFast;
            } else {
              var disabledMsg = (recheck && recheck.data && recheck.data.error) ? String(recheck.data.error) : ACCOUNT_DISABLED_MSG;
              throw new Error(disabledMsg);
            }
          }
          explicitLoggedOut = false;
          isLoggingOut = false;
          var loginEpoch = ++authSessionEpoch;
          var summary = buildAuthSummary(matchedRecord.profile);
          var isAdmin = summary.role === 'admin';
          var isTeacher = isAdmin || summary.role === 'teacher';
          safeStorageSet(SESSION_UID_STORAGE_KEY, matchedRecord.profile.uid, true);
          upsertUserInOverlay(matchedRecord);
          mirrorFastAuthToIdb(matchedRecord.profile.uid, matchedRecord.profile, summary, null, matchedRecord);

          var existingBase = origGetState ? origGetState() : {};
          var staticAllUsers = staticStore && Array.isArray(staticStore.allProfiles) ? staticStore.allProfiles : [matchedRecord.profile];
          var ovForFastProg = readLocalOverlaySafe();
          var initialFastProg = pickBestUserProgressFast(
            matchedRecord.profile.uid,
            ovForFastProg.progress && ovForFastProg.progress[matchedRecord.profile.uid],
            staticStore && staticStore.progress && staticStore.progress[matchedRecord.profile.uid]
          );
          if (initialFastProg) {
            mirrorFastAuthToIdb(matchedRecord.profile.uid, matchedRecord.profile, summary, null, matchedRecord, initialFastProg);
          }
          fastSessionOverride = {
            ready: true,
            user: summary,
            profile: matchedRecord.profile,
            isAdmin: isAdmin,
            isTeacher: isTeacher,
            adminClaimed: isAdmin || Boolean(existingBase.adminClaimed),
            userProgress: initialFastProg || undefined,
            allUsers: isAdmin ? staticAllUsers : [],
            allRequests: isAdmin ? (staticStore && Array.isArray(staticStore.requests) ? staticStore.requests : (existingBase.allRequests || [])) : []
          };
          try {
            if (global.sessionStorage) {
              global.sessionStorage.setItem(
                SESSION_CREDS_KEY,
                JSON.stringify({ email: cleanEmail, password: rawPassword, passwordHash: matchedRecord.passwordHash })
              );
            }
          } catch (_) {}
          if (typeof api.syncSessionFromExternal === 'function') {
            api.syncSessionFromExternal(fastSessionOverride, { email: cleanEmail, password: rawPassword });
          }
          notifyAllListeners();

          // Acquire Cloudflare Worker token (wait up to 1.8s so token is saved before login.html redirects!)
          var tokenPromise = fastWorkerLoginRequest(cleanEmail, rawPassword, 4500, matchedRecord.passwordHash)
            .then(function (cfRes) {
              if (explicitLoggedOut || isLoggingOut || authSessionEpoch !== loginEpoch) return null;
              if (cfRes && cfRes.status === 403 && cfRes.data && cfRes.data.code === 'account-inactive') {
                var inactiveErr = String(cfRes.data.error || ACCOUNT_DISABLED_MSG);
                fastSessionOverride = null;
                clearAllFastAuthStores();
                if (typeof api.forceSignOutDisabledAccount === 'function') {
                  void api.forceSignOutDisabledAccount(inactiveErr);
                } else if (origLogout) {
                  void origLogout();
                }
                notifyAllListeners();
                return 'ACCOUNT_INACTIVE';
              }
              if (cfRes && cfRes.status === 403 && cfRes.data && cfRes.data.code === 'email-not-verified') {
                fastSessionOverride = null;
                clearAllFastAuthStores();
                if (origLogout) {
                  void origLogout();
                }
                notifyAllListeners();
                return {
                  kind: 'EMAIL_NOT_VERIFIED',
                  uid: cfRes.data.uid || matchedRecord.profile.uid,
                  email: cfRes.data.email || cleanEmail,
                  username: cfRes.data.username || matchedRecord.profile.username || '',
                  error: cfRes.data.error || 'Please verify your email address before signing in.'
                };
              }
              if (cfRes && (cfRes.status === 401 || cfRes.status === 404)) {
                var delErr = String((cfRes.data && cfRes.data.error) || 'Incorrect email or password.');
                fastSessionOverride = null;
                clearAllFastAuthStores();
                var ovDel = readLocalOverlaySafe();
                ovDel.deletedUsers = ovDel.deletedUsers || {};
                var delTomb = { uid: matchedRecord.profile.uid, email: cleanEmail, deletedAt: new Date().toISOString() };
                ovDel.deletedUsers[cleanEmail] = delTomb;
                if (matchedRecord.profile.uid) ovDel.deletedUsers[matchedRecord.profile.uid] = delTomb;
                safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ovDel), false);
                if (staticUsersCache && staticUsersCache.deletedUsers) {
                  staticUsersCache.deletedUsers[cleanEmail] = delTomb;
                  if (matchedRecord.profile.uid) staticUsersCache.deletedUsers[matchedRecord.profile.uid] = delTomb;
                }
                if (typeof api.forceSignOutDisabledAccount === 'function') {
                  void api.forceSignOutDisabledAccount(delErr);
                } else if (origLogout) {
                  void origLogout();
                }
                notifyAllListeners();
                return 'ACCOUNT_DELETED_OR_INVALID';
              }
              if (cfRes && cfRes.ok && cfRes.data && cfRes.data.success && cfRes.data.token) {
                var syncedUid = (cfRes.data.user && cfRes.data.user.uid) || matchedRecord.profile.uid;
                safeStorageSet(API_TOKEN_STORAGE_KEY, String(cfRes.data.token), true);
                if (syncedUid) {
                  safeStorageSet(SESSION_UID_STORAGE_KEY, String(syncedUid), true);
                }
                if (cfRes.data.profile) {
                  var ovNow = readLocalOverlaySafe();
                  var prevOvRec = (ovNow.users && (ovNow.users[String(syncedUid)] || ovNow.users[matchedRecord.profile.uid])) || matchedRecord;
                  var safeMergedWorkerProf = mergeFastProfileEntitlementSafe(
                    cfRes.data.profile,
                    prevOvRec.profile || matchedRecord.profile,
                    Boolean(prevOvRec._adminEditedLocal),
                    Boolean(prevOvRec._pendingGithubSync)
                  );
                  var syncedRecord = {
                    uid: String(syncedUid),
                    profile: safeMergedWorkerProf,
                    passwordHash: matchedRecord.passwordHash,
                    _syncedToBackend: true,
                    _adminEditedLocal: Boolean(prevOvRec._adminEditedLocal),
                    _pendingGithubSync: Boolean(prevOvRec._pendingGithubSync)
                  };
                  upsertUserInOverlay(syncedRecord);
                  var mergedWorkerProg = pickBestUserProgressFast(
                    String(syncedUid),
                    cfRes.data.userProgress,
                    fastSessionOverride && fastSessionOverride.userProgress,
                    ovNow.progress && ovNow.progress[String(syncedUid)]
                  );
                  if (mergedWorkerProg) {
                    ovNow.progress = ovNow.progress || {};
                    ovNow.progress[String(syncedUid)] = mergedWorkerProg;
                    safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ovNow), false);
                  }
                  mirrorFastAuthToIdb(String(syncedUid), safeMergedWorkerProf, cfRes.data.user || summary, String(cfRes.data.token), syncedRecord, mergedWorkerProg);
                  var cfRole = normalizeClientRole(
                    (cfRes.data.user && cfRes.data.user.role) || safeMergedWorkerProf.role,
                    (cfRes.data.user && cfRes.data.user.email) || safeMergedWorkerProf.email
                  );
                  var workerPayload = {
                    user: cfRes.data.user || (fastSessionOverride && fastSessionOverride.user),
                    profile: safeMergedWorkerProf,
                    isAdmin: cfRole === 'admin' || isAdmin,
                    isTeacher: cfRole === 'admin' || cfRole === 'teacher' || isTeacher,
                    allUsers: Array.isArray(cfRes.data.allUsers) && cfRes.data.allUsers.length > 0 ? cfRes.data.allUsers : (fastSessionOverride && fastSessionOverride.allUsers),
                    allRequests: Array.isArray(cfRes.data.allRequests) ? cfRes.data.allRequests : (fastSessionOverride && fastSessionOverride.allRequests),
                    userProgress: mergedWorkerProg || (fastSessionOverride && fastSessionOverride.userProgress)
                  };
                  if (fastSessionOverride) {
                    fastSessionOverride = Object.assign({}, fastSessionOverride, workerPayload);
                  }
                  if (typeof api.syncSessionFromExternal === 'function') {
                    api.syncSessionFromExternal(workerPayload, { email: cleanEmail, password: rawPassword });
                  }
                  notifyAllListeners();
                } else {
                  mirrorFastAuthToIdb(String(syncedUid), null, null, String(cfRes.data.token), null);
                }
                return String(cfRes.data.token);
              }
              return null;
            })
            .catch(function () {
              return null;
            });

          var tokenOutcome = await Promise.race([
            tokenPromise,
            new Promise(function (resolve) { setTimeout(resolve, 1800); })
          ]);
          if (tokenOutcome === 'ACCOUNT_DELETED_OR_INVALID') {
            throw new Error('Incorrect email or password.');
          }
          if (tokenOutcome === 'ACCOUNT_INACTIVE') {
            throw new Error(ACCOUNT_DISABLED_MSG);
          }
          if (tokenOutcome && typeof tokenOutcome === 'object' && tokenOutcome.kind === 'EMAIL_NOT_VERIFIED') {
            var bgUnvErr = new Error(tokenOutcome.error);
            bgUnvErr.code = 'email-not-verified';
            bgUnvErr.requiresEmailVerification = true;
            bgUnvErr.uid = tokenOutcome.uid;
            bgUnvErr.email = tokenOutcome.email;
            bgUnvErr.username = tokenOutcome.username;
            throw bgUnvErr;
          }

          return summary;
        }
      }

      // 2. FAST FALLBACK (5s): Account not in users.json yet or password updated in Cloudflare D1
      var cfAttemptErr = null;
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          var cf = await fastWorkerLoginRequest(cleanEmail, rawPassword, 5000);
          if (cf.ok && cf.data && cf.data.success && cf.data.token && cf.data.user) {
            var liveProfile = cf.data.profile || {
              uid: cf.data.user.uid,
              username: cf.data.user.displayName || cleanEmail.split('@')[0],
              email: cleanEmail,
              role: cf.data.user.role || 'student',
              accountStatus: 'active',
              membershipStatus: 'free',
              membershipPlan: 'none',
              membershipExpiresAt: '',
              subscribedLessonIds: [],
              subscribedCourses: [],
              practiceLessonIds: [],
              practiceCourses: [],
              linkedProviders: ['password']
            };
            var liveSummary = buildAuthSummary(liveProfile);
            var liveIsAdmin = liveSummary.role === 'admin';
            var liveIsTeacher = liveIsAdmin || liveSummary.role === 'teacher';
            explicitLoggedOut = false;
            isLoggingOut = false;
            authSessionEpoch += 1;
            safeStorageSet(API_TOKEN_STORAGE_KEY, String(cf.data.token), true);
            safeStorageSet(SESSION_UID_STORAGE_KEY, String(liveSummary.uid), true);
            var salt = Math.random().toString(16).slice(2) + Date.now().toString(16);
            var cachedHash = 'sha256$' + salt + '$' + (await computeSha256Hex(salt + ':' + rawPassword));
            var liveRecord = { uid: liveSummary.uid, profile: liveProfile, passwordHash: cachedHash, _syncedToBackend: true };
            upsertUserInOverlay(liveRecord);
            var ovLive = readLocalOverlaySafe();
            var mergedLiveProg = pickBestUserProgressFast(
              liveSummary.uid,
              cf.data.userProgress,
              ovLive.progress && ovLive.progress[liveSummary.uid]
            );
            if (mergedLiveProg) {
              ovLive.progress = ovLive.progress || {};
              ovLive.progress[liveSummary.uid] = mergedLiveProg;
              safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ovLive), false);
            }
            mirrorFastAuthToIdb(liveSummary.uid, liveProfile, liveSummary, String(cf.data.token), liveRecord, mergedLiveProg);
            fastSessionOverride = {
              ready: true,
              user: liveSummary,
              profile: liveProfile,
              isAdmin: liveIsAdmin,
              isTeacher: liveIsTeacher,
              adminClaimed: liveIsAdmin,
              allUsers: Array.isArray(cf.data.allUsers) ? cf.data.allUsers : [liveProfile],
              allRequests: Array.isArray(cf.data.allRequests) ? cf.data.allRequests : [],
              userProgress: mergedLiveProg || undefined
            };
            if (typeof api.syncSessionFromExternal === 'function') {
              api.syncSessionFromExternal(fastSessionOverride, { email: cleanEmail, password: rawPassword });
            }
            notifyAllListeners();
            return liveSummary;
          }
          if (cf.status === 401 || cf.status === 403) {
            var authReject = new Error((cf.data && cf.data.error) || 'Incorrect email or password.');
            authReject.__isExplicitAuthReject = true;
            if (cf.data && cf.data.code) authReject.code = cf.data.code;
            if (cf.data && (cf.data.code === 'email-not-verified' || cf.data.requiresEmailVerification)) {
              authReject.code = 'email-not-verified';
              authReject.requiresEmailVerification = true;
              authReject.uid = cf.data.uid || '';
              authReject.email = cf.data.email || cleanEmail;
              authReject.username = cf.data.username || '';
            }
            throw authReject;
          }
          cfAttemptErr = new Error((cf.data && cf.data.error) || ('Server error (' + cf.status + ')'));
        } catch (err) {
          if (err && (err.__isExplicitAuthReject || err.code === 'email-not-verified' || /incorrect email or password|invalid email or password|deactivated|disabled|contact support|verify your email/i.test(String(err.message || '')))) {
            throw err;
          }
          cfAttemptErr = err;
        }
      }

      if (matchedRecord) {
        throw new Error('Incorrect email or password.');
      }
      if (cfAttemptErr) {
        throw new Error('Could not reach the cloud backup server quickly (5s). Check your internet connection or try again.');
      }
      throw new Error('No account found for ' + cleanEmail + '. Please register first or check your email address.');
    };

    // Silent or password-assisted Worker Bearer token acquisition & recovery
    api.getActiveUserPasswordHash = async function (emailHint) {
      var snap = computeMergedState();
      var targetEmail = String(emailHint || (snap && snap.user && snap.user.email) || (snap && snap.profile && snap.profile.email) || '').trim().toLowerCase();
      if (!targetEmail) return '';
      var staticStore = await loadFastStaticUsers(false).catch(function () { return null; });
      var rec = findCandidateRecord(targetEmail, staticStore);
      return rec && rec.passwordHash ? String(rec.passwordHash) : '';
    };

    api.ensureWorkerAuthToken = async function (opts) {
      var options = opts || {};
      var forceRefresh = Boolean(options.forceRefresh);
      var explicitPassword = options.password ? String(options.password) : '';
      var explicitBase = options.explicitBase ? String(options.explicitBase) : '';

      if (!forceRefresh && !explicitPassword) {
        var existingTok = String(safeStorageGet(API_TOKEN_STORAGE_KEY) || '').trim();
        if (existingTok) return existingTok;
        var idbTok = await idbGetAuthValue('apiToken').catch(function () { return null; });
        if (typeof idbTok === 'string' && idbTok.trim()) {
          safeStorageSet(API_TOKEN_STORAGE_KEY, idbTok.trim(), true);
          return idbTok.trim();
        }
      }

      var snap = computeMergedState();
      var activeEmail = String(
        options.email ||
          (snap && snap.user && snap.user.email) ||
          (snap && snap.profile && snap.profile.email) ||
          ''
      ).trim().toLowerCase();

      var sessCreds = null;
      try {
        if (global.sessionStorage) {
          var rawCreds = global.sessionStorage.getItem(SESSION_CREDS_KEY);
          if (rawCreds) sessCreds = JSON.parse(rawCreds);
        }
      } catch (_) {}

      if (!activeEmail && sessCreds && sessCreds.email) {
        activeEmail = String(sessCreds.email).trim().toLowerCase();
      }
      if (!activeEmail) return '';

      var pwToUse = explicitPassword || (sessCreds && sessCreds.email === activeEmail ? String(sessCreds.password || '') : '');
      var hashToUse =
        (sessCreds && sessCreds.email === activeEmail && sessCreds.passwordHash ? String(sessCreds.passwordHash) : '') ||
        (await api.getActiveUserPasswordHash(activeEmail));

      if (!pwToUse && !hashToUse) return '';

      try {
        var cfRes = await fastWorkerLoginRequest(activeEmail, pwToUse, 7000, hashToUse, explicitBase);
        if (cfRes && cfRes.ok && cfRes.data && cfRes.data.success && cfRes.data.token) {
          var newTok = String(cfRes.data.token).trim();
          safeStorageSet(API_TOKEN_STORAGE_KEY, newTok, true);
          var syncedUid = (cfRes.data.user && cfRes.data.user.uid) || (snap && snap.user && snap.user.uid) || '';
          if (syncedUid) {
            safeStorageSet(SESSION_UID_STORAGE_KEY, String(syncedUid), true);
            void idbPutAuthValue('apiToken', newTok);
          }
          if (explicitPassword) {
            try {
              if (global.sessionStorage) {
                global.sessionStorage.setItem(
                  SESSION_CREDS_KEY,
                  JSON.stringify({ email: activeEmail, password: explicitPassword, passwordHash: hashToUse })
                );
              }
            } catch (_) {}
          }
          return newTok;
        }
      } catch (_) {}
      return '';
    };

    var origGetIdToken = typeof api.getIdToken === 'function' ? api.getIdToken.bind(api) : null;
    api.getIdToken = async function () {
      var tok = String(safeStorageGet(API_TOKEN_STORAGE_KEY) || '').trim();
      if (tok) return tok;
      if (origGetIdToken) {
        try {
          var baseTok = await origGetIdToken();
          if (baseTok && String(baseTok).trim()) return String(baseTok).trim();
        } catch (_) {}
      }
      var recovered = await api.ensureWorkerAuthToken({ forceRefresh: false });
      return recovered || null;
    };

    // Ensure entitlement checks always reflect the active merged session (never stale admin state after switching to Teacher/Student)
    var origHasActiveMembership = typeof api.hasActiveMembership === 'function' ? api.hasActiveMembership.bind(api) : null;
    var origGetCourseAccessMode = typeof api.getCourseAccessMode === 'function' ? api.getCourseAccessMode.bind(api) : null;
    var origGetLessonAccessMode = typeof api.getLessonAccessMode === 'function' ? api.getLessonAccessMode.bind(api) : null;
    var origGetLessonPricing = typeof api.getLessonPricing === 'function' ? api.getLessonPricing.bind(api) : null;

    function normCourseSlugFast(name) {
      return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
    }
    function normLessonKeyFast(id) {
      return String(id || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-').toLowerCase();
    }
    function isTimePassActiveFast(prof) {
      if (!prof) return false;
      var plan = String(prof.membershipPlan || '').trim().toLowerCase();
      if (plan !== 'monthly' && plan !== 'annual') return false;
      var life = evaluateMembershipLifecycleFast(prof.membershipStatus, prof.membershipExpiresAt);
      return life.status === 'active' || life.status === 'grace_period';
    }
    function isBaseOutOfSyncWithMerged(snap) {
      var base = origGetState ? origGetState() : null;
      var snapUid = String((snap && ((snap.user && snap.user.uid) || (snap.profile && snap.profile.uid))) || '').trim();
      var baseUid = String((base && ((base.user && base.user.uid) || (base.profile && base.profile.uid))) || '').trim();
      var snapAdmin = Boolean(snap && snap.isAdmin);
      var baseAdmin = Boolean(base && base.isAdmin);
      return snapUid !== baseUid || snapAdmin !== baseAdmin;
    }

    api.hasActiveMembership = function () {
      var snap = computeMergedState();
      if (!isBaseOutOfSyncWithMerged(snap) && origHasActiveMembership) {
        return origHasActiveMembership();
      }
      if (!snap || !snap.profile) return false;
      if (normalizeAccountStatusFast(snap.profile.accountStatus, snap.profile.email) === 'inactive') return false;
      if (snap.isAdmin) return true;
      return isTimePassActiveFast(snap.profile);
    };

    api.getCourseAccessMode = function (courseName) {
      var snap = computeMergedState();
      if (!isBaseOutOfSyncWithMerged(snap) && origGetCourseAccessMode) {
        return origGetCourseAccessMode(courseName);
      }
      if (!snap || !snap.profile) return 'none';
      if (normalizeAccountStatusFast(snap.profile.accountStatus, snap.profile.email) === 'inactive') return 'none';
      if (snap.isAdmin) return 'full';
      var life = evaluateMembershipLifecycleFast(snap.profile.membershipStatus, snap.profile.membershipExpiresAt);
      if (life.status === 'inactive') return 'none';
      if (isTimePassActiveFast(snap.profile)) return 'full';
      var targetSlug = normCourseSlugFast(courseName);
      if (!targetSlug) return 'none';
      var fullCourses = [].concat(snap.profile.subscribedCourses || [], snap.profile.coursePasses || []);
      if (fullCourses.some(function (c) { return normCourseSlugFast(c) === targetSlug; })) return 'full';
      var pracCourses = snap.profile.practiceCourses || [];
      if (pracCourses.some(function (c) { return normCourseSlugFast(c) === targetSlug; })) return 'practice';
      return 'none';
    };

    api.hasCourseAccess = function (courseName) {
      return api.getCourseAccessMode(courseName) === 'full';
    };

    api.getLessonAccessMode = function (lesson) {
      var pricing = origGetLessonPricing ? origGetLessonPricing(lesson) : null;
      var rawAccess = String((pricing && pricing.accessType) || (lesson && (lesson.accessType || lesson.access)) || '').trim().toLowerCase();
      if (rawAccess === 'free') return 'full';
      var snap = computeMergedState();
      if (!isBaseOutOfSyncWithMerged(snap) && origGetLessonAccessMode) {
        return origGetLessonAccessMode(lesson);
      }
      if (!snap || !snap.profile) return 'none';
      if (normalizeAccountStatusFast(snap.profile.accountStatus, snap.profile.email) === 'inactive') return 'none';
      if (snap.isAdmin) return 'full';
      var life = evaluateMembershipLifecycleFast(snap.profile.membershipStatus, snap.profile.membershipExpiresAt);
      if (life.status === 'inactive') return 'none';
      if (isTimePassActiveFast(snap.profile)) return 'full';
      var cMode = api.getCourseAccessMode((lesson && (lesson.course || lesson.category)) || '');
      if (cMode === 'full') return 'full';
      var idKey = normLessonKeyFast(lesson && (lesson.id || lesson.lessonId));
      if (idKey && (snap.profile.subscribedLessonIds || []).some(function (x) { return normLessonKeyFast(x) === idKey; })) {
        return 'full';
      }
      if (cMode === 'practice') return 'practice';
      if (idKey && (snap.profile.practiceLessonIds || []).some(function (x) { return normLessonKeyFast(x) === idKey; })) {
        return 'practice';
      }
      return 'none';
    };

    api.canAccessLesson = function (lesson) {
      return api.getLessonAccessMode(lesson) !== 'none';
    };

    // Unify canonical progress, streak, and rank getters/mutations across fast-auth & firebase/client
    var origRecordLessonCompletedProgress =
      typeof api.recordLessonCompletedProgress === 'function' ? api.recordLessonCompletedProgress.bind(api) : null;
    var origSaveReminderPreferences =
      typeof api.saveReminderPreferences === 'function' ? api.saveReminderPreferences.bind(api) : null;
    var origRecordLessonSkillProgress =
      typeof api.recordLessonSkillProgress === 'function' ? api.recordLessonSkillProgress.bind(api) : null;
    var origRecordLessonTabProgress =
      typeof api.recordLessonTabProgress === 'function' ? api.recordLessonTabProgress.bind(api) : null;
    var origResetLessonProgress =
      typeof api.resetLessonProgress === 'function' ? api.resetLessonProgress.bind(api) : null;
    var origGetAdminAllUserProgress =
      typeof api.getAdminAllUserProgress === 'function' ? api.getAdminAllUserProgress.bind(api) : null;
    var origAdminDeleteUser =
      typeof api.adminDeleteUser === 'function' ? api.adminDeleteUser.bind(api) : null;
    var origAdminPurgeEmail =
      typeof api.adminPurgeEmail === 'function' ? api.adminPurgeEmail.bind(api) : null;

    function getCanonicalProgressFromSnap(snap) {
      if (!snap || !snap.user || !snap.user.uid) return null;
      var uid = String(snap.user.uid);
      var ov = readLocalOverlaySafe();
      return (
        pickBestUserProgressFast(uid, snap.userProgress, ov.progress && ov.progress[uid]) ||
        createDefaultUserProgressFast(uid)
      );
    }

    function persistFastProgressLocally(uid, nextProg) {
      if (explicitLoggedOut || isLoggingOut) return null;
      var nowIso = new Date().toISOString();
      var normalized = normalizeUserProgressFast(
        Object.assign({}, nextProg, { uid: uid, updatedAt: nowIso }),
        uid
      );
      normalized.updatedAt = nowIso;
      var ov = readLocalOverlaySafe();
      ov.progress = ov.progress || {};
      ov.progress[uid] = normalized;
      safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ov), false);

      var snapNow = computeMergedState();
      if (fastSessionOverride && fastSessionOverride.user && fastSessionOverride.user.uid === uid) {
        fastSessionOverride = Object.assign({}, fastSessionOverride, { userProgress: normalized });
      }
      if (snapNow && snapNow.profile && snapNow.profile.uid === uid) {
        mirrorFastAuthToIdb(uid, snapNow.profile, snapNow.user, null, null, normalized);
      }
      if (typeof api.syncSessionFromExternal === 'function' && snapNow && snapNow.user && snapNow.user.uid === uid) {
        api.syncSessionFromExternal(Object.assign({}, snapNow, { userProgress: normalized }));
      }
      notifyAllListeners();
      return normalized;
    }

    api.getUserProgress = function () {
      var snap = computeMergedState();
      return getCanonicalProgressFromSnap(snap);
    };

    api.isLessonCompleted = function (lessonId) {
      var snap = computeMergedState();
      if (!snap || !snap.user) return false;
      var key = normalizeLessonIdKeyFast(lessonId);
      if (!key) return false;
      var prog = getCanonicalProgressFromSnap(snap);
      if (!prog || !Array.isArray(prog.completedLessonIds)) return false;
      return prog.completedLessonIds.some(function (id) {
        return normalizeLessonIdKeyFast(id) === key;
      });
    };

    api.getDefaultLearningRanks = function () {
      return cloneDefaultRanksFast();
    };

    api.getLearningRanks = function (ranksOverride) {
      var snap = computeMergedState();
      return resolveActiveLearningRanksFast(ranksOverride, snap);
    };

    api.setLearningRanksCache = function (ranks) {
      if (Array.isArray(ranks)) {
        fastLearningRanksCache = sanitizeLearningRanksFast(ranks);
        try {
          var ov = readLocalOverlaySafe();
          ov.siteConfig = Object.assign({}, ov.siteConfig || {}, { learningRanks: fastLearningRanksCache });
          writeLocalOverlaySafe(ov);
        } catch (_) {}
        notifyAllListeners();
      }
      return api.getLearningRanks();
    };

    api.setLessonXpMap = function (lessonsOrCatalog) {
      ingestLessonXpSourceFast(lessonsOrCatalog);
      notifyAllListeners();
    };

    api.getLessonXp = function (lessonId, lessonsOverride) {
      var snap = computeMergedState();
      if (snap && snap.lessonCatalog) ingestLessonXpSourceFast(snap.lessonCatalog);
      return resolveLessonXpFast(lessonId, {
        lessons: Array.isArray(lessonsOverride) ? lessonsOverride : undefined,
        lessonCatalog: snap && snap.lessonCatalog
      });
    };

    api.computeUserXpAndRank = function (userProgressObj, opts) {
      var snap = computeMergedState();
      if (snap && snap.lessonCatalog) ingestLessonXpSourceFast(snap.lessonCatalog);
      return computeUserXpAndRankFast(userProgressObj, Object.assign({
        lessonCatalog: snap && snap.lessonCatalog,
        snap: snap
      }, opts || {}));
    };

    api.getRankInfo = function (xpOverride, ranksOverride) {
      var snap = computeMergedState();
      if (typeof xpOverride === 'number' && Number.isFinite(xpOverride)) {
        return getRankInfoFast(xpOverride, ranksOverride, snap);
      }
      if (!snap || !snap.user) return getRankInfoFast(0, ranksOverride, snap);
      var prog = getCanonicalProgressFromSnap(snap);
      if (snap.lessonCatalog) ingestLessonXpSourceFast(snap.lessonCatalog);
      return computeUserXpAndRankFast(prog, {
        lessonCatalog: snap.lessonCatalog,
        ranks: ranksOverride,
        snap: snap
      }).rank;
    };

    api.getProgressSummary = function () {
      var snap = computeMergedState();
      if (snap && snap.lessonCatalog) ingestLessonXpSourceFast(snap.lessonCatalog);
      if (!snap || !snap.user || !snap.user.uid) {
        var emptyRank = getRankInfoFast(0, null, snap);
        return {
          isSignedIn: false,
          uid: '',
          totalCompleted: 0,
          completedLessonIds: [],
          totalXp: 0,
          lessonXpBreakdown: [],
          ranks: emptyRank.ranks,
          currentStreak: 0,
          bestStreak: 0,
          lastCompletedDate: '',
          streakDates: [],
          completedToday: false,
          reminderEnabled: false,
          reminderTime: '18:00',
          lastNotifiedDate: '',
          rank: emptyRank
        };
      }
      var prog = getCanonicalProgressFromSnap(snap) || createDefaultUserProgressFast(snap.user.uid);
      var completedIds = Array.isArray(prog.completedLessonIds) ? prog.completedLessonIds.slice() : [];
      var totalCompleted = completedIds.length;
      var lastCompletedDate = prog.lastCompletedDate || '';
      var today = getLocalDateStrFast();
      var xpSummary = computeUserXpAndRankFast(prog, {
        lessonCatalog: snap.lessonCatalog,
        snap: snap
      });
      return {
        isSignedIn: true,
        uid: String(snap.user.uid),
        totalCompleted: totalCompleted,
        completedLessonIds: completedIds,
        totalXp: xpSummary.totalXp,
        lessonXpBreakdown: xpSummary.lessonXpBreakdown,
        ranks: xpSummary.ranks,
        currentStreak: Number(prog.currentStreak) || 0,
        bestStreak: Number(prog.bestStreak) || 0,
        lastCompletedDate: lastCompletedDate,
        streakDates: Array.isArray(prog.streakDates) ? prog.streakDates.slice() : [],
        completedToday: Boolean(totalCompleted > 0 && lastCompletedDate && lastCompletedDate === today),
        reminderEnabled: prog.reminderEnabled !== false,
        reminderTime: prog.reminderTime || '18:00',
        lastNotifiedDate: prog.lastNotifiedDate || '',
        rank: xpSummary.rank
      };
    };

    void hydrateXpConfigFromBackendFast(function () {
      notifyAllListeners();
    });

    if (typeof window !== 'undefined' && !window.__lpXpSiteConfigListenerBound) {
      window.__lpXpSiteConfigListenerBound = true;
      window.addEventListener('lingua-site-config-change', function (ev) {
        var cfg = ev && ev.detail && (ev.detail.config || ev.detail);
        if (cfg && Array.isArray(cfg.learningRanks) && cfg.learningRanks.length > 0) {
          fastLearningRanksCache = sanitizeLearningRanksFast(cfg.learningRanks);
          notifyAllListeners();
        }
      });
    }

    api.recordLessonCompletedProgress = async function (lessonId, completed) {
      var isDone = completed !== false;
      var snap = computeMergedState();
      if (!snap || !snap.user || !snap.user.uid) return null;
      var uid = String(snap.user.uid);
      var cleanId = String(lessonId || '').trim().slice(0, 128);
      var targetKey = normalizeLessonIdKeyFast(cleanId);
      var current = getCanonicalProgressFromSnap(snap) || createDefaultUserProgressFast(uid);

      var map = {};
      var order = [];
      dedupeCompletedLessonIdsFast(current.completedLessonIds).forEach(function (existingId) {
        var k = normalizeLessonIdKeyFast(existingId);
        if (k) {
          if (!map[k]) order.push(k);
          map[k] = existingId;
        }
      });

      if (cleanId && targetKey) {
        if (isDone) {
          if (!map[targetKey]) {
            order.push(targetKey);
            map[targetKey] = cleanId;
          }
        } else {
          delete map[targetKey];
          order = order.filter(function (k) { return k !== targetKey; });
        }
      }

      var completedLessonIds = order.map(function (k) { return map[k]; }).slice(-200);
      var currentStreak = Number(current.currentStreak) || 0;
      var bestStreak = Number(current.bestStreak) || 0;
      var lastCompletedDate = current.lastCompletedDate || '';
      var streakDates = Array.isArray(current.streakDates) ? current.streakDates.slice() : [];

      if (isDone && completedLessonIds.length > 0) {
        var today = getLocalDateStrFast();
        if (!lastCompletedDate) {
          currentStreak = 1;
        } else {
          var diff = getDateDiffDaysFast(lastCompletedDate, today);
          if (diff === 0) {
            currentStreak = Math.max(1, currentStreak);
          } else if (diff === 1) {
            currentStreak = currentStreak + 1;
          } else {
            currentStreak = 1;
          }
        }
        lastCompletedDate = today;
        if (streakDates.indexOf(today) === -1) {
          streakDates.push(today);
        }
        bestStreak = Math.max(bestStreak, currentStreak);
      } else if (completedLessonIds.length === 0) {
        currentStreak = 0;
        lastCompletedDate = '';
      }

      var nextSkills = sanitizeSkillProgressFast(current.skillProgress || {});
      if (isDone && cleanId) {
        var existingTabProg = (nextSkills[cleanId] && nextSkills[cleanId].tabProgress) || null;
        nextSkills[cleanId] = Object.assign({}, nextSkills[cleanId] || {}, {
          tabProgress: {
            completedTabs:
              existingTabProg && Array.isArray(existingTabProg.completedTabs) && existingTabProg.completedTabs.length > 0
                ? existingTabProg.completedTabs
                : ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'],
            highestUnlockedTab: 'bonus',
            lastCompletedTab:
              (existingTabProg && existingTabProg.lastCompletedTab) || 'speaking',
            progressPct: 100,
            updatedAt: new Date().toISOString()
          }
        });
      }

      var mutEpoch = authSessionEpoch;
      var savedLocal = persistFastProgressLocally(uid, {
        uid: uid,
        currentStreak: currentStreak,
        bestStreak: bestStreak,
        lastCompletedDate: lastCompletedDate,
        streakDates: streakDates.slice(-366),
        completedLessonIds: completedLessonIds,
        reminderEnabled: current.reminderEnabled,
        reminderTime: current.reminderTime,
        lastNotifiedDate: current.lastNotifiedDate,
        skillProgress: nextSkills,
        missedItems: current.missedItems || []
      });

      if (origRecordLessonCompletedProgress) {
        try {
          var remoteRes = await origRecordLessonCompletedProgress(lessonId, isDone);
          if (explicitLoggedOut || isLoggingOut || authSessionEpoch !== mutEpoch) {
            return null;
          }
          if (remoteRes) {
            var bestAfter = pickBestUserProgressFast(uid, remoteRes, savedLocal);
            if (bestAfter) {
              if (fastSessionOverride && fastSessionOverride.user && fastSessionOverride.user.uid === uid) {
                fastSessionOverride = Object.assign({}, fastSessionOverride, { userProgress: bestAfter });
              }
              notifyAllListeners();
              return bestAfter;
            }
          }
        } catch (_) {}
      }
      return savedLocal;
    };

    api.saveReminderPreferences = async function (prefs) {
      var p = prefs || {};
      var snap = computeMergedState();
      if (!snap || !snap.user || !snap.user.uid) return null;
      var uid = String(snap.user.uid);
      var current = getCanonicalProgressFromSnap(snap) || createDefaultUserProgressFast(uid);
      var mutEpoch = authSessionEpoch;
      var savedLocal = persistFastProgressLocally(uid, {
        uid: uid,
        currentStreak: current.currentStreak,
        bestStreak: current.bestStreak,
        lastCompletedDate: current.lastCompletedDate,
        streakDates: current.streakDates,
        completedLessonIds: current.completedLessonIds,
        reminderEnabled: typeof p.enabled === 'boolean' ? p.enabled : current.reminderEnabled,
        reminderTime: p.time !== undefined ? sanitizeTimeStrFast(p.time) : current.reminderTime,
        lastNotifiedDate: p.lastNotifiedDate !== undefined ? sanitizeDateStrFast(p.lastNotifiedDate) : current.lastNotifiedDate,
        skillProgress: current.skillProgress || {},
        missedItems: current.missedItems || []
      });

      if (origSaveReminderPreferences) {
        try {
          var remoteRes = await origSaveReminderPreferences(p);
          if (explicitLoggedOut || isLoggingOut || authSessionEpoch !== mutEpoch) {
            return null;
          }
          if (remoteRes) {
            var bestAfter = pickBestUserProgressFast(uid, remoteRes, savedLocal);
            if (bestAfter) {
              if (fastSessionOverride && fastSessionOverride.user && fastSessionOverride.user.uid === uid) {
                fastSessionOverride = Object.assign({}, fastSessionOverride, { userProgress: bestAfter });
              }
              notifyAllListeners();
              return bestAfter;
            }
          }
        } catch (_) {}
      }
      return savedLocal;
    };

    api.recordLessonTabProgress = async function (input) {
      var snap = computeMergedState();
      if (!snap || !snap.user || !snap.user.uid) return null;
      var uid = String(snap.user.uid);
      var cleanLessonId = String((input && input.lessonId) || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
      if (!cleanLessonId) return null;
      var validTabs = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
      var current = getCanonicalProgressFromSnap(snap) || createDefaultUserProgressFast(uid);
      var nextSkills = sanitizeSkillProgressFast(current.skillProgress || {});
      var existingEntry = nextSkills[cleanLessonId] || {};
      var prevTp = existingEntry.tabProgress || { completedTabs: [], highestUnlockedTab: 'video', lastCompletedTab: '', progressPct: 0, updatedAt: '' };
      var tabMap = {};
      var mergedTabs = [];
      (Array.isArray(prevTp.completedTabs) ? prevTp.completedTabs : []).concat(
        Array.isArray(input && input.completedTabs) ? input.completedTabs : []
      ).forEach(function (t) {
        var tn = String(t || '').trim().toLowerCase();
        if (validTabs.indexOf(tn) !== -1 && !tabMap[tn]) {
          tabMap[tn] = true;
          mergedTabs.push(tn);
        }
      });
      var inHighest = String((input && input.highestUnlockedTab) || '').trim().toLowerCase();
      var prevHighestIdx = validTabs.indexOf(String(prevTp.highestUnlockedTab || 'video'));
      var inHighestIdx = validTabs.indexOf(inHighest);
      var nextHighest = inHighestIdx >= prevHighestIdx && inHighestIdx !== -1 ? inHighest : (prevTp.highestUnlockedTab || 'video');
      var inLast = String((input && input.lastCompletedTab) || '').trim().toLowerCase();
      var prevLastIdx = validTabs.indexOf(String(prevTp.lastCompletedTab || ''));
      var inLastIdx = validTabs.indexOf(inLast);
      var nextLast = inLastIdx >= prevLastIdx && inLastIdx !== -1 ? inLast : (prevTp.lastCompletedTab || mergedTabs[mergedTabs.length - 1] || '');
      var inPct = Math.max(0, Math.min(100, Math.round(Number(input && input.progressPct) || 0)));
      var nextPct = Math.max(Number(prevTp.progressPct) || 0, inPct);
      var nowIso = new Date().toISOString();
      nextSkills[cleanLessonId] = Object.assign({}, existingEntry, {
        tabProgress: {
          completedTabs: mergedTabs,
          highestUnlockedTab: nextHighest,
          lastCompletedTab: nextLast,
          progressPct: nextPct,
          updatedAt: nowIso
        }
      });

      var mutEpoch = authSessionEpoch;
      var savedLocal = persistFastProgressLocally(uid, {
        uid: uid,
        currentStreak: current.currentStreak,
        bestStreak: current.bestStreak,
        lastCompletedDate: current.lastCompletedDate,
        streakDates: current.streakDates,
        completedLessonIds: current.completedLessonIds,
        reminderEnabled: current.reminderEnabled,
        reminderTime: current.reminderTime,
        lastNotifiedDate: current.lastNotifiedDate,
        skillProgress: nextSkills,
        missedItems: current.missedItems || []
      });

      if (origRecordLessonTabProgress) {
        try {
          var remoteRes = await origRecordLessonTabProgress(input);
          if (explicitLoggedOut || isLoggingOut || authSessionEpoch !== mutEpoch) {
            return null;
          }
          if (remoteRes) {
            var bestAfter = pickBestUserProgressFast(uid, remoteRes, savedLocal);
            if (bestAfter) {
              if (fastSessionOverride && fastSessionOverride.user && fastSessionOverride.user.uid === uid) {
                fastSessionOverride = Object.assign({}, fastSessionOverride, { userProgress: bestAfter });
              }
              notifyAllListeners();
              return bestAfter;
            }
          }
        } catch (_) {}
      }
      return savedLocal;
    };

    api.resetLessonProgress = async function (lessonId, initialTab) {
      var snap = computeMergedState();
      if (!snap || !snap.user || !snap.user.uid) return null;
      var uid = String(snap.user.uid);
      var cleanId = String(lessonId || '').trim().slice(0, 128);
      var cleanSkillKey = cleanId.replace(/[^a-zA-Z0-9_-]/g, '-');
      var targetKey = normalizeLessonIdKeyFast(cleanId);
      if (!cleanId || !targetKey) return null;

      var validTabs = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
      var firstTab = validTabs.indexOf(String(initialTab || '').trim().toLowerCase()) !== -1
        ? String(initialTab).trim().toLowerCase()
        : 'video';
      var current = getCanonicalProgressFromSnap(snap) || createDefaultUserProgressFast(uid);
      var nextCompleted = dedupeCompletedLessonIdsFast(current.completedLessonIds).filter(function (id) {
        return normalizeLessonIdKeyFast(id) !== targetKey;
      });
      var nowIso = new Date().toISOString();
      var nextSkills = sanitizeSkillProgressFast(current.skillProgress || {});
      var resetTp = {
        completedTabs: [],
        highestUnlockedTab: firstTab,
        lastCompletedTab: '',
        progressPct: 0,
        updatedAt: nowIso
      };
      var matched = false;
      Object.keys(nextSkills).forEach(function (sk) {
        if (sk === cleanSkillKey || normalizeLessonIdKeyFast(sk) === targetKey) {
          nextSkills[sk] = Object.assign({}, nextSkills[sk], { tabProgress: Object.assign({}, resetTp) });
          matched = true;
        }
      });
      if (!matched && cleanSkillKey) {
        nextSkills[cleanSkillKey] = { tabProgress: Object.assign({}, resetTp) };
      }

      var mutEpoch = authSessionEpoch;
      var savedLocal = persistFastProgressLocally(uid, {
        uid: uid,
        currentStreak: current.currentStreak,
        bestStreak: current.bestStreak,
        lastCompletedDate: current.lastCompletedDate,
        streakDates: current.streakDates,
        completedLessonIds: nextCompleted,
        reminderEnabled: current.reminderEnabled,
        reminderTime: current.reminderTime,
        lastNotifiedDate: current.lastNotifiedDate,
        skillProgress: nextSkills,
        missedItems: current.missedItems || []
      });

      if (origResetLessonProgress) {
        try {
          var remoteRes = await origResetLessonProgress(cleanId, firstTab);
          if (explicitLoggedOut || isLoggingOut || authSessionEpoch !== mutEpoch) {
            return null;
          }
          if (remoteRes) {
            var bestAfter = pickBestUserProgressFast(uid, remoteRes, savedLocal);
            if (bestAfter) {
              if (fastSessionOverride && fastSessionOverride.user && fastSessionOverride.user.uid === uid) {
                fastSessionOverride = Object.assign({}, fastSessionOverride, { userProgress: bestAfter });
              }
              notifyAllListeners();
              return bestAfter;
            }
          }
        } catch (_) {}
      }
      return savedLocal;
    };

    if (origRecordLessonSkillProgress) {
      api.recordLessonSkillProgress = async function (input) {
        var snap = computeMergedState();
        var uid = snap && snap.user && snap.user.uid ? String(snap.user.uid) : '';
        var mutEpoch = authSessionEpoch;
        try {
          var res = await origRecordLessonSkillProgress(input);
          if (explicitLoggedOut || isLoggingOut || authSessionEpoch !== mutEpoch) {
            return null;
          }
          if (res && uid) {
            var synced = persistFastProgressLocally(uid, res);
            return synced || res;
          }
          return res;
        } catch (_) {
          return null;
        }
      };
    }

    api.getAdminAllUserProgress = function () {
      var snap = computeMergedState();
      if (!snap || !snap.isAdmin) return {};
      var baseMap = {};
      if (origGetAdminAllUserProgress) {
        try {
          baseMap = origGetAdminAllUserProgress() || {};
        } catch (_) {
          baseMap = {};
        }
      }
      var ovProg = readLocalOverlaySafe().progress || {};
      var mergedMap = Object.assign({}, snap.allProgress || {}, baseMap);
      Object.keys(ovProg).forEach(function (uid) {
        var picked = pickBestUserProgressFast(uid, ovProg[uid], mergedMap[uid]);
        if (picked) mergedMap[uid] = picked;
      });
      return mergedMap;
    };

    function buildFastAdminHeaders(tok, selfUid) {
      var headers = { 'Content-Type': 'application/json' };
      if (tok) headers.Authorization = 'Bearer ' + tok;
      try {
        var rawSess = global.sessionStorage ? global.sessionStorage.getItem(SESSION_CREDS_KEY) : null;
        if (rawSess) {
          var creds = JSON.parse(rawSess);
          if (creds && creds.passwordHash) {
            headers['x-admin-password-hash'] = creds.passwordHash;
            headers['x-admin-uid'] = selfUid || 'usr_admin_01';
          }
        }
      } catch (_) {}
      return headers;
    }

    function getFastApiCandidates() {
      var lb = global.LinguaBackend || null;
      var apiCandidates = [];
      if (lb && typeof lb.getApiBaseCandidates === 'function') {
        var bases = lb.getApiBaseCandidates();
        if (Array.isArray(bases) && bases.length > 0) {
          bases.forEach(function (b) {
            apiCandidates.push(String(b || '').replace(/\/+$/, ''));
          });
        }
      }
      if (apiCandidates.indexOf('') === -1) apiCandidates.push('');
      return apiCandidates;
    }

    api.adminDeleteUser = async function (targetUid, options) {
      var cleanUid = String(targetUid || '').trim();
      if (!cleanUid) throw new Error('User ID is required.');
      var snap = computeMergedState();
      if (!snap || !snap.isAdmin) {
        throw new Error('Administrator privileges required.');
      }
      var selfUid = String((snap.user && snap.user.uid) || '');
      if (cleanUid === selfUid) {
        throw new Error('You cannot delete your own active administrator account.');
      }

      var ov = readLocalOverlaySafe();
      var targetEmail = String((options && options.email) || '').trim().toLowerCase();
      if (!targetEmail && ov.users && ov.users[cleanUid] && ov.users[cleanUid].profile) {
        targetEmail = String(ov.users[cleanUid].profile.email || '').trim().toLowerCase();
      }
      if (!targetEmail && snap && Array.isArray(snap.allUsers)) {
        var foundInSnap = snap.allUsers.find(function (u) { return u && u.uid === cleanUid; });
        if (foundInSnap && foundInSnap.email) {
          targetEmail = String(foundInSnap.email).trim().toLowerCase();
        }
      }
      if (!targetEmail && staticUsersCache && Array.isArray(staticUsersCache.allProfiles)) {
        var foundInStatic = staticUsersCache.allProfiles.find(function (p) { return p && p.uid === cleanUid; });
        if (foundInStatic && foundInStatic.email) {
          targetEmail = String(foundInStatic.email).trim().toLowerCase();
        }
      }
      if (!targetEmail && cleanUid.indexOf('@') !== -1) {
        targetEmail = cleanUid.toLowerCase();
      }
      if (targetEmail === 'syndkyaw@gmail.com') {
        throw new Error('Primary administrator account cannot be deleted.');
      }

      // 1. SERVER-FIRST: Never hide locally or write tombstones until the authoritative server confirms deletion!
      var confirmedRes = null;
      if (origAdminDeleteUser) {
        // Delegate to core client (which is server-first and throws on any failure — NEVER swallow its error!)
        confirmedRes = await origAdminDeleteUser(cleanUid, { email: targetEmail });
        if (confirmedRes && confirmedRes.deletedEmail && !targetEmail) {
          targetEmail = String(confirmedRes.deletedEmail).trim().toLowerCase();
        }
      } else {
        var apiCandidates = getFastApiCandidates();
        var tok = await api.getIdToken().catch(function () { return ''; });
        if (!tok && typeof api.ensureWorkerAuthToken === 'function') {
          tok = await api.ensureWorkerAuthToken({ forceRefresh: true }).catch(function () { return ''; });
        }
        var headers = buildFastAdminHeaders(tok, selfUid);
        var emailQuery = targetEmail ? '?email=' + encodeURIComponent(targetEmail) : '';
        var backendSucceeded = false;
        var lastErr = null;
        for (var i = 0; i < apiCandidates.length; i++) {
          var base = apiCandidates[i];
          var urlDelete = (base ? base : '') + '/api/admin/users/' + encodeURIComponent(cleanUid) + emailQuery;
          var urlPostDelete = (base ? base : '') + '/api/admin/users/' + encodeURIComponent(cleanUid) + '/delete';
          try {
            var res = await fetchWithFastTimeout(urlDelete, { method: 'DELETE', headers: headers }, 12000);
            if (res && (res.status === 404 || res.status === 405)) {
              res = await fetchWithFastTimeout(urlPostDelete, {
                method: 'POST',
                headers: headers,
                body: JSON.stringify({ uid: cleanUid, email: targetEmail })
              }, 12000);
            }
            var data = res ? await res.json().catch(function () { return null; }) : null;
            if (res && res.ok && data && data.success) {
              backendSucceeded = true;
              confirmedRes = data;
              if (data.deletedEmail && !targetEmail) {
                targetEmail = String(data.deletedEmail).trim().toLowerCase();
              }
              break;
            }
            lastErr = new Error((data && data.error) || ('Failed to delete user on server (HTTP ' + (res ? res.status : 'network') + ').'));
            if (res && (res.status === 400 || res.status === 401 || res.status === 403)) {
              break;
            }
          } catch (err) {
            lastErr = err;
          }
        }
        if (!backendSucceeded) {
          throw lastErr || new Error('Server did not confirm user deletion. Account was NOT deleted.');
        }
      }

      // 2. ONLY AFTER SERVER CONFIRMED: update local caches, staticUsersCache, and fastSessionOverride
      var ovAfter = readLocalOverlaySafe();
      ovAfter.deletedUsers = ovAfter.deletedUsers || {};
      var delNowIso = new Date().toISOString();
      var matchedUidMap = {};
      matchedUidMap[cleanUid] = true;
      var serverPurgedUids = (confirmedRes && (confirmedRes.purgedUids || (confirmedRes.serverData && confirmedRes.serverData.purgedUids))) || [];
      if (Array.isArray(serverPurgedUids)) {
        serverPurgedUids.forEach(function (pu) {
          if (pu) matchedUidMap[String(pu).trim()] = true;
        });
      }
      if (ovAfter.users && typeof ovAfter.users === 'object') {
        for (var ovKey in ovAfter.users) {
          var ovRec = ovAfter.users[ovKey];
          if (ovKey === cleanUid || (targetEmail && ovRec && ovRec.profile && String(ovRec.profile.email || '').trim().toLowerCase() === targetEmail)) {
            matchedUidMap[ovKey] = true;
          }
        }
      }
      var delTombstone = { uid: cleanUid, email: targetEmail, deletedAt: delNowIso };
      for (var mUid in matchedUidMap) {
        ovAfter.deletedUsers[mUid] = { uid: mUid, email: targetEmail, deletedAt: delNowIso };
        if (ovAfter.users && ovAfter.users[mUid]) delete ovAfter.users[mUid];
        if (ovAfter.progress && ovAfter.progress[mUid]) delete ovAfter.progress[mUid];
      }
      if (targetEmail) {
        ovAfter.deletedUsers[targetEmail] = delTombstone;
      }
      safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ovAfter), false);

      await idbGetAuthValue('overlayUsers')
        .then(function (existing) {
          if (!existing || typeof existing !== 'object') return;
          var changed = false;
          for (var idbKey in existing) {
            var idbRec = existing[idbKey];
            if (
              matchedUidMap[idbKey] ||
              (targetEmail && idbRec && idbRec.profile && String(idbRec.profile.email || '').trim().toLowerCase() === targetEmail)
            ) {
              delete existing[idbKey];
              changed = true;
            }
          }
          if (changed) return idbPutAuthValue('overlayUsers', existing);
        })
        .catch(function () {});

      if (staticUsersCache) {
        staticUsersCache.deletedUsers = staticUsersCache.deletedUsers || {};
        for (var sUid in matchedUidMap) {
          staticUsersCache.deletedUsers[sUid] = { uid: sUid, email: targetEmail, deletedAt: delNowIso };
        }
        if (targetEmail) {
          staticUsersCache.deletedUsers[targetEmail] = delTombstone;
        }
        if (Array.isArray(staticUsersCache.allProfiles)) {
          staticUsersCache.allProfiles = staticUsersCache.allProfiles.filter(function (p) {
            return !matchedUidMap[p.uid] && (!targetEmail || String(p.email || '').toLowerCase() !== targetEmail);
          });
        }
        if (targetEmail && staticUsersCache.byEmail && staticUsersCache.byEmail[targetEmail]) {
          delete staticUsersCache.byEmail[targetEmail];
        }
      }
      staticUsersLoadedAt = 0;

      var authoritativeAllUsers =
        (confirmedRes && Array.isArray(confirmedRes.allUsers) && confirmedRes.allUsers) ||
        (confirmedRes && confirmedRes.serverData && Array.isArray(confirmedRes.serverData.allUsers) && confirmedRes.serverData.allUsers) ||
        null;
      if (fastSessionOverride) {
        if (authoritativeAllUsers) {
          fastSessionOverride.allUsers = authoritativeAllUsers;
        } else if (Array.isArray(fastSessionOverride.allUsers)) {
          fastSessionOverride.allUsers = fastSessionOverride.allUsers.filter(function (u) {
            return !matchedUidMap[u.uid] && (!targetEmail || String(u.email || '').toLowerCase() !== targetEmail);
          });
        }
      }
      notifyAllListeners();
      return Object.assign({ success: true, uid: cleanUid, deletedUid: cleanUid, deletedEmail: targetEmail }, confirmedRes || {});
    };

    api.adminPurgeEmail = async function (email) {
      var cleanEmail = String(email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw new Error('Please enter a valid email address to purge.');
      }
      var snap = computeMergedState();
      if (!snap || !snap.isAdmin) {
        throw new Error('Administrator privileges required.');
      }
      if (cleanEmail === 'syndkyaw@gmail.com') {
        throw new Error('Primary administrator account cannot be purged.');
      }
      if (snap.user && String(snap.user.email || '').trim().toLowerCase() === cleanEmail) {
        throw new Error('You cannot purge your own active administrator account.');
      }

      var result = null;
      if (origAdminPurgeEmail) {
        result = await origAdminPurgeEmail(cleanEmail);
      } else {
        var selfUid = String((snap.user && snap.user.uid) || '');
        var apiCandidates = getFastApiCandidates();
        var tok = await api.getIdToken().catch(function () { return ''; });
        if (!tok && typeof api.ensureWorkerAuthToken === 'function') {
          tok = await api.ensureWorkerAuthToken({ forceRefresh: true }).catch(function () { return ''; });
        }
        var headers = buildFastAdminHeaders(tok, selfUid);
        var lastErr = null;
        for (var i = 0; i < apiCandidates.length; i++) {
          var base = apiCandidates[i];
          var urlPurge = (base ? base : '') + '/api/admin/users/purge-by-email';
          try {
            var res = await fetchWithFastTimeout(urlPurge, {
              method: 'POST',
              headers: headers,
              body: JSON.stringify({ email: cleanEmail })
            }, 15000);
            var data = res ? await res.json().catch(function () { return null; }) : null;
            if (res && res.ok && data && data.success) {
              result = data;
              break;
            }
            lastErr = new Error((data && data.error) || ('Failed to purge email on server (HTTP ' + (res ? res.status : 'network') + ').'));
            if (res && (res.status === 400 || res.status === 401 || res.status === 403)) {
              break;
            }
          } catch (err) {
            lastErr = err;
          }
        }
        if (!result) {
          throw lastErr || new Error('Server did not confirm email purge.');
        }
      }

      // Clean local overlay (including tombstones!) & staticUsersCache so the email is completely clear for fresh re-registration
      var purgedUidMap = {};
      if (Array.isArray(result.purgedUids)) {
        result.purgedUids.forEach(function (u) { if (u) purgedUidMap[String(u).trim()] = true; });
      }
      var ovPurge = readLocalOverlaySafe();
      if (ovPurge.users) {
        for (var uk in ovPurge.users) {
          if (purgedUidMap[uk] || (ovPurge.users[uk] && ovPurge.users[uk].profile && String(ovPurge.users[uk].profile.email || '').trim().toLowerCase() === cleanEmail)) {
            purgedUidMap[uk] = true;
            delete ovPurge.users[uk];
            if (ovPurge.progress) delete ovPurge.progress[uk];
          }
        }
      }
      if (ovPurge.deletedUsers) {
        for (var dk in ovPurge.deletedUsers) {
          var dv = ovPurge.deletedUsers[dk];
          if (
            String(dk).trim().toLowerCase() === cleanEmail ||
            purgedUidMap[dk] ||
            (dv && (purgedUidMap[String(dv.uid || '')] || String(dv.email || '').trim().toLowerCase() === cleanEmail))
          ) {
            delete ovPurge.deletedUsers[dk];
          }
        }
      }
      safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ovPurge), false);

      await idbGetAuthValue('overlayUsers')
        .then(function (existing) {
          if (!existing || typeof existing !== 'object') return;
          var changed = false;
          for (var idbKey in existing) {
            var idbRec = existing[idbKey];
            if (purgedUidMap[idbKey] || (idbRec && idbRec.profile && String(idbRec.profile.email || '').trim().toLowerCase() === cleanEmail)) {
              delete existing[idbKey];
              changed = true;
            }
          }
          if (changed) return idbPutAuthValue('overlayUsers', existing);
        })
        .catch(function () {});

      if (staticUsersCache) {
        if (staticUsersCache.byEmail && staticUsersCache.byEmail[cleanEmail]) {
          delete staticUsersCache.byEmail[cleanEmail];
        }
        if (Array.isArray(staticUsersCache.allProfiles)) {
          staticUsersCache.allProfiles = staticUsersCache.allProfiles.filter(function (p) {
            return !purgedUidMap[p.uid] && String(p.email || '').trim().toLowerCase() !== cleanEmail;
          });
        }
        if (staticUsersCache.deletedUsers) {
          for (var sdk in staticUsersCache.deletedUsers) {
            var sdv = staticUsersCache.deletedUsers[sdk];
            if (
              String(sdk).trim().toLowerCase() === cleanEmail ||
              purgedUidMap[sdk] ||
              (sdv && (purgedUidMap[String(sdv.uid || '')] || String(sdv.email || '').trim().toLowerCase() === cleanEmail))
            ) {
              delete staticUsersCache.deletedUsers[sdk];
            }
          }
        }
      }
      staticUsersLoadedAt = 0;

      if (fastSessionOverride) {
        if (Array.isArray(result.allUsers)) {
          fastSessionOverride.allUsers = result.allUsers;
        } else if (Array.isArray(fastSessionOverride.allUsers)) {
          fastSessionOverride.allUsers = fastSessionOverride.allUsers.filter(function (u) {
            return !purgedUidMap[u.uid] && String(u.email || '').trim().toLowerCase() !== cleanEmail;
          });
        }
      }
      notifyAllListeners();
      return result;
    };

    // Expose pre-warm helper for diagnostics
    api.prewarmFastUsers = function () {
      return loadFastStaticUsers(false);
    };
  }

  // Immediately pre-warm 3.6 KB data/users.json on page load
  void loadFastStaticUsers(false).catch(function () {});

  // Wrap LinguaAuth right away (or wait briefly if loaded asynchronously)
  installFastAuthWrapper();
  if (!global.LinguaAuth) {
    var pollCount = 0;
    var pollTimer = setInterval(function () {
      pollCount++;
      if (global.LinguaAuth) {
        clearInterval(pollTimer);
        installFastAuthWrapper();
      } else if (pollCount > 60) {
        clearInterval(pollTimer);
      }
    }, 50);
  }
})(typeof window !== 'undefined' ? window : globalThis);
