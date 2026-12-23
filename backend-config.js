/**
 * =========================================================
 * JIEDEEDU - STATIC RUNTIME CONFIG, MEDIA RESOLVER & EXCEL CONTENT STORE
 * 100% static GitHub Pages runtime backed by repository Excel workbooks
 * (data/lessons.xlsx, data/stories.xlsx, data/reels_stories.xlsx, data/users.xlsx)
 * merged with browser-saved Admin CMS drafts.
 * =========================================================
 */

(function (global) {
  'use strict';

  var BACKEND_SCRIPT_SRC =
    typeof document !== 'undefined' && document.currentScript && document.currentScript.src
      ? String(document.currentScript.src)
      : '';

  function resolveBackendAppUrl(relPath) {
    var clean = String(relPath || '').replace(/^\/+/, '');
    if (BACKEND_SCRIPT_SRC) {
      try {
        return new URL(clean, BACKEND_SCRIPT_SRC).href;
      } catch (_) {}
    }
    return '/' + clean;
  }

  var STORAGE_KEY = 'linguapath_backend_url';
  var DEFAULT_PRODUCTION_BACKEND_URL = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : '';

  function normalizeBaseUrl(raw) {
    var trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    return trimmed.replace(/\/+$/, '');
  }

  function isValidHttpUrl(url) {
    return /^https?:\/\/[^/\s]+/i.test(String(url || '').trim());
  }

  function isMixedContentUrl(url) {
    var clean = normalizeBaseUrl(url);
    if (!clean) return false;
    var isHttpsPage = typeof window !== 'undefined' && window.location && window.location.protocol === 'https:';
    if (!isHttpsPage) return false;
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(clean)) return false;
    return /^http:\/\//i.test(clean);
  }

  var GITHUB_REPO = 'suyi-kyaw/edu-learning-hub';
  var GITHUB_BRANCH = 'main';
  var GITHUB_PUBLIC_BASE_URL = 'https://www.jiede-edu.com';
  var GITHUB_RAW_BASE_URL = 'https://raw.githubusercontent.com/' + GITHUB_REPO + '/' + GITHUB_BRANCH;
  var PRIMARY_MOBILE_API_URL = 'https://jiede-edu.com';
  var CUSTOM_WORKER_API_URL = 'https://api.jiede-edu.com';
  var DEFAULT_WORKER_URL = 'https://edu-learning-hub.suyi-huper.workers.dev';
  var LAST_REACHABLE_ORIGIN_KEY = 'linguapath_reachable_api_origin_v1';

  function isCapacitorNative() {
    try {
      if (global.__JIEDE_MOBILE_APP__ === true) return true;
      if (global.Capacitor && typeof global.Capacitor.isNativePlatform === 'function' && global.Capacitor.isNativePlatform()) {
        return true;
      }
      if (typeof window !== 'undefined' && window.location) {
        var proto = String(window.location.protocol || '').toLowerCase();
        if (proto === 'capacitor:' || proto === 'ionic:') return true;
      }
    } catch (_) {}
    return false;
  }

  function isMobilePortalRestricted() {
    if (isCapacitorNative()) return true;
    try {
      if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth <= 768) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  function isStandaloneExternalPortal() {
    var target = String(global.__JIEDE_APP_TARGET__ || '').trim().toLowerCase();
    if (target !== 'teacher' && target !== 'admin') return false;
    if (typeof window === 'undefined' || !window.location) return false;
    var host = String(window.location.hostname || '').toLowerCase();
    if (!host || host === 'localhost' || host === '127.0.0.1') return false;
    if (host.endsWith('.run.app') || host.endsWith('.workers.dev')) return false;
    return true;
  }

  if (typeof document !== 'undefined' && document.documentElement) {
    try {
      if (isCapacitorNative()) {
        document.documentElement.classList.add('is-capacitor-app');
      }
      var appTarget = String(global.__JIEDE_APP_TARGET__ || '').trim().toLowerCase();
      if (appTarget) {
        document.documentElement.setAttribute('data-app-target', appTarget);
      }
    } catch (_) {}
  }

  function isStaticGithubHostname(host) {
    var h = String(host || '').trim().toLowerCase();
    return (
      h.endsWith('.github.io') ||
      h === 'github.io' ||
      h === 'jiede-edu.com' ||
      h === 'www.jiede-edu.com'
    );
  }

  function isStaticGithubUrl(rawUrl) {
    var clean = normalizeBaseUrl(rawUrl);
    if (!clean) return false;
    try {
      var parsed = new URL(clean);
      return isStaticGithubHostname(parsed.hostname);
    } catch (_) {
      return /^https?:\/\/(www\.)?jiede-edu\.com(\/|$)/i.test(clean) || /^https?:\/\/[^/]*github\.io(\/|$)/i.test(clean);
    }
  }

  function isStaticGithubHost() {
    if (typeof window === 'undefined' || !window.location) return false;
    var host = String(window.location.hostname || '').toLowerCase();
    var proto = String(window.location.protocol || '').toLowerCase();
    return isStaticGithubHostname(host) || proto === 'file:';
  }

  var SITE_WORKER_BASE = '';
  var LAST_REACHABLE_ORIGIN = '';
  var workerDiscoveryPromise = null;

  function dispatchWorkerReady(baseUrl) {
    try {
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('linguapath-worker-ready', {
            detail: { baseUrl: baseUrl || '' }
          })
        );
      }
    } catch (_) {}
  }

  function isSelfHostedBackend() {
    if (typeof window === 'undefined' || !window.location) return false;
    // Inside Capacitor native WebView (capacitor://localhost, https://localhost), never use relative /api/... paths
    if (isCapacitorNative()) return false;
    // Standalone dist-teacher/ or dist-admin/ hosted on a separate domain must call the remote API origin
    if (isStandaloneExternalPortal()) return false;
    // If we're not on static GitHub Pages, we are running directly on the backend (Cloudflare Worker or Node server)
    return !isStaticGithubHost();
  }

  function isDeprecatedWorkerApiUrl(rawUrl) {
    // api.jiede-edu.com is now a live, healthy Cloudflare Worker custom domain alongside edu-learning-hub.suyi-huper.workers.dev
    void rawUrl;
    return false;
  }

  function setSiteWorkerBase(rawUrl) {
    var prev = SITE_WORKER_BASE;
    var clean = normalizeBaseUrl(rawUrl);
    // On self-hosted preview/localhost/Node/Worker origins, always use the current origin server
    if (isSelfHostedBackend()) {
      SITE_WORKER_BASE = '';
      return '';
    }
    if (clean && isDeprecatedWorkerApiUrl(clean)) {
      SITE_WORKER_BASE = DEFAULT_WORKER_URL;
    } else if (clean && isValidHttpUrl(clean) && !isMixedContentUrl(clean) && !isStaticGithubUrl(clean)) {
      SITE_WORKER_BASE = clean;
    } else if (!clean) {
      SITE_WORKER_BASE = '';
    }
    if (SITE_WORKER_BASE && SITE_WORKER_BASE !== prev) {
      dispatchWorkerReady(SITE_WORKER_BASE);
    }
    return SITE_WORKER_BASE;
  }

  function getStoredOverride() {
    try {
      if (!global.localStorage) return '';
      var raw = String(global.localStorage.getItem(STORAGE_KEY) || '').trim();
      var clean = normalizeBaseUrl(raw);
      if (clean && (isStaticGithubUrl(clean) || isDeprecatedWorkerApiUrl(clean))) {
        // Purge accidental static GitHub Pages or dead api.jiede-edu.com (403) override so failover starts with healthy Worker URL
        global.localStorage.removeItem(STORAGE_KEY);
        return '';
      }
      if (clean && isValidHttpUrl(clean) && !isMixedContentUrl(clean)) {
        return clean;
      }
    } catch (_) {}
    return '';
  }

  function readCachedSiteConfigWorkerUrl() {
    // If running directly on the Cloudflare Worker or Node, don't use foreign cached URL
    if (isSelfHostedBackend()) return '';
    try {
      if (typeof window !== 'undefined' && window.__INITIAL_SITE_CONFIG_CACHE__ && window.__INITIAL_SITE_CONFIG_CACHE__.workerApiBaseUrl) {
        var cached = normalizeBaseUrl(window.__INITIAL_SITE_CONFIG_CACHE__.workerApiBaseUrl);
        if (cached && isValidHttpUrl(cached) && !isMixedContentUrl(cached) && !isStaticGithubUrl(cached) && !isDeprecatedWorkerApiUrl(cached)) return cached;
      }
      if (global.localStorage) {
        var cfgRaw = global.localStorage.getItem('linguapath_site_config_v1');
        if (cfgRaw) {
          var cfg = JSON.parse(cfgRaw);
          var url = normalizeBaseUrl(cfg && cfg.workerApiBaseUrl);
          if (url && isValidHttpUrl(url) && !isMixedContentUrl(url) && !isStaticGithubUrl(url) && !isDeprecatedWorkerApiUrl(url)) return url;
        }
      }
    } catch (_) {}
    return '';
  }

  function isAllowedMobilePrimary(clean) {
    return (isCapacitorNative() || isStandaloneExternalPortal()) && clean === PRIMARY_MOBILE_API_URL;
  }

  function readLastReachableOrigin() {
    if (LAST_REACHABLE_ORIGIN && !isDeprecatedWorkerApiUrl(LAST_REACHABLE_ORIGIN)) return LAST_REACHABLE_ORIGIN;
    try {
      if (global.sessionStorage) {
        var s = normalizeBaseUrl(global.sessionStorage.getItem(LAST_REACHABLE_ORIGIN_KEY) || '');
        if (s && isDeprecatedWorkerApiUrl(s)) {
          global.sessionStorage.removeItem(LAST_REACHABLE_ORIGIN_KEY);
          return '';
        }
        if (s && isValidHttpUrl(s) && !isMixedContentUrl(s) && (!isStaticGithubUrl(s) || isAllowedMobilePrimary(s))) {
          LAST_REACHABLE_ORIGIN = s;
          return s;
        }
      }
    } catch (_) {}
    return '';
  }

  function markReachableApiOrigin(rawBase) {
    var clean = normalizeBaseUrl(rawBase);
    if (!clean) {
      LAST_REACHABLE_ORIGIN = '';
      return '';
    }
    if (isValidHttpUrl(clean) && !isMixedContentUrl(clean) && (!isStaticGithubUrl(clean) || isAllowedMobilePrimary(clean)) && !isDeprecatedWorkerApiUrl(clean)) {
      LAST_REACHABLE_ORIGIN = clean;
      try {
        if (global.sessionStorage) {
          global.sessionStorage.setItem(LAST_REACHABLE_ORIGIN_KEY, clean);
        }
      } catch (_) {}
      return clean;
    }
    return '';
  }

  function getApiBase() {
    // When running on preview, Node, localhost, or directly on the Worker host (outside Capacitor native shell),
    // ALWAYS use the current origin server and ignore any stale localStorage Worker override
    // so auth/delete/register actions never split across two different databases.
    if (isSelfHostedBackend()) {
      return '';
    }

    var stored = getStoredOverride();
    if (stored) return stored;

    if (isCapacitorNative() || isStandaloneExternalPortal()) {
      return (
        readLastReachableOrigin() ||
        PRIMARY_MOBILE_API_URL ||
        SITE_WORKER_BASE ||
        readCachedSiteConfigWorkerUrl() ||
        CUSTOM_WORKER_API_URL ||
        DEFAULT_WORKER_URL
      );
    }

    // On GitHub Pages / www.jiede-edu.com, prefer sticky verified origin, configured Worker URL, custom API domain (api.jiede-edu.com), then workers.dev fallback
    return (
      readLastReachableOrigin() ||
      SITE_WORKER_BASE ||
      readCachedSiteConfigWorkerUrl() ||
      CUSTOM_WORKER_API_URL ||
      DEFAULT_WORKER_URL
    );
  }

  function getApiBaseCandidates() {
    if (isSelfHostedBackend()) {
      return [''];
    }
    var stored = getStoredOverride();
    var list = [];
    var seen = {};
    var push = function (raw) {
      var clean = normalizeBaseUrl(raw);
      if (!clean || seen[clean]) return;
      if (!isValidHttpUrl(clean) || isMixedContentUrl(clean)) return;
      if (isStaticGithubUrl(clean) && !isAllowedMobilePrimary(clean)) return;
      seen[clean] = true;
      list.push(clean);
    };
    push(stored);
    push(readLastReachableOrigin());
    if (isCapacitorNative() || isStandaloneExternalPortal()) {
      push(PRIMARY_MOBILE_API_URL);
    }
    push(SITE_WORKER_BASE);
    push(readCachedSiteConfigWorkerUrl());
    push(CUSTOM_WORKER_API_URL);
    push(DEFAULT_WORKER_URL);
    return list;
  }

  function getRemoteWorkerBaseCandidates() {
    var stored = getStoredOverride();
    var list = [];
    var seen = {};
    var currentOrigin =
      typeof window !== 'undefined' && window.location && window.location.origin
        ? normalizeBaseUrl(window.location.origin)
        : '';
    var push = function (raw) {
      var clean = normalizeBaseUrl(raw);
      if (!clean || seen[clean]) return;
      if (currentOrigin && clean === currentOrigin && isSelfHostedBackend()) return;
      if (!isValidHttpUrl(clean) || isMixedContentUrl(clean)) return;
      if (isStaticGithubUrl(clean)) return;
      seen[clean] = true;
      list.push(clean);
    };
    push(stored);
    push(readLastReachableOrigin());
    push(SITE_WORKER_BASE);
    push(readCachedSiteConfigWorkerUrl());
    push(CUSTOM_WORKER_API_URL);
    push(DEFAULT_WORKER_URL);
    return list;
  }

  function hasBackend() {
    if (!isStaticGithubHost() && !isCapacitorNative() && !isStandaloneExternalPortal()) return true;
    return getApiBaseCandidates().length > 0;
  }

  function ensureWorkerBaseResolved(timeoutMs) {
    var cached = readCachedSiteConfigWorkerUrl();
    if (cached) {
      setSiteWorkerBase(cached);
      return Promise.resolve(getApiBase());
    }
    if (!isStaticGithubHost() || getApiBase()) {
      return Promise.resolve(getApiBase());
    }
    if (workerDiscoveryPromise) return workerDiscoveryPromise;
    var limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 1800;
    workerDiscoveryPromise = (async function () {
      try {
        var tasks = [];
        tasks.push(
          fetch('data/site-config.json?t=' + Date.now(), { cache: 'no-store' })
            .then(function (r) {
              return r && r.ok ? r.json() : null;
            })
            .then(function (cfg) {
              if (cfg && cfg.workerApiBaseUrl) {
                setSiteWorkerBase(cfg.workerApiBaseUrl);
              }
            })
            .catch(function () {})
        );
        if (global.LinguaAuth && typeof global.LinguaAuth.waitUntilReady === 'function') {
          tasks.push(global.LinguaAuth.waitUntilReady().catch(function () {}));
        }
        await Promise.race([
          Promise.allSettled(tasks),
          new Promise(function (resolve) {
            setTimeout(resolve, limit);
          })
        ]);
      } catch (_) {}
      return getApiBase();
    })();
    return workerDiscoveryPromise;
  }

  function setApiBase(rawUrl) {
    var clean = normalizeBaseUrl(rawUrl);
    if (!clean) {
      clearApiBase();
      return false;
    }
    if (!isValidHttpUrl(clean)) {
      throw new Error('Enter a valid Worker URL starting with https:// (or http://localhost:...).');
    }
    if (isMixedContentUrl(clean)) {
      throw new Error('HTTPS GitHub Pages requires an https:// Cloudflare Worker URL.');
    }
    if (isStaticGithubUrl(clean)) {
      throw new Error('Enter your Cloudflare Worker URL (e.g. https://edu-learning-hub.suyi-huper.workers.dev), not the static website domain.');
    }
    try {
      if (global.localStorage) {
        global.localStorage.setItem(STORAGE_KEY, clean);
      }
    } catch (_) {}
    return true;
  }

  function clearApiBase() {
    SITE_WORKER_BASE = '';
    try {
      if (global.localStorage) {
        global.localStorage.removeItem(STORAGE_KEY);
      }
    } catch (_) {}
    return '';
  }

  function apiUrl(path) {
    var raw = String(path || '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    var rel = raw.charAt(0) === '/' ? raw : '/' + raw;
    if (isSelfHostedBackend()) {
      return rel;
    }
    var base = getApiBase();
    return base ? base + rel : rel;
  }

  var MEDIA_INDEX_CACHE_KEY = 'linguapath_media_index_v1';
  var mediaIndexByGithubPath = {};
  var mediaIndexByCloudflarePath = {};

  function registerMediaMapping(githubPath, cloudflareUrl) {
    var rawGp = String(githubPath || '').trim().replace(/\\/g, '/');
    var gp = /^https?:\/\//i.test(rawGp) ? rawGp : rawGp.replace(/^\/+/, '');
    var cf = String(cloudflareUrl || '').trim();
    if (gp && cf) {
      mediaIndexByGithubPath[gp.toLowerCase()] = cf;
      mediaIndexByCloudflarePath[cf.toLowerCase()] = gp;
    }
  }

  function encodeRepoPathSegments(repoPath) {
    return String(repoPath || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .split('/')
      .map(function (seg) {
        try {
          return encodeURIComponent(decodeURIComponent(seg));
        } catch (_) {
          return encodeURIComponent(seg);
        }
      })
      .join('/');
  }

  function extractRepoMediaPath(raw) {
    var trimmed = String(raw || '').trim();
    if (!trimmed || /^(data:|blob:)/i.test(trimmed)) return '';
    var noQuery = trimmed.split('#')[0].split('?')[0];
    var clean = noQuery.replace(/\\/g, '/').replace(/^\.\//, '');

    if (/^https?:\/\/(www\.)?jiede-edu\.com\//i.test(clean)) {
      clean = clean.replace(/^https?:\/\/(www\.)?jiede-edu\.com\/+/i, '');
    } else if (/^https?:\/\/raw\.githubusercontent\.com\/suyi-kyaw\/edu-learning-hub\/[^/]+\//i.test(clean)) {
      clean = clean.replace(/^https?:\/\/raw\.githubusercontent\.com\/suyi-kyaw\/edu-learning-hub\/[^/]+\/+/i, '');
    } else if (/\/api\/media-by-path\//i.test(clean)) {
      clean = clean.slice(clean.toLowerCase().indexOf('/api/media-by-path/') + '/api/media-by-path/'.length);
    } else if (/^https?:\/\//i.test(clean)) {
      var idxAssets = clean.indexOf('/assets/');
      if (idxAssets !== -1 && (clean.indexOf('edu-learning-hub') !== -1 || clean.indexOf('localhost') !== -1 || clean.indexOf('127.0.0.1') !== -1 || clean.indexOf('.run.app') !== -1)) {
        clean = clean.slice(idxAssets + 1);
      } else {
        return '';
      }
    }

    clean = clean.replace(/^\/+/, '');
    if (/^audio\//i.test(clean)) {
      clean = 'assets/' + clean;
    }
    if (/^(assets|public|data)\//i.test(clean)) {
      try {
        return decodeURIComponent(clean);
      } catch (_) {
        return clean;
      }
    }
    return '';
  }

  function appendVersionParam(url, version) {
    var clean = String(url || '').trim();
    if (!clean || !version || /^(data:|blob:)/i.test(clean)) return clean;
    if (/[?&]v=/.test(clean)) return clean;
    return clean + (clean.indexOf('?') === -1 ? '?v=' : '&v=') + encodeURIComponent(String(version));
  }

  function getCloudflareWorkerOrigin() {
    var base = getApiBase();
    if (base) return base;
    if (typeof window !== 'undefined' && window.location && window.location.origin && !isStaticGithubHost()) {
      return window.location.origin;
    }
    return DEFAULT_WORKER_URL;
  }

  var FB_MEDIA_PLACEHOLDER_SVG =
    'data:image/svg+xml;charset=utf-8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#fff7ed"/><text x="160" y="106" text-anchor="middle" fill="#c2410c" font-family="sans-serif" font-size="13">Loading image…</text></svg>'
    );

  function extractFirebaseMediaId(raw) {
    var trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    var direct = trimmed.match(/^fb-media:\/\/([a-zA-Z0-9_\-]{1,128})$/i);
    if (direct && direct[1]) return direct[1];
    var qMatch = trimmed.match(/[?&]fbm=([a-zA-Z0-9_\-]{1,128})(?:&|#|$)/i);
    if (qMatch && qMatch[1]) return qMatch[1];
    return '';
  }

  function appendFirebaseMediaHint(url, mediaId) {
    var cleanUrl = String(url || '').trim();
    var cleanId = String(mediaId || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
    if (!cleanId) return cleanUrl;
    if (!cleanUrl) return 'fb-media://' + cleanId;
    if (/^(data:|blob:|fb-media:\/\/)/i.test(cleanUrl)) return cleanUrl;
    if (/[?&]fbm=/i.test(cleanUrl)) return cleanUrl;
    return cleanUrl + (cleanUrl.indexOf('?') === -1 ? '?fbm=' : '&fbm=') + encodeURIComponent(cleanId);
  }

  function deriveDeterministicGitHubRepoPathFromApiMedia(normalizedApiPath) {
    var m = String(normalizedApiPath || '').match(/^\/api\/media\/([^/?#]+)(?:\/([^/?#]+))?/i);
    if (!m || !m[1]) return '';
    var mediaId = '';
    var filename = '';
    try {
      mediaId = decodeURIComponent(m[1]).trim();
    } catch (_) {
      mediaId = m[1].trim();
    }
    if (m[2]) {
      try {
        filename = decodeURIComponent(m[2]).trim();
      } catch (_) {
        filename = m[2].trim();
      }
    }
    if (!mediaId) return '';
    var extMatch = (filename || mediaId).match(/\.([a-z0-9]{1,8})$/i);
    var ext = extMatch && extMatch[1] ? extMatch[1].toLowerCase() : 'bin';
    var folder = 'images';
    if (/^(mp4|webm|mov|m4v|ogv)$/i.test(ext)) folder = 'video';
    else if (/^(mp3|wav|ogg|m4a|aac|flac)$/i.test(ext)) folder = 'audio';
    else if (/^(pdf|doc|docx|txt|rtf|odt|zip|xlsx|xls|ppt|pptx)$/i.test(ext)) folder = 'documents';
    var safeId = mediaId.replace(/[^a-zA-Z0-9._\-]/g, '-');
    return 'assets/' + folder + '/' + safeId + '.' + ext;
  }

  function normalizeGcsUrl(rawUrl) {
    var clean = String(rawUrl || '').trim();
    if (!clean) return '';
    if (/^gs:\/\//i.test(clean)) {
      var withoutProto = clean.replace(/^gs:\/\//i, '').replace(/^\/+/, '');
      var slashIdx = withoutProto.indexOf('/');
      if (slashIdx <= 0) return clean;
      var bucket = withoutProto.slice(0, slashIdx);
      var objPath = withoutProto.slice(slashIdx + 1);
      var encodedObj = objPath
        .split('/')
        .map(function (seg) {
          try {
            return encodeURIComponent(decodeURIComponent(seg));
          } catch (_) {
            return encodeURIComponent(seg);
          }
        })
        .join('/');
      return 'https://storage.googleapis.com/' + encodeURIComponent(bucket) + '/' + encodedObj;
    }
    try {
      var parsed = new URL(clean);
      var host = String(parsed.hostname || '').toLowerCase();
      if (host === 'storage.cloud.google.com') {
        var cleanPath = parsed.pathname.replace(/^\/+/, '');
        if (!cleanPath) return clean;
        var outUrl = new URL('https://storage.googleapis.com/' + cleanPath);
        parsed.searchParams.forEach(function (val, key) {
          if (String(key).toLowerCase() === 'authuser') return;
          outUrl.searchParams.append(key, val);
        });
        return outUrl.toString();
      }
    } catch (_) {}
    return clean;
  }

  function parseYouTubeTimeSeconds(rawTime) {
    var val = String(rawTime || '').trim().toLowerCase();
    if (!val) return 0;
    if (/^\d+$/.test(val)) return Math.max(0, parseInt(val, 10) || 0);
    var m = val.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
    if (!m) return 0;
    var h = parseInt(m[1] || '0', 10) || 0;
    var min = parseInt(m[2] || '0', 10) || 0;
    var s = parseInt(m[3] || '0', 10) || 0;
    return Math.max(0, h * 3600 + min * 60 + s);
  }

  function parseExternalVideoSource(rawUrl) {
    var raw = String(rawUrl || '').trim();
    if (!raw) {
      return {
        raw: '',
        mode: 'video',
        provider: 'none',
        label: '',
        streamUrl: '',
        embedUrl: '',
        autoplayEmbedUrl: '',
        thumbnailUrl: '',
        isExternal: false,
        isEmbed: false
      };
    }

    if (/^gs:\/\//i.test(raw)) {
      var gcsDirect = normalizeGcsUrl(raw);
      return {
        raw: raw,
        mode: 'video',
        provider: 'gcs',
        label: 'Google Cloud Storage',
        streamUrl: gcsDirect,
        embedUrl: '',
        autoplayEmbedUrl: '',
        thumbnailUrl: '',
        isExternal: true,
        isEmbed: false
      };
    }

    if (/^https?:\/\//i.test(raw)) {
      try {
        var u = new URL(raw);
        var host = String(u.hostname || '').toLowerCase().replace(/^www\./, '');
        var parts = u.pathname.split('/').filter(Boolean);

        // 1. YouTube (watch, youtu.be, shorts, live, embed, youtube-nocookie)
        var ytId = '';
        if (host === 'youtu.be') {
          ytId = parts[0] || '';
        } else if (
          host === 'youtube.com' ||
          host === 'm.youtube.com' ||
          host === 'music.youtube.com' ||
          host === 'youtube-nocookie.com'
        ) {
          if (parts[0] === 'watch' || !parts.length) {
            ytId = u.searchParams.get('v') || '';
          } else if (parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'v') {
            ytId = parts[1] || '';
          }
        }
        ytId = String(ytId || '').replace(/[^a-zA-Z0-9_-]/g, '');
        if (ytId && ytId.length >= 6) {
          var startSec = parseYouTubeTimeSeconds(u.searchParams.get('t') || u.searchParams.get('start'));
          var baseEmbed =
            'https://www.youtube-nocookie.com/embed/' +
            encodeURIComponent(ytId) +
            '?rel=0&modestbranding=1&playsinline=1' +
            (startSec > 0 ? '&start=' + startSec : '');
          return {
            raw: raw,
            mode: 'embed',
            provider: 'youtube',
            label: 'YouTube',
            videoId: ytId,
            streamUrl: '',
            embedUrl: baseEmbed,
            autoplayEmbedUrl: baseEmbed + '&autoplay=1',
            thumbnailUrl: 'https://i.ytimg.com/vi/' + encodeURIComponent(ytId) + '/hqdefault.jpg',
            isExternal: true,
            isEmbed: true
          };
        }

        // 2. Google Drive (/file/d/<ID>/view, /open?id=<ID>, /uc?id=<ID>, drive.usercontent.google.com)
        var gdId = '';
        if (host === 'drive.google.com' || host === 'docs.google.com' || host === 'drive.usercontent.google.com') {
          var fileIdx = parts.indexOf('d');
          if (fileIdx >= 0 && parts[fileIdx + 1]) {
            gdId = parts[fileIdx + 1];
          } else {
            gdId = u.searchParams.get('id') || '';
          }
        }
        gdId = String(gdId || '').replace(/[^a-zA-Z0-9_-]/g, '');
        if (gdId && gdId.length >= 10) {
          var gdEmbed = 'https://drive.google.com/file/d/' + encodeURIComponent(gdId) + '/preview';
          return {
            raw: raw,
            mode: 'embed',
            provider: 'gdrive',
            label: 'Google Drive',
            fileId: gdId,
            streamUrl: '',
            embedUrl: gdEmbed,
            autoplayEmbedUrl: gdEmbed,
            thumbnailUrl: 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(gdId) + '&sz=w1200',
            isExternal: true,
            isEmbed: true
          };
        }

        // 3. Google Cloud Storage (storage.googleapis.com / storage.cloud.google.com)
        if (
          host === 'storage.googleapis.com' ||
          host === 'storage.cloud.google.com' ||
          /\.storage\.googleapis\.com$/i.test(host)
        ) {
          return {
            raw: raw,
            mode: 'video',
            provider: 'gcs',
            label: 'Google Cloud Storage',
            streamUrl: normalizeGcsUrl(raw),
            embedUrl: '',
            autoplayEmbedUrl: '',
            thumbnailUrl: '',
            isExternal: true,
            isEmbed: false
          };
        }
      } catch (_) {}
    }

    var isRepoOrApi =
      /^fb-(?:media|pdf):\/\//i.test(raw) ||
      /^(data:|blob:)/i.test(raw) ||
      /^\/?api\/media/i.test(raw) ||
      Boolean(extractRepoMediaPath(raw)) ||
      raw.indexOf('/releases/download/media-assets/') !== -1 ||
      !/^https?:\/\//i.test(raw);

    if (!isRepoOrApi && /^https?:\/\//i.test(raw)) {
      return {
        raw: raw,
        mode: 'video',
        provider: 'direct',
        label: 'External Video URL',
        streamUrl: raw,
        embedUrl: '',
        autoplayEmbedUrl: '',
        thumbnailUrl: '',
        isExternal: true,
        isEmbed: false
      };
    }

    return {
      raw: raw,
      mode: 'video',
      provider: 'uploaded',
      label: 'Uploaded Video',
      streamUrl: assetUrl(raw),
      embedUrl: '',
      autoplayEmbedUrl: '',
      thumbnailUrl: '',
      isExternal: false,
      isEmbed: false
    };
  }

  function buildMediaFallbackChain(rawPath, options) {
    var opts = options || {};
    var version = opts.version || '';
    var trimmed = String(rawPath || '').trim();
    if (!trimmed) return [];
    if (/^(data:|blob:)/i.test(trimmed)) return [trimmed];
    if (/^fb-(?:media|pdf):\/\//i.test(trimmed)) return [];
    if (/^gs:\/\//i.test(trimmed) || /^https?:\/\/storage\.cloud\.google\.com\//i.test(trimmed)) {
      trimmed = normalizeGcsUrl(trimmed);
    }

    var candidates = [];
    var seen = {};
    var add = function (u) {
      var finalUrl = appendVersionParam(u, version);
      if (!finalUrl || seen[finalUrl]) return;
      seen[finalUrl] = true;
      candidates.push(finalUrl);
    };

    var explicitCf = String(opts.cloudflareUrl || '').trim();
    var cleanedRaw = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
    var cleanedNoQuery = cleanedRaw.split('#')[0].split('?')[0];
    var isApiMedia = /^\/?api\/media\//i.test(cleanedNoQuery);

    if (isApiMedia) {
      var normalizedApiPath = '/' + cleanedNoQuery.replace(/^\/+/, '');
      // 1. Primary for /api/media/...: the exact Cloudflare Worker media URL where the uploaded file lives immediately
      add(apiUrl(normalizedApiPath));
      if (DEFAULT_WORKER_URL && apiUrl(normalizedApiPath).indexOf(DEFAULT_WORKER_URL) === -1) {
        add(DEFAULT_WORKER_URL + normalizedApiPath);
      }
      // 2. Fallback: mapped GitHub path (if synced)
      var mappedGh = mediaIndexByCloudflarePath[normalizedApiPath.toLowerCase()];
      if (mappedGh) {
        if (/^https?:\/\//i.test(mappedGh)) {
          add(mappedGh);
        } else {
          var encMapped = encodeRepoPathSegments(mappedGh);
          add(GITHUB_PUBLIC_BASE_URL + '/' + encMapped);
          add(GITHUB_RAW_BASE_URL + '/' + encMapped);
          add(encMapped);
        }
      }
      // 3. Fallback: deterministic derived GitHub path & /api/media-by-path/
      var derivedRepoPath = deriveDeterministicGitHubRepoPathFromApiMedia(normalizedApiPath);
      if (derivedRepoPath) {
        var encDerived = encodeRepoPathSegments(derivedRepoPath);
        add(GITHUB_PUBLIC_BASE_URL + '/' + encDerived);
        add(GITHUB_RAW_BASE_URL + '/' + encDerived);
        add(encDerived);
        add(apiUrl('/api/media-by-path/' + encDerived));
        if (DEFAULT_WORKER_URL) {
          add(DEFAULT_WORKER_URL + '/api/media-by-path/' + encDerived);
        }
      }
      return candidates;
    }

    var repoPath = extractRepoMediaPath(trimmed);
    if (repoPath) {
      var encRepo = encodeRepoPathSegments(repoPath);
      // Local disk uploads & slide/media assets on self-hosted preview/dev server resolve locally first
      if (isSelfHostedBackend() && /^assets\/(?:uploads|audio|images|video)\//i.test(repoPath)) {
        add(encRepo);
      }
      // 1. Primary: GitHub custom domain (https://jiede-edu.com/...)
      add(GITHUB_PUBLIC_BASE_URL + '/' + encRepo);
      // 2. Instant GitHub Raw bridge (serves newly committed files before GitHub Pages rebuild completes)
      add(GITHUB_RAW_BASE_URL + '/' + encRepo);
      // 3. Cloudflare fallback (explicit media ID URL if known + /api/media-by-path/<repoPath>)
      var mappedCf = explicitCf || mediaIndexByGithubPath[repoPath.toLowerCase()] || '';
      if (mappedCf) {
        add(/^https?:\/\//i.test(mappedCf) ? mappedCf : apiUrl(mappedCf));
      }
      add(apiUrl('/api/media-by-path/' + encRepo));
      if (DEFAULT_WORKER_URL) {
        add(DEFAULT_WORKER_URL + '/api/media-by-path/' + encRepo);
      }
      // 4. Local / same-origin static fallback (for local dev assets)
      add(encRepo);
      return candidates;
    }

    // External URL (including GitHub Releases CDN): try as-is first, plus Cloudflare fallback if mapped
    add(trimmed);
    var mappedExtCf = explicitCf || mediaIndexByGithubPath[trimmed.toLowerCase()] || '';
    if (mappedExtCf) {
      add(/^https?:\/\//i.test(mappedExtCf) ? mappedExtCf : apiUrl(mappedExtCf));
    }
    var relMatch = trimmed.match(/\/releases\/download\/media-assets\/([^/?#]+)/i);
    if (relMatch && relMatch[1]) {
      var assetFile = relMatch[1];
      try {
        assetFile = decodeURIComponent(assetFile);
      } catch (_) {}
      var derivedId = assetFile.replace(/\.[a-z0-9]+$/i, '');
      if (derivedId) {
        var derivedCfPath = '/api/media/' + encodeURIComponent(derivedId) + '/' + encodeURIComponent(assetFile);
        add(apiUrl(derivedCfPath));
        if (DEFAULT_WORKER_URL && apiUrl(derivedCfPath).indexOf(DEFAULT_WORKER_URL) === -1) {
          add(DEFAULT_WORKER_URL + derivedCfPath);
        }
      }
    }
    return candidates;
  }

  function assetUrl(path, options) {
    var trimmed = String(path || '').trim();
    if (!trimmed) return trimmed;
    if (/^(data:|blob:)/i.test(trimmed)) return trimmed;
    var directFbId = trimmed.match(/^fb-media:\/\/([a-zA-Z0-9_\-]{1,128})$/i);
    if (directFbId && directFbId[1]) {
      if (global.LinguaAuth && typeof global.LinguaAuth.getCachedMediaAssetFromMemory === 'function') {
        var cached = global.LinguaAuth.getCachedMediaAssetFromMemory(directFbId[1]);
        if (cached) return cached;
      }
      return FB_MEDIA_PLACEHOLDER_SVG;
    }
    var chain = buildMediaFallbackChain(trimmed, options);
    return chain.length > 0 ? chain[0] : trimmed;
  }

  function applyUrlToMediaElement(el, nextUrl) {
    if (!el || !nextUrl) return;
    var tag = String(el.tagName || '').toUpperCase();
    if (tag === 'SOURCE') {
      el.setAttribute('src', nextUrl);
      if (el.parentElement && typeof el.parentElement.load === 'function') {
        try {
          el.parentElement.load();
        } catch (_) {}
      }
      return;
    }
    el.setAttribute('src', nextUrl);
    if ((tag === 'VIDEO' || tag === 'AUDIO') && typeof el.load === 'function') {
      try {
        el.load();
      } catch (_) {}
    }
  }

  function resetMediaFallbackState(el) {
    if (!el || !el.dataset) return;
    delete el.dataset.lpMediaChain;
    delete el.dataset.lpMediaStep;
    delete el.dataset.lpMediaRaw;
    delete el.dataset.lpMediaExhausted;
  }

  function canonicalMediaFallbackKey(raw) {
    var trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    return extractRepoMediaPath(trimmed) || trimmed;
  }

  function resolveFirebaseMediaIntoElement(el, mediaId) {
    if (!el || !mediaId) return false;
    var cleanId = String(mediaId || '').trim();
    if (!cleanId) return false;
    var ds = el.dataset || {};
    if (ds.lpMediaFbLoading === cleanId || ds.lpMediaFbLoaded === cleanId) return true;
    if (global.LinguaAuth && typeof global.LinguaAuth.getCachedMediaAssetFromMemory === 'function') {
      var cached = global.LinguaAuth.getCachedMediaAssetFromMemory(cleanId);
      if (cached) {
        if (el.dataset) {
          el.dataset.lpMediaFbLoaded = cleanId;
          delete el.dataset.lpMediaExhausted;
        }
        el.style.display = '';
        if (el.nextElementSibling && el.nextElementSibling.classList && el.nextElementSibling.classList.contains('quiz-picture-fallback')) {
          el.nextElementSibling.style.display = 'none';
        }
        applyUrlToMediaElement(el, cached);
        return true;
      }
    }
    if (!global.LinguaAuth || typeof global.LinguaAuth.fetchMediaAssetFromFirestore !== 'function') {
      return false;
    }
    if (el.dataset) {
      el.dataset.lpMediaFbLoading = cleanId;
    }
    global.LinguaAuth.fetchMediaAssetFromFirestore(cleanId)
      .then(function (dataUrl) {
        if (el.dataset) delete el.dataset.lpMediaFbLoading;
        if (dataUrl) {
          if (el.dataset) {
            el.dataset.lpMediaFbLoaded = cleanId;
            delete el.dataset.lpMediaExhausted;
          }
          el.style.display = '';
          if (el.nextElementSibling && el.nextElementSibling.classList && el.nextElementSibling.classList.contains('quiz-picture-fallback')) {
            el.nextElementSibling.style.display = 'none';
          }
          applyUrlToMediaElement(el, dataUrl);
        } else {
          if (el.dataset) el.dataset.lpMediaExhausted = '1';
          if (el.nextElementSibling && el.nextElementSibling.classList && el.nextElementSibling.classList.contains('quiz-picture-fallback')) {
            el.style.display = 'none';
            el.nextElementSibling.style.display = 'flex';
          }
        }
      })
      .catch(function () {
        if (el.dataset) {
          delete el.dataset.lpMediaFbLoading;
          el.dataset.lpMediaExhausted = '1';
        }
        if (el.nextElementSibling && el.nextElementSibling.classList && el.nextElementSibling.classList.contains('quiz-picture-fallback')) {
          el.style.display = 'none';
          el.nextElementSibling.style.display = 'flex';
        }
      });
    return true;
  }

  function hydrateMediaElements(rootEl) {
    if (typeof document === 'undefined') return;
    var root = rootEl && typeof rootEl.querySelectorAll === 'function' ? rootEl : document;
    var imgs = root.querySelectorAll('img[data-lp-media-raw], img[data-fb-media-id]');
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      var raw = String(img.getAttribute('data-lp-media-raw') || '').trim();
      var explicitId = String(img.getAttribute('data-fb-media-id') || '').trim();
      var isDirectFb = /^fb-media:\/\//i.test(raw);
      var fbId = explicitId || (isDirectFb ? extractFirebaseMediaId(raw) : '');
      if (fbId) {
        resolveFirebaseMediaIntoElement(img, fbId);
      }
    }
  }

  function tryNextMediaFallback(el, rawPathHint, options) {
    if (!el) return false;
    var ds = el.dataset || {};
    var attrRaw = String(el.getAttribute && el.getAttribute('data-lp-media-raw') ? el.getAttribute('data-lp-media-raw') : '').trim();
    var hintStr = String(rawPathHint || attrRaw || '').trim();
    var hintKey = canonicalMediaFallbackKey(hintStr);
    var storedKey = canonicalMediaFallbackKey(ds.lpMediaRaw || '');
    var chain;
    var step = Number(ds.lpMediaStep);
    var sameRaw = !hintKey || !storedKey || storedKey === hintKey;
    if (sameRaw && ds.lpMediaExhausted === '1') {
      return false;
    }
    if (sameRaw && ds.lpMediaChain) {
      try {
        chain = JSON.parse(ds.lpMediaChain);
      } catch (_) {
        chain = null;
      }
    }
    if (!Array.isArray(chain) || !chain.length) {
      var currentSrc = String(hintStr || el.getAttribute('src') || el.src || '').trim();
      var version = '';
      var qMatch = currentSrc.match(/[?&]v=([^&#]+)/);
      if (qMatch && qMatch[1]) {
        try {
          version = decodeURIComponent(qMatch[1]);
        } catch (_) {
          version = qMatch[1];
        }
      }
      chain = buildMediaFallbackChain(currentSrc, Object.assign({ version: version }, options || {}));
      step = 0;
      var attrSrc = String(el.getAttribute('src') || '').trim();
      for (var i = 0; i < chain.length; i++) {
        if (chain[i] === currentSrc || chain[i] === attrSrc || chain[i] === el.src) {
          step = i;
          break;
        }
      }
      if (el.dataset) {
        el.dataset.lpMediaChain = JSON.stringify(chain);
        if (hintStr) el.dataset.lpMediaRaw = hintStr;
        else if (currentSrc) el.dataset.lpMediaRaw = currentSrc;
        delete el.dataset.lpMediaExhausted;
      }
    }

    var nextStep = (Number.isFinite(step) ? step : 0) + 1;
    if (nextStep < chain.length) {
      if (el.dataset) {
        el.dataset.lpMediaStep = String(nextStep);
      }
      var nextUrl = chain[nextStep];
      applyUrlToMediaElement(el, nextUrl);
      return true;
    }

    // Final non-VPN rescue: check if the raw URL carries a Firebase Cloud mediaId (?fbm=<id> or fb-media://<id>)
    var fbId =
      extractFirebaseMediaId(hintStr) ||
      extractFirebaseMediaId(ds.lpMediaRaw || '') ||
      extractFirebaseMediaId(el.getAttribute && el.getAttribute('src'));
    if (fbId && ds.lpMediaFbTried !== '1') {
      if (el.dataset) {
        el.dataset.lpMediaFbTried = '1';
      }
      if (resolveFirebaseMediaIntoElement(el, fbId)) {
        return true;
      }
    }

    if (el.dataset) {
      el.dataset.lpMediaExhausted = '1';
    }
    return false;
  }

  function attachVideoStallWatchdog(videoEl, rawPath, opts) {
    if (!videoEl || String(videoEl.tagName || '').toUpperCase() !== 'VIDEO') return;
    videoEl._lpStallRawPath = rawPath;
    videoEl._lpStallOpts = opts;
    if (videoEl._lpStallWatchdogBound) return;
    videoEl._lpStallWatchdogBound = true;

    var clearWatchdog = function () {
      if (videoEl._lpStallTimer) {
        clearTimeout(videoEl._lpStallTimer);
        videoEl._lpStallTimer = null;
      }
    };

    var armWatchdog = function (timeoutMs) {
      clearWatchdog();
      if (videoEl.readyState >= 2) return;
      if (videoEl.dataset && videoEl.dataset.lpMediaExhausted === '1') return;
      var waitMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 6000;
      videoEl._lpStallTimer = setTimeout(function () {
        videoEl._lpStallTimer = null;
        if (videoEl.readyState >= 2) return;
        var wantsPlay = !videoEl.paused || Boolean(videoEl._lpUserInitiatedPlay);
        var preloadMode = String(videoEl.getAttribute('preload') || '').toLowerCase();
        if (!wantsPlay && preloadMode === 'none') return;
        var advanced = tryNextMediaFallback(videoEl, videoEl._lpStallRawPath, videoEl._lpStallOpts);
        if (advanced) {
          if (wantsPlay) {
            try {
              var p = videoEl.play();
              if (p && typeof p.catch === 'function') p.catch(function () {});
            } catch (_) {}
          }
          armWatchdog(6500);
        }
      }, waitMs);
    };

    videoEl.addEventListener('play', function () {
      videoEl._lpUserInitiatedPlay = true;
      if (videoEl.readyState < 2) armWatchdog(6000);
    });
    videoEl.addEventListener('waiting', function () {
      if ((!videoEl.paused || videoEl._lpUserInitiatedPlay) && videoEl.readyState < 2) {
        armWatchdog(6000);
      }
    });
    videoEl.addEventListener('stalled', function () {
      if ((!videoEl.paused || videoEl._lpUserInitiatedPlay) && videoEl.readyState < 2) {
        armWatchdog(5000);
      }
    });
    videoEl.addEventListener('loadeddata', clearWatchdog);
    videoEl.addEventListener('canplay', clearWatchdog);
    videoEl.addEventListener('canplaythrough', clearWatchdog);
    videoEl.addEventListener('playing', clearWatchdog);
    videoEl.addEventListener('timeupdate', function () {
      if (videoEl.currentTime > 0 && !videoEl.paused) clearWatchdog();
    });
    videoEl.addEventListener('pause', function () {
      if (videoEl.readyState >= 2) clearWatchdog();
    });
    videoEl.addEventListener('ended', clearWatchdog);
  }

  function attachMediaFallback(el, rawPath, options) {
    if (!el) return '';
    var opts = options && typeof options === 'object' ? options : {};
    var chain = buildMediaFallbackChain(rawPath, opts);
    if (!chain.length) return '';
    if (el.dataset) {
      el.dataset.lpMediaManaged = '1';
      el.dataset.lpMediaRaw = String(rawPath || '').trim();
      el.dataset.lpMediaChain = JSON.stringify(chain);
      el.dataset.lpMediaStep = '0';
      delete el.dataset.lpMediaExhausted;
    }
    var isVideo = String(el.tagName || '').toUpperCase() === 'VIDEO';
    el.onerror = function () {
      var wantsPlay = isVideo && (!el.paused || Boolean(el._lpUserInitiatedPlay));
      var advanced = tryNextMediaFallback(el, rawPath, opts);
      if (advanced) {
        if (wantsPlay) {
          try {
            var p = el.play();
            if (p && typeof p.catch === 'function') p.catch(function () {});
          } catch (_) {}
        }
      } else if (typeof opts.onFinalError === 'function') {
        opts.onFinalError(el);
      }
    };
    if (isVideo) {
      attachVideoStallWatchdog(el, rawPath, opts);
    }
    var currentAttrSrc = String((el.getAttribute && el.getAttribute('src')) || '').trim();
    if (!opts.deferLoad && currentAttrSrc !== chain[0]) {
      applyUrlToMediaElement(el, chain[0]);
    }
    return chain[0];
  }

  function handleImgErrorWithFallback(imgEl, finalFallbackSrc, rawPathHint) {
    if (!imgEl) return;
    if (tryNextMediaFallback(imgEl, rawPathHint)) {
      return;
    }
    imgEl.onerror = null;
    if (finalFallbackSrc) {
      imgEl.src = finalFallbackSrc;
    }
  }

  function resolvePosterWithFallback(videoEl, rawPosterPath, finalFallbackPoster) {
    if (!videoEl) return;
    var trimmed = String(rawPosterPath || '').trim();
    if (!trimmed) {
      if (finalFallbackPoster) videoEl.poster = finalFallbackPoster;
      else videoEl.removeAttribute('poster');
      return;
    }
    var chain = buildMediaFallbackChain(trimmed);
    if (!chain.length) {
      if (finalFallbackPoster) videoEl.poster = finalFallbackPoster;
      return;
    }
    videoEl.poster = chain[0];
    if (chain.length <= 1 || typeof Image === 'undefined') return;
    var probeIdx = 0;
    var probeNext = function () {
      if (probeIdx >= chain.length) {
        if (finalFallbackPoster) videoEl.poster = finalFallbackPoster;
        return;
      }
      var url = chain[probeIdx++];
      var probe = new Image();
      probe.onload = function () {
        videoEl.poster = url;
      };
      probe.onerror = function () {
        probeNext();
      };
      probe.src = url;
    };
    probeNext();
  }

  function createAudioWithFallback(rawPath, options) {
    var chain = buildMediaFallbackChain(rawPath, options);
    var first = chain[0] || String(rawPath || '');
    var audio = new Audio(first);
    var idx = 0;
    audio.addEventListener('error', function () {
      idx += 1;
      if (idx < chain.length) {
        audio.src = chain[idx];
        try {
          audio.load();
          audio.play().catch(function () {});
        } catch (_) {}
      }
    });
    return audio;
  }

  // Global capture-phase media fallback listener:
  // Automatically falls back from GitHub (jiede-edu.com) -> Raw GitHub -> Cloudflare Worker
  // for every <img>, <video>, <audio>, and <source> across all pages.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(
      'error',
      function (evt) {
        var target = evt && evt.target;
        if (!target || !target.tagName) return;
        var tag = String(target.tagName).toUpperCase();
        if (tag !== 'IMG' && tag !== 'VIDEO' && tag !== 'AUDIO' && tag !== 'SOURCE') return;
        if (target.dataset && (target.dataset.lpMediaManaged === '1' || target.dataset.lpMediaExhausted === '1')) {
          return;
        }
        var currentSrc = String(target.getAttribute('src') || target.src || '').trim();
        var rawAttr = String(target.getAttribute('data-lp-media-raw') || '').trim();
        if (!currentSrc || (/^(data:|blob:)/i.test(currentSrc) && !rawAttr)) return;
        if (tryNextMediaFallback(target, rawAttr || currentSrc)) {
          if (evt.stopImmediatePropagation) evt.stopImmediatePropagation();
        }
      },
      true
    );
    window.addEventListener('linguapath-firebase-ready', function () {
      hydrateMediaElements(document);
    });
  }

  // Hydrate client media-index map synchronously from cache first, then refresh asynchronously from GitHub/Cloudflare
  (function hydrateMediaIndexMap() {
    var applyItems = function (items, persistCache) {
      if (!Array.isArray(items)) return false;
      var compact = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var gp = it && (it.githubPath || it.gp || '');
        var cf = it && (it.cloudflareUrl || it.cf || '');
        if (gp && cf) {
          registerMediaMapping(gp, cf);
          if (persistCache && compact.length < 500) {
            compact.push({ gp: gp, cf: cf });
          }
        }
      }
      if (persistCache) {
        try {
          if (global.localStorage) {
            global.localStorage.setItem(MEDIA_INDEX_CACHE_KEY, JSON.stringify({ items: compact, ts: Date.now() }));
          }
        } catch (_) {}
      }
      return true;
    };

    try {
      if (global.localStorage) {
        var cachedRaw = global.localStorage.getItem(MEDIA_INDEX_CACHE_KEY);
        if (cachedRaw) {
          var cachedObj = JSON.parse(cachedRaw);
          if (cachedObj && Array.isArray(cachedObj.items)) {
            applyItems(cachedObj.items, false);
          }
        }
      }
    } catch (_) {}

    if (typeof fetch !== 'function') return;
    var loadFromJson = function (url) {
      return fetch(url, { cache: 'no-store' })
        .then(function (r) {
          return r && r.ok ? r.json() : null;
        })
        .then(function (data) {
          if (data && Array.isArray(data.items)) {
            return applyItems(data.items, true);
          }
          return false;
        })
        .catch(function () {
          return false;
        });
    };
    var ts = Date.now();
    loadFromJson('data/media-index.json?t=' + ts).then(function (okLocal) {
      if (okLocal) return;
      loadFromJson(GITHUB_PUBLIC_BASE_URL + '/data/media-index.json?t=' + ts).then(function (okGh) {
        if (okGh) return;
        loadFromJson(apiUrl('/api/media-index?t=' + ts));
      });
    });
  })();

  async function safeReadJsonResponse(res) {
    if (!res) return { ok: false, isHtml: false, data: null, error: 'Empty network response.' };
    var contentType = '';
    try {
      contentType = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
    } catch (_) {}
    var text = '';
    try {
      text = await res.text();
    } catch (_) {
      return { ok: false, isHtml: false, data: null, error: 'Could not read server response.' };
    }
    var trimmed = String(text || '').trim();
    if (!trimmed) {
      return { ok: res.ok, isHtml: false, data: {}, error: res.ok ? '' : 'HTTP ' + res.status };
    }
    if (contentType.indexOf('text/html') !== -1 || /^<(?:!doctype|html)/i.test(trimmed)) {
      return {
        ok: false,
        isHtml: true,
        data: null,
        error: 'No Worker API connected at this URL (received HTML page instead of JSON).'
      };
    }
    try {
      var parsed = JSON.parse(trimmed);
      return {
        ok: res.ok,
        isHtml: false,
        data: parsed,
        error: (parsed && parsed.error) || (res.ok ? '' : 'HTTP ' + res.status)
      };
    } catch (_) {
      return {
        ok: false,
        isHtml: false,
        data: null,
        error: 'Invalid JSON response from server (HTTP ' + res.status + ').'
      };
    }
  }

  function isRetryableStatus(status) {
    return status === 408 || status === 429 || (status >= 500 && status <= 599);
  }

  function isAbortError(err) {
    if (!err) return false;
    var name = String(err.name || '');
    var msg = String(err.message || err || '');
    return name === 'AbortError' || /abort/i.test(msg);
  }

  function makeFriendlyTimeoutError(timeoutMs) {
    var sec = Math.max(1, Math.round((Number(timeoutMs) || 7000) / 1000));
    var durLabel = sec >= 60 && sec % 60 === 0 ? Math.round(sec / 60) + ' minutes' : sec + 's';
    var err = new Error('Server request timed out after ' + durLabel + '. Please check your internet connection and try again.');
    err.code = 'TIMEOUT';
    err.isTimeout = true;
    return err;
  }

  async function fetchWithRetry(url, init, options) {
    var opts = options || {};
    var retries = typeof opts.retries === 'number' ? Math.max(0, opts.retries) : 1;
    var baseDelayMs = Number(opts.baseDelayMs) > 0 ? Number(opts.baseDelayMs) : 200;
    var methodUpper = String((init && init.method) || 'GET').toUpperCase();
    var isWriteMethod = methodUpper === 'POST' || methodUpper === 'PUT' || methodUpper === 'PATCH' || methodUpper === 'DELETE';
    var defaultTimeoutMs = isWriteMethod ? 30000 : 15000;
    var timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : defaultTimeoutMs;
    var lastErr = null;
    var lastRes = null;

    for (var attempt = 0; attempt <= retries; attempt++) {
      var controller = typeof AbortController !== 'undefined' && !(init && init.signal) ? new AbortController() : null;
      var timerId = null;
      var timedOut = false;
      try {
        var fetchInit = Object.assign({}, init || {});
        if (!fetchInit.cache) fetchInit.cache = 'no-store';
        if (controller && !fetchInit.signal) {
          fetchInit.signal = controller.signal;
          timerId = setTimeout(function () {
            timedOut = true;
            try {
              controller.abort();
            } catch (_) {}
          }, timeoutMs);
        }
        var res = await fetch(url, fetchInit);
        if (timerId) clearTimeout(timerId);
        lastRes = res;
        if (res && !isRetryableStatus(res.status)) {
          return res;
        }
        if (attempt === retries) {
          return res;
        }
      } catch (err) {
        if (timerId) clearTimeout(timerId);
        if (timedOut) {
          lastErr = makeFriendlyTimeoutError(timeoutMs);
        } else if (isAbortError(err) && !(init && init.signal && init.signal.aborted)) {
          lastErr = makeFriendlyTimeoutError(timeoutMs);
        } else {
          lastErr = err;
        }
        if (attempt === retries || (init && init.signal && init.signal.aborted)) {
          throw lastErr;
        }
      }
      var jitter = Math.floor(Math.random() * 120);
      var waitMs = baseDelayMs * Math.pow(2, attempt) + jitter;
      await new Promise(function (resolve) {
        setTimeout(resolve, waitMs);
      });
    }

    if (lastRes) return lastRes;
    throw lastErr || new Error('Network request failed.');
  }

  async function fetchApiWithFailover(path, init, options) {
    var raw = String(path || '').trim();
    if (!raw) throw new Error('API path is required.');
    var opts = options || {};
    var explicitBase = opts.base !== undefined ? normalizeBaseUrl(opts.base) : null;
    var rel = /^https?:\/\//i.test(raw) ? raw : raw.charAt(0) === '/' ? raw : '/' + raw;
    var candidates = /^https?:\/\//i.test(raw)
      ? ['']
      : explicitBase !== null
      ? [explicitBase]
      : getApiBaseCandidates();
    if (!candidates.length) candidates = [''];

    var lastResult = null;
    var lastError = null;

    for (var i = 0; i < candidates.length; i++) {
      var base = candidates[i];
      var endpoint = /^https?:\/\//i.test(rel) ? rel : (base ? base : '') + rel;
      try {
        var res = await fetchWithRetry(endpoint, init, {
          retries: i < candidates.length - 1 ? 0 : typeof opts.retries === 'number' ? opts.retries : 1,
          baseDelayMs: opts.baseDelayMs,
          timeoutMs: opts.timeoutMs
        });
        var parsed = await safeReadJsonResponse(res);
        lastResult = { res: res, parsed: parsed, base: base, url: endpoint };

        // Fail over if this hostname returned an HTML challenge/error page (e.g. Cloudflare 403 block) or 5xx
        if (parsed.isHtml) {
          lastError = new Error(parsed.error || 'Received HTML page instead of JSON API.');
          continue;
        }
        if (res.status >= 500 || res.status === 408 || res.status === 429) {
          lastError = new Error(parsed.error || 'HTTP ' + res.status);
          continue;
        }
        if (res.status === 403 && (!parsed.data || typeof parsed.data !== 'object' || (!parsed.data.error && !parsed.data.message))) {
          lastError = new Error(parsed.error || 'HTTP 403');
          continue;
        }
        // Valid JSON API response received from this Worker origin -> remember it
        if (base) {
          markReachableApiOrigin(base);
        }
        return lastResult;
      } catch (err) {
        lastError = err;
      }
    }

    if (lastResult) return lastResult;
    throw lastError || new Error('Could not reach any Cloudflare Worker API endpoint.');
  }

  async function fetchRemoteWorkerApi(path, init, options) {
    var raw = String(path || '').trim();
    if (!raw) throw new Error('API path is required.');
    var opts = options || {};
    var rel = /^https?:\/\//i.test(raw) ? raw : raw.charAt(0) === '/' ? raw : '/' + raw;
    var candidates = opts.base ? [normalizeBaseUrl(opts.base)] : getRemoteWorkerBaseCandidates();
    if (!candidates.length) {
      return { ok: false, res: null, parsed: { data: null, error: 'No live Cloudflare Worker endpoint configured.' }, base: '', url: rel };
    }
    var timeoutMs = Number(opts.timeoutMs) > 0 ? Math.min(Number(opts.timeoutMs), 30000) : 20000;
    var lastResult = null;
    var lastError = null;
    for (var i = 0; i < candidates.length; i++) {
      var base = candidates[i];
      var endpoint = base + rel;
      try {
        var res = await fetchWithRetry(endpoint, init, {
          retries: 0,
          baseDelayMs: opts.baseDelayMs || 350,
          timeoutMs: timeoutMs
        });
        var parsed = await safeReadJsonResponse(res);
        lastResult = { ok: Boolean(res && res.ok && !parsed.isHtml), res: res, parsed: parsed, base: base, url: endpoint };
        if (parsed.isHtml) {
          lastError = new Error(parsed.error || 'Received HTML page instead of JSON API.');
          continue;
        }
        if (res.status >= 500 || res.status === 408 || res.status === 429) {
          lastError = new Error(parsed.error || 'HTTP ' + res.status);
          continue;
        }
        if (base && res.ok) {
          markReachableApiOrigin(base);
        }
        return lastResult;
      } catch (err) {
        lastError = err;
      }
    }
    if (lastResult) return lastResult;
    return {
      ok: false,
      res: null,
      parsed: { data: null, error: lastError && lastError.message ? lastError.message : 'Cloudflare Worker unreachable.' },
      base: candidates[0] || '',
      url: (candidates[0] || '') + rel
    };
  }

  async function testConnection(candidateUrl) {
    if (!candidateUrl) {
      await ensureWorkerBaseResolved(1200);
    }
    var base = candidateUrl ? normalizeBaseUrl(candidateUrl) : '';
    if (!candidateUrl && !hasBackend()) {
      return {
        ok: false,
        status: 'disconnected',
        error: 'No Cloudflare Worker URL configured. Enter your Worker https:// URL or connect it in Site Settings.'
      };
    }
    if (candidateUrl && !isValidHttpUrl(base)) {
      return { ok: false, status: 'disconnected', error: 'Enter a valid https:// Cloudflare Worker URL.' };
    }
    if (candidateUrl && isMixedContentUrl(base)) {
      return { ok: false, status: 'disconnected', error: 'HTTPS pages require an https:// Worker URL.' };
    }
    try {
      var attempt = await fetchApiWithFailover(
        '/api/database/status?t=' + Date.now(),
        { cache: 'no-store' },
        candidateUrl ? { base: base, retries: 0, timeoutMs: 9000 } : { retries: 0, timeoutMs: 9000 }
      );
      var res = attempt.res;
      var parsed = attempt.parsed;
      var data = parsed.data;
      if (!res.ok || !data || !data.success || data.status === 'disconnected') {
        return {
          ok: false,
          status: (data && data.status) || 'disconnected',
          database: (data && data.database) || 'edu-hub-db',
          error: parsed.error || (data && data.error) || 'Worker health check returned HTTP ' + res.status
        };
      }
      var tables = Array.isArray(data.tables) ? data.tables : [];
      return {
        ok: true,
        status: data.status || 'connected',
        binding: data.binding || 'DB',
        url: attempt.base || base || '',
        database: data.database || 'edu-hub-db',
        tables: tables,
        tableCount: Number(data.tableCount || tables.length || 0),
        rowCounts: data.rowCounts || null,
        maxUploadBytes: Number(data.maxUploadBytes) || 50 * 1024 * 1024,
        storage: data.storage || { d1: true, r2: false, github: false },
        github: data.github || null
      };
    } catch (err) {
      return {
        ok: false,
        status: 'disconnected',
        error: err && err.message ? err.message : 'Could not reach the Cloudflare Worker URL.'
      };
    }
  }

  // Unified fast site-config cache & deduplicated background refresh (shared by Header, Footer, Homepage, Lessons, Checkout, Admin)
  var SITE_CONFIG_CACHE_KEY = 'linguapath_pub_cache_site_config_v1';
  var SITE_CONFIG_DIRECT_KEY = 'linguapath_site_config_v1';
  var OVERLAY_STORE_KEY = 'linguapath_excel_overlay_v1';
  var siteConfigMemory = null;
  var siteConfigBgPromise = null;
  var siteConfigLastRefreshAt = 0;

  function parseIsoMsSafe(raw) {
    if (!raw) return 0;
    var n = Date.parse(String(raw).trim());
    return Number.isFinite(n) ? n : 0;
  }

  function cleanSiteConfigForPublicCache(cfg) {
    if (!cfg || typeof cfg !== 'object') return null;
    var copy = Object.assign({}, cfg);
    delete copy._pendingServerSync;
    delete copy._savedLocallyOnly;
    return copy;
  }

  function readCachedSiteConfig() {
    var candidates = [];
    if (siteConfigMemory && typeof siteConfigMemory === 'object') {
      candidates.push(siteConfigMemory);
    }
    try {
      if (global.__INITIAL_SITE_CONFIG_CACHE__ && typeof global.__INITIAL_SITE_CONFIG_CACHE__ === 'object') {
        candidates.push(global.__INITIAL_SITE_CONFIG_CACHE__);
      }
    } catch (_) {}
    try {
      if (global.localStorage) {
        var rawPub = global.localStorage.getItem(SITE_CONFIG_CACHE_KEY);
        if (rawPub) {
          var parsedPub = JSON.parse(rawPub);
          if (parsedPub && parsedPub.config && typeof parsedPub.config === 'object') {
            candidates.push(parsedPub.config);
          }
        }
        var rawDirect = global.localStorage.getItem(SITE_CONFIG_DIRECT_KEY);
        if (rawDirect) {
          var parsedDirect = JSON.parse(rawDirect);
          if (parsedDirect && typeof parsedDirect === 'object') {
            candidates.push(parsedDirect);
          }
        }
        var rawOverlay = global.localStorage.getItem(OVERLAY_STORE_KEY);
        if (rawOverlay) {
          var parsedOverlay = JSON.parse(rawOverlay);
          if (parsedOverlay && parsedOverlay.siteConfig && typeof parsedOverlay.siteConfig === 'object') {
            candidates.push(parsedOverlay.siteConfig);
          }
        }
      }
    } catch (_) {}

    if (!candidates.length) return null;
    var best = null;
    var bestMs = -1;
    var bestPending = false;
    for (var i = 0; i < candidates.length; i++) {
      var cand = candidates[i];
      var ms = parseIsoMsSafe(cand.updatedAt);
      var isPending = Boolean(cand._pendingServerSync);
      if (!best || (isPending && ms >= bestMs) || (ms > bestMs && (!bestPending || ms > bestMs))) {
        best = cand;
        bestMs = ms;
        bestPending = isPending;
      }
    }
    if (best) {
      siteConfigMemory = best;
    }
    return best;
  }

  function writeCachedSiteConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    var cleanCfg = cleanSiteConfigForPublicCache(cfg);
    siteConfigMemory = cleanCfg;
    try {
      global.__INITIAL_SITE_CONFIG_CACHE__ = cleanCfg;
    } catch (_) {}
    try {
      if (global.localStorage) {
        var serializedDirect = JSON.stringify(cleanCfg);
        global.localStorage.setItem(SITE_CONFIG_DIRECT_KEY, serializedDirect);
        global.localStorage.setItem(
          SITE_CONFIG_CACHE_KEY,
          JSON.stringify({ config: cleanCfg, cachedAt: Date.now() })
        );
      }
      if (cleanCfg.workerApiBaseUrl) {
        setSiteWorkerBase(cleanCfg.workerApiBaseUrl);
      }
    } catch (_) {}
  }

  function dispatchSiteConfigUpdate(cfg) {
    try {
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('lingua-site-config-change', { detail: cfg }));
      }
    } catch (_) {}
  }

  function siteConfigFingerprint(cfg) {
    try {
      return JSON.stringify(cleanSiteConfigForPublicCache(cfg) || {});
    } catch (_) {
      return '';
    }
  }

  function refreshSiteConfigInBackground(currentCfg, force) {
    var now = Date.now();
    if (!force && siteConfigBgPromise) return siteConfigBgPromise;
    if (!force && now - siteConfigLastRefreshAt < 10000 && currentCfg) {
      return Promise.resolve(currentCfg);
    }
    siteConfigLastRefreshAt = now;
    var baseCfg = currentCfg || readCachedSiteConfig();
    var baseMs = parseIsoMsSafe(baseCfg && baseCfg.updatedAt);
    var baseFp = siteConfigFingerprint(baseCfg);
    var basePending = Boolean(baseCfg && baseCfg._pendingServerSync);

    siteConfigBgPromise = (async function () {
      var best = baseCfg;
      var bestMs = baseMs;
      var bestPriority = 0; // higher prefers live D1 > GitHub raw > same-origin static on exact timestamp ties
      var considerCfg = function (cand, sourcePriority) {
        if (!cand || typeof cand !== 'object') return;
        var cMs = parseIsoMsSafe(cand.updatedAt);
        var prio = Number(sourcePriority) || 0;
        if (basePending && baseMs > 0 && cMs <= baseMs) return;
        if (!best || cMs > bestMs || (cMs > 0 && bestMs === 0) || (cMs === bestMs && prio > bestPriority && siteConfigFingerprint(cand) !== siteConfigFingerprint(best))) {
          best = cand;
          bestMs = cMs;
          bestPriority = prio;
        }
      };

      // Parallel cache-busted probe: same-origin static JSON + live GitHub raw JSON + custom/Cloudflare D1 API
      // Ensures non-VPN iPads always bypass browser HTTP cache and 10-minute GitHub Pages CDN caches.
      var rawTs = '?t=' + Date.now();
      var tasks = [
        fetchWithRetry('data/site-config.json' + rawTs, { cache: 'no-store' }, { retries: 0, timeoutMs: 2800 })
          .then(function (r) { return r && r.ok ? r.json() : null; })
          .then(function (cfg) {
            if (cfg && typeof cfg === 'object') considerCfg(cfg, 1);
          })
          .catch(function () {}),
        fetchWithRetry(GITHUB_RAW_BASE_URL + '/data/site-config.json' + rawTs, { cache: 'no-store' }, { retries: 0, timeoutMs: 3200 })
          .then(function (r) { return r && r.ok ? r.json() : null; })
          .then(function (cfg) {
            if (cfg && typeof cfg === 'object') considerCfg(cfg, 2);
          })
          .catch(function () {})
      ];

      if (hasBackend()) {
        tasks.push(
          fetchApiWithFailover('/api/site-config' + rawTs, { cache: 'no-store' }, { retries: 0, timeoutMs: 4500 })
            .then(function (attempt) {
              var j = attempt && attempt.res && attempt.res.ok && attempt.parsed ? attempt.parsed.data : null;
              var remoteCfg = j && j.config ? j.config : null;
              if (remoteCfg && typeof remoteCfg === 'object') {
                if (!remoteCfg.updatedAt && j.updatedAt) remoteCfg.updatedAt = j.updatedAt;
                considerCfg(remoteCfg, 3);
              }
            })
            .catch(function () {})
        );
      }

      if (global.LinguaAuth && typeof global.LinguaAuth.fetchSiteConfigFromFirestore === 'function') {
        tasks.push(
          global.LinguaAuth.fetchSiteConfigFromFirestore()
            .then(function (fbCfg) {
              if (fbCfg && typeof fbCfg === 'object') {
                considerCfg(fbCfg, 2.5);
              }
            })
            .catch(function () {})
        );
      }

      await Promise.allSettled(tasks);

      if (best) {
        var nextFp = siteConfigFingerprint(best);
        writeCachedSiteConfig(best);
        if (nextFp && nextFp !== baseFp) {
          dispatchSiteConfigUpdate(best);
        }
      }
      return best;
    })().finally(function () {
      siteConfigBgPromise = null;
    });
    return siteConfigBgPromise;
  }

  async function loadSiteConfigFast(options) {
    var force = Boolean(options && options.force);
    // When force-refreshing (e.g. Admin Refresh Data), compare Cloudflare D1 + live GitHub raw + static JSON
    // and return the strictly newest timestamp instead of snapping back to stale static JSON.
    if (force) {
      var latestForced = await refreshSiteConfigInBackground(readCachedSiteConfig(), true);
      if (latestForced) return latestForced;
    }

    var cached = !force ? readCachedSiteConfig() : null;
    if (cached) {
      void refreshSiteConfigInBackground(cached, false);
      return cached;
    }

    // First visit: race cache-busted same-origin static JSON & live GitHub raw JSON in parallel
    // so non-VPN first visits never lock onto a stale CDN copy of 55,000 Kyats.
    var ts = '?t=' + Date.now();
    var fastUrls = [
      { url: 'data/site-config.json' + ts, prio: 1 },
      { url: GITHUB_RAW_BASE_URL + '/data/site-config.json' + ts, prio: 2 },
      { url: GITHUB_PUBLIC_BASE_URL + '/data/site-config.json' + ts, prio: 1 }
    ];
    var bestStatic = null;
    var bestStaticMs = -1;
    var bestStaticPrio = 0;

    await Promise.allSettled(
      fastUrls.map(function (entry) {
        return fetchWithRetry(entry.url, { cache: 'no-store' }, { retries: 0, timeoutMs: 2800 })
          .then(function (res) { return res && res.ok ? res.json().catch(function () { return null; }) : null; })
          .then(function (cfg) {
            if (!cfg || typeof cfg !== 'object') return;
            var cMs = parseIsoMsSafe(cfg.updatedAt);
            if (!bestStatic || cMs > bestStaticMs || (cMs > 0 && bestStaticMs === 0) || (cMs === bestStaticMs && entry.prio > bestStaticPrio)) {
              bestStatic = cfg;
              bestStaticMs = cMs;
              bestStaticPrio = entry.prio;
            }
          })
          .catch(function () {});
      })
    );

    if (bestStatic) {
      writeCachedSiteConfig(bestStatic);
      dispatchSiteConfigUpdate(bestStatic);
      void refreshSiteConfigInBackground(bestStatic, force);
      return bestStatic;
    }

    // Fallback only if static & GitHub raw JSON were completely unreachable
    return await refreshSiteConfigInBackground(null, true);
  }

  global.LinguaBackend = {
    STORAGE_KEY: STORAGE_KEY,
    DEFAULT_PRODUCTION_BACKEND_URL: DEFAULT_PRODUCTION_BACKEND_URL,
    GITHUB_REPO: GITHUB_REPO,
    GITHUB_BRANCH: GITHUB_BRANCH,
    GITHUB_PUBLIC_BASE_URL: GITHUB_PUBLIC_BASE_URL,
    GITHUB_RAW_BASE_URL: GITHUB_RAW_BASE_URL,
    PRIMARY_MOBILE_API_URL: PRIMARY_MOBILE_API_URL,
    CUSTOM_WORKER_API_URL: CUSTOM_WORKER_API_URL,
    DEFAULT_WORKER_URL: DEFAULT_WORKER_URL,
    isCapacitorNative: isCapacitorNative,
    isStandaloneExternalPortal: isStandaloneExternalPortal,
    isMobilePortalRestricted: isMobilePortalRestricted,
    isStaticGithubHost: isStaticGithubHost,
    isStaticGithubUrl: isStaticGithubUrl,
    isValidHttpUrl: isValidHttpUrl,
    isMixedContentUrl: isMixedContentUrl,
    setSiteWorkerBase: setSiteWorkerBase,
    getApiBase: getApiBase,
    getApiBaseUrl: getApiBase,
    getApiBaseCandidates: getApiBaseCandidates,
    getRemoteWorkerBaseCandidates: getRemoteWorkerBaseCandidates,
    markReachableApiOrigin: markReachableApiOrigin,
    getStoredOverride: getStoredOverride,
    hasBackend: hasBackend,
    ensureWorkerBaseResolved: ensureWorkerBaseResolved,
    setApiBase: setApiBase,
    clearApiBase: clearApiBase,
    apiUrl: apiUrl,
    assetUrl: assetUrl,
    extractFirebaseMediaId: extractFirebaseMediaId,
    appendFirebaseMediaHint: appendFirebaseMediaHint,
    hydrateMediaElements: hydrateMediaElements,
    buildMediaFallbackChain: buildMediaFallbackChain,
    resetMediaFallbackState: resetMediaFallbackState,
    tryNextMediaFallback: tryNextMediaFallback,
    attachMediaFallback: attachMediaFallback,
    handleImgErrorWithFallback: handleImgErrorWithFallback,
    resolvePosterWithFallback: resolvePosterWithFallback,
    createAudioWithFallback: createAudioWithFallback,
    registerMediaMapping: registerMediaMapping,
    extractRepoMediaPath: extractRepoMediaPath,
    parseExternalVideoSource: parseExternalVideoSource,
    normalizeGcsUrl: normalizeGcsUrl,
    getCloudflareWorkerOrigin: getCloudflareWorkerOrigin,
    fetchWithRetry: fetchWithRetry,
    fetchApiWithFailover: fetchApiWithFailover,
    fetchRemoteWorkerApi: fetchRemoteWorkerApi,
    safeReadJsonResponse: safeReadJsonResponse,
    testConnection: testConnection,
    getCachedSiteConfig: readCachedSiteConfig,
    saveSiteConfigCache: writeCachedSiteConfig,
    loadSiteConfigFast: loadSiteConfigFast,
    refreshSiteConfigInBackground: refreshSiteConfigInBackground,
    getConfiguredSubjects: getConfiguredSubjects,
    getVisibleSubjects: getVisibleSubjects,
    normalizeSubjectId: normalizeSubjectId,
    getCourseSubjectId: getCourseSubjectId,
    getLessonSubjectId: getLessonSubjectId
  };

  var DEFAULT_SUBJECTS = [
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
  ];

  function normalizeSubjectId(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  function getConfiguredSubjects(cfg, opts) {
    var includeHidden = Boolean(opts && opts.includeHidden);
    var sourceCfg = cfg && typeof cfg === 'object' ? cfg : readCachedSiteConfig();
    var hasExplicitList = Boolean(sourceCfg && Array.isArray(sourceCfg.subjects));
    var rawList = hasExplicitList ? sourceCfg.subjects : DEFAULT_SUBJECTS;
    var out = [];
    var seen = {};
    for (var i = 0; i < rawList.length; i++) {
      var item = rawList[i];
      if (!item || typeof item !== 'object') continue;
      var id = normalizeSubjectId(item.id || item.slug || item.name);
      if (!id || seen[id]) continue;
      seen[id] = true;
      var rawStatus = String(item.status || (item.enabled === false ? 'coming_soon' : 'active')).trim().toLowerCase();
      var isActive = rawStatus === 'active' || rawStatus === 'live' || rawStatus === 'published';
      var isHidden = Boolean(
        item.hidden === true ||
          item.visible === false ||
          String(item.visibility || '').trim().toLowerCase() === 'hidden'
      );
      if (!includeHidden && isHidden) continue;
      out.push({
        id: id,
        name: String(item.name || item.title || id).trim(),
        nativeGlyph: String(item.nativeGlyph || item.glyph || item.icon || String(item.name || id).slice(0, 2)).trim(),
        subtitle: String(item.subtitle || '').trim(),
        description: String(item.description || '').trim(),
        status: isActive ? 'active' : 'coming_soon',
        hidden: isHidden,
        order: Number.isFinite(Number(item.order)) ? Number(item.order) : i + 1
      });
    }
    if (!out.length && !hasExplicitList) {
      return DEFAULT_SUBJECTS.map(function (s) {
        return Object.assign({}, s);
      });
    }
    out.sort(function (a, b) {
      return (a.order || 999) - (b.order || 999);
    });
    return out;
  }

  function getVisibleSubjects(cfg) {
    return getConfiguredSubjects(cfg, { includeHidden: false });
  }

  function getCourseSubjectId(courseName, cfg) {
    var sourceCfg = cfg && typeof cfg === 'object' ? cfg : readCachedSiteConfig();
    var map = sourceCfg && sourceCfg.courseSubjects && typeof sourceCfg.courseSubjects === 'object' ? sourceCfg.courseSubjects : null;
    if (map) {
      var rawCourse = String(courseName || '').trim();
      if (rawCourse && map[rawCourse]) {
        return normalizeSubjectId(map[rawCourse]) || 'chinese';
      }
      var lowerCourse = rawCourse.toLowerCase();
      var keys = Object.keys(map);
      for (var i = 0; i < keys.length; i++) {
        if (String(keys[i] || '').trim().toLowerCase() === lowerCourse) {
          return normalizeSubjectId(map[keys[i]]) || 'chinese';
        }
      }
    }
    return 'chinese';
  }

  function getLessonSubjectId(lesson, cfg) {
    if (lesson && typeof lesson === 'object') {
      var explicit = lesson.subject || lesson.subjectId || lesson.language || '';
      if (explicit) {
        var norm = normalizeSubjectId(explicit);
        if (norm) return norm;
      }
      var courseName = lesson.course || lesson.courseName || lesson.category || '';
      if (courseName) {
        return getCourseSubjectId(courseName, cfg);
      }
    }
    return 'chinese';
  }

  // =========================================================
  // STATIC EXCEL CONTENT STORE (Lessons, Stories, Reels, Games)
  // Priority: Local Admin Draft (localStorage) -> Direct .xlsx -> .json fallback
  // =========================================================

  var DRAFT_KEYS = {
    lessons: 'linguapath_cms_lessons_v3',
    stories: 'linguapath_cms_stories_v3',
    reels: 'linguapath_cms_reels_v3'
  };

  var LEGACY_DRAFT_KEYS = [
    'linguapath_cms_lessons_v1',
    'linguapath_cms_stories_v1',
    'linguapath_cms_reels_v1',
    'linguapath_cms_lessons_v2',
    'linguapath_cms_stories_v2',
    'linguapath_cms_reels_v2',
    'linguapath_pub_cache_lessons_v1',
    'linguapath_pub_cache_stories_v1',
    'linguapath_pub_cache_reels_v1'
  ];

  (function purgeLegacyDraftCaches() {
    try {
      if (!global.localStorage) return;
      LEGACY_DRAFT_KEYS.forEach(function (oldKey) {
        global.localStorage.removeItem(oldKey);
      });
    } catch (_) {}
  })();

  var WORKBOOK_META = {
    lessons: {
      xlsxPath: 'data/lessons.xlsx',
      jsonPath: 'data/lessons.json',
      fileName: 'lessons.xlsx',
      sheets: ['Lessons', 'Vocabulary', 'Writing', 'Exercises', 'Games', 'Pronunciation', 'Bonus']
    },
    stories: {
      xlsxPath: 'data/stories.xlsx',
      jsonPath: 'data/stories.json',
      fileName: 'stories.xlsx',
      sheets: ['Lessons', 'Story', 'Vocabulary', 'Exercises']
    },
    reels: {
      xlsxPath: 'data/reels_stories.xlsx',
      jsonPath: 'data/reels_stories.json',
      fileName: 'reels_stories.xlsx',
      sheets: ['Videos']
    }
  };

  var DEFAULT_COLUMNS = {
    lessons: {
      Lessons: [
        'id', 'course', 'category', 'categoryKey', 'categoryNum', 'title',
        'chineseTitle', 'pinyin', 'meaning', 'level', 'description',
        'videoUrl', 'videosJson', 'posterUrl', 'fullAudio', 'keywords', 'pdfUrl', 'pdfsJson', 'accessType', 'price', 'practicePrice', 'showInLessonPage', 'xp'
      ],
      Vocabulary: ['lessonId', 'order', 'character', 'pinyin', 'meaning', 'audio'],
      Writing: [
        'lessonId', 'order', 'character', 'pinyin', 'meaning', 'strokeCount',
        'radical', 'strokeAnimationUrl', 'svgPath', 'strokeOrderSteps'
      ],
      Exercises: [
        'lessonId', 'order', 'type', 'groupId', 'groupTitle', 'pinyin', 'question', 'imageUrl', 'videoUrl', 'audioUrl', 'audioText',
        'optionA', 'optionB', 'optionC', 'optionD', 'optionE',
        'optionAImage', 'optionBImage', 'optionCImage', 'optionDImage', 'optionEImage',
        'answer', 'explanation'
      ],
      Games: ['id', 'order', 'title', 'category', 'badge', 'description', 'embed_code', 'embed_url', 'width', 'height', 'active'],
      Pronunciation: ['lessonId', 'order', 'chinese', 'pinyin', 'meaning', 'focus'],
      Bonus: ['lessonId', 'order', 'category', 'title', 'description', 'url', 'filename', 'mimeType', 'content']
    },
    stories: {
      Lessons: ['id', 'title', 'chineseTitle', 'pinyin', 'meaning', 'level', 'description', 'video', 'poster', 'showInStoryPage'],
      Story: ['lessonId', 'order', 'chinese', 'pinyin', 'english', 'image', 'audio'],
      Vocabulary: ['lessonId', 'order', 'character', 'pinyin', 'meaning', 'audio'],
      Exercises: [
        'lessonId', 'order', 'type', 'groupId', 'groupTitle', 'pinyin', 'question', 'imageUrl', 'videoUrl', 'audioUrl', 'audioText',
        'optionA', 'optionB', 'optionC', 'optionD', 'optionE',
        'optionAImage', 'optionBImage', 'optionCImage', 'optionDImage', 'optionEImage',
        'answer', 'explanation'
      ]
    },
    reels: {
      Videos: [
        'id', 'type', 'holiday_id', 'title', 'video_path', 'thumbnail_path',
        'duration_sec', 'status', 'text_cn', 'text_pinyin', 'text_en', 'text_my'
      ]
    }
  };

  var MAX_INLINE_MEDIA_BYTES = Math.round(1.5 * 1024 * 1024);

  function cloneArray(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.map(function (item) {
      return item && typeof item === 'object' ? Object.assign({}, item) : item;
    });
  }

  function createEmptySheets(domain) {
    var meta = WORKBOOK_META[domain];
    var out = {};
    meta.sheets.forEach(function (name) {
      out[name] = [];
    });
    return out;
  }

  function isDeprecatedMediaPath(val) {
    if (typeof val !== 'string') return false;
    var clean = val.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!clean) return false;
    // Only legacy /public/assets/aistudio/ paths are deprecated; assets/video/media-* are valid uploaded videos
    return /^\/?public\/assets\/aistudio\//i.test(clean);
  }

  function canonicalizeMediaPath(val, _rowId) {
    if (typeof val !== 'string') return val;
    var clean = val.trim().replace(/\\/g, '/').replace(/^\.\//, '');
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

  function rowHasDeprecatedMedia(row) {
    if (!row || typeof row !== 'object') return false;
    var mediaFields = ['video', 'videoUrl', 'video_url', 'video_path', 'poster', 'posterUrl', 'poster_url', 'thumbnail_path', 'image'];
    for (var i = 0; i < mediaFields.length; i++) {
      if (isDeprecatedMediaPath(row[mediaFields[i]])) return true;
    }
    return false;
  }

  function sheetsHaveDeprecatedMedia(sheets) {
    if (!sheets || typeof sheets !== 'object') return false;
    var keys = Object.keys(sheets);
    for (var i = 0; i < keys.length; i++) {
      var rows = sheets[keys[i]];
      if (!Array.isArray(rows)) continue;
      for (var j = 0; j < rows.length; j++) {
        if (rowHasDeprecatedMedia(rows[j])) return true;
      }
    }
    return false;
  }

  function isCorruptedSeedFallbackLessonsSheets(sheets) {
    if (!sheets || typeof sheets !== 'object') return false;
    var lessons = Array.isArray(sheets.Lessons) ? sheets.Lessons : [];
    var exercises = Array.isArray(sheets.Exercises) ? sheets.Exercises : [];
    var bonus = Array.isArray(sheets.Bonus) ? sheets.Bonus : [];
    if (lessons.length === 0 && exercises.length === 0) return true;
    var firstLesson = lessons[0];
    var firstVid = firstLesson
      ? String(firstLesson.videoUrl || firstLesson.video_url || firstLesson.video || '').trim()
      : '';
    if (firstVid === 'assets/video/lesson-02.mp4') return true;
    var listeningRows = exercises.filter(function (e) {
      return e && String(e.type || '').toLowerCase().indexOf('listening') === 0;
    });
    var listeningWithAudio = listeningRows.filter(function (e) {
      return Boolean(String(e.audioUrl || e.audio_url || e.audio || '').trim());
    });
    if (listeningRows.length > 0 && listeningWithAudio.length === 0 && bonus.length === 0) {
      return true;
    }
    return false;
  }

  var corruptedRemoteLessonsDetected = false;
  var remoteLessonsAutoHealStarted = false;

  // Immediate startup purge of any cached 13:33-13:34 UTC seed-fallback snapshot in localStorage or window hydration globals
  (function purgeCorruptedLessonsCacheOnBoot() {
    try {
      if (global.localStorage) {
        ['linguapath_cms_lessons_v3', 'linguapath_pub_cache_lessons_v2'].forEach(function (k) {
          var raw = global.localStorage.getItem(k);
          if (!raw) return;
          var parsed = JSON.parse(raw);
          if (parsed && parsed.sheets && isCorruptedSeedFallbackLessonsSheets(parsed.sheets)) {
            global.localStorage.removeItem(k);
            if (typeof window !== 'undefined') {
              delete window.__INITIAL_LESSONS_CACHE__;
            }
          }
        });
      }
      if (
        typeof window !== 'undefined' &&
        Array.isArray(window.__INITIAL_LESSONS_CACHE__) &&
        window.__INITIAL_LESSONS_CACHE__[0] &&
        String(window.__INITIAL_LESSONS_CACHE__[0].videoUrl || window.__INITIAL_LESSONS_CACHE__[0].video || '').trim() === 'assets/video/lesson-02.mp4'
      ) {
        delete window.__INITIAL_LESSONS_CACHE__;
      }
    } catch (_) {}
  })();

  function firstNonEmptyStr() {
    for (var i = 0; i < arguments.length; i++) {
      var v = arguments[i];
      if (v === undefined || v === null) continue;
      var s = String(v).trim();
      if (s !== '') return s;
    }
    return '';
  }

  function isGameActiveVal(v) {
    if (v === false || v === 0) return false;
    if (v === true || v === 1 || v === null || v === undefined) return true;
    var s = String(v).trim().toLowerCase();
    if (!s) return true;
    return s !== 'false' && s !== '0' && s !== 'no' && s !== 'off' && s !== 'hidden' && s !== 'inactive';
  }

  function parseLessonVideoItems(rawSource, fallbackVideoUrl, fallbackTitle, lessonId) {
    var lid = String(lessonId || '').trim();
    var rawList = null;
    if (Array.isArray(rawSource)) {
      rawList = rawSource;
    } else if (rawSource && typeof rawSource === 'object') {
      if (Array.isArray(rawSource.videoItems)) rawList = rawSource.videoItems;
      else if (rawSource.videosJson || rawSource.videos_json) {
        try {
          var parsedObj = JSON.parse(String(rawSource.videosJson || rawSource.videos_json || ''));
          if (Array.isArray(parsedObj)) rawList = parsedObj;
        } catch (_) {}
      }
      if (!fallbackVideoUrl) {
        fallbackVideoUrl = rawSource.videoUrl || rawSource.video_url || rawSource.video || '';
      }
      if (!fallbackTitle) {
        fallbackTitle = rawSource.title || rawSource.Title || rawSource.chineseTitle || lid;
      }
      if (!lid) {
        lid = String(rawSource.id || rawSource.lessonId || rawSource.lesson_id || '').trim();
      }
    } else if (typeof rawSource === 'string' && rawSource.trim()) {
      try {
        var parsedStr = JSON.parse(rawSource.trim());
        if (Array.isArray(parsedStr)) rawList = parsedStr;
      } catch (_) {}
    }

    var cleanItems = [];
    if (Array.isArray(rawList)) {
      for (var vi = 0; vi < rawList.length && cleanItems.length < 5; vi++) {
        var item = rawList[vi];
        if (!item || typeof item !== 'object') continue;
        var rawItemUrl = String(item.url || item.videoUrl || item.video_url || item.video || '').trim();
        if (!rawItemUrl) continue;
        var itemUrl = canonicalizeMediaPath(rawItemUrl, lid);
        var ordRaw = Number(item.order || item.sequence || item.seq);
        var ord = Number.isFinite(ordRaw) && ordRaw >= 1 ? Math.min(5, Math.round(ordRaw)) : vi + 1;
        var itemTitle = String(item.title || item.Title || item.label || '').trim().slice(0, 120);
        if (!itemTitle) {
          itemTitle = vi === 0 && fallbackTitle ? String(fallbackTitle).trim().slice(0, 120) : 'Part ' + (cleanItems.length + 1);
        }
        cleanItems.push({
          order: ord,
          title: itemTitle,
          url: itemUrl,
          _idx: vi
        });
      }
    }

    if (cleanItems.length > 0) {
      cleanItems.sort(function (a, b) {
        if (a.order !== b.order) return a.order - b.order;
        return a._idx - b._idx;
      });
      return cleanItems.slice(0, 5).map(function (it, idx) {
        return {
          order: idx + 1,
          title: it.title,
          url: it.url
        };
      });
    }

    var singleUrl = canonicalizeMediaPath(String(fallbackVideoUrl || '').trim(), lid);
    if (!singleUrl) return [];
    var singleTitle = String(fallbackTitle || '').trim().slice(0, 120) || 'Lesson Video';
    return [{ order: 1, title: singleTitle, url: singleUrl }];
  }

  function derivePdfFilenameFromUrl(rawUrl, fallbackSlug) {
    var clean = String(rawUrl || '').trim();
    var candidate = '';
    if (clean && !/^data:/i.test(clean)) {
      var noQuery = clean.split('#')[0].split('?')[0];
      var parts = noQuery.split('/');
      var last = parts[parts.length - 1] || '';
      try {
        last = decodeURIComponent(last);
      } catch (_) {}
      if (last) {
        candidate = last.replace(/-[a-z0-9]{6,10}-[a-z0-9]{4}(?=\.pdf$)/i, '');
      }
    }
    if (!candidate) {
      var slug = String(fallbackSlug || 'lesson-workbook')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'lesson-workbook';
      candidate = slug + '.pdf';
    }
    if (!/\.pdf$/i.test(candidate)) {
      candidate += '.pdf';
    }
    return candidate.slice(0, 160);
  }

  function parseLessonPdfItems(rawSource, fallbackPdfUrl, fallbackTitle, lessonId) {
    var MAX_LESSON_PDFS = 20;
    var lid = String(lessonId || '').trim();
    var rawList = null;
    if (Array.isArray(rawSource)) {
      rawList = rawSource;
    } else if (rawSource && typeof rawSource === 'object') {
      if (Array.isArray(rawSource.pdfItems)) rawList = rawSource.pdfItems;
      else if (rawSource.pdfsJson || rawSource.pdfs_json) {
        try {
          var parsedObj = JSON.parse(String(rawSource.pdfsJson || rawSource.pdfs_json || ''));
          if (Array.isArray(parsedObj)) rawList = parsedObj;
        } catch (_) {}
      }
      if (!fallbackPdfUrl) {
        fallbackPdfUrl = rawSource.pdfUrl || rawSource.pdf_url || rawSource.PdfUrl || rawSource.pdf || '';
      }
      if (!fallbackTitle) {
        fallbackTitle = rawSource.title || rawSource.Title || rawSource.chineseTitle || lid;
      }
      if (!lid) {
        lid = String(rawSource.id || rawSource.lessonId || rawSource.lesson_id || '').trim();
      }
    } else if (typeof rawSource === 'string' && rawSource.trim()) {
      try {
        var parsedStr = JSON.parse(rawSource.trim());
        if (Array.isArray(parsedStr)) rawList = parsedStr;
      } catch (_) {}
    }

    var cleanItems = [];
    if (Array.isArray(rawList)) {
      for (var pi = 0; pi < rawList.length && cleanItems.length < MAX_LESSON_PDFS; pi++) {
        var item = rawList[pi];
        if (!item || typeof item !== 'object') continue;
        var rawItemUrl = String(item.url || item.pdfUrl || item.pdf_url || item.href || '').trim();
        if (!rawItemUrl) continue;
        var itemUrl = canonicalizeMediaPath(rawItemUrl, lid);
        var ordRaw = Number(item.order || item.sequence || item.seq);
        var ord = Number.isFinite(ordRaw) && ordRaw >= 1 ? Math.min(MAX_LESSON_PDFS, Math.round(ordRaw)) : pi + 1;
        var itemFilename = String(item.filename || item.fileName || '').trim() || derivePdfFilenameFromUrl(itemUrl, fallbackTitle || lid || 'lesson-pdf-' + (pi + 1));
        var itemTitle = String(item.title || item.Title || item.label || '').trim().slice(0, 140);
        if (!itemTitle) {
          itemTitle = itemFilename.replace(/\.pdf$/i, '') || (pi === 0 && fallbackTitle ? String(fallbackTitle).trim().slice(0, 140) : 'Lesson PDF ' + (cleanItems.length + 1));
        }
        cleanItems.push({
          order: ord,
          title: itemTitle,
          url: itemUrl,
          filename: itemFilename,
          _idx: pi
        });
      }
    }

    if (cleanItems.length > 0) {
      cleanItems.sort(function (a, b) {
        if (a.order !== b.order) return a.order - b.order;
        return a._idx - b._idx;
      });
      return cleanItems.slice(0, MAX_LESSON_PDFS).map(function (it, idx) {
        return {
          order: idx + 1,
          title: it.title,
          url: it.url,
          filename: it.filename
        };
      });
    }

    var singleUrl = canonicalizeMediaPath(String(fallbackPdfUrl || '').trim(), lid);
    if (!singleUrl) return [];
    var singleFilename = derivePdfFilenameFromUrl(singleUrl, fallbackTitle || lid || 'lesson-workbook');
    var singleTitle = String(fallbackTitle || '').trim().slice(0, 140) || singleFilename.replace(/\.pdf$/i, '') || 'Lesson Workbook PDF';
    return [{ order: 1, title: singleTitle, url: singleUrl, filename: singleFilename }];
  }

  function normalizeRecordRow(row) {
    if (!row || typeof row !== 'object') return row;
    var out = Object.assign({}, row);
    delete out.videoItems;
    var lid = String(row.lessonId || row.lesson_id || row.LessonId || row['Lesson ID'] || row.id || '').trim();
    if (lid) {
      out.lessonId = lid;
      out.lesson_id = lid;
    }
    var ct = String(row.chineseTitle || row.chinese_title || row.chinese || row.Chinese || '').trim();
    if (ct) {
      out.chineseTitle = ct;
      out.chinese_title = ct;
    }
    var rawShowFlag =
      row.showInLessonPage !== undefined
        ? row.showInLessonPage
        : row.show_in_lesson_page !== undefined
        ? row.show_in_lesson_page
        : row['Show in Lesson Page'];
    if (
      rawShowFlag !== undefined ||
      (row.id !== undefined && row.title !== undefined && (row.course !== undefined || row.accessType !== undefined))
    ) {
      var showNormStr = String(rawShowFlag === undefined || rawShowFlag === null ? '' : rawShowFlag).trim().toLowerCase();
      var showBool =
        rawShowFlag === undefined || rawShowFlag === null || showNormStr === ''
          ? true
          : rawShowFlag !== false &&
            Number(rawShowFlag) !== 0 &&
            showNormStr !== 'false' &&
            showNormStr !== '0' &&
            showNormStr !== 'no' &&
            showNormStr !== 'off' &&
            showNormStr !== 'hidden' &&
            showNormStr !== 'draft';
      out.showInLessonPage = showBool;
      out.show_in_lesson_page = showBool;
      var rawXp = row.xp !== undefined ? row.xp : (row.xpPoints !== undefined ? row.xpPoints : (row.xp_points !== undefined ? row.xp_points : row.XP));
      var xpNum = Number(String(rawXp === undefined || rawXp === null ? '0' : rawXp).replace(/,/g, '').trim());
      out.xp = Number.isFinite(xpNum) && xpNum > 0 ? Math.min(1000000, Math.round(xpNum)) : 0;
    }
    var rawShowStoryFlag =
      row.showInStoryPage !== undefined
        ? row.showInStoryPage
        : row.show_in_story_page !== undefined
        ? row.show_in_story_page
        : row['Show In Story Page'] !== undefined
        ? row['Show In Story Page']
        : row['Show in Story Page'];
    if (
      rawShowStoryFlag !== undefined ||
      (row.id !== undefined && row.title !== undefined && row.course === undefined && row.accessType === undefined && (row.poster !== undefined || row.video !== undefined || row.level !== undefined))
    ) {
      var storyShowNormStr = String(rawShowStoryFlag === undefined || rawShowStoryFlag === null ? '' : rawShowStoryFlag).trim().toLowerCase();
      var storyShowBool =
        rawShowStoryFlag === undefined || rawShowStoryFlag === null || storyShowNormStr === ''
          ? true
          : rawShowStoryFlag !== false &&
            Number(rawShowStoryFlag) !== 0 &&
            storyShowNormStr !== 'false' &&
            storyShowNormStr !== '0' &&
            storyShowNormStr !== 'no' &&
            storyShowNormStr !== 'off' &&
            storyShowNormStr !== 'hidden' &&
            storyShowNormStr !== 'draft';
      out.showInStoryPage = storyShowBool;
      out.show_in_story_page = storyShowBool;
    }
    var vUrl = canonicalizeMediaPath(
      String(row.videoUrl || row.video_url || row.VideoUrl || row.video || row.Video || row.video_path || row.videoPath || row.VideoPath || '').trim(),
      lid
    );
    var hasMultiVideosInput =
      row.videosJson !== undefined ||
      row.videos_json !== undefined ||
      Array.isArray(row.videoItems);
    if (hasMultiVideosInput) {
      var rawMultiSource = Array.isArray(row.videoItems)
        ? row.videoItems
        : row.videosJson !== undefined
        ? row.videosJson
        : row.videos_json;
      var parsedItems = parseLessonVideoItems(
        rawMultiSource,
        vUrl,
        row.title || row.Title || ct || lid,
        lid
      );
      out.videosJson = parsedItems.length ? JSON.stringify(parsedItems) : '';
      if (parsedItems.length > 0) {
        vUrl = parsedItems[0].url;
      } else {
        vUrl = '';
      }
      out.videoUrl = vUrl;
      out.video_url = vUrl;
      if (out.video !== undefined || row.video !== undefined) out.video = vUrl;
    } else if (vUrl) {
      out.videoUrl = vUrl;
      out.video_url = vUrl;
      if (out.video || row.video !== undefined) out.video = vUrl;
      if (!out.video) out.video = vUrl;
      if (out.video_path) out.video_path = vUrl;
    }
    var pUrl = canonicalizeMediaPath(
      String(row.posterUrl || row.poster_url || row.PosterUrl || row.poster || row.Poster || row.thumbnail_path || row.thumbnailPath || '').trim(),
      lid
    );
    if (pUrl) {
      out.posterUrl = pUrl;
      out.poster_url = pUrl;
      if (!out.poster || isDeprecatedMediaPath(out.poster)) out.poster = pUrl;
      if (out.thumbnail_path) out.thumbnail_path = pUrl;
    }
    var aUrl = String(row.audioUrl || row.audio_url || row.audio || '').trim();
    if (aUrl) {
      out.audioUrl = aUrl;
      out.audio_url = aUrl;
      out.audio = aUrl;
    }
    var pdfVal = canonicalizeMediaPath(
      String(row.pdfUrl || row.pdf_url || row.PdfUrl || row.pdf || '').trim(),
      lid
    );
    var rawExplicitPdfSource =
      Array.isArray(row.pdfItems) && row.pdfItems.length > 0
        ? row.pdfItems
        : String(row.pdfsJson || row.pdfs_json || '').trim();
    var hasExplicitMultiPdfs = Array.isArray(rawExplicitPdfSource)
      ? rawExplicitPdfSource.length > 0
      : Boolean(rawExplicitPdfSource);
    if (hasExplicitMultiPdfs) {
      var parsedPdfItems = parseLessonPdfItems(
        rawExplicitPdfSource,
        '',
        row.title || row.Title || ct || lid,
        lid
      );
      if (parsedPdfItems.length > 0) {
        out.pdfsJson = JSON.stringify(parsedPdfItems);
        pdfVal = parsedPdfItems[0].url;
        out.pdfUrl = pdfVal;
        out.pdf_url = pdfVal;
      } else {
        out.pdfsJson = '';
        out.pdfUrl = pdfVal;
        out.pdf_url = pdfVal;
      }
    } else if (
      row.pdfsJson !== undefined ||
      row.pdfs_json !== undefined ||
      Array.isArray(row.pdfItems) ||
      pdfVal ||
      row.pdfUrl !== undefined ||
      row.pdf_url !== undefined
    ) {
      // Do NOT synthesize a fake 1-item pdfsJson from a legacy single pdfUrl:
      // UI consumers use parseLessonPdfItems() for fallback display, while leaving
      // pdfsJson empty lets reconciliation detect when a lagging Worker/D1 dropped pdfsJson.
      out.pdfsJson = '';
      out.pdfUrl = pdfVal;
      out.pdf_url = pdfVal;
    }
    var qImgUrl = canonicalizeMediaPath(
      firstNonEmptyStr(row.imageUrl, row.image_url, row.ImageUrl, row['Image URL'], row.questionImage, row.question_image),
      lid
    );
    if (qImgUrl || row.imageUrl !== undefined || row.image_url !== undefined || row.questionImage !== undefined) {
      out.imageUrl = qImgUrl;
      out.image_url = qImgUrl;
    }
    if (row.image) {
      out.image = canonicalizeMediaPath(String(row.image).trim(), lid);
    }
    // Normalize exercise option/image/audio aliases when row looks like an exercise
    if (
      row.question !== undefined ||
      row.Question !== undefined ||
      row.optionA !== undefined ||
      row.option_a !== undefined ||
      row.OptionA !== undefined ||
      row['Option A'] !== undefined ||
      row.optionAImage !== undefined ||
      row.option_a_image !== undefined ||
      row.audioText !== undefined ||
      row.audio_text !== undefined
    ) {
      var exTypeVal = String(firstNonEmptyStr(row.type, row.Type) || 'multiple-choice').trim().toLowerCase();
      var isTextOnlyEx =
        exTypeVal === 'listening' ||
        exTypeVal === 'multiple-choice' ||
        exTypeVal === 'shared-text-match' ||
        exTypeVal === 'fill-blank' ||
        exTypeVal === 'pinyin-write' ||
        exTypeVal === 'write-hanzi';
      var isSharedBankEx =
        exTypeVal === 'shared-image-match' ||
        exTypeVal === 'shared-text-match' ||
        exTypeVal === 'listening-shared-image';
      var letters = ['A', 'B', 'C', 'D', 'E'];
      for (var li = 0; li < letters.length; li++) {
        var L = letters[li];
        var low = L.toLowerCase();
        var optVal = firstNonEmptyStr(row['option' + L], row['Option' + L], row['Option ' + L], row['option_' + low]);
        out['option' + L] = optVal;
        var imgRaw = isTextOnlyEx
          ? ''
          : firstNonEmptyStr(
              row['option' + L + 'Image'],
              row['Option' + L + 'Image'],
              row['Option ' + L + ' Image'],
              row['option_' + low + '_image']
            );
        var cleanImg = imgRaw ? canonicalizeMediaPath(imgRaw, lid) : '';
        out['option' + L + 'Image'] = cleanImg;
        if (out['option_' + low + '_image'] !== undefined) {
          out['option_' + low + '_image'] = cleanImg;
        }
      }
      var atVal = firstNonEmptyStr(
        row.audioText,
        row.audio_text,
        row.AudioText,
        row.listeningSentence,
        row.listening_sentence,
        row.audioSentence,
        row['Audio Sentence'],
        row['Listening Sentence']
      );
      if (atVal || row.audioText !== undefined || row.audio_text !== undefined) {
        out.audioText = atVal;
      }
      var rawVoiceVal = String(firstNonEmptyStr(row.audioVoice, row.audio_voice, row.AudioVoice) || '')
        .trim()
        .toLowerCase();
      if (rawVoiceVal || row.audioVoice !== undefined || row.audio_voice !== undefined) {
        out.audioVoice = rawVoiceVal === 'male' ? 'male' : rawVoiceVal === 'female' ? 'female' : '';
      }
      if (row.groupId !== undefined || row.group_id !== undefined || row.GroupId !== undefined) {
        out.groupId = isSharedBankEx ? firstNonEmptyStr(row.groupId, row.group_id, row.GroupId) : '';
        if (out.group_id !== undefined) out.group_id = out.groupId;
      }
      if (row.groupTitle !== undefined || row.group_title !== undefined || row.GroupTitle !== undefined) {
        out.groupTitle = isSharedBankEx ? firstNonEmptyStr(row.groupTitle, row.group_title, row.GroupTitle) : '';
        if (out.group_title !== undefined) out.group_title = out.groupTitle;
      }
      if (row.question !== undefined || row.Question !== undefined) {
        out.question = firstNonEmptyStr(row.question, row.Question);
      }
      if (row.answer !== undefined || row.Answer !== undefined || row.correct !== undefined || row.correctAnswer !== undefined) {
        out.answer = firstNonEmptyStr(row.answer, row.Answer, row.correctAnswer, row.correct);
      }
    }
    if (row.order !== undefined || row.sort_order !== undefined || row.order_num !== undefined || row.Order !== undefined) {
      var ord = Number(row.order || row.sort_order || row.order_num || row.Order) || 1;
      out.order = ord;
      out.order_num = ord;
    }
    if (
      row.active !== undefined ||
      row.Active !== undefined ||
      row.embed_code !== undefined ||
      row.embed_url !== undefined ||
      row.embedUrl !== undefined
    ) {
      var rawAct = row.active !== undefined ? row.active : row.Active;
      out.active = isGameActiveVal(rawAct) ? 'TRUE' : 'FALSE';
    }
    return out;
  }

  function normalizeSheetsForDomain(domain, rawSheets) {
    var meta = WORKBOOK_META[domain];
    var out = {};
    meta.sheets.forEach(function (name) {
      var arr = cloneArray(rawSheets && rawSheets[name]);
      out[name] = arr.map(normalizeRecordRow);
    });
    return out;
  }

  function readDraft(domain) {
    var key = DRAFT_KEYS[domain];
    if (!key) return null;
    try {
      var raw = global.localStorage && global.localStorage.getItem(key);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.sheets) return null;
      if (
        sheetsHaveDeprecatedMedia(parsed.sheets) ||
        (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(parsed.sheets))
      ) {
        global.localStorage.removeItem(key);
        return null;
      }
      var hasExplicitPending = typeof parsed.pendingSync === 'boolean';
      var syncedToServer = Boolean(parsed.syncedToServer);
      var pendingSync = hasExplicitPending ? parsed.pendingSync : !syncedToServer;
      return {
        sheets: normalizeSheetsForDomain(domain, parsed.sheets),
        updatedAt: String(parsed.updatedAt || ''),
        pendingSync: pendingSync,
        syncedToServer: syncedToServer,
        githubSynced: Boolean(parsed.githubSynced),
        firebaseSynced: Boolean(parsed.firebaseSynced)
      };
    } catch (_) {
      return null;
    }
  }

  function findOversizedInlineMedia(sheets) {
    var offending = [];
    Object.keys(sheets || {}).forEach(function (sheetName) {
      var rows = sheets[sheetName];
      if (!Array.isArray(rows)) return;
      rows.forEach(function (row, idx) {
        if (!row || typeof row !== 'object') return;
        Object.keys(row).forEach(function (k) {
          var val = row[k];
          if (typeof val === 'string' && val.indexOf('data:') === 0 && val.length > 2000000) {
            offending.push(sheetName + ' #' + (idx + 1) + ' (' + k + ')');
          }
        });
      });
    });
    return offending;
  }

  function writeDraft(domain, sheets, options) {
    var key = DRAFT_KEYS[domain];
    if (!key) throw new Error('Unknown content domain: ' + domain);
    var normalized = normalizeSheetsForDomain(domain, sheets);
    var oversized = findOversizedInlineMedia(normalized);
    if (oversized.length > 0) {
      throw new Error(
        'Media in ' +
          oversized[0] +
          ' exceeds the 1.5 MB inline browser limit. Upload via the local server (saves to assets/uploads/...) or enter an assets/... or https:// URL.'
      );
    }
    var opts = options || {};
    var payload = {
      sheets: normalized,
      updatedAt: String(opts.updatedAt || new Date().toISOString()),
      pendingSync: typeof opts.pendingSync === 'boolean' ? opts.pendingSync : !opts.syncedToServer,
      syncedToServer: Boolean(opts.syncedToServer),
      githubSynced: Boolean(opts.githubSynced),
      firebaseSynced: Boolean(opts.firebaseSynced)
    };
    try {
      if (global.localStorage) {
        global.localStorage.setItem(key, JSON.stringify(payload));
      }
    } catch (err) {
      evictNonCriticalLocalCaches();
      try {
        if (global.localStorage) {
          global.localStorage.setItem(key, JSON.stringify(payload));
        }
      } catch (retryErr) {
        throw new Error(
          'Browser storage limit reached. Replace large embedded media with an assets/... repository path or hosted https:// URL, then save again.'
        );
      }
    }
    bumpDomainWriteGen(domain, !opts.silent || Boolean(opts.pendingSync));
    if (!opts.silent) {
      dispatchContentChange(domain, normalized, payload.updatedAt);
    }
    return normalized;
  }

  function hasDraft(domain) {
    var d = readDraft(domain);
    return Boolean(d && d.pendingSync);
  }

  function getLocalSyncMeta(domain) {
    var d = readDraft(domain);
    if (!d) return { hasLocalCache: false, pendingSync: false, syncedToServer: false, githubSynced: false, firebaseSynced: false, updatedAt: '' };
    return {
      hasLocalCache: true,
      pendingSync: Boolean(d.pendingSync),
      syncedToServer: Boolean(d.syncedToServer),
      githubSynced: Boolean(d.githubSynced),
      firebaseSynced: Boolean(d.firebaseSynced),
      updatedAt: d.updatedAt || ''
    };
  }

  function getDraftStatusSummary() {
    return {
      lessons: hasDraft('lessons'),
      stories: hasDraft('stories'),
      reels: hasDraft('reels')
    };
  }

  function isValidContentSource(src) {
    var s = String(src || '').trim().toLowerCase();
    if (!s || s === 'empty' || s === 'pending') return false;
    return (
      s.indexOf('cloudflare-d1') === 0 ||
      s.indexOf('firebase-cloud') === 0 ||
      s === 'local-draft' ||
      s === 'xlsx' ||
      s === 'json' ||
      s === 'excel' ||
      s === 'excel-ahead' ||
      s === 'auto-synced'
    );
  }

  function getPendingDraftSummary() {
    var domains = ['lessons', 'stories', 'reels'];
    var list = [];
    domains.forEach(function (domain) {
      var draft = readDraft(domain);
      if (!draft || !draft.sheets) return;
      var needsUpload = Boolean(draft.pendingSync || !draft.syncedToServer || !draft.githubSynced);
      if (!needsUpload) return;
      var meta = WORKBOOK_META[domain] || { fileName: domain + '.xlsx', sheets: [] };
      var counts = {};
      var parts = [];
      (meta.sheets || []).forEach(function (sheetName) {
        var len = Array.isArray(draft.sheets[sheetName]) ? draft.sheets[sheetName].length : 0;
        counts[sheetName] = len;
        if (len > 0) {
          parts.push(len + ' ' + sheetName);
        }
      });
      list.push({
        domain: domain,
        fileName: meta.fileName,
        updatedAt: draft.updatedAt || '',
        sheets: draft.sheets,
        counts: counts,
        pendingSync: Boolean(draft.pendingSync),
        syncedToServer: Boolean(draft.syncedToServer),
        githubSynced: Boolean(draft.githubSynced),
        firebaseSynced: Boolean(draft.firebaseSynced),
        summaryText: parts.join(', ') || 'Pending edits'
      });
    });
    // Also detect unsynced Site Settings (Homepage, Subjects, Courses, Pricing, Ranks)
    try {
      if (global.LinguaAuth && typeof global.LinguaAuth.getPendingSiteConfigDraft === 'function') {
        var scDraft = global.LinguaAuth.getPendingSiteConfigDraft();
        if (scDraft && scDraft.pending && scDraft.config) {
          var subjCount = Array.isArray(scDraft.config.subjects) ? scDraft.config.subjects.length : 0;
          var courseCount = Array.isArray(scDraft.config.courses) ? scDraft.config.courses.length : 0;
          list.push({
            domain: 'siteConfig',
            fileName: 'site-config.json',
            updatedAt: scDraft.updatedAt || '',
            sheets: null,
            counts: { subjects: subjCount, courses: courseCount },
            pendingSync: true,
            syncedToServer: Boolean(scDraft.cloudflareSynced),
            githubSynced: Boolean(scDraft.githubSynced),
            firebaseSynced: Boolean(scDraft.firebaseSynced),
            summaryText: 'Site Settings, Subjects & Courses'
          });
        }
      }
    } catch (_) {}
    return list;
  }

  function dispatchContentChange(domain, sheets, updatedAt) {
    try {
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        var effectiveUpdatedAt = String(updatedAt || '');
        if (!effectiveUpdatedAt) {
          var cachedEntry = readPublishedCache(domain);
          if (cachedEntry && cachedEntry.updatedAt) {
            effectiveUpdatedAt = String(cachedEntry.updatedAt);
          }
        }
        window.dispatchEvent(
          new CustomEvent('linguapath-content-change', {
            detail: {
              domain: domain,
              sheets: sheets,
              updatedAt: effectiveUpdatedAt,
              writeGen: domainWriteGen[domain] || 0
            }
          })
        );
      }
    } catch (_) {}
  }

  function getXlsx() {
    return global.XLSX || (typeof window !== 'undefined' ? window.XLSX : null) || null;
  }

  var xlsxScriptPromise = null;
  function loadExternalScript(src) {
    return new Promise(function (resolve) {
      if (typeof document === 'undefined') {
        resolve(false);
        return;
      }
      try {
        var s = document.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = function () { resolve(true); };
        s.onerror = function () { resolve(false); };
        document.head.appendChild(s);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function ensureXlsxLoaded() {
    var existing = getXlsx();
    if (existing) return existing;
    if (!xlsxScriptPromise) {
      xlsxScriptPromise = (async function () {
        await loadExternalScript(resolveBackendAppUrl('vendor/xlsx.full.min.js'));
        if (getXlsx()) return getXlsx();
        await loadExternalScript('https://cdn.jsdelivr.net/npm/xlsx/dist/xlsx.full.min.js');
        return getXlsx();
      })();
    }
    var loaded = await xlsxScriptPromise;
    if (!loaded) xlsxScriptPromise = null;
    return loaded;
  }

  function parseTimestampMs(raw) {
    if (!raw) return 0;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    var parsed = Date.parse(String(raw).trim());
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function parseXlsxBufferWithMeta(domain, arrayBuffer) {
    var xlsx = getXlsx();
    if (!xlsx) {
      throw new Error('SheetJS (XLSX) library is not loaded.');
    }
    var wb = xlsx.read(arrayBuffer, { type: 'array' });
    var meta = WORKBOOK_META[domain];
    var out = createEmptySheets(domain);
    var hasValidSheet = false;
    var updatedAt = '';

    meta.sheets.forEach(function (targetName) {
      var foundName = (wb.SheetNames || []).find(function (s) {
        return String(s).toLowerCase() === targetName.toLowerCase();
      });
      if (foundName && wb.Sheets && wb.Sheets[foundName]) {
        hasValidSheet = true;
        out[targetName] = xlsx.utils.sheet_to_json(wb.Sheets[foundName], { defval: '' });
      }
    });

    var metaSheetName = (wb.SheetNames || []).find(function (s) {
      return String(s).toLowerCase() === '_meta';
    });
    if (metaSheetName && wb.Sheets && wb.Sheets[metaSheetName]) {
      try {
        var metaRows = xlsx.utils.sheet_to_json(wb.Sheets[metaSheetName], { defval: '' });
        for (var i = 0; i < metaRows.length; i++) {
          if (String(metaRows[i].key || '').trim().toLowerCase() === 'updatedat' && metaRows[i].value) {
            updatedAt = String(metaRows[i].value).trim();
            break;
          }
        }
      } catch (_) {}
    }

    return { sheets: out, hasValidSheet: hasValidSheet, updatedAt: updatedAt };
  }

  function parseXlsxBuffer(domain, arrayBuffer) {
    return parseXlsxBufferWithMeta(domain, arrayBuffer).sheets;
  }

  function countRowsInSheets(sheets) {
    return Object.keys(sheets || {}).reduce(function (sum, key) {
      return sum + (Array.isArray(sheets[key]) ? sheets[key].length : 0);
    }, 0);
  }

  var activeDataSources = {
    lessons: { source: 'pending', database: 'edu-hub-db', updatedAt: '', githubSynced: true },
    stories: { source: 'pending', database: 'edu-hub-db', updatedAt: '', githubSynced: true },
    reels: { source: 'pending', database: 'edu-hub-db', updatedAt: '', githubSynced: true }
  };

  function setDataSourceStatus(domain, source, dbName, extra) {
    var prev = activeDataSources[domain] || {};
    var info = extra || {};
    activeDataSources[domain] = {
      source: source,
      database: dbName || 'edu-hub-db',
      updatedAt: info.updatedAt !== undefined ? String(info.updatedAt || '') : String(prev.updatedAt || ''),
      excelUpdatedAt: info.excelUpdatedAt !== undefined ? String(info.excelUpdatedAt || '') : String(prev.excelUpdatedAt || ''),
      d1UpdatedAt: info.d1UpdatedAt !== undefined ? String(info.d1UpdatedAt || '') : String(prev.d1UpdatedAt || ''),
      firebaseUpdatedAt: info.firebaseUpdatedAt !== undefined ? String(info.firebaseUpdatedAt || '') : String(prev.firebaseUpdatedAt || ''),
      excelHasMeta: info.excelHasMeta !== undefined ? Boolean(info.excelHasMeta) : Boolean(prev.excelHasMeta),
      githubSynced: info.githubSynced !== undefined ? Boolean(info.githubSynced) : Boolean(prev.githubSynced !== false),
      timestamp: Date.now()
    };
  }

  function getDataSourceStatus(domain) {
    return activeDataSources[domain] || { source: 'xlsx-fallback', database: 'edu-hub-db', updatedAt: '', excelUpdatedAt: '', d1UpdatedAt: '', firebaseUpdatedAt: '', excelHasMeta: false, githubSynced: true };
  }

  function getAllDataSourceStatuses() {
    return {
      lessons: getDataSourceStatus('lessons'),
      stories: getDataSourceStatus('stories'),
      reels: getDataSourceStatus('reels')
    };
  }

  async function getAuthBearerToken() {
    try {
      if (global.localStorage) {
        var directToken = String(global.localStorage.getItem('linguapath_api_token') || '').trim();
        if (directToken) return directToken;
      }
    } catch (_) {}
    try {
      if (global.LinguaAuth && typeof global.LinguaAuth.getIdToken === 'function') {
        var authTok = await global.LinguaAuth.getIdToken();
        if (authTok && String(authTok).indexOf('.') !== -1) return String(authTok).trim();
      }
    } catch (_) {}
    return '';
  }

  function evaluateDomainCompleteness(domain, sheets) {
    if (!sheets || typeof sheets !== 'object') return 0;
    var meta = WORKBOOK_META[domain];
    if (!meta) return 0;
    var totalRows = 0;
    var filledSheets = 0;
    meta.sheets.forEach(function (s) {
      var list = sheets[s];
      if (Array.isArray(list) && list.length > 0) {
        totalRows += list.length;
        filledSheets += 1;
      }
    });
    return totalRows + filledSheets * 10;
  }

  function reconcileD1AndRepoSheets(domain, d1Sheets, fileSheets) {
    var meta = WORKBOOK_META[domain];
    var out = {};
    var backfill = {};
    var hasBackfill = false;
    var primarySheets = { Lessons: true, Videos: true, Games: true };

    meta.sheets.forEach(function (name) {
      var d1Arr = Array.isArray(d1Sheets && d1Sheets[name]) ? d1Sheets[name] : [];
      var fileArr = Array.isArray(fileSheets && fileSheets[name]) ? fileSheets[name] : [];

      if (d1Arr.length > 0) {
        if (primarySheets[name] || d1Arr.length >= fileArr.length) {
          var repaired = false;
          var fileById = {};
          fileArr.forEach(function (fr) {
            var fid = String((fr && (fr.id || fr.lessonId)) || '').trim().toLowerCase();
            if (fid) fileById[fid] = fr;
          });
          var mergedArr = cloneArray(d1Arr).map(function (row) {
            if (!row || typeof row !== 'object') return row;
            if (rowHasDeprecatedMedia(row)) {
              repaired = true;
              var rid = String(row.id || row.lessonId || '').trim().toLowerCase();
              if (rid && fileById[rid]) {
                return Object.assign({}, row, fileById[rid]);
              }
              return normalizeRecordRow(row);
            }
            return row;
          });
          out[name] = mergedArr;
          if (repaired) {
            backfill[name] = mergedArr;
            hasBackfill = true;
          }
        } else {
          out[name] = cloneArray(fileArr);
          backfill[name] = cloneArray(fileArr);
          hasBackfill = true;
        }
      } else if (fileArr.length > 0) {
        out[name] = cloneArray(fileArr);
        backfill[name] = cloneArray(fileArr);
        hasBackfill = true;
      } else {
        out[name] = [];
      }
    });

    return {
      sheets: normalizeSheetsForDomain(domain, out),
      backfillSheets: normalizeSheetsForDomain(domain, backfill),
      hasBackfill: hasBackfill
    };
  }

  async function autoSyncToServerIfPossible(domain, sheets, forceFlag) {
    if (!hasBackend()) return;
    try {
      var token = await getAuthBearerToken();
      if (!token) return;
      var headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
      var syncPath = forceFlag ? '/api/database/sync?force=1' : '/api/database/sync';
      await fetchApiWithFailover(
        syncPath,
        {
          method: 'POST',
          headers: headers,
          body: JSON.stringify({ domain: domain, sheets: sheets, force: Boolean(forceFlag) })
        },
        { retries: 1, timeoutMs: 9000 }
      ).catch(function () {});
    } catch (_) {}
  }

  async function fetchFirebaseCloudCandidate(domain, options) {
    try {
      var authApi = global.LinguaAuth;
      if (!authApi || typeof authApi.fetchContentWorkbookFromFirestore !== 'function') return null;
      var fbDoc = await authApi.fetchContentWorkbookFromFirestore(domain, options || {});
      if (!fbDoc || !fbDoc.sheets || typeof fbDoc.sheets !== 'object') return null;
      var normalized = normalizeSheetsForDomain(domain, fbDoc.sheets);
      if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(normalized)) {
        corruptedRemoteLessonsDetected = true;
        return null;
      }
      if (countRowsInSheets(normalized) === 0 && !fbDoc.updatedAt) return null;
      return {
        sheets: normalized,
        source: 'firebase-cloud',
        database: 'firebase-cloud',
        updatedAt: String(fbDoc.updatedAt || ''),
        clientUpdatedAt: String(fbDoc.clientUpdatedAt || ''),
        serverUpdatedAt: String(fbDoc.serverUpdatedAt || ''),
        rowCount: Number(fbDoc.rowCount || countRowsInSheets(normalized))
      };
    } catch (_) {
      return null;
    }
  }

  async function mirrorWorkbookToFirebaseCloud(domain, sheets, updatedAt) {
    try {
      var authApi = global.LinguaAuth;
      if (!authApi || typeof authApi.saveContentWorkbookToFirestore !== 'function') {
        return { ok: false, error: 'Firebase Cloud sync library is not loaded.' };
      }
      var normalized = normalizeSheetsForDomain(domain, sheets);
      return await authApi.saveContentWorkbookToFirestore(domain, normalized, updatedAt || new Date().toISOString());
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Firebase Cloud write failed.' };
    }
  }

  async function getCloudRelaySnapshotAll(force) {
    var domains = ['lessons', 'stories', 'reels'];
    var results = await Promise.all(
      domains.map(function (d) {
        return fetchFirebaseCloudCandidate(d, { force: Boolean(force) }).catch(function () { return null; });
      })
    );
    var out = {};
    for (var i = 0; i < domains.length; i++) {
      out[domains[i]] = results[i] || null;
    }
    return out;
  }

  function persistSyncedSnapshot(domain, serverSheets, serverUpdatedAt, githubSynced, firebaseSynced) {
    var stamp = String(serverUpdatedAt || new Date().toISOString());
    try {
      if (global.localStorage) {
        if (domain === 'lessons') {
          global.localStorage.removeItem('linguapath_custom_lessons');
          global.localStorage.removeItem('linguapath_local_lesson_pricing');
        }
        // Keep a synced local snapshot with its exact timestamp so refresh immediately sees
        // the latest edits/deletions while GitHub Pages rebuilds or when GITHUB_TOKEN is not yet set.
        writeDraft(domain, serverSheets, {
          pendingSync: false,
          syncedToServer: true,
          githubSynced: Boolean(githubSynced),
          firebaseSynced: Boolean(firebaseSynced),
          updatedAt: stamp,
          silent: true
        });
      }
    } catch (_) {}
    setDataSourceStatus(
      domain,
      githubSynced ? 'cloudflare-d1' : 'cloudflare-d1-ahead',
      'edu-hub-db',
      {
        updatedAt: stamp,
        d1UpdatedAt: stamp,
        ...(firebaseSynced ? { firebaseUpdatedAt: stamp } : {}),
        githubSynced: Boolean(githubSynced)
      }
    );
    writePublishedCache(domain, {
      sheets: serverSheets,
      source: 'cloudflare-d1',
      updatedAt: stamp,
      githubSynced: Boolean(githubSynced)
    });
    bumpDomainWriteGen(domain, true);
    try {
      if (global.localStorage) {
        global.localStorage.setItem(
          'linguapath_sync_broadcast_v1',
          JSON.stringify({ domain: domain, updatedAt: stamp, ts: Date.now() })
        );
      }
    } catch (_) {}
  }

  function normalizeExerciseMatchKey(row, includeOrder) {
    if (!row || typeof row !== 'object') return '';
    var lid = String(row.lessonId || row.lesson_id || '').trim().toLowerCase();
    var t = String(row.type || 'multiple-choice').trim().toLowerCase();
    if (t === 'write-hanzi') t = 'pinyin-write';
    var q = String(row.question || '').trim().toLowerCase().replace(/\s+/g, ' ');
    var ans = String(row.answer || '').trim().toLowerCase();
    var ord = Number(row.order || row.order_num || 0) || 0;
    if (includeOrder) return lid + '|' + t + '|' + ord + '|' + q + '|' + ans;
    return lid + '|' + t + '|' + q + '|' + ans;
  }

  // Non-destructive guard: if a lagging Cloudflare Worker / D1 / static mirror omits imageUrl
  // (or drops the newly added Bonus sheet during an active Admin save) that exists in the client save payload, restore them.
  function reconcileExerciseMediaFields(targetSheets, donorSheets, opts) {
    if (!targetSheets || typeof targetSheets !== 'object' || !donorSheets || typeof donorSheets !== 'object') {
      return { sheets: targetSheets, rescuedCount: 0 };
    }
    var rescuedCount = 0;
    var nextSheets = targetSheets;

    var targetEx = Array.isArray(targetSheets.Exercises) ? targetSheets.Exercises : null;
    var donorEx = Array.isArray(donorSheets.Exercises) ? donorSheets.Exercises : null;
    if (targetEx && donorEx && targetEx.length && donorEx.length) {
      var byFullKey = {};
      var byLooseKey = {};
      var byOrderKey = {};
      for (var di = 0; di < donorEx.length; di++) {
        var dRow = donorEx[di];
        if (!dRow || typeof dRow !== 'object') continue;
        var fk = normalizeExerciseMatchKey(dRow, true);
        var lk = normalizeExerciseMatchKey(dRow, false);
        var ok =
          String(dRow.lessonId || dRow.lesson_id || '').trim().toLowerCase() +
          '|' +
          String(dRow.type || 'multiple-choice').trim().toLowerCase() +
          '|' +
          String(Number(dRow.order || dRow.order_num || 0) || 0);
        if (fk && !byFullKey[fk]) byFullKey[fk] = dRow;
        if (lk && !byLooseKey[lk]) byLooseKey[lk] = dRow;
        if (ok && !byOrderKey[ok]) byOrderKey[ok] = dRow;
      }

      var rescuedExCount = 0;
      var nextEx = targetEx.map(function (row) {
        if (!row || typeof row !== 'object') return row;
        var curImg = firstNonEmptyStr(row.imageUrl, row.image_url, row.questionImage, row.question_image);
        var curAud = firstNonEmptyStr(row.audioUrl, row.audio_url, row.audio);
        var curVid = firstNonEmptyStr(row.videoUrl, row.video_url, row.video);
        if (curImg && curAud && curVid) return row;
        var fk = normalizeExerciseMatchKey(row, true);
        var lk = normalizeExerciseMatchKey(row, false);
        var ok =
          String(row.lessonId || row.lesson_id || '').trim().toLowerCase() +
          '|' +
          String(row.type || 'multiple-choice').trim().toLowerCase() +
          '|' +
          String(Number(row.order || row.order_num || 0) || 0);
        var match = (fk && byFullKey[fk]) || (lk && byLooseKey[lk]) || (ok && byOrderKey[ok]) || null;
        if (!match) return row;
        var donorImg = !curImg ? firstNonEmptyStr(match.imageUrl, match.image_url, match.questionImage, match.question_image) : '';
        var donorAud = !curAud ? firstNonEmptyStr(match.audioUrl, match.audio_url, match.audio) : '';
        var donorVid = !curVid ? firstNonEmptyStr(match.videoUrl, match.video_url, match.video) : '';
        if (!donorImg && !donorAud && !donorVid) return row;
        rescuedExCount += 1;
        var patched = Object.assign({}, row);
        if (donorImg) {
          patched.imageUrl = donorImg;
          patched.image_url = donorImg;
        }
        if (donorAud) {
          patched.audioUrl = donorAud;
          patched.audio_url = donorAud;
          patched.audio = donorAud;
        }
        if (donorVid) {
          patched.videoUrl = donorVid;
          patched.video_url = donorVid;
        }
        return patched;
      });

      if (rescuedExCount > 0) {
        rescuedCount += rescuedExCount;
        nextSheets = Object.assign({}, nextSheets, { Exercises: nextEx });
      }
    }

    if (opts && opts.allowBonusBackfill === true) {
      var targetBonus = Array.isArray(nextSheets.Bonus) ? nextSheets.Bonus : [];
      var donorBonus = Array.isArray(donorSheets.Bonus) ? donorSheets.Bonus : [];
      if (targetBonus.length === 0 && donorBonus.length > 0) {
        rescuedCount += donorBonus.length;
        nextSheets = Object.assign({}, nextSheets, { Bonus: cloneArray(donorBonus) });
      }
    }

    // Rescue Lessons multi-PDF fields (pdfsJson / pdfUrl / custom titles) if a lagging Worker / D1 / GitHub
    // response drops pdfsJson, strips custom display titles, or reverts to an older PDF file.
    var rescuedLessonPdfCount = 0;
    var targetLessons = Array.isArray(nextSheets.Lessons) ? nextSheets.Lessons : null;
    var donorLessons = Array.isArray(donorSheets.Lessons) ? donorSheets.Lessons : null;
    if (targetLessons && donorLessons && targetLessons.length && donorLessons.length) {
      var preferAuthoritative = Boolean(opts && opts.preferAuthoritativeDonorPdfs);
      var donorLessonById = {};
      for (var dli = 0; dli < donorLessons.length; dli++) {
        var dlRow = donorLessons[dli];
        if (!dlRow || typeof dlRow !== 'object') continue;
        var dlKey = String(dlRow.id || dlRow.lessonId || dlRow.lesson_id || '').trim().toLowerCase();
        if (dlKey && !donorLessonById[dlKey]) donorLessonById[dlKey] = dlRow;
      }
      var parseExplicitPdfArr = function (rawJson) {
        var s = String(rawJson || '').trim();
        if (!s) return [];
        try {
          var arr = JSON.parse(s);
          if (!Array.isArray(arr)) return [];
          return arr
            .filter(function (x) {
              return x && typeof x === 'object' && String(x.url || x.pdfUrl || '').trim();
            })
            .map(function (x, idx) {
              return {
                order: Number(x.order) || idx + 1,
                title: String(x.title || '').trim(),
                url: String(x.url || x.pdfUrl || '').trim(),
                filename: String(x.filename || '').trim()
              };
            });
        } catch (_) {
          return [];
        }
      };
      var isAllowedHealedUrl = function (donorUrl, serverUrl) {
        if (!donorUrl || !serverUrl) return false;
        if (donorUrl === serverUrl) return true;
        // Server legitimately healed a temporary /api/media/ or fb-pdf:// link into a permanent assets/documents/... path
        if (/^(fb-pdf:\/\/|\/api\/media\/|https?:\/\/[^/]+\/api\/media\/|data:)/i.test(donorUrl)) {
          return /^assets\//i.test(serverUrl) || /^https?:\/\//i.test(serverUrl);
        }
        return false;
      };
      var nextLessons = targetLessons.map(function (lRow) {
        if (!lRow || typeof lRow !== 'object') return lRow;
        var lKey = String(lRow.id || lRow.lessonId || lRow.lesson_id || '').trim().toLowerCase();
        var donorL = lKey ? donorLessonById[lKey] : null;
        if (!donorL) return lRow;

        var curPdfsJson = String(lRow.pdfsJson || lRow.pdfs_json || '').trim();
        var donorPdfsJson = String(donorL.pdfsJson || donorL.pdfs_json || '').trim();
        var curPdfUrl = String(lRow.pdfUrl || lRow.pdf_url || '').trim();
        var donorPdfUrl = String(donorL.pdfUrl || donorL.pdf_url || '').trim();
        var curList = parseExplicitPdfArr(curPdfsJson);
        var donorList = parseExplicitPdfArr(donorPdfsJson);

        var shouldAdoptDonor = false;
        if (preferAuthoritative) {
          // Active Admin save: donorL is the authoritative payload just submitted by the Admin.
          if (donorList.length !== curList.length) {
            shouldAdoptDonor = true;
          } else if (donorList.length > 0) {
            for (var pi = 0; pi < donorList.length; pi++) {
              if (
                donorList[pi].title !== curList[pi].title ||
                !isAllowedHealedUrl(donorList[pi].url, curList[pi].url)
              ) {
                shouldAdoptDonor = true;
                break;
              }
            }
          } else if (donorPdfUrl !== curPdfUrl && !isAllowedHealedUrl(donorPdfUrl, curPdfUrl)) {
            shouldAdoptDonor = true;
          }
        } else {
          // Reload / student backfill from Firebase Cloud:
          // 1. Target (D1/GitHub) has NO explicit pdfsJson while Firebase Cloud HAS explicit pdfsJson
          // 2. Or Firebase Cloud's lesson row has a strictly newer updatedAt timestamp with different PDFs
          // 3. Or Firebase Cloud has strictly more PDFs while not older than target row
          var targetRowMs = parseTimestampMs(lRow.updatedAt || lRow.updated_at);
          var donorRowMs = parseTimestampMs(donorL.updatedAt || donorL.updated_at);
          var donorRowStrictlyNewer = donorRowMs > 0 && (targetRowMs === 0 || donorRowMs > targetRowMs);
          var donorDiffers =
            donorPdfsJson !== curPdfsJson ||
            (donorList.length > 0 && donorList[0].url !== curPdfUrl) ||
            (!curPdfUrl && Boolean(donorPdfUrl));

          if (donorList.length > 0 && curList.length === 0) {
            shouldAdoptDonor = true;
          } else if (donorRowStrictlyNewer && donorDiffers && (donorList.length > 0 || donorPdfUrl)) {
            shouldAdoptDonor = true;
          } else if (donorList.length > curList.length && (donorRowMs === 0 || targetRowMs === 0 || donorRowMs >= targetRowMs)) {
            shouldAdoptDonor = true;
          } else if (!curPdfUrl && Boolean(donorPdfUrl)) {
            shouldAdoptDonor = true;
          }
        }

        if (!shouldAdoptDonor) return lRow;
        rescuedLessonPdfCount += 1;
        var patchedLesson = Object.assign({}, lRow);
        var resolvedPdfUrl = donorList.length > 0 ? donorList[0].url : donorPdfUrl;
        patchedLesson.pdfsJson = donorList.length > 0 ? JSON.stringify(donorList) : '';
        patchedLesson.pdfUrl = resolvedPdfUrl;
        patchedLesson.pdf_url = resolvedPdfUrl;
        if (donorL.updatedAt && parseTimestampMs(donorL.updatedAt) > parseTimestampMs(lRow.updatedAt || lRow.updated_at)) {
          patchedLesson.updatedAt = donorL.updatedAt;
        }
        return patchedLesson;
      });
      if (rescuedLessonPdfCount > 0) {
        rescuedCount += rescuedLessonPdfCount;
        nextSheets = Object.assign({}, nextSheets, { Lessons: nextLessons });
      }
    }

    return {
      sheets: nextSheets,
      rescuedCount: rescuedCount,
      rescuedLessonPdfCount: rescuedLessonPdfCount
    };
  }

  async function syncDomainToServer(domain, sheets, options) {
    var meta = WORKBOOK_META[domain];
    if (!meta) throw new Error('Unknown content domain: ' + domain);
    var opts = options || {};
    var inputSheets = sheets;
    if (!inputSheets || typeof inputSheets !== 'object') {
      var fallbackDraft = readDraft(domain);
      inputSheets = fallbackDraft && fallbackDraft.sheets ? fallbackDraft.sheets : null;
    }
    var normalized = normalizeSheetsForDomain(domain, inputSheets);
    if (countRowsInSheets(normalized) === 0 && !opts.allowEmptyWorkbook) {
      return {
        syncedToServer: false,
        firebaseSynced: false,
        error: 'Skipped syncing empty workbook payload.'
      };
    }
    if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(normalized)) {
      return {
        syncedToServer: false,
        firebaseSynced: false,
        error: 'Blocked syncing corrupted seed fallback lessons payload.'
      };
    }
    var requestStamp = String(opts.updatedAt || new Date().toISOString());

    domainActiveSaves[domain] = (domainActiveSaves[domain] || 0) + 1;
    bumpDomainWriteGen(domain, true);
    try {
    // 1. PRIMARY LIVE WRITE: Write to Firebase Cloud FIRST (bounded 14s safety race so it can never hang)
    var fbPrimaryOk = false;
    var fbPrimaryStamp = requestStamp;
    var fbNeedsGoogleAuth = false;
    var fbPrimaryError = '';
    if (!opts.skipFirebaseFallback && !opts.skipFirebaseMirror) {
      var fbPrimary = await Promise.race([
        mirrorWorkbookToFirebaseCloud(domain, normalized, requestStamp),
        new Promise(function (resolve) {
          setTimeout(function () {
            resolve({ ok: false, error: 'Firebase Cloud write timed out after 14s.' });
          }, 14000);
        })
      ]);
      if (fbPrimary && fbPrimary.ok) {
        fbPrimaryOk = true;
        fbPrimaryStamp = String(fbPrimary.updatedAt || requestStamp);
        writeDraft(domain, normalized, {
          pendingSync: true,
          syncedToServer: false,
          githubSynced: false,
          firebaseSynced: true,
          updatedAt: fbPrimaryStamp,
          silent: true
        });
        setDataSourceStatus(domain, 'firebase-cloud-ahead', 'firebase-cloud', {
          updatedAt: fbPrimaryStamp,
          firebaseUpdatedAt: fbPrimaryStamp,
          githubSynced: false
        });
        writePublishedCache(domain, {
          sheets: normalized,
          source: 'firebase-cloud',
          updatedAt: fbPrimaryStamp,
          githubSynced: false
        });
        dispatchContentChange(domain, normalized, fbPrimaryStamp);
      } else if (fbPrimary) {
        fbNeedsGoogleAuth = Boolean(fbPrimary.needsGoogleAuth);
        fbPrimaryError = String(fbPrimary.error || '');
      }
    }

    await ensureWorkerBaseResolved(900);
    var token = hasBackend() ? await getAuthBearerToken() : '';
    var adminUid = '';
    try {
      var authState = global.LinguaAuth && typeof global.LinguaAuth.getState === 'function' ? global.LinguaAuth.getState() : null;
      if (authState && authState.user && authState.user.uid) {
        adminUid = String(authState.user.uid).trim();
      }
    } catch (_) {}
    var makeSyncHeaders = function () {
      var h = { 'Content-Type': 'application/json' };
      if (token) h['Authorization'] = 'Bearer ' + token;
      if (adminUid) {
        h['X-Admin-Uid'] = adminUid;
        h['X-User-Uid'] = adminUid;
      }
      return h;
    };

    var lastServerError = '';
    var customTimeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 0;
    // Fast bounded timeouts: 22s default (capped at 35s max so UI never freezes for minutes)
    var workerTimeoutMs = customTimeoutMs > 0 ? Math.min(customTimeoutMs, 35000) : 22000;
    var workerRetries = typeof opts.retries === 'number' ? Math.min(1, Math.max(0, opts.retries)) : 0;

    var buildSuccessResult = async function (rawData, usedBase) {
      var rawServerSheets = rawData.sheets ? normalizeSheetsForDomain(domain, rawData.sheets) : normalized;
      var reconciled = reconcileExerciseMediaFields(rawServerSheets, normalized, {
        allowBonusBackfill: true,
        preferAuthoritativeDonorPdfs: true
      });
      var serverSheets = reconciled.sheets;
      var ghOk = Boolean(rawData.githubSync && rawData.githubSync.ok);
      var ghErr = ghOk ? '' : String((rawData.githubSync && rawData.githubSync.error) || 'GitHub workbook commit failed or not configured.');
      var cfOk = !isSelfHostedBackend() || Boolean(rawData.database === 'edu-hub-db');
      var cfErr = '';
      var cfHost = usedBase || '';
      var stamp = String(rawData.updatedAt || fbPrimaryStamp || requestStamp);
      var fbMirroredOk = fbPrimaryOk;

      // When editing on AI Studio (.run.app / local server), also mirror to the live Cloudflare Worker so all platforms stay consistent
      if (isSelfHostedBackend() && opts.mirrorRemoteWorker !== false) {
        try {
          var cfMirror = await fetchRemoteWorkerApi(
            '/api/admin/workbook/' + encodeURIComponent(domain),
            {
              method: 'PUT',
              headers: makeSyncHeaders(),
              body: JSON.stringify({ sheets: serverSheets })
            },
            { timeoutMs: workerTimeoutMs }
          );
          var cfData = cfMirror && cfMirror.parsed ? cfMirror.parsed.data : null;
          if (cfMirror && cfMirror.ok && cfData && cfData.success) {
            cfOk = true;
            cfHost = cfMirror.base || cfHost;
            if (cfData.updatedAt) stamp = String(cfData.updatedAt);
            if (cfData.githubSync) {
              rawData.githubSync = cfData.githubSync;
              ghOk = Boolean(cfData.githubSync.ok);
              ghErr = ghOk ? '' : String(cfData.githubSync.error || 'GitHub commit failed on Cloudflare Worker.');
            }
          } else {
            cfOk = false;
            var cfStatus = cfMirror && cfMirror.res ? cfMirror.res.status : 0;
            cfErr =
              (cfData && (cfData.error || cfData.message)) ||
              (cfMirror && cfMirror.parsed && cfMirror.parsed.error) ||
              (cfStatus === 401 || cfStatus === 403
                ? 'Cloudflare admin session expired — sign in on jiede-edu.com or refresh admin session.'
                : 'Live Cloudflare Worker unreachable' + (cfStatus ? ' (HTTP ' + cfStatus + ')' : '') + '.');
            if (!ghOk) ghErr = cfErr;
          }
        } catch (mirrorErr) {
          cfOk = false;
          cfErr = mirrorErr && mirrorErr.message ? mirrorErr.message : 'Live Cloudflare Worker mirror timed out.';
          if (!ghOk) ghErr = cfErr;
        }
      } else if (!isSelfHostedBackend()) {
        cfOk = true;
      }

      if (reconciled.rescuedCount > 0) {
        if (reconciled.rescuedLessonPdfCount > 0) {
          workerDroppedPdfsThisSession[domain] = true;
        }
        stamp = new Date(Math.max(Date.now() + 5000, parseTimestampMs(stamp) + 5000)).toISOString();
        if (!opts.skipFirebaseMirror) {
          var fbRescue = await Promise.race([
            mirrorWorkbookToFirebaseCloud(domain, serverSheets, stamp).catch(function () { return { ok: false }; }),
            new Promise(function (resolve) { setTimeout(function () { resolve({ ok: false }); }, 10000); })
          ]);
          if (fbRescue && fbRescue.ok) {
            fbMirroredOk = true;
            stamp = String(fbRescue.updatedAt || stamp);
          }
        }
      }

      persistSyncedSnapshot(domain, serverSheets, stamp, ghOk, fbMirroredOk);
      dispatchContentChange(domain, serverSheets, stamp);
      if (domain === 'lessons' && rawData.lessonCatalog) {
        try {
          if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
            window.dispatchEvent(
              new CustomEvent('linguapath-catalog-synced', {
                detail: { lessonCatalog: rawData.lessonCatalog }
              })
            );
          }
        } catch (_) {}
      }

      return {
        syncedToServer: cfOk,
        firebaseSynced: fbMirroredOk,
        githubSynced: ghOk,
        sheets: serverSheets,
        updatedAt: stamp,
        counts: rawData.counts || {},
        lessonCatalog: rawData.lessonCatalog || null,
        excelSynced: Boolean(rawData.excelSynced),
        githubSync: rawData.githubSync || { ok: ghOk, error: ghErr },
        healedMediaCount: Number(rawData.healedMediaCount || 0),
        unsyncedMedia: Array.isArray(rawData.unsyncedMedia) ? rawData.unsyncedMedia : [],
        rescuedPdfCount: Number(reconciled.rescuedLessonPdfCount || 0),
        platforms: {
          firebase: {
            ok: fbMirroredOk,
            needsGoogleAuth: fbNeedsGoogleAuth,
            error: fbMirroredOk ? '' : fbPrimaryError || 'Firebase Cloud sync failed.'
          },
          cloudflare: {
            ok: cfOk,
            host: cfHost,
            error: cfOk ? '' : cfErr || 'Cloudflare Worker sync failed.'
          },
          github: {
            ok: ghOk,
            error: ghOk ? '' : ghErr
          }
        }
      };
    };

    var authRejected401 = false;

    // 2. Push to Cloudflare D1 + GitHub Excel via Admin API when reachable
    if (hasBackend() && token) {
      try {
        var adminAttempt = await fetchApiWithFailover(
          '/api/admin/workbook/' + encodeURIComponent(domain),
          {
            method: 'PUT',
            headers: makeSyncHeaders(),
            body: JSON.stringify({ sheets: normalized })
          },
          { retries: workerRetries, timeoutMs: workerTimeoutMs }
        );
        var res = adminAttempt.res;
        var parsedAdmin = adminAttempt.parsed;
        var data = parsedAdmin.data || {};
        if (res.ok && data && data.success) {
          return await buildSuccessResult(data, adminAttempt.base);
        }
        if (res && (res.status === 401 || res.status === 403)) {
          authRejected401 = true;
          lastServerError =
            (data && (data.error || data.message)) ||
            'Admin session expired on Cloudflare (HTTP ' + res.status + '). Please sign out and sign in again.';
        } else if (parsedAdmin.error) {
          lastServerError = String(parsedAdmin.error);
        }
      } catch (err) {
        lastServerError = err && err.message ? err.message : lastServerError;
      }
    }

    // 3. Direct database sync endpoint fallback (skip if 401/403 auth failure or network already timed out after Firebase succeeded)
    var isBlockedNetworkErr = /load failed|failed to fetch|networkerror|timeout|timed out|abort/i.test(
      String(lastServerError || '')
    );
    if (hasBackend() && token && !authRejected401 && !(fbPrimaryOk && isBlockedNetworkErr)) {
      try {
        var syncAttempt = await fetchApiWithFailover(
          '/api/database/sync',
          {
            method: 'POST',
            headers: makeSyncHeaders(),
            body: JSON.stringify({ domain: domain, sheets: normalized })
          },
          { retries: 0, timeoutMs: Math.min(workerTimeoutMs, 20000) }
        );
        var syncRes = syncAttempt.res;
        var parsedSync = syncAttempt.parsed;
        var syncData = parsedSync.data || {};
        if (syncRes.ok && syncData && syncData.success) {
          return await buildSuccessResult(syncData, syncAttempt.base);
        }
        if (syncRes && (syncRes.status === 401 || syncRes.status === 403)) {
          authRejected401 = true;
          lastServerError =
            (syncData && (syncData.error || syncData.message)) ||
            'Admin session expired on Cloudflare (HTTP ' + syncRes.status + '). Please sign out and sign in again.';
        } else if (parsedSync.error) {
          lastServerError = String(parsedSync.error);
        }
      } catch (err) {
        lastServerError = err && err.message ? err.message : lastServerError;
      }
    }

    var cfFailReason =
      lastServerError ||
      (!token
        ? 'Admin sign-in token missing — sign in again to sync Cloudflare & GitHub.'
        : 'Could not reach Cloudflare Worker.');

    var failedPlatforms = {
      firebase: {
        ok: fbPrimaryOk,
        needsGoogleAuth: fbNeedsGoogleAuth,
        error: fbPrimaryOk ? '' : fbPrimaryError || 'Firebase Cloud sync failed.'
      },
      cloudflare: {
        ok: false,
        error: cfFailReason
      },
      github: {
        ok: false,
        error: cfFailReason
      }
    };

    // 4. Partial Non-VPN Success when Firebase Cloud Primary already published the update
    if (fbPrimaryOk) {
      return {
        syncedToServer: false,
        firebaseSynced: true,
        githubSynced: false,
        source: 'firebase-cloud',
        sheets: normalized,
        updatedAt: fbPrimaryStamp,
        syncReason: authRejected401 ? 'auth-expired' : 'firebase-cloud-relay',
        workerError: cfFailReason,
        platforms: failedPlatforms
      };
    }

    // 5. Prompt Admin Google verification for Firebase Cloud Sync when Worker is unreachable
    if (fbNeedsGoogleAuth) {
      return {
        syncedToServer: false,
        firebaseSynced: false,
        githubSynced: false,
        needsGoogleAuth: true,
        syncReason: 'firebase-auth-required',
        error:
          fbPrimaryError ||
          'Sign in with Google (syndkyaw@gmail.com) once to enable Firebase Cloud Sync.',
        workerError: cfFailReason,
        platforms: failedPlatforms
      };
    }

    if (!hasBackend()) {
      return {
        syncedToServer: false,
        firebaseSynced: false,
        githubSynced: false,
        syncReason: 'static-host',
        error:
          'Saved to your browser draft on GitHub Pages. Sign in with Google (syndkyaw@gmail.com) for Firebase Cloud Sync or connect a Cloudflare Worker URL.',
        platforms: failedPlatforms
      };
    }

    return {
      syncedToServer: false,
      firebaseSynced: false,
      githubSynced: false,
      syncReason: authRejected401 ? 'auth-expired' : lastServerError ? 'server-error' : (token ? 'server-error' : 'auth-required'),
      error:
        cfFailReason ||
        fbPrimaryError ||
        (token
          ? 'Could not sync with Cloudflare Worker or Firebase Cloud.'
          : 'Sign in as Admin to sync live edits to database & Excel.'),
      platforms: failedPlatforms
    };
    } finally {
      domainActiveSaves[domain] = Math.max(0, (domainActiveSaves[domain] || 1) - 1);
    }
  }

  var PUB_CACHE_KEYS = {
    lessons: 'linguapath_pub_cache_lessons_v2',
    stories: 'linguapath_pub_cache_stories_v2',
    reels: 'linguapath_pub_cache_reels_v2'
  };
  var memoryPublishedCache = {};
  var inFlightStaticLoads = {};
  var inFlightBgRefresh = {};
  var lastBgRefreshAt = {};
  var domainWriteGen = {};
  var domainActiveSaves = {};
  var domainLastLocalSaveMs = {};
  var workerDroppedPdfsThisSession = {};
  var lastForwardSyncAt = {};

  function bumpDomainWriteGen(domain, markLocalSave) {
    domainWriteGen[domain] = (domainWriteGen[domain] || 0) + 1;
    if (markLocalSave) {
      domainLastLocalSaveMs[domain] = Date.now();
    }
    return domainWriteGen[domain];
  }

  function triggerAdminForwardSyncToD1IfNeeded(domain, sheets) {
    if (!sheets || !hasBackend()) return;
    if (workerDroppedPdfsThisSession[domain]) return;
    if (domainActiveSaves[domain] > 0) return;
    var now = Date.now();
    if (lastForwardSyncAt[domain] && now - lastForwardSyncAt[domain] < 60000) return;
    lastForwardSyncAt[domain] = now;
    void (async function () {
      try {
        var token = await getAuthBearerToken();
        if (!token) return;
        await autoSyncToServerIfPossible(domain, sheets, false);
      } catch (_) {}
    })();
  }

  function computeSheetsFingerprint(sheets) {
    try {
      return JSON.stringify(sheets || {});
    } catch (_) {
      return '';
    }
  }

  function readPublishedCache(domain) {
    if (memoryPublishedCache[domain] && memoryPublishedCache[domain].sheets) {
      if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(memoryPublishedCache[domain].sheets)) {
        delete memoryPublishedCache[domain];
      } else {
        return memoryPublishedCache[domain];
      }
    }
    var key = PUB_CACHE_KEYS[domain];
    if (!key) return null;
    try {
      if (!global.localStorage) return null;
      var raw = global.localStorage.getItem(key);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.sheets || typeof parsed.sheets !== 'object') return null;
      if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(parsed.sheets)) {
        global.localStorage.removeItem(key);
        return null;
      }
      var normalized = {
        sheets: normalizeSheetsForDomain(domain, parsed.sheets),
        source: String(parsed.source || 'json'),
        updatedAt: String(parsed.updatedAt || ''),
        cachedAt: Number(parsed.cachedAt) || 0,
        githubSynced: Boolean(parsed.githubSynced !== false)
      };
      memoryPublishedCache[domain] = normalized;
      return normalized;
    } catch (_) {
      return null;
    }
  }

  function evictNonCriticalLocalCaches(exceptKey) {
    try {
      if (!global.localStorage) return 0;
      var removed = 0;
      Object.keys(PUB_CACHE_KEYS).forEach(function (d) {
        var k = PUB_CACHE_KEYS[d];
        if (k && k !== exceptKey && global.localStorage.getItem(k) !== null) {
          global.localStorage.removeItem(k);
          removed++;
        }
      });
      // Also prune legacy bulky pricing/active-lesson caches if still present alongside v2/v3 stores
      ['linguapath_custom_lessons'].forEach(function (lk) {
        if (lk !== exceptKey && global.localStorage.getItem(lk) !== null) {
          global.localStorage.removeItem(lk);
          removed++;
        }
      });
      return removed;
    } catch (_) {
      return 0;
    }
  }

  function writePublishedCache(domain, payload) {
    if (!payload || !payload.sheets) return;
    var entry = {
      sheets: normalizeSheetsForDomain(domain, payload.sheets),
      source: String(payload.source || 'json'),
      updatedAt: String(payload.updatedAt || ''),
      cachedAt: Date.now(),
      githubSynced: Boolean(payload.githubSynced !== false)
    };
    memoryPublishedCache[domain] = entry;
    var key = PUB_CACHE_KEYS[domain];
    if (!key) return;
    try {
      if (global.localStorage) {
        var serialized = JSON.stringify(entry);
        // Keep browser localStorage lean on 5 MB iPad WebKit origins so auth & session state never hit QuotaExceededError
        if (serialized.length < 450000) {
          try {
            global.localStorage.setItem(key, serialized);
          } catch (_) {
            // Evict other non-critical caches (never touch auth keys) and retry once
            evictNonCriticalLocalCaches(key);
            try {
              global.localStorage.setItem(key, serialized);
            } catch (_) {}
          }
        } else {
          // Remove stale oversized entry if payload grew past safe mobile ceiling (kept in memoryPublishedCache)
          global.localStorage.removeItem(key);
        }
      }
    } catch (_) {}
  }

  function clearPublishedCache(domain) {
    delete memoryPublishedCache[domain];
    delete lastBgRefreshAt[domain];
    var key = PUB_CACHE_KEYS[domain];
    if (!key) return;
    try {
      if (global.localStorage) global.localStorage.removeItem(key);
    } catch (_) {}
  }

  // Fast JSON-first static loader (~2–13 KB, zero 862 KB SheetJS required on normal page loads!)
  // Falls back to GitHub Pages / GitHub Raw JSON and lazy SheetJS .xlsx only if same-origin JSON fails.
  async function fetchBestStaticExcelCandidate(domain, options) {
    var meta = WORKBOOK_META[domain];
    var forceFresh = Boolean(options && options.forceFresh);
    var compareGitHubRaw = Boolean(options && options.compareGitHubRaw);
    var fetchCacheMode = forceFresh ? 'no-store' : 'no-cache';
    var tsQuery = '?t=' + Date.now();
    var suffix = forceFresh ? tsQuery : '';

    var jsonCandidates = [
      { url: meta.jsonPath + suffix, originType: 'same-origin' },
      { url: GITHUB_RAW_BASE_URL + '/' + meta.jsonPath + (forceFresh || compareGitHubRaw ? tsQuery : ''), originType: 'github-raw' },
      { url: GITHUB_PUBLIC_BASE_URL + '/' + meta.jsonPath + suffix, originType: 'github-pages' }
    ];

    if (forceFresh || compareGitHubRaw) {
      // Compare same-origin CDN vs live GitHub raw in parallel and always pick the strictly newest timestamp.
      // This ensures non-VPN devices (where workers.dev may be blocked) detect new GitHub commits within seconds.
      var freshResults = await Promise.all(
        [jsonCandidates[0], jsonCandidates[1]].map(async function (entry) {
          try {
            var res = await fetchWithRetry(entry.url, { cache: 'no-store' }, { retries: 0, timeoutMs: 3200 });
            if (res && res.ok) {
              var data = await res.json().catch(function () { return null; });
              if (data && data.sheets && typeof data.sheets === 'object') {
                var normFresh = normalizeSheetsForDomain(domain, data.sheets);
                if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(normFresh)) {
                  if (entry.originType !== 'same-origin') corruptedRemoteLessonsDetected = true;
                  return null;
                }
                var tsStr = String(data.updatedAt || '');
                return {
                  sheets: normFresh,
                  source: 'json',
                  sourceOrigin: String(data.sourceOrigin || ''),
                  updatedAt: tsStr,
                  hasMetaTimestamp: Boolean(tsStr),
                  originType: entry.originType
                };
              }
            }
          } catch (_) {}
          return null;
        })
      );
      var bestFresh = null;
      for (var fi = 0; fi < freshResults.length; fi++) {
        var cand = freshResults[fi];
        if (!cand) continue;
        if (!bestFresh || parseTimestampMs(cand.updatedAt) > parseTimestampMs(bestFresh.updatedAt)) {
          bestFresh = cand;
        }
      }
      if (bestFresh) return bestFresh;
    }

    var seenJson = {};
    for (var ji = 0; ji < jsonCandidates.length; ji++) {
      var entry = jsonCandidates[ji];
      if (seenJson[entry.url]) continue;
      seenJson[entry.url] = true;
      try {
        var jsonRes = await fetchWithRetry(entry.url, { cache: fetchCacheMode }, { retries: 0, timeoutMs: 2500 });
        if (jsonRes && jsonRes.ok) {
          var jsonData = await jsonRes.json().catch(function () { return null; });
          if (jsonData && jsonData.sheets && typeof jsonData.sheets === 'object') {
            var normJson = normalizeSheetsForDomain(domain, jsonData.sheets);
            if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(normJson)) {
              if (entry.originType !== 'same-origin') corruptedRemoteLessonsDetected = true;
              continue;
            }
            var jsonUpdatedAt = String(jsonData.updatedAt || '');
            return {
              sheets: normJson,
              source: 'json',
              sourceOrigin: String(jsonData.sourceOrigin || ''),
              updatedAt: jsonUpdatedAt,
              hasMetaTimestamp: Boolean(jsonUpdatedAt),
              originType: entry.originType
            };
          }
        }
      } catch (_) {}
    }

    // Fallback ONLY if JSON mirrors were unreachable: lazy-load SheetJS and parse .xlsx
    var xlsxMod = await ensureXlsxLoaded().catch(function () { return null; });
    if (xlsxMod) {
      var xlsxCandidates = [
        { url: meta.xlsxPath + suffix, originType: 'same-origin' },
        { url: GITHUB_PUBLIC_BASE_URL + '/' + meta.xlsxPath + suffix, originType: 'github-pages' },
        { url: GITHUB_RAW_BASE_URL + '/' + meta.xlsxPath + suffix, originType: 'github-raw' }
      ];
      var seenXlsx = {};
      for (var xi = 0; xi < xlsxCandidates.length; xi++) {
        var xEntry = xlsxCandidates[xi];
        if (seenXlsx[xEntry.url]) continue;
        seenXlsx[xEntry.url] = true;
        try {
          var xlsxRes = await fetchWithRetry(xEntry.url, { cache: fetchCacheMode }, { retries: 0, timeoutMs: 3500 });
          if (xlsxRes && xlsxRes.ok) {
            var buf = await xlsxRes.arrayBuffer();
            if (buf && buf.byteLength > 0) {
              var parsedInfo = parseXlsxBufferWithMeta(domain, buf);
              if (parsedInfo.hasValidSheet) {
                var normXlsx = normalizeSheetsForDomain(domain, parsedInfo.sheets);
                if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(normXlsx)) {
                  continue;
                }
                return {
                  sheets: normXlsx,
                  source: 'xlsx',
                  updatedAt: parsedInfo.updatedAt || '',
                  hasMetaTimestamp: Boolean(parsedInfo.updatedAt),
                  originType: xEntry.originType
                };
              }
            }
          }
        } catch (_) {}
      }
    }

    return null;
  }

  async function fetchCloudflareD1Candidate(domain, timeoutMs) {
    await ensureWorkerBaseResolved(800);
    if (!hasBackend()) return null;
    try {
      var attempt = await fetchApiWithFailover(
        '/api/database/bundle?domain=' + encodeURIComponent(domain) + '&t=' + Date.now(),
        { cache: 'no-store' },
        { retries: 0, timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : 4500 }
      );
      var d1Res = attempt.res;
      var parsedD1 = attempt.parsed;
      var d1Data = parsedD1.data;
      if (d1Res.ok && d1Data && d1Data.success && d1Data.sheets && typeof d1Data.sheets === 'object') {
        var normD1 = normalizeSheetsForDomain(domain, d1Data.sheets);
        if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(normD1)) {
          corruptedRemoteLessonsDetected = true;
          return null;
        }
        return {
          sheets: normD1,
          source: 'cloudflare-d1',
          sourceOrigin: String(d1Data.sourceOrigin || (d1Data.updatedAt ? 'admin-d1' : 'd1-seed')),
          database: d1Data.database || 'edu-hub-db',
          updatedAt: String(d1Data.updatedAt || '')
        };
      }
    } catch (_) {}
    return null;
  }

  function inspectExplicitLessonPdfs(sheetsObj) {
    var result = { explicitLessonCount: 0, totalPdfCount: 0, maxLessonUpdatedMs: 0 };
    if (!sheetsObj || !Array.isArray(sheetsObj.Lessons)) return result;
    for (var i = 0; i < sheetsObj.Lessons.length; i++) {
      var l = sheetsObj.Lessons[i];
      if (!l || typeof l !== 'object') continue;
      var rowMs = parseTimestampMs(l.updatedAt || l.updated_at);
      if (rowMs > result.maxLessonUpdatedMs) result.maxLessonUpdatedMs = rowMs;
      var raw = String(l.pdfsJson || l.pdfs_json || '').trim();
      if (!raw) continue;
      try {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          var valid = arr.filter(function (x) {
            return x && typeof x === 'object' && String(x.url || x.pdfUrl || '').trim();
          });
          if (valid.length > 0) {
            result.explicitLessonCount += 1;
            result.totalPdfCount += valid.length;
          }
        }
      } catch (_) {}
    }
    return result;
  }

  function pickNewestCandidate(domain, staticCand, d1Cand, fbCand) {
    var SYNC_TOLERANCE_MS = 2000;
    var staticMs = staticCand ? parseTimestampMs(staticCand.updatedAt) : 0;
    var d1Ms = d1Cand ? parseTimestampMs(d1Cand.updatedAt) : 0;
    var fbMs = fbCand ? parseTimestampMs(fbCand.updatedAt) : 0;
    var fbUpdatedAt = fbCand ? String(fbCand.updatedAt || '') : '';
    var staticUpdatedAt = staticCand ? String(staticCand.updatedAt || '') : '';
    var d1UpdatedAt = d1Cand ? String(d1Cand.updatedAt || '') : '';

    // 0. Firebase Cloud Primary Priority:
    // - Wins outright when strictly newer than BOTH Cloudflare D1 and GitHub Excel/JSON (by >2s), OR
    // - For lessons: wins outright when Firebase Cloud has explicit multi-PDF data (pdfsJson) that is
    //   completely missing from D1/GitHub (e.g., D1 dropped pdfsJson) or has strictly newer per-lesson edits.
    if (fbCand && fbCand.sheets && fbMs > 0) {
      var newestOtherMs = Math.max(staticMs, d1Ms);
      var fbAheadByTime = newestOtherMs === 0 || fbMs > newestOtherMs + SYNC_TOLERANCE_MS;
      var fbAheadByLessonPdfs = false;
      if (!fbAheadByTime && domain === 'lessons') {
        var fbPdfMeta = inspectExplicitLessonPdfs(fbCand.sheets);
        var d1PdfMeta = d1Cand && d1Cand.sheets ? inspectExplicitLessonPdfs(d1Cand.sheets) : null;
        var staticPdfMeta = staticCand && staticCand.sheets ? inspectExplicitLessonPdfs(staticCand.sheets) : null;
        var otherExplicitLessons = Math.max(
          d1PdfMeta ? d1PdfMeta.explicitLessonCount : 0,
          staticPdfMeta ? staticPdfMeta.explicitLessonCount : 0
        );
        var otherMaxRowMs = Math.max(
          d1PdfMeta ? d1PdfMeta.maxLessonUpdatedMs : 0,
          staticPdfMeta ? staticPdfMeta.maxLessonUpdatedMs : 0
        );
        if (fbPdfMeta.explicitLessonCount > 0 && otherExplicitLessons === 0) {
          fbAheadByLessonPdfs = true;
        } else if (fbPdfMeta.maxLessonUpdatedMs > 0 && fbPdfMeta.maxLessonUpdatedMs > otherMaxRowMs + SYNC_TOLERANCE_MS) {
          fbAheadByLessonPdfs = true;
        }
      }
      if (fbAheadByTime || fbAheadByLessonPdfs) {
        var effectiveFbStamp =
          fbAheadByLessonPdfs && newestOtherMs >= fbMs
            ? new Date(newestOtherMs + 1000).toISOString()
            : fbUpdatedAt;
        setDataSourceStatus(domain, 'firebase-cloud-ahead', 'firebase-cloud', {
          updatedAt: effectiveFbStamp,
          excelUpdatedAt: staticUpdatedAt,
          d1UpdatedAt: d1UpdatedAt,
          firebaseUpdatedAt: fbUpdatedAt,
          excelHasMeta: Boolean(staticCand && staticCand.hasMetaTimestamp),
          githubSynced: false
        });
        return {
          sheets: fbCand.sheets,
          source: 'firebase-cloud',
          database: 'firebase-cloud',
          updatedAt: effectiveFbStamp,
          excelUpdatedAt: staticUpdatedAt,
          d1UpdatedAt: d1UpdatedAt,
          firebaseUpdatedAt: fbUpdatedAt,
          githubSynced: false,
          needsD1ForwardSync: Boolean(d1Cand || staticCand)
        };
      }
    }

    var withFirebaseMediaBackfill = function (sheetsObj) {
      if (!fbCand || !fbCand.sheets || !sheetsObj) return sheetsObj;
      return reconcileExerciseMediaFields(sheetsObj, fbCand.sheets, {
        allowBonusBackfill: false,
        preferAuthoritativeDonorPdfs: false
      }).sheets;
    };

    if (staticCand && d1Cand) {
      var staticHasMeta = Boolean(staticCand.hasMetaTimestamp && staticMs > 0);
      var d1IsAhead = (d1Ms > 0 && d1Ms > staticMs + SYNC_TOLERANCE_MS) || (d1Ms > 0 && !staticHasMeta);

      // 1. Live Cloudflare DB is strictly ahead of GitHub Excel/JSON -> Cloudflare DB wins
      if (d1IsAhead) {
        setDataSourceStatus(domain, 'cloudflare-d1-ahead', d1Cand.database || 'edu-hub-db', {
          updatedAt: d1Cand.updatedAt,
          excelUpdatedAt: staticUpdatedAt,
          d1UpdatedAt: d1UpdatedAt,
          firebaseUpdatedAt: fbUpdatedAt,
          excelHasMeta: staticHasMeta,
          githubSynced: false
        });
        return {
          sheets: withFirebaseMediaBackfill(d1Cand.sheets),
          source: 'cloudflare-d1',
          database: d1Cand.database || 'edu-hub-db',
          updatedAt: d1Cand.updatedAt,
          excelUpdatedAt: staticUpdatedAt,
          d1UpdatedAt: d1UpdatedAt,
          firebaseUpdatedAt: fbUpdatedAt,
          githubSynced: false
        };
      }

      // 2. Both Cloudflare DB and GitHub Excel/JSON match within tolerance -> True Synced
      var trulySynced = d1Ms > 0 && staticMs > 0 && Math.abs(staticMs - d1Ms) <= SYNC_TOLERANCE_MS;
      if (trulySynced) {
        setDataSourceStatus(domain, 'cloudflare-d1', d1Cand.database || 'edu-hub-db', {
          updatedAt: d1Cand.updatedAt || staticCand.updatedAt,
          excelUpdatedAt: staticUpdatedAt,
          d1UpdatedAt: d1UpdatedAt,
          firebaseUpdatedAt: fbUpdatedAt,
          excelHasMeta: staticHasMeta,
          githubSynced: true
        });
        return {
          sheets: withFirebaseMediaBackfill(d1Cand.sheets),
          source: 'cloudflare-d1',
          database: d1Cand.database || 'edu-hub-db',
          updatedAt: d1Cand.updatedAt || staticCand.updatedAt,
          excelUpdatedAt: staticUpdatedAt,
          d1UpdatedAt: d1UpdatedAt,
          firebaseUpdatedAt: fbUpdatedAt,
          githubSynced: true
        };
      }

      // 3. GitHub Excel/JSON timestamp is newer than Cloudflare DB by >5s -> Newest timestamp wins
      var staticIsAhead = staticHasMeta && (d1Ms === 0 || staticMs > d1Ms + SYNC_TOLERANCE_MS);
      if (staticIsAhead) {
        setDataSourceStatus(domain, 'excel-ahead', d1Cand.database || 'edu-hub-db', {
          updatedAt: staticCand.updatedAt,
          excelUpdatedAt: staticUpdatedAt,
          d1UpdatedAt: d1UpdatedAt,
          firebaseUpdatedAt: fbUpdatedAt,
          excelHasMeta: staticHasMeta,
          githubSynced: false
        });
        return {
          sheets: withFirebaseMediaBackfill(staticCand.sheets),
          source: 'excel-ahead',
          database: d1Cand.database || 'edu-hub-db',
          updatedAt: staticCand.updatedAt,
          excelUpdatedAt: staticUpdatedAt,
          d1UpdatedAt: d1UpdatedAt,
          firebaseUpdatedAt: fbUpdatedAt,
          githubSynced: false
        };
      }

      // Fallback when neither has a reliable timestamp: prefer live Cloudflare DB
      setDataSourceStatus(domain, d1Ms > 0 ? 'cloudflare-d1' : staticCand.source, d1Cand.database || 'edu-hub-db', {
        updatedAt: d1Cand.updatedAt || staticCand.updatedAt,
        excelUpdatedAt: staticUpdatedAt,
        d1UpdatedAt: d1UpdatedAt,
        firebaseUpdatedAt: fbUpdatedAt,
        excelHasMeta: staticHasMeta,
        githubSynced: Boolean(d1Ms > 0 && staticMs > 0)
      });
      return {
        sheets: withFirebaseMediaBackfill(d1Cand.sheets || staticCand.sheets),
        source: d1Ms > 0 ? 'cloudflare-d1' : staticCand.source,
        updatedAt: d1Cand.updatedAt || staticCand.updatedAt,
        excelUpdatedAt: staticUpdatedAt,
        d1UpdatedAt: d1UpdatedAt,
        firebaseUpdatedAt: fbUpdatedAt,
        githubSynced: Boolean(d1Ms > 0 && staticMs > 0)
      };
    }

    if (staticCand) {
      setDataSourceStatus(domain, staticCand.source === 'json' ? 'json' : 'excel', 'json-mirror', {
        updatedAt: staticCand.updatedAt,
        excelUpdatedAt: staticUpdatedAt,
        d1UpdatedAt: '',
        firebaseUpdatedAt: fbUpdatedAt,
        excelHasMeta: Boolean(staticCand.hasMetaTimestamp),
        githubSynced: true
      });
      return {
        sheets: withFirebaseMediaBackfill(staticCand.sheets),
        source: staticCand.source,
        updatedAt: staticCand.updatedAt,
        excelUpdatedAt: staticUpdatedAt,
        d1UpdatedAt: '',
        firebaseUpdatedAt: fbUpdatedAt,
        githubSynced: true
      };
    }

    if (d1Cand) {
      setDataSourceStatus(domain, 'cloudflare-d1-fallback', d1Cand.database || 'edu-hub-db', {
        updatedAt: d1Cand.updatedAt,
        excelUpdatedAt: '',
        d1UpdatedAt: d1UpdatedAt,
        firebaseUpdatedAt: fbUpdatedAt,
        excelHasMeta: false,
        githubSynced: false
      });
      return {
        sheets: withFirebaseMediaBackfill(d1Cand.sheets),
        source: 'cloudflare-d1',
        database: d1Cand.database || 'edu-hub-db',
        updatedAt: d1Cand.updatedAt,
        excelUpdatedAt: '',
        d1UpdatedAt: d1UpdatedAt,
        firebaseUpdatedAt: fbUpdatedAt,
        githubSynced: false
      };
    }

    if (fbCand && fbCand.sheets) {
      setDataSourceStatus(domain, 'firebase-cloud', 'firebase-cloud', {
        updatedAt: fbUpdatedAt,
        excelUpdatedAt: '',
        d1UpdatedAt: '',
        firebaseUpdatedAt: fbUpdatedAt,
        excelHasMeta: false,
        githubSynced: false
      });
      return {
        sheets: fbCand.sheets,
        source: 'firebase-cloud',
        database: 'firebase-cloud',
        updatedAt: fbUpdatedAt,
        excelUpdatedAt: '',
        d1UpdatedAt: '',
        firebaseUpdatedAt: fbUpdatedAt,
        githubSynced: false
      };
    }

    return null;
  }

  var loadedDomains = {};
  var firebaseLiveUnsubs = {};

  function ensureFirebaseLiveSubscription(domain) {
    if (firebaseLiveUnsubs[domain]) return;
    if (
      !global.LinguaAuth ||
      typeof global.LinguaAuth.subscribeContentWorkbookFromFirestore !== 'function'
    ) {
      return;
    }
    try {
      firebaseLiveUnsubs[domain] = global.LinguaAuth.subscribeContentWorkbookFromFirestore(
        domain,
        function (payload) {
          if (!payload || !payload.sheets) return;
          // Ignore snapshot echoes while an Admin save is actively in flight
          if (domainActiveSaves[domain] > 0) return;
          var normalized = normalizeSheetsForDomain(domain, payload.sheets);
          if (domain === 'lessons' && isCorruptedSeedFallbackLessonsSheets(normalized)) {
            corruptedRemoteLessonsDetected = true;
            return;
          }
          var incomingStamp = String(payload.updatedAt || '');
          var incomingMs = parseTimestampMs(incomingStamp);

          // Protect strictly newer local Admin drafts from being overwritten by delayed echoes
          var currentDraft = readDraft(domain);
          var draftMs = currentDraft ? parseTimestampMs(currentDraft.updatedAt) : 0;
          if (currentDraft && draftMs > incomingMs && (currentDraft.pendingSync || Date.now() - (domainLastLocalSaveMs[domain] || 0) < 30000)) {
            return;
          }

          var currentPub = readPublishedCache(domain);
          var curMs = parseTimestampMs(currentPub && currentPub.updatedAt);
          var curFp = computeSheetsFingerprint(currentPub && currentPub.sheets);
          var nextFp = computeSheetsFingerprint(normalized);
          if (curMs > 0 && incomingMs > 0 && incomingMs < curMs) {
            return;
          }
          // Ignore equal-timestamp echoes right after a local save if they differ (e.g. pre-rescue echo)
          if (
            curMs > 0 &&
            incomingMs > 0 &&
            incomingMs === curMs &&
            nextFp !== curFp &&
            Date.now() - (domainLastLocalSaveMs[domain] || 0) < 15000
          ) {
            return;
          }

          setDataSourceStatus(domain, 'firebase-cloud', 'firebase-cloud', {
            updatedAt: incomingStamp,
            firebaseUpdatedAt: incomingStamp,
            githubSynced: Boolean(currentPub && currentPub.githubSynced && curFp === nextFp)
          });
          writePublishedCache(domain, {
            sheets: normalized,
            source: 'firebase-cloud',
            updatedAt: incomingStamp,
            githubSynced: Boolean(currentPub && currentPub.githubSynced && curFp === nextFp)
          });

          if ((incomingMs > curMs) || (nextFp && nextFp !== curFp)) {
            dispatchContentChange(domain, normalized, incomingStamp);
          }
        }
      );
    } catch (_) {}
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('linguapath-firebase-ready', function () {
      Object.keys(loadedDomains).forEach(function (d) {
        ensureFirebaseLiveSubscription(d);
        if (domainActiveSaves[d] > 0) return;
        var cur = readPublishedCache(d);
        void refreshDomainInBackground(d, cur, { force: true, alsoCheckStatic: false, compareGitHubRaw: false });
      });
    });
  }

  // Silent non-blocking Stale-While-Revalidate background refresh:
  // Checks Firebase Cloud Primary, fresh static JSON/GitHub Raw, AND Cloudflare D1 in parallel,
  // and emits linguapath-content-change ONLY when strictly newer/changed data arrives.
  function refreshDomainInBackground(domain, displayedEntry, options) {
    ensureFirebaseLiveSubscription(domain);
    if (domainActiveSaves[domain] > 0) {
      return Promise.resolve(null);
    }
    var force = Boolean(options && options.force);
    var alsoCheckStatic = options && options.alsoCheckStatic !== undefined ? Boolean(options.alsoCheckStatic) : true;
    var compareGitHubRaw =
      options && options.compareGitHubRaw !== undefined ? Boolean(options.compareGitHubRaw) : alsoCheckStatic;
    var now = Date.now();
    if (!force && inFlightBgRefresh[domain]) return inFlightBgRefresh[domain];
    if (!force && lastBgRefreshAt[domain] && now - lastBgRefreshAt[domain] < 4000) {
      return Promise.resolve(null);
    }
    lastBgRefreshAt[domain] = now;

    var startGen = domainWriteGen[domain] || 0;
    var curMs = parseTimestampMs(displayedEntry && displayedEntry.updatedAt);
    var curFp = computeSheetsFingerprint(displayedEntry && displayedEntry.sheets);

    var job = (async function () {
      try {
        var staticPromise = alsoCheckStatic
          ? fetchBestStaticExcelCandidate(domain, { forceFresh: force, compareGitHubRaw: compareGitHubRaw }).catch(function () { return null; })
          : Promise.resolve(
              displayedEntry
                ? {
                    sheets: displayedEntry.sheets,
                    source: displayedEntry.source || 'json',
                    updatedAt: displayedEntry.updatedAt || '',
                    hasMetaTimestamp: Boolean(parseTimestampMs(displayedEntry.updatedAt) > 0)
                  }
                : null
            );
        var d1Promise = fetchCloudflareD1Candidate(domain, 4500).catch(function () { return null; });
        var fbPromise = fetchFirebaseCloudCandidate(domain, { force: force }).catch(function () { return null; });
        var settled = await Promise.all([staticPromise, d1Promise, fbPromise]);

        // ABORT if an Admin save started or completed while this background refresh was in flight!
        if ((domainWriteGen[domain] || 0) !== startGen || domainActiveSaves[domain] > 0) {
          return null;
        }

        var winner = pickNewestCandidate(domain, settled[0], settled[1], settled[2]);
        if (!winner || !winner.sheets) return null;

        // Re-check live published cache & local draft timestamps RIGHT BEFORE writing to prevent any stale revert
        var livePub = readPublishedCache(domain);
        var livePubMs = parseTimestampMs(livePub && livePub.updatedAt);
        var effectiveCurMs = Math.max(curMs, livePubMs);
        var effectiveCurFp = (livePub && livePub.sheets) ? computeSheetsFingerprint(livePub.sheets) : curFp;

        var currentDraft = readDraft(domain);
        var winnerMs = parseTimestampMs(winner.updatedAt);
        var draftMs = currentDraft ? parseTimestampMs(currentDraft.updatedAt) : 0;
        if (currentDraft && currentDraft.pendingSync && !currentDraft.firebaseSynced) {
          return null;
        }
        if (effectiveCurMs > 0 && winnerMs > 0 && winnerMs < effectiveCurMs) {
          return null;
        }
        if (currentDraft && draftMs > winnerMs && draftMs > 0) {
          return null;
        }
        if (currentDraft && !currentDraft.pendingSync && winnerMs >= draftMs) {
          try {
            if (global.localStorage) global.localStorage.removeItem(DRAFT_KEYS[domain]);
          } catch (_) {}
        }

        writePublishedCache(domain, winner);

        if (winner.needsD1ForwardSync) {
          triggerAdminForwardSyncToD1IfNeeded(domain, winner.sheets);
        }

        if (
          domain === 'lessons' &&
          corruptedRemoteLessonsDetected &&
          !remoteLessonsAutoHealStarted &&
          !isCorruptedSeedFallbackLessonsSheets(winner.sheets)
        ) {
          remoteLessonsAutoHealStarted = true;
          var healStamp = new Date().toISOString();
          void mirrorWorkbookToFirebaseCloud('lessons', winner.sheets, healStamp).catch(function () {});
          void autoSyncToServerIfPossible('lessons', winner.sheets, true).catch(function () {});
        }

        var nextFp = computeSheetsFingerprint(winner.sheets);
        var isStrictlyNewer = winnerMs > 0 && winnerMs > effectiveCurMs;
        var changedWithoutTimestamp = (!effectiveCurMs && nextFp && nextFp !== effectiveCurFp);
        if (isStrictlyNewer || changedWithoutTimestamp || (winnerMs >= effectiveCurMs && nextFp && nextFp !== effectiveCurFp)) {
          dispatchContentChange(domain, winner.sheets, winner.updatedAt);
        }
        return winner;
      } catch (_) {
        return null;
      }
    })().finally(function () {
      if (inFlightBgRefresh[domain] === job) {
        delete inFlightBgRefresh[domain];
      }
    });

    inFlightBgRefresh[domain] = job;
    return job;
  }

  async function loadRepositoryWorkbook(domain, options) {
    var meta = WORKBOOK_META[domain];
    if (!meta) throw new Error('Unknown content domain: ' + domain);
    var forceNetwork = Boolean(options && options.forceNetwork);
    ensureFirebaseLiveSubscription(domain);

    // 1. Force refresh (e.g. explicit Admin Refresh button): race Firebase Cloud Primary + static JSON + D1 in parallel
    if (forceNetwork) {
      var settledForce = await Promise.all([
        fetchBestStaticExcelCandidate(domain, { forceFresh: true }).catch(function () { return null; }),
        fetchCloudflareD1Candidate(domain, 4500).catch(function () { return null; }),
        fetchFirebaseCloudCandidate(domain, { force: true }).catch(function () { return null; })
      ]);
      var winnerForce = pickNewestCandidate(domain, settledForce[0], settledForce[1], settledForce[2]);
      if (winnerForce) {
        writePublishedCache(domain, winnerForce);
        if (winnerForce.needsD1ForwardSync) {
          triggerAdminForwardSyncToD1IfNeeded(domain, winnerForce.sheets);
        }
        if (
          domain === 'lessons' &&
          corruptedRemoteLessonsDetected &&
          !isCorruptedSeedFallbackLessonsSheets(winnerForce.sheets)
        ) {
          remoteLessonsAutoHealStarted = true;
          var healForceStamp = new Date().toISOString();
          void mirrorWorkbookToFirebaseCloud('lessons', winnerForce.sheets, healForceStamp).catch(function () {});
          void autoSyncToServerIfPossible('lessons', winnerForce.sheets, true).catch(function () {});
        }
        return winnerForce;
      }
      var fallbackCached = readPublishedCache(domain);
      if (fallbackCached) return fallbackCached;
      return { sheets: createEmptySheets(domain), source: 'empty', updatedAt: '' };
    }

    // 2. INSTANT PATH (0ms): Return localStorage / memory published cache immediately, refresh silently from Firebase Cloud Primary + GitHub + D1
    var cached = readPublishedCache(domain);
    if (cached && cached.sheets && countRowsInSheets(cached.sheets) > 0) {
      setDataSourceStatus(domain, cached.source || 'json', cached.source === 'cloudflare-d1' ? 'edu-hub-db' : cached.source && cached.source.indexOf('firebase-cloud') === 0 ? 'firebase-cloud' : 'json-mirror', {
        updatedAt: cached.updatedAt,
        githubSynced: cached.githubSynced
      });
      void refreshDomainInBackground(domain, cached, { alsoCheckStatic: true, compareGitHubRaw: true });
      return cached;
    }

    // 3. FIRST VISIT FIREBASE-PRIMARY PATH: Fetch Firebase Cloud Primary AND static JSON in parallel (capped at 3.2s for snappy paint)
    if (!inFlightStaticLoads[domain]) {
      inFlightStaticLoads[domain] = (async function () {
        var fbRace = Promise.race([
          fetchFirebaseCloudCandidate(domain, { force: false }).catch(function () { return null; }),
          new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 3200); })
        ]);
        var firstPair = await Promise.all([
          fetchBestStaticExcelCandidate(domain, { forceFresh: false, compareGitHubRaw: true }).catch(function () { return null; }),
          fbRace
        ]);
        var fastWinner = pickNewestCandidate(domain, firstPair[0], null, firstPair[1]);
        if (fastWinner && fastWinner.sheets) {
          writePublishedCache(domain, fastWinner);
          if (fastWinner.needsD1ForwardSync) {
            triggerAdminForwardSyncToD1IfNeeded(domain, fastWinner.sheets);
          }
          void refreshDomainInBackground(domain, fastWinner, { alsoCheckStatic: true, compareGitHubRaw: true });
          return fastWinner;
        }
        // Only await Cloudflare D1 + full Firebase Cloud directly if both fast paths returned empty
        var remotePair = await Promise.all([
          fetchCloudflareD1Candidate(domain, 4500).catch(function () { return null; }),
          fetchFirebaseCloudCandidate(domain, { force: true }).catch(function () { return null; })
        ]);
        var remoteWinner = pickNewestCandidate(domain, null, remotePair[0], remotePair[1]);
        if (remoteWinner) {
          writePublishedCache(domain, remoteWinner);
          if (remoteWinner.needsD1ForwardSync) {
            triggerAdminForwardSyncToD1IfNeeded(domain, remoteWinner.sheets);
          }
          return remoteWinner;
        }
        setDataSourceStatus(domain, 'empty', 'json-mirror', {
          updatedAt: '',
          excelUpdatedAt: '',
          d1UpdatedAt: '',
          firebaseUpdatedAt: '',
          excelHasMeta: false,
          githubSynced: false
        });
        return { sheets: createEmptySheets(domain), source: 'empty', updatedAt: '' };
      })().finally(function () {
        delete inFlightStaticLoads[domain];
      });
    }

    return await inFlightStaticLoads[domain];
  }

  async function loadWorkbook(domain, options) {
    loadedDomains[domain] = true;
    var skipDraft = Boolean(options && options.skipDraft);
    var preferDraft = Boolean(options && options.preferDraft);
    var forceNetwork = Boolean(options && options.forceNetwork);
    var draft = !skipDraft ? readDraft(domain) : null;

    if (preferDraft && draft && draft.sheets) {
      return {
        sheets: draft.sheets,
        source: draft.pendingSync ? 'local-draft' : 'cloudflare-d1',
        hasDraft: Boolean(draft.pendingSync),
        updatedAt: draft.updatedAt || '',
        githubSynced: Boolean(draft.githubSynced)
      };
    }

    // Fast path when a recent local draft exists and user is not forcing a network refresh
    if (!forceNetwork && draft && draft.sheets) {
      var cachedPub = readPublishedCache(domain);
      var draftMsFast = parseTimestampMs(draft.updatedAt);
      var pubMsFast = parseTimestampMs(cachedPub && cachedPub.updatedAt);
      if (draft.pendingSync || draftMsFast > pubMsFast) {
        void refreshDomainInBackground(domain, {
          sheets: draft.sheets,
          source: draft.syncedToServer ? 'cloudflare-d1' : 'local-draft',
          updatedAt: draft.updatedAt || ''
        }, { alsoCheckStatic: true });
        return {
          sheets: draft.sheets,
          source: draft.pendingSync ? 'local-draft' : 'cloudflare-d1',
          hasDraft: Boolean(draft.pendingSync),
          updatedAt: draft.updatedAt || '',
          githubSynced: Boolean(draft.githubSynced)
        };
      }
    }

    var repo = await loadRepositoryWorkbook(domain, { forceNetwork: forceNetwork });
    var repoMs = parseTimestampMs(repo && repo.updatedAt);
    var draftMs = draft ? parseTimestampMs(draft.updatedAt) : 0;

    // Pick newest across GitHub JSON/Excel, Cloudflare D1, and recent local save
    // STRICT DRAFT PROTECTION: Unsynced pending Admin drafts are NEVER discarded automatically by a repo push
    if (draft && draft.sheets) {
      if (draft.pendingSync) {
        return {
          sheets: draft.sheets,
          source: 'local-draft',
          hasDraft: true,
          updatedAt: draft.updatedAt || '',
          githubSynced: false
        };
      }
      if (draftMs > repoMs) {
        setDataSourceStatus(
          domain,
          draft.syncedToServer ? 'cloudflare-d1-ahead' : 'local-draft',
          draft.syncedToServer ? 'edu-hub-db' : 'browser-draft',
          { updatedAt: draft.updatedAt, githubSynced: Boolean(draft.githubSynced) }
        );
        return {
          sheets: draft.sheets,
          source: draft.syncedToServer ? 'cloudflare-d1' : 'local-draft',
          hasDraft: Boolean(draft.pendingSync),
          updatedAt: draft.updatedAt || '',
          githubSynced: Boolean(draft.githubSynced)
        };
      }
      if (!draft.pendingSync && repoMs >= draftMs && repo.source !== 'empty') {
        try {
          if (global.localStorage) global.localStorage.removeItem(DRAFT_KEYS[domain]);
        } catch (_) {}
      }
    }

    return {
      sheets: repo.sheets,
      source: repo.source,
      hasDraft: false,
      updatedAt: repo.updatedAt || '',
      githubSynced: Boolean(repo.githubSynced)
    };
  }

  async function saveDomainSheets(domain, partialSheets) {
    domainActiveSaves[domain] = (domainActiveSaves[domain] || 0) + 1;
    bumpDomainWriteGen(domain, true);
    try {
      var current = await loadWorkbook(domain, { preferDraft: true });
      var merged = normalizeSheetsForDomain(domain, current.sheets);
      Object.keys(partialSheets || {}).forEach(function (sheetName) {
        if (Object.prototype.hasOwnProperty.call(merged, sheetName)) {
          merged[sheetName] = cloneArray(partialSheets[sheetName]);
        }
      });
      var savedAt = new Date().toISOString();
      var saved = writeDraft(domain, merged, { pendingSync: true, syncedToServer: false, githubSynced: false, firebaseSynced: false, updatedAt: savedAt });
      var syncRes = await syncDomainToServer(domain, saved, { updatedAt: savedAt });
      if (syncRes.syncedToServer) {
        return {
          success: true,
          sheets: syncRes.sheets || saved,
          updatedAt: syncRes.updatedAt || savedAt,
          hasDraft: false,
          syncedToServer: true,
          firebaseSynced: Boolean(syncRes.firebaseSynced),
          counts: syncRes.counts || {},
          lessonCatalog: syncRes.lessonCatalog || null,
          excelSynced: Boolean(syncRes.excelSynced),
          githubSync: syncRes.githubSync || null,
          healedMediaCount: Number(syncRes.healedMediaCount || 0),
          unsyncedMedia: Array.isArray(syncRes.unsyncedMedia) ? syncRes.unsyncedMedia : [],
          rescuedPdfCount: Number(syncRes.rescuedPdfCount || 0)
        };
      }
      return {
        success: true,
        sheets: syncRes.sheets || saved,
        updatedAt: syncRes.updatedAt || savedAt,
        hasDraft: true,
        syncedToServer: false,
        firebaseSynced: Boolean(syncRes.firebaseSynced),
        needsGoogleAuth: Boolean(syncRes.needsGoogleAuth),
        syncReason: syncRes.syncReason || 'local-only',
        syncError: syncRes.error || '',
        workerError: syncRes.workerError || ''
      };
    } finally {
      domainActiveSaves[domain] = Math.max(0, (domainActiveSaves[domain] || 1) - 1);
    }
  }

  async function importExercisesLocal(params) {
    var target = params && params.target === 'stories' ? 'stories' : 'lessons';
    var mode = (params && params.mode) || 'replace_lesson';
    var selectedLessonId = String((params && params.lessonId) || '').trim();
    var incomingRows = Array.isArray(params && params.rows) ? params.rows : [];
    if (!incomingRows.length && mode !== 'replace_all') {
      throw new Error('No exercise rows provided to import.');
    }

    var current = await loadWorkbook(target, { preferDraft: true });
    var existingExercises = cloneArray(current.sheets.Exercises);
    var cleanIncoming = incomingRows.map(function (r, idx) {
      var resolvedLessonId = firstNonEmptyStr(r.lessonId, r.lesson_id, r.LessonId, r['Lesson ID'], selectedLessonId);
      var exType = (firstNonEmptyStr(r.type, r.Type) || 'multiple-choice').toLowerCase();
      var isTextOnly =
        exType === 'listening' ||
        exType === 'multiple-choice' ||
        exType === 'shared-text-match' ||
        exType === 'fill-blank' ||
        exType === 'pinyin-write' ||
        exType === 'write-hanzi';
      var isSharedBank =
        exType === 'shared-image-match' ||
        exType === 'shared-text-match' ||
        exType === 'listening-shared-image';
      var optA = firstNonEmptyStr(r.optionA, r.OptionA, r['Option A'], r.option_a);
      var explicitAnswer = firstNonEmptyStr(r.answer, r.Answer, r.correctAnswer, r.correct);
      var resolvedAnswer = explicitAnswer || (exType === 'multiple-choice' && optA ? optA : '');
      var rawOrd = Number(r.order || r.order_num || r.Order);
      return {
        lessonId: resolvedLessonId,
        order: Number.isFinite(rawOrd) && rawOrd > 0 ? rawOrd : 0,
        type: exType,
        groupId: isSharedBank ? firstNonEmptyStr(r.groupId, r.group_id, r.GroupId) : '',
        groupTitle: isSharedBank ? firstNonEmptyStr(r.groupTitle, r.group_title, r.GroupTitle) : '',
        pinyin: firstNonEmptyStr(r.pinyin, r.Pinyin, r.pinyinHint, r.pinyin_hint),
        question: firstNonEmptyStr(r.question, r.Question),
        imageUrl: firstNonEmptyStr(r.imageUrl, r.image_url, r.ImageUrl, r['Image URL'], r.questionImage, r.question_image),
        videoUrl: firstNonEmptyStr(r.videoUrl, r.video_url, r.VideoUrl, r.video),
        audioUrl: firstNonEmptyStr(r.audioUrl, r.audio_url, r.AudioUrl, r.audio),
        audioText: firstNonEmptyStr(
          r.audioText,
          r.audio_text,
          r.AudioText,
          r.listeningSentence,
          r.listening_sentence,
          r.audioSentence,
          r['Audio Sentence'],
          r['Listening Sentence']
        ),
        optionA: optA,
        optionB: firstNonEmptyStr(r.optionB, r.OptionB, r['Option B'], r.option_b),
        optionC: firstNonEmptyStr(r.optionC, r.OptionC, r['Option C'], r.option_c),
        optionD: firstNonEmptyStr(r.optionD, r.OptionD, r['Option D'], r.option_d),
        optionE: firstNonEmptyStr(r.optionE, r.OptionE, r['Option E'], r.option_e),
        optionAImage: isTextOnly ? '' : firstNonEmptyStr(r.optionAImage, r.OptionAImage, r['Option A Image'], r.option_a_image),
        optionBImage: isTextOnly ? '' : firstNonEmptyStr(r.optionBImage, r.OptionBImage, r['Option B Image'], r.option_b_image),
        optionCImage: isTextOnly ? '' : firstNonEmptyStr(r.optionCImage, r.OptionCImage, r['Option C Image'], r.option_c_image),
        optionDImage: isTextOnly ? '' : firstNonEmptyStr(r.optionDImage, r.OptionDImage, r['Option D Image'], r.option_d_image),
        optionEImage: isTextOnly ? '' : firstNonEmptyStr(r.optionEImage, r.OptionEImage, r['Option E Image'], r.option_e_image),
        answer: resolvedAnswer,
        explanation: firstNonEmptyStr(r.explanation, r.Explanation)
      };
    });

    // Propagate shared-bank options across sibling rows sharing (lessonId, type, groupId)
    var sharedBankMap = {};
    cleanIncoming.forEach(function (ex) {
      if (
        (ex.type === 'shared-image-match' ||
          ex.type === 'shared-text-match' ||
          ex.type === 'listening-shared-image') &&
        ex.groupId
      ) {
        var key = String(ex.lessonId || '').toLowerCase() + '::' + ex.type + '::' + ex.groupId.toLowerCase();
        if (!sharedBankMap[key]) sharedBankMap[key] = {};
        ['A', 'B', 'C', 'D', 'E'].forEach(function (L) {
          if (!sharedBankMap[key]['option' + L] && ex['option' + L]) {
            sharedBankMap[key]['option' + L] = ex['option' + L];
          }
          if (ex.type !== 'shared-text-match' && !sharedBankMap[key]['option' + L + 'Image'] && ex['option' + L + 'Image']) {
            sharedBankMap[key]['option' + L + 'Image'] = ex['option' + L + 'Image'];
          }
        });
      }
    });
    cleanIncoming.forEach(function (ex) {
      if (
        (ex.type === 'shared-image-match' ||
          ex.type === 'shared-text-match' ||
          ex.type === 'listening-shared-image') &&
        ex.groupId
      ) {
        var key = String(ex.lessonId || '').toLowerCase() + '::' + ex.type + '::' + ex.groupId.toLowerCase();
        var shared = sharedBankMap[key];
        if (!shared) return;
        ['A', 'B', 'C', 'D', 'E'].forEach(function (L) {
          if (!ex['option' + L] && shared['option' + L]) ex['option' + L] = shared['option' + L];
          if (ex.type !== 'shared-text-match' && !ex['option' + L + 'Image'] && shared['option' + L + 'Image']) {
            ex['option' + L + 'Image'] = shared['option' + L + 'Image'];
          }
        });
      }
    });

    var nextExercises;
    if (mode === 'replace_all') {
      nextExercises = cleanIncoming;
    } else if (mode === 'append') {
      nextExercises = existingExercises.concat(cleanIncoming);
    } else {
      var targetIds = {};
      if (selectedLessonId) {
        targetIds[selectedLessonId.toLowerCase()] = true;
      }
      cleanIncoming.forEach(function (r) {
        if (r.lessonId) targetIds[String(r.lessonId).toLowerCase()] = true;
      });
      nextExercises = existingExercises
        .filter(function (ex) {
          return !targetIds[String(ex.lessonId || '').trim().toLowerCase()];
        })
        .concat(cleanIncoming);
    }

    // Ensure sequential per-lesson order when rows have missing or all-identical order values (e.g. all 1)
    var byLesson = {};
    nextExercises.forEach(function (ex) {
      var k = String(ex.lessonId || '').trim().toLowerCase();
      if (!byLesson[k]) byLesson[k] = [];
      byLesson[k].push(ex);
    });
    Object.keys(byLesson).forEach(function (k) {
      var list = byLesson[k];
      var uniqueOrders = {};
      var hasMissing = false;
      list.forEach(function (ex) {
        var o = Number(ex.order);
        if (!Number.isFinite(o) || o <= 0) {
          hasMissing = true;
        } else {
          uniqueOrders[String(o)] = true;
        }
      });
      if (hasMissing || (list.length > 1 && Object.keys(uniqueOrders).length <= 1)) {
        list.forEach(function (ex, idx) {
          ex.order = idx + 1;
        });
      }
    });

    var res = await saveDomainSheets(target, { Exercises: nextExercises });
    return {
      success: true,
      importedCount: cleanIncoming.length,
      exercises: res.sheets.Exercises,
      sheets: res.sheets,
      updatedAt: res.updatedAt || '',
      hasDraft: Boolean(res.hasDraft),
      syncedToServer: Boolean(res.syncedToServer),
      excelSynced: Boolean(res.excelSynced),
      githubSync: res.githubSync || null,
      healedMediaCount: Number(res.healedMediaCount || 0),
      unsyncedMedia: Array.isArray(res.unsyncedMedia) ? res.unsyncedMedia : [],
      syncReason: res.syncReason || '',
      syncError: res.syncError || ''
    };
  }

  async function exportWorkbook(domain, overrideSheets) {
    var xlsx = (await ensureXlsxLoaded().catch(function () { return null; })) || getXlsx();
    if (!xlsx) {
      throw new Error('SheetJS (XLSX) library could not be loaded.');
    }
    var meta = WORKBOOK_META[domain];
    if (!meta) throw new Error('Unknown content domain: ' + domain);

    var loaded = overrideSheets
      ? normalizeSheetsForDomain(domain, overrideSheets)
      : (await loadWorkbook(domain)).sheets;

    var wb = xlsx.utils.book_new();
    meta.sheets.forEach(function (sheetName) {
      var rows = Array.isArray(loaded[sheetName]) ? loaded[sheetName] : [];
      var ws;
      if (rows.length > 0) {
        ws = xlsx.utils.json_to_sheet(rows);
      } else {
        var headers = (DEFAULT_COLUMNS[domain] && DEFAULT_COLUMNS[domain][sheetName]) || ['id'];
        ws = xlsx.utils.aoa_to_sheet([headers]);
      }
      xlsx.utils.book_append_sheet(wb, ws, sheetName);
    });
    var metaWs = xlsx.utils.json_to_sheet([
      { key: 'domain', value: domain },
      { key: 'updatedAt', value: new Date().toISOString() }
    ]);
    xlsx.utils.book_append_sheet(wb, metaWs, '_Meta');

    xlsx.writeFile(wb, meta.fileName);
    return {
      fileName: meta.fileName,
      counts: meta.sheets.reduce(function (acc, s) {
        acc[s] = (loaded[s] || []).length;
        return acc;
      }, {})
    };
  }

  async function importWorkbookFile(domain, arrayBuffer) {
    var meta = WORKBOOK_META[domain];
    if (!meta) throw new Error('Unknown content domain: ' + domain);
    await ensureXlsxLoaded().catch(function () { return null; });
    var parsed = parseXlsxBuffer(domain, arrayBuffer);
    if (countRowsInSheets(parsed) === 0) {
      throw new Error(
        'No matching sheets (' + meta.sheets.join(', ') + ') with data rows were found in the uploaded Excel file.'
      );
    }
    var saved = writeDraft(domain, parsed);
    var syncRes = await syncDomainToServer(domain, saved);
    var finalSheets = syncRes.syncedToServer && syncRes.sheets ? syncRes.sheets : saved;
    return {
      success: true,
      fileName: meta.fileName,
      sheets: finalSheets,
      hasDraft: !syncRes.syncedToServer,
      syncedToServer: Boolean(syncRes.syncedToServer),
      syncReason: syncRes.syncReason || '',
      syncError: syncRes.error || '',
      counts: meta.sheets.reduce(function (acc, s) {
        acc[s] = (finalSheets[s] || []).length;
        return acc;
      }, {})
    };
  }

  async function clearDraft(domain) {
    var key = DRAFT_KEYS[domain];
    if (!key) throw new Error('Unknown content domain: ' + domain);
    clearPublishedCache(domain);
    try {
      if (global.localStorage) {
        global.localStorage.removeItem(key);
        LEGACY_DRAFT_KEYS.forEach(function (oldKey) {
          global.localStorage.removeItem(oldKey);
        });
      }
    } catch (_) {}
    var repo = await loadRepositoryWorkbook(domain, { forceNetwork: true });
    dispatchContentChange(domain, repo.sheets);
    return {
      success: true,
      sheets: repo.sheets,
      source: repo.source,
      hasDraft: false
    };
  }

  async function fetchStaticRepoSheetsWithMeta(domain) {
    var meta = WORKBOOK_META[domain];
    if (!meta) throw new Error('Unknown content domain: ' + domain);
    var ts = Date.now();
    var best = null;
    var consider = function (cand) {
      if (!cand || !cand.sheets || countRowsInSheets(cand.sheets) === 0) return;
      if (!best || parseTimestampMs(cand.updatedAt) > parseTimestampMs(best.updatedAt)) {
        best = cand;
      }
    };

    var jsonUrls = [
      GITHUB_RAW_BASE_URL + '/' + meta.jsonPath + '?t=' + ts,
      meta.jsonPath + '?t=' + ts,
      GITHUB_PUBLIC_BASE_URL + '/' + meta.jsonPath + '?t=' + ts
    ];
    for (var j = 0; j < jsonUrls.length; j++) {
      try {
        var jsonRes = await fetch(jsonUrls[j], { cache: 'no-store' });
        var jsonCt = jsonRes && jsonRes.headers ? String(jsonRes.headers.get('content-type') || '') : '';
        if (jsonRes && jsonRes.ok && !/text\/html/i.test(jsonCt)) {
          var jsonData = await jsonRes.json().catch(function () { return null; });
          if (jsonData && jsonData.sheets && countRowsInSheets(jsonData.sheets) > 0) {
            consider({
              sheets: normalizeSheetsForDomain(domain, jsonData.sheets),
              updatedAt: String(jsonData.updatedAt || ''),
              source: 'json'
            });
            if (j === 0 && jsonData.updatedAt) break;
          }
        }
      } catch (_) {}
    }

    var xlsxMod = await ensureXlsxLoaded().catch(function () { return null; });
    if (xlsxMod) {
      var xlsxUrls = [
        GITHUB_RAW_BASE_URL + '/' + meta.xlsxPath + '?t=' + ts,
        meta.xlsxPath + '?t=' + ts,
        GITHUB_PUBLIC_BASE_URL + '/' + meta.xlsxPath + '?t=' + ts
      ];
      for (var i = 0; i < xlsxUrls.length; i++) {
        try {
          var xlsxRes = await fetch(xlsxUrls[i], { cache: 'no-store' });
          if (xlsxRes && xlsxRes.ok) {
            var buf = await xlsxRes.arrayBuffer();
            if (buf && buf.byteLength > 0) {
              var parsedInfo = parseXlsxBufferWithMeta(domain, buf);
              if (parsedInfo.hasValidSheet && countRowsInSheets(parsedInfo.sheets) > 0) {
                consider({
                  sheets: normalizeSheetsForDomain(domain, parsedInfo.sheets),
                  updatedAt: String(parsedInfo.updatedAt || ''),
                  source: 'xlsx'
                });
                if (i === 0 && parsedInfo.updatedAt) break;
              }
            }
          }
        } catch (_) {}
      }
    }

    if (best) return best;
    throw new Error('Could not load ' + meta.fileName + ' or JSON mirror.');
  }

  async function forceSyncRepoToD1(domain) {
    var meta = WORKBOOK_META[domain];
    if (!meta) throw new Error('Unknown content domain: ' + domain);

    var staticInfo = await fetchStaticRepoSheetsWithMeta(domain);
    var repoSheets = staticInfo.sheets;
    var excelUpdatedAt = String(staticInfo.updatedAt || '');
    var excelMs = parseTimestampMs(excelUpdatedAt);

    await ensureWorkerBaseResolved(1500);

    if (!hasBackend()) {
      clearPublishedCache(domain);
      try {
        if (global.localStorage && DRAFT_KEYS[domain]) global.localStorage.removeItem(DRAFT_KEYS[domain]);
      } catch (_) {}
      dispatchContentChange(domain, repoSheets);
      return {
        success: true,
        syncedToServer: false,
        sheets: repoSheets,
        updatedAt: excelUpdatedAt,
        error: 'Cleared local drafts on GitHub Pages and reloaded directly from ' + meta.xlsxPath + '.'
      };
    }

    // Strict Timestamp Lock (Client-side pre-check): NEVER allow older Excel/GitHub to overwrite newer Cloudflare D1
    var liveD1 = await fetchCloudflareD1Candidate(domain, 4000).catch(function () { return null; });
    var d1UpdatedAt = String((liveD1 && liveD1.updatedAt) || '');
    var d1Ms = parseTimestampMs(d1UpdatedAt);
    if (d1Ms > 0 && (excelMs === 0 || d1Ms > excelMs + 2000)) {
      return {
        success: false,
        syncedToServer: false,
        blockedByTimestamp: true,
        d1UpdatedAt: d1UpdatedAt,
        excelUpdatedAt: excelUpdatedAt,
        sheets: liveD1 && liveD1.sheets ? liveD1.sheets : null,
        error:
          'Blocked: Live Cloudflare DB (' +
          d1UpdatedAt +
          ') is newer than ' +
          meta.fileName +
          ' (' +
          (excelUpdatedAt || 'no timestamp') +
          '). Only the latest timestamp can sync to the older version — open the Connection tab to sync Cloudflare → GitHub instead.'
      };
    }

    var token = await getAuthBearerToken();
    var headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = 'Bearer ' + token;

    var forceAttempt = await fetchApiWithFailover(
      '/api/database/force-sync',
      {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({
          domain: domain,
          sheets: repoSheets,
          excelUpdatedAt: excelUpdatedAt,
          force: true
        })
      },
      { retries: 1, timeoutMs: 180000 }
    );
    var forceRes = forceAttempt.res;
    var parsedForce = forceAttempt.parsed;
    var forceData = parsedForce.data || {};

    if (forceRes.status === 409 || forceData.blockedByTimestamp) {
      return {
        success: false,
        syncedToServer: false,
        blockedByTimestamp: true,
        d1UpdatedAt: String(forceData.d1UpdatedAt || d1UpdatedAt),
        excelUpdatedAt: String(forceData.excelUpdatedAt || excelUpdatedAt),
        sheets: liveD1 && liveD1.sheets ? liveD1.sheets : null,
        error:
          forceData.error ||
          'Blocked: Cloudflare DB has newer updates than the Excel file. Open the Connection tab to sync latest changes safely.'
      };
    }

    if (forceRes.ok && forceData && forceData.success) {
      try {
        if (global.localStorage) {
          if (DRAFT_KEYS[domain]) global.localStorage.removeItem(DRAFT_KEYS[domain]);
          LEGACY_DRAFT_KEYS.forEach(function (oldKey) {
            global.localStorage.removeItem(oldKey);
          });
        }
      } catch (_) {}
      var finalSheets = forceData.sheets ? normalizeSheetsForDomain(domain, forceData.sheets) : repoSheets;
      var stamp = String(forceData.updatedAt || excelUpdatedAt || new Date().toISOString());
      persistSyncedSnapshot(domain, finalSheets, stamp, true);
      dispatchContentChange(domain, finalSheets);
      return {
        success: true,
        syncedToServer: true,
        sheets: finalSheets,
        updatedAt: stamp,
        database: forceData.database || 'edu-hub-db'
      };
    }

    return {
      success: false,
      syncedToServer: false,
      sheets: liveD1 && liveD1.sheets ? liveD1.sheets : null,
      error: (forceData && forceData.error) || 'Force sync rejected by server.'
    };
  }

  function compressRasterDataUrlIfNeeded(dataUrl, mimeType) {
    return new Promise(function (resolve) {
      try {
        if (
          typeof document === 'undefined' ||
          typeof Image === 'undefined' ||
          !/^image\/(jpeg|jpg|png|webp)$/i.test(String(mimeType || '')) ||
          String(dataUrl || '').length <= 160000
        ) {
          resolve(dataUrl);
          return;
        }
        var img = new Image();
        img.onload = function () {
          try {
            var w = img.naturalWidth || img.width || 0;
            var h = img.naturalHeight || img.height || 0;
            if (!w || !h) {
              resolve(dataUrl);
              return;
            }
            var maxDim = 960;
            var scale = Math.min(1, maxDim / Math.max(w, h));
            var tw = Math.max(1, Math.round(w * scale));
            var th = Math.max(1, Math.round(h * scale));
            var canvas = document.createElement('canvas');
            canvas.width = tw;
            canvas.height = th;
            var ctx = canvas.getContext('2d');
            if (!ctx) {
              resolve(dataUrl);
              return;
            }
            ctx.drawImage(img, 0, 0, tw, th);
            var outMime = /^image\/png$/i.test(mimeType) ? 'image/png' : 'image/jpeg';
            var candidate = outMime === 'image/png' ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.86);
            if (outMime === 'image/png' && candidate.length > 180000) {
              var webpCandidate = canvas.toDataURL('image/webp', 0.86);
              if (webpCandidate && webpCandidate.indexOf('data:image/webp') === 0 && webpCandidate.length < candidate.length) {
                candidate = webpCandidate;
              }
            }
            if (candidate && candidate.indexOf('data:image/') === 0 && candidate.length < dataUrl.length) {
              resolve(candidate);
            } else {
              resolve(dataUrl);
            }
          } catch (_) {
            resolve(dataUrl);
          }
        };
        img.onerror = function () {
          resolve(dataUrl);
        };
        img.src = dataUrl;
      } catch (_) {
        resolve(dataUrl);
      }
    });
  }

  function readFileAsInlineMedia(file) {
    return new Promise(function (resolve, reject) {
      if (!file) {
        reject(new Error('No file selected.'));
        return;
      }
      if (file.size > MAX_INLINE_MEDIA_BYTES) {
        var mb = (file.size / (1024 * 1024)).toFixed(2);
        var extLower = (String(file.name || '').split('.').pop() || '').toLowerCase();
        var subFolder =
          /^(mp4|webm|mov|m4v)$/.test(extLower)
            ? 'assets/video/'
            : /^(mp3|wav|ogg|m4a)$/.test(extLower)
            ? 'assets/audio/'
            : 'assets/images/';
        var limitErr = new Error(
          'File "' +
            file.name +
            '" (' +
            mb +
            ' MB) exceeds the 1.5 MB browser storage limit on static GitHub Pages. Click "Use Repo Path" (then commit the file to ' +
            subFolder +
            '), upload on Cloudflare / local server, or paste a hosted https:// URL.'
        );
        limitErr.code = 'STATIC_LARGE_MEDIA';
        limitErr.fileName = file.name;
        limitErr.fileSizeMb = mb;
        limitErr.suggestedRepoPath = subFolder + file.name;
        reject(limitErr);
        return;
      }
      var reader = new FileReader();
      reader.onload = async function () {
        var rawUrl = String(reader.result || '');
        var finalUrl = await compressRasterDataUrlIfNeeded(rawUrl, file.type);
        resolve({
          url: finalUrl,
          inline: true,
          size: file.size,
          name: file.name
        });
      };
      reader.onerror = function () {
        reject(new Error('Failed to read selected file "' + file.name + '".'));
      };
      reader.readAsDataURL(file);
    });
  }

  function refreshAllLoadedDomains(force) {
    var domains = Object.keys(loadedDomains);
    var tasks = domains.map(function (domain) {
      var cur = readPublishedCache(domain);
      return refreshDomainInBackground(domain, cur, {
        force: Boolean(force),
        alsoCheckStatic: true,
        compareGitHubRaw: true
      }).catch(function () {
        return null;
      });
    });
    tasks.push(
      refreshSiteConfigInBackground(readCachedSiteConfig(), Boolean(force)).catch(function () {
        return null;
      })
    );
    return Promise.allSettled(tasks);
  }

  // Automatic cross-device & cross-tab freshness sync on tab focus, resume, reconnect, and storage events
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    var autoSyncTimer = null;
    var lastAutoResumeSyncAt = 0;
    var scheduleAutoSync = function (force) {
      if (!force && Date.now() - lastAutoResumeSyncAt < 15000) {
        return;
      }
      if (autoSyncTimer) clearTimeout(autoSyncTimer);
      autoSyncTimer = setTimeout(function () {
        autoSyncTimer = null;
        lastAutoResumeSyncAt = Date.now();
        void refreshAllLoadedDomains(Boolean(force));
      }, 250);
    };

    window.addEventListener('focus', function () {
      scheduleAutoSync(false);
    });
    window.addEventListener('pageshow', function (evt) {
      if (evt && evt.persisted) {
        scheduleAutoSync(false);
      }
    });
    window.addEventListener('online', function () {
      scheduleAutoSync(true);
    });
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
          scheduleAutoSync(false);
        }
      });
    }
    window.addEventListener('storage', function (evt) {
      if (!evt || !evt.key) return;
      if (evt.key === SITE_CONFIG_DIRECT_KEY || evt.key === SITE_CONFIG_CACHE_KEY) {
        siteConfigMemory = null;
        var freshCfg = readCachedSiteConfig();
        if (freshCfg) dispatchSiteConfigUpdate(freshCfg);
        return;
      }
      if (evt.key === 'linguapath_sync_broadcast_v1' && evt.newValue) {
        try {
          var ping = JSON.parse(evt.newValue);
          var pingDom = ping && ping.domain ? String(ping.domain) : '';
          if (pingDom && DRAFT_KEYS[pingDom]) {
            delete memoryPublishedCache[pingDom];
            var pingPub = readPublishedCache(pingDom);
            if (pingPub && pingPub.sheets) {
              dispatchContentChange(pingDom, pingPub.sheets, ping.updatedAt || pingPub.updatedAt);
            }
          }
        } catch (_) {}
        return;
      }
      var domains = ['lessons', 'stories', 'reels'];
      for (var di = 0; di < domains.length; di++) {
        var d = domains[di];
        if (evt.key === DRAFT_KEYS[d] || evt.key === PUB_CACHE_KEYS[d]) {
          delete memoryPublishedCache[d];
          var draft = readDraft(d);
          var pub = readPublishedCache(d);
          var sheets = (draft && draft.sheets) || (pub && pub.sheets) || null;
          if (sheets) {
            dispatchContentChange(d, sheets);
          }
          break;
        }
      }
    });
  }

  // =========================================================
  // UNIVERSAL VIDEO FULLSCREEN CONTROLLER
  // Escalation: Native requestFullscreen() -> iOS webkitEnterFullscreen() -> Body-mounted 100vw x 100dvh overlay fallback
  // =========================================================
  var lpVideoFsState = {
    backdrop: null,
    topbar: null,
    titleEl: null,
    closeBtn: null,
    stage: null,
    video: null,
    placeholder: null,
    prevControls: true,
    prevTriggerBtn: null,
    isFallbackOpen: false,
    isProtected: false,
    prevBodyOverflow: '',
    keydownBound: false
  };

  function getNativeFullscreenElement() {
    if (typeof document === 'undefined') return null;
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement ||
      null
    );
  }

  function exitNativeFullscreen() {
    if (typeof document === 'undefined') return Promise.resolve();
    var fn =
      document.exitFullscreen ||
      document.webkitExitFullscreen ||
      document.mozCancelFullScreen ||
      document.msExitFullscreen;
    if (typeof fn === 'function') {
      try {
        var res = fn.call(document);
        if (res && typeof res.catch === 'function') return res.catch(function () {});
      } catch (_) {}
    }
    return Promise.resolve();
  }

  function ensureVideoFullscreenBackdrop() {
    if (typeof document === 'undefined' || !document.body) return null;
    if (lpVideoFsState.backdrop && document.body.contains(lpVideoFsState.backdrop)) {
      return lpVideoFsState.backdrop;
    }

    var existing = document.getElementById('lpVideoFullscreenBackdrop');
    if (existing) {
      lpVideoFsState.backdrop = existing;
      lpVideoFsState.topbar = existing.querySelector('.lp-video-fs-topbar');
      lpVideoFsState.titleEl = existing.querySelector('#lpVideoFullscreenTitle');
      lpVideoFsState.closeBtn = existing.querySelector('#lpVideoFullscreenClose');
      lpVideoFsState.stage = existing.querySelector('#lpVideoFullscreenStage');
      return existing;
    }

    var backdrop = document.createElement('div');
    backdrop.id = 'lpVideoFullscreenBackdrop';
    backdrop.className = 'lp-video-fs-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.setAttribute('aria-label', 'Fullscreen Video Player');
    backdrop.innerHTML =
      '<div class="lp-video-fs-topbar">' +
        '<span id="lpVideoFullscreenTitle" class="lp-video-fs-title">Video Player</span>' +
        '<button type="button" id="lpVideoFullscreenClose" class="lp-video-fs-close" aria-label="Exit Fullscreen">✕ Exit Fullscreen</button>' +
      '</div>' +
      '<div id="lpVideoFullscreenStage" class="lp-video-fs-stage"></div>';

    document.body.appendChild(backdrop);

    lpVideoFsState.backdrop = backdrop;
    lpVideoFsState.topbar = backdrop.querySelector('.lp-video-fs-topbar');
    lpVideoFsState.titleEl = backdrop.querySelector('#lpVideoFullscreenTitle');
    lpVideoFsState.closeBtn = backdrop.querySelector('#lpVideoFullscreenClose');
    lpVideoFsState.stage = backdrop.querySelector('#lpVideoFullscreenStage');

    if (lpVideoFsState.closeBtn) {
      lpVideoFsState.closeBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        closeVideoFullscreen();
      });
    }

    backdrop.addEventListener('click', function (ev) {
      if (ev.target === backdrop || ev.target === lpVideoFsState.stage) {
        closeVideoFullscreen();
      }
    });

    backdrop.addEventListener('contextmenu', function (ev) {
      if (lpVideoFsState.isProtected) {
        ev.preventDefault();
        return false;
      }
      return true;
    });

    if (!lpVideoFsState.keydownBound) {
      lpVideoFsState.keydownBound = true;
      document.addEventListener(
        'keydown',
        function (ev) {
          if (ev.key === 'Escape' && lpVideoFsState.isFallbackOpen) {
            ev.preventDefault();
            if (typeof ev.stopImmediatePropagation === 'function') {
              ev.stopImmediatePropagation();
            } else {
              ev.stopPropagation();
            }
            closeVideoFullscreen();
          }
        },
        true
      );
    }

    return backdrop;
  }

  function closeVideoFullscreen() {
    if (getNativeFullscreenElement()) {
      exitNativeFullscreen();
    }

    if (!lpVideoFsState.isFallbackOpen) return;

    var vid = lpVideoFsState.video;
    var placeholder = lpVideoFsState.placeholder;
    var backdrop = lpVideoFsState.backdrop;
    var prevTrigger = lpVideoFsState.prevTriggerBtn;
    var isVideoTag = Boolean(vid && vid.tagName && String(vid.tagName).toUpperCase() === 'VIDEO');

    var wasPlaying = false;
    var resumeTime = 0;
    if (vid) {
      if (isVideoTag) {
        try {
          wasPlaying = !vid.paused && !vid.ended;
          resumeTime = Number.isFinite(vid.currentTime) ? vid.currentTime : 0;
        } catch (_) {}
      }
      vid.classList.remove('lp-video-fs-active-video');
      if (isVideoTag) {
        vid.controls = lpVideoFsState.prevControls;
      }
    }

    if (vid && placeholder && placeholder.parentNode) {
      try {
        placeholder.parentNode.insertBefore(vid, placeholder);
        placeholder.parentNode.removeChild(placeholder);
      } catch (_) {}
    }

    if (vid && isVideoTag && resumeTime > 0 && Number.isFinite(resumeTime)) {
      try {
        if (Math.abs((vid.currentTime || 0) - resumeTime) > 0.35) {
          vid.currentTime = resumeTime;
        }
      } catch (_) {}
    }
    if (vid && isVideoTag && wasPlaying) {
      try {
        vid.play().catch(function () {});
      } catch (_) {}
    }

    if (backdrop) {
      backdrop.classList.remove('is-open', 'is-protected');
      backdrop.setAttribute('aria-hidden', 'true');
    }
    if (typeof document !== 'undefined') {
      if (document.documentElement) {
        document.documentElement.classList.remove('lp-video-fs-lock');
      }
      if (document.body) {
        document.body.style.overflow = lpVideoFsState.prevBodyOverflow || '';
      }
    }

    lpVideoFsState.video = null;
    lpVideoFsState.placeholder = null;
    lpVideoFsState.isFallbackOpen = false;
    lpVideoFsState.isProtected = false;
    lpVideoFsState.prevTriggerBtn = null;

    if (prevTrigger && typeof prevTrigger.focus === 'function') {
      try {
        prevTrigger.focus({ preventScroll: true });
      } catch (_) {}
    }
  }

  function openVideoFullscreenFallback(videoEl, opts) {
    if (!videoEl || typeof document === 'undefined') return false;
    opts = opts || {};

    if (lpVideoFsState.isFallbackOpen && lpVideoFsState.video === videoEl) {
      closeVideoFullscreen();
      return false;
    }
    if (lpVideoFsState.isFallbackOpen) {
      closeVideoFullscreen();
    }

    var backdrop = ensureVideoFullscreenBackdrop();
    if (!backdrop || !lpVideoFsState.stage) return false;

    var tagUpper = videoEl.tagName ? String(videoEl.tagName).toUpperCase() : '';
    var isVideoTag = tagUpper === 'VIDEO';
    var isProtected = Boolean(
      opts.isProtected ||
        (videoEl.closest && videoEl.closest('[data-bonus-protected="1"]')) ||
        videoEl.classList.contains('bonus-video-player')
    );

    var wasPlaying = false;
    var resumeTime = 0;
    if (isVideoTag) {
      try {
        wasPlaying = !videoEl.paused && !videoEl.ended;
        resumeTime = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
      } catch (_) {}
    }

    lpVideoFsState.prevControls = isVideoTag ? videoEl.controls !== false : false;
    lpVideoFsState.prevTriggerBtn = opts.triggerBtn || document.activeElement || null;
    lpVideoFsState.prevBodyOverflow = document.body ? document.body.style.overflow || '' : '';
    lpVideoFsState.isProtected = isProtected;

    var placeholder = document.createComment('lp-video-fs-placeholder');
    if (videoEl.parentNode) {
      videoEl.parentNode.insertBefore(placeholder, videoEl);
    }
    lpVideoFsState.placeholder = placeholder;
    lpVideoFsState.video = videoEl;
    lpVideoFsState.isFallbackOpen = true;

    if (isVideoTag) {
      videoEl.controls = true;
    }
    videoEl.classList.add('lp-video-fs-active-video');
    if (isVideoTag && isProtected) {
      videoEl.setAttribute('controlsList', 'nodownload noplaybackrate');
      videoEl.disablePictureInPicture = true;
    }

    if (lpVideoFsState.titleEl) {
      var titleText = String(opts.title || videoEl.getAttribute('data-fs-title') || '').trim();
      if (!titleText) {
        titleText = isProtected ? 'Bonus Video (View Only)' : 'Fullscreen Video';
      }
      lpVideoFsState.titleEl.textContent = titleText;
    }

    lpVideoFsState.stage.appendChild(videoEl);

    backdrop.classList.toggle('is-protected', isProtected);
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    if (document.documentElement) {
      document.documentElement.classList.add('lp-video-fs-lock');
    }
    if (document.body) {
      document.body.style.overflow = 'hidden';
    }

    if (isVideoTag && resumeTime > 0 && Number.isFinite(resumeTime)) {
      try {
        if (Math.abs((videoEl.currentTime || 0) - resumeTime) > 0.35) {
          videoEl.currentTime = resumeTime;
        }
      } catch (_) {}
    }

    if (isVideoTag && (wasPlaying || opts.autoPlay)) {
      try {
        videoEl.play().catch(function () {});
      } catch (_) {}
    }

    if (lpVideoFsState.closeBtn && typeof lpVideoFsState.closeBtn.focus === 'function') {
      try {
        lpVideoFsState.closeBtn.focus({ preventScroll: true });
      } catch (_) {}
    }

    return true;
  }

  function isVisibleVideoTarget(el) {
    if (!el) return false;
    if (el.hidden) return false;
    if (el.style && el.style.display === 'none') return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        if (window.getComputedStyle(el).display === 'none') return false;
      } catch (_) {}
    }
    return true;
  }

  function resolveVideoTarget(target) {
    if (!target) return null;
    if (typeof target === 'string') {
      var bySel = document.querySelector(target);
      if (bySel && isVisibleVideoTarget(bySel)) return bySel;
      if (target === '#workspaceVideoPlayer') {
        var wsEmbed = document.getElementById('workspaceVideoEmbed');
        if (wsEmbed && isVisibleVideoTarget(wsEmbed)) return wsEmbed;
      }
      if (target === '#reelModalVideo') {
        var reelEmbed = document.getElementById('reelModalEmbed');
        if (reelEmbed && isVisibleVideoTarget(reelEmbed)) return reelEmbed;
      }
      if (target === '#lessonVideo') {
        var storyEmbed = document.getElementById('lessonVideoEmbed');
        if (storyEmbed && isVisibleVideoTarget(storyEmbed)) return storyEmbed;
      }
      return bySel || null;
    }
    if (target.tagName) {
      var tag = String(target.tagName).toUpperCase();
      if (tag === 'VIDEO' || tag === 'IFRAME') return target;
    }
    if (target.querySelectorAll) {
      var mediaList = target.querySelectorAll('video, iframe');
      for (var i = 0; i < mediaList.length; i++) {
        if (isVisibleVideoTarget(mediaList[i])) return mediaList[i];
      }
      return mediaList[0] || null;
    }
    return null;
  }

  function dismissAssociatedCover(videoEl, coverEl) {
    var hiddenSomething = false;
    var candidates = [];
    if (coverEl) candidates.push(coverEl);
    var wrap = videoEl && videoEl.parentElement ? videoEl.parentElement : null;
    if (wrap) {
      var siblingCover = wrap.querySelector('.story-video-cover');
      if (siblingCover) candidates.push(siblingCover);
    }
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (c && !c.classList.contains('is-hidden')) {
        c.classList.add('is-hidden');
        c.setAttribute('aria-hidden', 'true');
        hiddenSomething = true;
      }
    }
    return hiddenSomething;
  }

  function openVideoFullscreen(target, opts) {
    var videoEl = resolveVideoTarget(target);
    if (!videoEl) return false;
    opts = opts || {};
    var isVideoTag = Boolean(videoEl.tagName && String(videoEl.tagName).toUpperCase() === 'VIDEO');
    var isIframeTag = Boolean(videoEl.tagName && String(videoEl.tagName).toUpperCase() === 'IFRAME');

    var dismissedCover = dismissAssociatedCover(videoEl, opts.coverEl);
    if (isIframeTag && videoEl.dataset && videoEl.dataset.embedSrc && !videoEl.getAttribute('src')) {
      videoEl.setAttribute('src', videoEl.dataset.autoplayEmbedSrc || videoEl.dataset.embedSrc);
    }
    if (isVideoTag && (dismissedCover || opts.autoPlay)) {
      try {
        if (videoEl.paused) {
          videoEl.play().catch(function () {});
        }
      } catch (_) {}
    }

    if (lpVideoFsState.isFallbackOpen && lpVideoFsState.video === videoEl) {
      closeVideoFullscreen();
      return false;
    }

    var activeFsEl = getNativeFullscreenElement();
    if (activeFsEl && (activeFsEl === videoEl || (activeFsEl.contains && activeFsEl.contains(videoEl)))) {
      exitNativeFullscreen();
      return false;
    }

    if (isVideoTag) {
      if (videoEl.dataset && videoEl.dataset.deferredSrc && !videoEl.getAttribute('src')) {
        videoEl.setAttribute('src', videoEl.dataset.deferredSrc);
        delete videoEl.dataset.deferredSrc;
        videoEl.preload = 'auto';
        if (typeof videoEl.load === 'function') {
          try { videoEl.load(); } catch (_) {}
        }
      } else if (videoEl.preload === 'none') {
        videoEl.preload = 'auto';
      }
      videoEl.controls = true;
    }

    var canTryStandardFs =
      typeof document !== 'undefined' &&
      document.fullscreenEnabled !== false &&
      document.webkitFullscreenEnabled !== false;

    var reqFn =
      videoEl.requestFullscreen ||
      videoEl.webkitRequestFullscreen ||
      videoEl.mozRequestFullScreen ||
      videoEl.msRequestFullscreen;

    var tryIosWebkitFullscreen = function () {
      if (isVideoTag && typeof videoEl.webkitEnterFullscreen === 'function') {
        try {
          if (videoEl.readyState === 0) {
            videoEl.play().catch(function () {});
          }
          videoEl.webkitEnterFullscreen();
          return true;
        } catch (_) {}
      }
      return false;
    };

    if (canTryStandardFs && typeof reqFn === 'function') {
      try {
        var result = reqFn.call(videoEl);
        if (result && typeof result.then === 'function') {
          result.catch(function () {
            if (!tryIosWebkitFullscreen()) {
              openVideoFullscreenFallback(videoEl, opts);
            }
          });
          return true;
        }
        if (getNativeFullscreenElement()) {
          return true;
        }
      } catch (_) {}
    }

    if (tryIosWebkitFullscreen()) {
      return true;
    }

    return openVideoFullscreenFallback(videoEl, opts);
  }

  function toggleVideoFullscreen(target, opts) {
    return openVideoFullscreen(target, opts);
  }

  function findNearbyVideoForButton(btn) {
    if (!btn) return null;
    var explicitSel = btn.getAttribute('data-lp-video-target');
    if (explicitSel) {
      var explicitEl = resolveVideoTarget(explicitSel);
      if (explicitEl && isVisibleVideoTarget(explicitEl)) return explicitEl;
    }
    var containers = [
      '.video-player-card',
      '.story-video-stage',
      '.video-card',
      '.bonus-video-card',
      '.quiz-video-wrap',
      '.exercise-video-wrap',
      '.reel-modal-stage',
      '.reel-modal-video-wrap',
      '.reel-modal-container',
      '.reel-modal-card',
      '.admin-media-preview',
      '.lp-video-fs-host'
    ];
    for (var i = 0; i < containers.length; i++) {
      var parent = btn.closest ? btn.closest(containers[i]) : null;
      if (parent) {
        var found = resolveVideoTarget(parent);
        if (found && isVisibleVideoTarget(found)) return found;
      }
    }
    for (var j = 0; j < containers.length; j++) {
      var fallbackParent = btn.closest ? btn.closest(containers[j]) : null;
      if (fallbackParent) {
        var anyFound = resolveVideoTarget(fallbackParent);
        if (anyFound) return anyFound;
      }
    }
    if (btn.parentElement) {
      var prev = btn.parentElement.previousElementSibling;
      if (prev) {
        var prevVid = resolveVideoTarget(prev);
        if (prevVid) return prevVid;
      }
      var sibling = resolveVideoTarget(btn.parentElement);
      if (sibling) return sibling;
    }
    if (explicitSel) {
      return resolveVideoTarget(explicitSel);
    }
    return null;
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-lp-video-fs]') : null;
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      var videoEl = findNearbyVideoForButton(btn);
      if (!videoEl) return;
      var title =
        btn.getAttribute('data-lp-video-title') ||
        videoEl.getAttribute('data-fs-title') ||
        '';
      var isProtected = btn.getAttribute('data-lp-video-protected') === '1';
      openVideoFullscreen(videoEl, {
        title: title,
        isProtected: isProtected,
        triggerBtn: btn
      });
    });
  }

  global.LinguaContentStore = {
    BUILD_SYNC_VERSION: 'excel50',
    MAX_INLINE_MEDIA_BYTES: MAX_INLINE_MEDIA_BYTES,
    hasDraft: hasDraft,
    getLocalSyncMeta: getLocalSyncMeta,
    getDraftStatusSummary: getDraftStatusSummary,
    getPendingDraftSummary: getPendingDraftSummary,
    isValidContentSource: isValidContentSource,
    getDataSourceStatus: getDataSourceStatus,
    getAllDataSourceStatuses: getAllDataSourceStatuses,
    loadWorkbook: loadWorkbook,
    loadLessonsWorkbook: function (opts) {
      return loadWorkbook('lessons', opts);
    },
    loadStoriesWorkbook: function (opts) {
      return loadWorkbook('stories', opts);
    },
    loadReelsWorkbook: function (opts) {
      return loadWorkbook('reels', opts);
    },
    saveLessonsSheets: function (partial) {
      return saveDomainSheets('lessons', partial);
    },
    saveStoriesSheets: function (partial) {
      return saveDomainSheets('stories', partial);
    },
    saveReelsSheets: function (partial) {
      return saveDomainSheets('reels', partial);
    },
    importExercisesLocal: importExercisesLocal,
    exportWorkbook: exportWorkbook,
    importWorkbookFile: importWorkbookFile,
    syncDomainToServer: syncDomainToServer,
    fetchFirebaseCloudCandidate: fetchFirebaseCloudCandidate,
    mirrorWorkbookToFirebaseCloud: mirrorWorkbookToFirebaseCloud,
    getCloudRelaySnapshotAll: getCloudRelaySnapshotAll,
    ensureFirebaseLiveSubscription: ensureFirebaseLiveSubscription,
    forceSyncRepoToD1: forceSyncRepoToD1,
    refreshDomainInBackground: refreshDomainInBackground,
    refreshAllLoadedDomains: refreshAllLoadedDomains,
    clearDraft: clearDraft,
    readFileAsInlineMedia: readFileAsInlineMedia,
    getAuthBearerToken: getAuthBearerToken,
    ensureXlsxLoaded: ensureXlsxLoaded,
    evictNonCriticalCaches: evictNonCriticalLocalCaches,
    cloneArray: cloneArray
  };
  /**
   * Lossless in-browser MP4 Fast-Start (moov-to-front) optimizer.
   * Relocates the MP4 'moov' metadata box before 'mdat' and updates 'stco' / 'co64'
   * chunk offset tables so HTML5 <video> starts streaming immediately via HTTP Range requests
   * instead of downloading the entire file first.
   */
  async function optimizeMp4ForFastStart(file) {
    try {
      if (!file || typeof file.arrayBuffer !== 'function') return file;
      var name = String(file.name || '').toLowerCase();
      var type = String(file.type || '').toLowerCase();
      if (type !== 'video/mp4' && !/\.mp4$/i.test(name)) return file;
      var size = Number(file.size) || 0;
      if (size <= 1024 || size > 100 * 1024 * 1024) return file;

      var buf = await file.arrayBuffer();
      var bytes = new Uint8Array(buf);
      var view = new DataView(buf);
      var totalLen = bytes.length;

      var readAscii4 = function (dv, off) {
        return String.fromCharCode(
          dv.getUint8(off),
          dv.getUint8(off + 1),
          dv.getUint8(off + 2),
          dv.getUint8(off + 3)
        );
      };

      var parseBoxHeader = function (dv, pos, limit) {
        if (pos + 8 > limit) return null;
        var sz = dv.getUint32(pos, false);
        var boxType = readAscii4(dv, pos + 4);
        var hdrSize = 8;
        if (sz === 1) {
          if (pos + 16 > limit) return null;
          var hi = dv.getUint32(pos + 8, false);
          var lo = dv.getUint32(pos + 12, false);
          sz = hi * 4294967296 + lo;
          hdrSize = 16;
        } else if (sz === 0) {
          sz = limit - pos;
        }
        if (sz < hdrSize || pos + sz > limit) return null;
        return { type: boxType, offset: pos, size: sz, headerSize: hdrSize };
      };

      var topBoxes = [];
      var cursor = 0;
      while (cursor < totalLen) {
        var b = parseBoxHeader(view, cursor, totalLen);
        if (!b) return file;
        topBoxes.push(b);
        cursor += b.size;
      }

      var ftypBox = null;
      var moovBox = null;
      var mdatBox = null;
      for (var i = 0; i < topBoxes.length; i++) {
        var tb = topBoxes[i];
        if (tb.type === 'ftyp' && !ftypBox) ftypBox = tb;
        else if (tb.type === 'moov' && !moovBox) moovBox = tb;
        else if (tb.type === 'mdat' && !mdatBox) mdatBox = tb;
      }

      // Already fast-start if moov is before mdat
      if (!moovBox || !mdatBox || moovBox.offset < mdatBox.offset) {
        return file;
      }

      var insertOffset = ftypBox ? ftypBox.offset + ftypBox.size : 0;
      if (moovBox.offset <= insertOffset) return file;

      var moovCopy = new Uint8Array(moovBox.size);
      moovCopy.set(bytes.subarray(moovBox.offset, moovBox.offset + moovBox.size));
      var moovView = new DataView(moovCopy.buffer, moovCopy.byteOffset, moovCopy.byteLength);
      var delta = moovBox.size;
      var aborted = false;
      var patchedTables = 0;
      var containerTypes = { moov: 1, trak: 1, mdia: 1, minf: 1, stbl: 1 };

      var patchRecursive = function (startPos, endPos) {
        var p = startPos;
        while (p < endPos && !aborted) {
          var child = parseBoxHeader(moovView, p, endPos);
          if (!child) {
            aborted = true;
            return;
          }
          var cType = child.type;
          var cStart = child.offset + child.headerSize;
          var cEnd = child.offset + child.size;
          if (containerTypes[cType]) {
            patchRecursive(cStart, cEnd);
          } else if (cType === 'stco') {
            if (cStart + 8 > cEnd) {
              aborted = true;
              return;
            }
            var count32 = moovView.getUint32(cStart + 4, false);
            if (cStart + 8 + count32 * 4 > cEnd) {
              aborted = true;
              return;
            }
            for (var k = 0; k < count32; k++) {
              var entryOff = cStart + 8 + k * 4;
              var oldVal = moovView.getUint32(entryOff, false);
              if (oldVal >= insertOffset && oldVal < moovBox.offset) {
                var nextVal = oldVal + delta;
                if (nextVal > 0xffffffff) {
                  aborted = true;
                  return;
                }
                moovView.setUint32(entryOff, nextVal, false);
              }
            }
            patchedTables++;
          } else if (cType === 'co64') {
            if (cStart + 8 > cEnd) {
              aborted = true;
              return;
            }
            var count64 = moovView.getUint32(cStart + 4, false);
            if (cStart + 8 + count64 * 8 > cEnd) {
              aborted = true;
              return;
            }
            for (var j = 0; j < count64; j++) {
              var entryOff64 = cStart + 8 + j * 8;
              var hi64 = moovView.getUint32(entryOff64, false);
              var lo64 = moovView.getUint32(entryOff64 + 4, false);
              var oldVal64 = hi64 * 4294967296 + lo64;
              if (oldVal64 >= insertOffset && oldVal64 < moovBox.offset) {
                var nextVal64 = oldVal64 + delta;
                var nextHi = Math.floor(nextVal64 / 4294967296);
                var nextLo = nextVal64 >>> 0;
                moovView.setUint32(entryOff64, nextHi, false);
                moovView.setUint32(entryOff64 + 4, nextLo, false);
              }
            }
            patchedTables++;
          }
          p += child.size;
        }
      };

      patchRecursive(moovBox.headerSize, moovBox.size);
      if (aborted || patchedTables === 0) {
        return file;
      }

      var parts = [];
      if (insertOffset > 0) {
        parts.push(bytes.subarray(0, insertOffset));
      }
      parts.push(moovCopy);
      parts.push(bytes.subarray(insertOffset, moovBox.offset));
      if (moovBox.offset + moovBox.size < totalLen) {
        parts.push(bytes.subarray(moovBox.offset + moovBox.size, totalLen));
      }

      var optimizedFile = new File(parts, file.name, {
        type: file.type || 'video/mp4',
        lastModified: file.lastModified || Date.now()
      });
      if (optimizedFile.size !== file.size) {
        return file;
      }
      return optimizedFile;
    } catch (_) {
      return file;
    }
  }

  if (global.LinguaBackend && typeof global.LinguaBackend === 'object') {
    global.LinguaBackend.evictNonCriticalCaches = evictNonCriticalLocalCaches;
    global.LinguaBackend.openVideoFullscreen = openVideoFullscreen;
    global.LinguaBackend.closeVideoFullscreen = closeVideoFullscreen;
    global.LinguaBackend.toggleVideoFullscreen = toggleVideoFullscreen;
    global.LinguaBackend.optimizeMp4ForFastStart = optimizeMp4ForFastStart;
    global.LinguaBackend.parseLessonVideoItems = parseLessonVideoItems;
    global.LinguaBackend.parseLessonPdfItems = parseLessonPdfItems;
  }
  global.cloneArray = cloneArray;
})(typeof window !== 'undefined' ? window : globalThis);
