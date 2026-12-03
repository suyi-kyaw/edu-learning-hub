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
      linkedProviders: Array.isArray(profSrc.linkedProviders) ? profSrc.linkedProviders : ['password'],
      mustChangePassword: Boolean(profSrc.mustChangePassword === true || String(profSrc.mustChangePassword).toLowerCase() === 'true'),
      createdAt: String(profSrc.createdAt || ''),
      updatedAt: String(profSrc.updatedAt || '')
    };
    return {
      uid: uid,
      profile: profile,
      passwordHash: effectiveHash,
      _adminEditedLocal: Boolean(rawU._adminEditedLocal)
    };
  }

  var AUTH_IDB_NAME = 'linguapath_auth_idb_v1';
  var AUTH_IDB_STORE = 'kv';
  var explicitLoggedOut = false;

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
      _syncedToBackend: Boolean(record._syncedToBackend)
    };
  }

  function mirrorFastAuthToIdb(uid, profile, summary, token, overlayEntry) {
    explicitLoggedOut = false;
    if (uid) void idbPutAuthValue('sessionUid', String(uid));
    if (token) void idbPutAuthValue('apiToken', String(token));
    if (profile && profile.uid && profile.email) {
      var snap = {
        user: summary || buildAuthSummary(profile),
        profile: profile,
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
      if (!raw) return { users: {}, requests: {}, progress: {}, lessonCatalog: {} };
      var parsed = JSON.parse(raw);
      return {
        users: (parsed && parsed.users && typeof parsed.users === 'object') ? parsed.users : {},
        requests: (parsed && parsed.requests && typeof parsed.requests === 'object') ? parsed.requests : {},
        progress: (parsed && parsed.progress && typeof parsed.progress === 'object') ? parsed.progress : {},
        lessonCatalog: (parsed && parsed.lessonCatalog && typeof parsed.lessonCatalog === 'object') ? parsed.lessonCatalog : {},
        siteConfig: parsed && parsed.siteConfig ? parsed.siteConfig : undefined
      };
    } catch (_) {
      return { users: {}, requests: {}, progress: {}, lessonCatalog: {} };
    }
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
      var pwHash = record.passwordHash || (existing && existing.passwordHash) || '';
      var entry = {
        profile: record.profile,
        passwordHash: pwHash,
        _syncedToBackend: Boolean(record._syncedToBackend || (existing && existing._syncedToBackend))
      };
      ov.users[record.profile.uid] = entry;
      safeStorageSet(OVERLAY_STORAGE_KEY, JSON.stringify(ov), false);
      mirrorFastAuthToIdb(record.profile.uid, record.profile, null, null, entry);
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
          var rawUsers = Array.isArray(data.users)
            ? data.users
            : (data.users && typeof data.users === 'object' ? Object.values(data.users) : []);
          var map = {};
          for (var j = 0; j < rawUsers.length; j++) {
            var norm = normalizeUserRecord(rawUsers[j]);
            if (norm) map[norm.profile.email] = norm;
          }
          if (Object.keys(map).length > 0) {
            staticUsersCache = {
              byEmail: map,
              allProfiles: Object.values(map).map(function (r) { return r.profile; }),
              progress: (data.userProgress && typeof data.userProgress === 'object') ? data.userProgress : {},
              requests: Array.isArray(data.subscriptionRequests) ? data.subscriptionRequests : []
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
              if (xNorm) xMap[xNorm.profile.email] = xNorm;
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

  function findCandidateRecord(email, staticStore) {
    var clean = String(email || '').trim().toLowerCase();
    var ov = readLocalOverlaySafe();
    var ovMatch = null;
    Object.values(ov.users || {}).forEach(function (entry) {
      var norm = normalizeUserRecord(entry);
      if (norm && norm.profile.email === clean) {
        ovMatch = norm;
      }
    });
    var staticMatch = staticStore && staticStore.byEmail ? staticStore.byEmail[clean] || null : null;
    if (ovMatch && staticMatch) {
      if (ovMatch._adminEditedLocal) return ovMatch;
      var ovTs = Date.parse(String(ovMatch.profile.updatedAt || '')) || 0;
      var stTs = Date.parse(String(staticMatch.profile.updatedAt || '')) || 0;
      if (isEntitledFast(staticMatch.profile) && !isEntitledFast(ovMatch.profile)) {
        var metaSrc = ovTs > stTs ? ovMatch.profile : staticMatch.profile;
        return {
          uid: staticMatch.uid || ovMatch.uid,
          passwordHash: ovMatch.passwordHash || staticMatch.passwordHash,
          profile: Object.assign({}, staticMatch.profile, {
            username: metaSrc.username,
            phoneNumber: metaSrc.phoneNumber,
            dob: metaSrc.dob,
            membershipStatus: staticMatch.profile.membershipStatus,
            membershipPlan: staticMatch.profile.membershipPlan,
            membershipExpiresAt: staticMatch.profile.membershipExpiresAt,
            subscribedLessonIds: staticMatch.profile.subscribedLessonIds,
            subscribedCourses: staticMatch.profile.subscribedCourses,
            practiceLessonIds: staticMatch.profile.practiceLessonIds,
            practiceCourses: staticMatch.profile.practiceCourses
          })
        };
      }
      return ovTs >= stTs ? ovMatch : staticMatch;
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
      if (savedUid && ov.users && ov.users[savedUid]) {
        var normDirect = normalizeUserRecord(ov.users[savedUid]);
        if (normDirect && normDirect.profile) return normDirect.profile;
      }
      if (cachedSnap && cachedSnap.profile && cachedSnap.profile.email) {
        var cachedEmail = String(cachedSnap.profile.email).trim().toLowerCase();
        var ovEmailMatch = null;
        Object.values(ov.users || {}).some(function (u) {
          var normU = normalizeUserRecord(u);
          if (normU && normU.profile && normU.profile.email === cachedEmail) {
            ovEmailMatch = normU.profile;
            return true;
          }
          return false;
        });
        if (ovEmailMatch) {
          var ovTs = Date.parse(String(ovEmailMatch.updatedAt || '')) || 0;
          var cTs = Date.parse(String(cachedSnap.profile.updatedAt || '')) || 0;
          if (cTs > ovTs) {
            var normSnap = normalizeUserRecord(cachedSnap.profile);
            return normSnap ? normSnap.profile : cachedSnap.profile;
          }
          return ovEmailMatch;
        }
        var normCached = normalizeUserRecord(cachedSnap.profile);
        return normCached ? normCached.profile : cachedSnap.profile;
      }
      return null;
    }

    function applyHydratedSessionSnapshot(hydratedProfile, ov, cachedSnap) {
      if (!hydratedProfile || !hydratedProfile.uid || !hydratedProfile.email) return false;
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
        role: normalizeClientRole(hydratedProfile.role, hydratedProfile.email),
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
      safeStorageSet(SESSION_UID_STORAGE_KEY, normalizedHydrated.uid, true);
      fastSessionOverride = {
        ready: true,
        user: savedSummary,
        profile: normalizedHydrated,
        isAdmin: savedIsAdmin,
        isTeacher: savedIsTeacher,
        adminClaimed: savedIsAdmin,
        myRequests: cachedSnap && Array.isArray(cachedSnap.myRequests) ? cachedSnap.myRequests : undefined,
        userProgress: cachedSnap && cachedSnap.userProgress ? cachedSnap.userProgress : undefined,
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
      if (explicitLoggedOut) return false;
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
        if (explicitLoggedOut) return false;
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
        var baseProfTs = Date.parse(String(base.profile.updatedAt || '')) || 0;
        var fastProfTs = Date.parse(String((fastSessionOverride.profile && fastSessionOverride.profile.updatedAt) || '')) || 0;
        if (baseProfTs >= fastProfTs) {
          merged.profile = base.profile;
        }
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
      if (sameUser && base.userProgress) {
        var baseProgTs = Date.parse(String(base.userProgress.updatedAt || '')) || 0;
        var fastProgTs = Date.parse(String((fastSessionOverride.userProgress && fastSessionOverride.userProgress.updatedAt) || '')) || 0;
        if (baseProgTs >= fastProgTs || !fastSessionOverride.userProgress) {
          merged.userProgress = base.userProgress;
        }
      } else if (!sameUser && !fastSessionOverride.userProgress) {
        merged.userProgress = null;
      }
      if (!mergedAdmin) {
        merged.allUsers = [];
        merged.allRequests = [];
      } else {
        if (!fastSessionOverride.allUsers && Array.isArray(base.allUsers) && base.allUsers.length > 0) {
          merged.allUsers = base.allUsers;
        }
        if (!fastSessionOverride.allRequests && Array.isArray(base.allRequests)) {
          merged.allRequests = base.allRequests;
        }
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
          if (fastSessionOverride && nextBase && nextBase.user && fastSessionOverride.user) {
            var sameUser =
              nextBase.user.uid === fastSessionOverride.user.uid ||
              String(nextBase.user.email || '').toLowerCase() === String(fastSessionOverride.user.email || '').toLowerCase();
            if (sameUser) {
              var nextProfTs = Date.parse(String((nextBase.profile && nextBase.profile.updatedAt) || '')) || 0;
              var fastProfTs = Date.parse(String((fastSessionOverride.profile && fastSessionOverride.profile.updatedAt) || '')) || 0;
              fastSessionOverride = Object.assign({}, fastSessionOverride, {
                user: nextBase.user,
                profile: nextBase.profile && nextProfTs >= fastProfTs ? nextBase.profile : fastSessionOverride.profile,
                myRequests: Array.isArray(nextBase.myRequests) ? nextBase.myRequests : fastSessionOverride.myRequests,
                userProgress: nextBase.userProgress || fastSessionOverride.userProgress,
                allUsers: Array.isArray(nextBase.allUsers) && nextBase.allUsers.length > 0 ? nextBase.allUsers : fastSessionOverride.allUsers,
                allRequests: Array.isArray(nextBase.allRequests) ? nextBase.allRequests : fastSessionOverride.allRequests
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
        fastSessionOverride = null;
        clearAllFastAuthStores();
        notifyAllListeners();
        return origLogout();
      };
    }

    api.loginWithEmail = async function (email, password) {
      var cleanEmail = String(email || '').trim().toLowerCase();
      var rawPassword = String(password || '');
      if (!cleanEmail || !rawPassword) {
        throw new Error('Please enter both your email and password.');
      }

      // 1. INSTANT PATH (< 1s): Check pre-warmed static data/users.json + local overlay FIRST
      var staticStore = await loadFastStaticUsers(false);
      var matchedRecord = findCandidateRecord(cleanEmail, staticStore);

      if (matchedRecord && matchedRecord.passwordHash) {
        var validLocal = await verifyCredentialFast(rawPassword, matchedRecord.passwordHash);
        if (validLocal) {
          if (normalizeAccountStatusFast(matchedRecord.profile.accountStatus, cleanEmail) === 'inactive') {
            var recheck = await fastWorkerLoginRequest(cleanEmail, rawPassword, 4500, matchedRecord.passwordHash).catch(function () { return null; });
            if (recheck && recheck.ok && recheck.data && recheck.data.success && recheck.data.token && recheck.data.user) {
              var activeProf = recheck.data.profile || matchedRecord.profile;
              var activeNorm = normalizeUserRecord({ uid: recheck.data.user.uid, profile: activeProf, passwordHash: matchedRecord.passwordHash, _syncedToBackend: true });
              matchedRecord = activeNorm || matchedRecord;
              safeStorageSet(API_TOKEN_STORAGE_KEY, String(recheck.data.token), true);
            } else {
              var disabledMsg = (recheck && recheck.data && recheck.data.error) ? String(recheck.data.error) : ACCOUNT_DISABLED_MSG;
              throw new Error(disabledMsg);
            }
          }
          explicitLoggedOut = false;
          var summary = buildAuthSummary(matchedRecord.profile);
          var isAdmin = summary.role === 'admin';
          var isTeacher = isAdmin || summary.role === 'teacher';
          safeStorageSet(SESSION_UID_STORAGE_KEY, matchedRecord.profile.uid, true);
          upsertUserInOverlay(matchedRecord);
          mirrorFastAuthToIdb(matchedRecord.profile.uid, matchedRecord.profile, summary, null, matchedRecord);

          var existingBase = origGetState ? origGetState() : {};
          var staticAllUsers = staticStore && Array.isArray(staticStore.allProfiles) ? staticStore.allProfiles : [matchedRecord.profile];
          fastSessionOverride = {
            ready: true,
            user: summary,
            profile: matchedRecord.profile,
            isAdmin: isAdmin,
            isTeacher: isTeacher,
            adminClaimed: isAdmin || Boolean(existingBase.adminClaimed),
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
              if (explicitLoggedOut) return null;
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
                return null;
              }
              if (cfRes && cfRes.ok && cfRes.data && cfRes.data.success && cfRes.data.token) {
                var syncedUid = (cfRes.data.user && cfRes.data.user.uid) || matchedRecord.profile.uid;
                safeStorageSet(API_TOKEN_STORAGE_KEY, String(cfRes.data.token), true);
                if (syncedUid) {
                  safeStorageSet(SESSION_UID_STORAGE_KEY, String(syncedUid), true);
                }
                if (cfRes.data.profile) {
                  var syncedRecord = {
                    uid: String(syncedUid),
                    profile: cfRes.data.profile,
                    passwordHash: matchedRecord.passwordHash,
                    _syncedToBackend: true
                  };
                  upsertUserInOverlay(syncedRecord);
                  mirrorFastAuthToIdb(String(syncedUid), cfRes.data.profile, cfRes.data.user || summary, String(cfRes.data.token), syncedRecord);
                  var cfRole = normalizeClientRole(
                    (cfRes.data.user && cfRes.data.user.role) || cfRes.data.profile.role,
                    (cfRes.data.user && cfRes.data.user.email) || cfRes.data.profile.email
                  );
                  var workerPayload = {
                    user: cfRes.data.user || (fastSessionOverride && fastSessionOverride.user),
                    profile: cfRes.data.profile,
                    isAdmin: cfRole === 'admin' || isAdmin,
                    isTeacher: cfRole === 'admin' || cfRole === 'teacher' || isTeacher,
                    allUsers: Array.isArray(cfRes.data.allUsers) && cfRes.data.allUsers.length > 0 ? cfRes.data.allUsers : (fastSessionOverride && fastSessionOverride.allUsers),
                    allRequests: Array.isArray(cfRes.data.allRequests) ? cfRes.data.allRequests : (fastSessionOverride && fastSessionOverride.allRequests),
                    userProgress: cfRes.data.userProgress || (fastSessionOverride && fastSessionOverride.userProgress)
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

          await Promise.race([
            tokenPromise,
            new Promise(function (resolve) { setTimeout(resolve, 1800); })
          ]);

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
            safeStorageSet(API_TOKEN_STORAGE_KEY, String(cf.data.token), true);
            safeStorageSet(SESSION_UID_STORAGE_KEY, String(liveSummary.uid), true);
            var salt = Math.random().toString(16).slice(2) + Date.now().toString(16);
            var cachedHash = 'sha256$' + salt + '$' + (await computeSha256Hex(salt + ':' + rawPassword));
            var liveRecord = { uid: liveSummary.uid, profile: liveProfile, passwordHash: cachedHash, _syncedToBackend: true };
            upsertUserInOverlay(liveRecord);
            mirrorFastAuthToIdb(liveSummary.uid, liveProfile, liveSummary, String(cf.data.token), liveRecord);
            fastSessionOverride = {
              ready: true,
              user: liveSummary,
              profile: liveProfile,
              isAdmin: liveIsAdmin,
              isTeacher: liveIsTeacher,
              adminClaimed: liveIsAdmin,
              allUsers: Array.isArray(cf.data.allUsers) ? cf.data.allUsers : [liveProfile],
              allRequests: Array.isArray(cf.data.allRequests) ? cf.data.allRequests : [],
              userProgress: cf.data.userProgress || undefined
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
            throw authReject;
          }
          cfAttemptErr = new Error((cf.data && cf.data.error) || ('Server error (' + cf.status + ')'));
        } catch (err) {
          if (err && (err.__isExplicitAuthReject || /incorrect email or password|invalid email or password|deactivated|disabled|contact support/i.test(String(err.message || '')))) {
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
