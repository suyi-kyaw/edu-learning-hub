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
  var API_TOKEN_STORAGE_KEY = 'linguapath_api_token';
  var ADMIN_EMAIL = 'syndkyaw@gmail.com';
  var STATIC_CACHE_TTL_MS = 60000;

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
    var role =
      String(profSrc.role || '').toLowerCase() === 'admin' || email === ADMIN_EMAIL.toLowerCase()
        ? 'admin'
        : 'student';
    var toList = function (v) {
      if (Array.isArray(v)) return v.map(String).filter(Boolean);
      if (typeof v === 'string' && v.trim()) {
        return v.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      }
      return [];
    };
    var profile = {
      uid: uid,
      username: String(profSrc.username || profSrc.displayName || email.split('@')[0] || 'Learner'),
      email: email,
      phoneNumber: String(profSrc.phoneNumber || ''),
      dob: String(profSrc.dob || ''),
      role: role,
      membershipStatus: String(profSrc.membershipStatus || 'free'),
      membershipPlan: String(profSrc.membershipPlan || 'none'),
      membershipExpiresAt: String(profSrc.membershipExpiresAt || ''),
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
      passwordHash: effectiveHash
    };
  }

  function readLocalOverlaySafe() {
    try {
      if (!global.localStorage) return { users: {}, requests: {}, progress: {}, lessonCatalog: {} };
      var raw = global.localStorage.getItem(OVERLAY_STORAGE_KEY);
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

  function upsertUserInOverlay(record) {
    if (!record || !record.profile || !record.profile.uid) return;
    try {
      if (!global.localStorage) return;
      var ov = readLocalOverlaySafe();
      ov.users[record.profile.uid] = {
        profile: record.profile,
        passwordHash: record.passwordHash || ''
      };
      global.localStorage.setItem(OVERLAY_STORAGE_KEY, JSON.stringify(ov));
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
      var ovTs = Date.parse(String(ovMatch.profile.updatedAt || '')) || 0;
      var stTs = Date.parse(String(staticMatch.profile.updatedAt || '')) || 0;
      return ovTs >= stTs ? ovMatch : staticMatch;
    }
    return ovMatch || staticMatch || null;
  }

  function resolveWorkerLoginUrl() {
    var lb = global.LinguaBackend || null;
    if (lb && typeof lb.apiUrl === 'function') {
      return lb.apiUrl('/api/auth/login');
    }
    return 'https://edu-learning-hub.suyi-huper.workers.dev/api/auth/login';
  }

  async function fastWorkerLoginRequest(email, password, timeoutMs) {
    var url = resolveWorkerLoginUrl();
    var res = await fetchWithFastTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, password: password })
      },
      timeoutMs || 5000
    );
    var rawText = await res.text().catch(function () { return ''; });
    var data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
      data = null;
    }
    return { ok: Boolean(res.ok), status: res.status, data: data };
  }

  function buildAuthSummary(profile) {
    return {
      uid: profile.uid,
      email: profile.email,
      displayName: profile.username,
      role: profile.role === 'admin' || profile.email === ADMIN_EMAIL.toLowerCase() ? 'admin' : 'student',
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

    // Immediately hydrate fastSessionOverride from localStorage if a valid session UID exists in overlay
    try {
      if (global.localStorage) {
        var savedUid = String(global.localStorage.getItem(SESSION_UID_STORAGE_KEY) || '').trim();
        if (savedUid) {
          var ov = readLocalOverlaySafe();
          var rawEntry = ov.users && ov.users[savedUid];
          var normSaved = normalizeUserRecord(rawEntry);
          if (normSaved) {
            var savedSummary = buildAuthSummary(normSaved.profile);
            var savedIsAdmin = savedSummary.role === 'admin';
            var ovProfiles = Object.values(ov.users || {})
              .map(normalizeUserRecord)
              .filter(Boolean)
              .map(function (r) { return r.profile; });
            fastSessionOverride = {
              ready: true,
              user: savedSummary,
              profile: normSaved.profile,
              isAdmin: savedIsAdmin,
              adminClaimed: savedIsAdmin,
              allUsers: savedIsAdmin && ovProfiles.length > 0 ? ovProfiles : undefined
            };
          }
        }
      }
    } catch (_) {}

    function computeMergedState() {
      var base = origGetState ? origGetState() : { ready: true, user: null, profile: null, isAdmin: false };
      if (!fastSessionOverride) return base;
      var merged = Object.assign({}, base, fastSessionOverride, {
        ready: true,
        isAdmin: Boolean(fastSessionOverride.isAdmin || base.isAdmin)
      });
      if (!fastSessionOverride.allUsers && Array.isArray(base.allUsers) && base.allUsers.length > 0) {
        merged.allUsers = base.allUsers;
      }
      if (!fastSessionOverride.allRequests && Array.isArray(base.allRequests)) {
        merged.allRequests = base.allRequests;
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
        var unsubOrig = origSubscribe(function () {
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
        try {
          if (global.localStorage) {
            global.localStorage.removeItem(SESSION_UID_STORAGE_KEY);
            global.localStorage.removeItem(API_TOKEN_STORAGE_KEY);
          }
        } catch (_) {}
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
          var summary = buildAuthSummary(matchedRecord.profile);
          var isAdmin = summary.role === 'admin';
          try {
            if (global.localStorage) {
              global.localStorage.setItem(SESSION_UID_STORAGE_KEY, matchedRecord.profile.uid);
            }
          } catch (_) {}
          upsertUserInOverlay(matchedRecord);

          var existingBase = origGetState ? origGetState() : {};
          var staticAllUsers = staticStore && Array.isArray(staticStore.allProfiles) ? staticStore.allProfiles : [matchedRecord.profile];
          fastSessionOverride = {
            ready: true,
            user: summary,
            profile: matchedRecord.profile,
            isAdmin: isAdmin,
            adminClaimed: isAdmin || Boolean(existingBase.adminClaimed),
            allUsers: isAdmin ? staticAllUsers : (existingBase.allUsers || []),
            allRequests: isAdmin ? (staticStore && Array.isArray(staticStore.requests) ? staticStore.requests : (existingBase.allRequests || [])) : (existingBase.allRequests || [])
          };
          notifyAllListeners();

          // Non-blocking background Cloudflare Worker token acquisition (fast 5s timeout, never blocks sign-in!)
          (function syncTokenInBackground() {
            fastWorkerLoginRequest(cleanEmail, rawPassword, 5000)
              .then(function (cfRes) {
                if (cfRes && cfRes.ok && cfRes.data && cfRes.data.success && cfRes.data.token) {
                  try {
                    if (global.localStorage) {
                      global.localStorage.setItem(API_TOKEN_STORAGE_KEY, String(cfRes.data.token));
                      if (cfRes.data.user && cfRes.data.user.uid) {
                        global.localStorage.setItem(SESSION_UID_STORAGE_KEY, String(cfRes.data.user.uid));
                      }
                    }
                  } catch (_) {}
                  if (fastSessionOverride && cfRes.data.profile) {
                    fastSessionOverride = Object.assign({}, fastSessionOverride, {
                      user: cfRes.data.user || fastSessionOverride.user,
                      profile: cfRes.data.profile,
                      isAdmin: Boolean(cfRes.data.user && cfRes.data.user.role === 'admin') || isAdmin,
                      allUsers: Array.isArray(cfRes.data.allUsers) && cfRes.data.allUsers.length > 0 ? cfRes.data.allUsers : fastSessionOverride.allUsers,
                      allRequests: Array.isArray(cfRes.data.allRequests) ? cfRes.data.allRequests : fastSessionOverride.allRequests,
                      userProgress: cfRes.data.userProgress || fastSessionOverride.userProgress
                    });
                    notifyAllListeners();
                  }
                }
              })
              .catch(function () {
                // Silent background failure — user is already signed in instantaneously from static JSON/Excel!
              });
          })();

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
            try {
              if (global.localStorage) {
                global.localStorage.setItem(API_TOKEN_STORAGE_KEY, String(cf.data.token));
                global.localStorage.setItem(SESSION_UID_STORAGE_KEY, String(liveSummary.uid));
              }
            } catch (_) {}
            var salt = Math.random().toString(16).slice(2) + Date.now().toString(16);
            var cachedHash = 'sha256$' + salt + '$' + (await computeSha256Hex(salt + ':' + rawPassword));
            upsertUserInOverlay({ uid: liveSummary.uid, profile: liveProfile, passwordHash: cachedHash });
            fastSessionOverride = {
              ready: true,
              user: liveSummary,
              profile: liveProfile,
              isAdmin: liveIsAdmin,
              adminClaimed: liveIsAdmin,
              allUsers: Array.isArray(cf.data.allUsers) ? cf.data.allUsers : [liveProfile],
              allRequests: Array.isArray(cf.data.allRequests) ? cf.data.allRequests : [],
              userProgress: cf.data.userProgress || undefined
            };
            notifyAllListeners();
            return liveSummary;
          }
          if (cf.status === 401 || cf.status === 403) {
            throw new Error((cf.data && cf.data.error) || 'Incorrect email or password.');
          }
          cfAttemptErr = new Error((cf.data && cf.data.error) || ('Server error (' + cf.status + ')'));
        } catch (err) {
          if (err && /incorrect email or password|invalid email or password/i.test(String(err.message || ''))) {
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
      throw new Error('No account found for ' + cleanEmail + '. Please register first or check your email.');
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
