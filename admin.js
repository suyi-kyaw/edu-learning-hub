/**
 * =========================================================
 * JIEDEEDU - ADMIN CMS PORTAL CONTROLLER (admin.js)
 * Same-site Backend CMS for Verified Admin:
 * - Homepage Copy, Hero Banner, Contact Us & Featured Picks
 * - Stories & Story Scenes + Exercise Spreadsheets
 * - Short Reels (Direct Upload + URL)
 * - Adult/Kids Lessons (Free/Paid + Price + Vocab/Writing + Exercises)
 * - Wordwall Games (Add, Edit, Reorder, Active/Featured, Delete)
 * - Users, Per-Lesson Access & QR Payment Approvals
 * =========================================================
 */

(function () {
  'use strict';

  const TAB_LABELS = {
    home: 'Homepage & Contact',
    stories: 'Stories & Exercises',
    reels: 'Short Reels',
    lessons: 'Lessons & Exercises',
    games: 'Wordwall Games',
    users: 'Users & Memberships',
    classes: 'Classes & Batches',
    connection: 'Connection'
  };

  const state = {
    activeTab: 'home',
    loading: false,
    loadedOnce: false,
    authState: null,
    siteConfig: null,
    storiesData: { Lessons: [], Story: [], Vocabulary: [], Exercises: [] },
    reelsData: { Videos: [] },
    lessonsData: { Lessons: [], Vocabulary: [], Writing: [], Exercises: [], Games: [], Pronunciation: [], Bonus: [] },
    classesData: { batches: [], teachers: [], students: [], loaded: false, loading: false },
    filters: {
      storySearch: '',
      reelSearch: '',
      reelCategory: 'all',
      reelStatus: 'all',
      lessonCourse: 'all',
      lessonSearch: '',
      userSearch: '',
      userRole: 'all',
      userAccountStatus: 'active',
      userMembershipStatus: 'all'
    },
    editingStoryScenes: [],
    editingStoryVocab: [],
    editingLessonVocab: [],
    editingLessonWriting: [],
    pendingExercisesRows: [],
    pendingExercisesMeta: { target: 'lessons', lessonId: '', mode: 'merge_lesson', fileName: '' },
    lastSyncNotice: null
  };

  let classesLoadPromise = null;

  // --- Utilities ---
  function cloneArray(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.map(function (item) {
      return item && typeof item === 'object' ? Object.assign({}, item) : item;
    });
  }

  const audioBaselineMap = new WeakMap();

  function normVoiceForAudioTracker(v) {
    return String(v || '').trim().toLowerCase() === 'male' ? 'male' : '';
  }

  function normTextForAudioTracker(t) {
    return String(t || '').trim();
  }

  function getRowAudioValByField(row, audioKey) {
    if (!row || typeof row !== 'object') return '';
    if (audioKey === 'audioUrl') {
      return String(row.audioUrl || row.audio_url || row.audio || '').trim();
    }
    return String(row.audio || row.audioUrl || row.audio_url || '').trim();
  }

  function setRowAudioValByField(row, audioKey, val) {
    if (!row || typeof row !== 'object') return;
    const clean = String(val || '').trim();
    if (audioKey === 'audioUrl') {
      row.audioUrl = clean;
      if ('audio_url' in row) row.audio_url = clean;
      if ('audio' in row) row.audio = clean;
    } else {
      row.audio = clean;
      if ('audioUrl' in row) row.audioUrl = clean;
      if ('audio_url' in row) row.audio_url = clean;
    }
  }

  function computeExerciseSpokenTrackerText(row) {
    if (!row || typeof row !== 'object') return '';
    const qType = String(row.type || 'multiple-choice').trim().toLowerCase();
    const isFill = qType === 'fill-blank' || qType === 'pinyin-write' || qType === 'write-hanzi';
    if (isFill) return '';
    const rawAudioText = String(
      row.audioText ||
        row.audio_text ||
        row.listeningSentence ||
        row.listening_sentence ||
        row.audioSentence ||
        ''
    ).trim();
    if (rawAudioText) return rawAudioText;
    const q = String(row.question || '').trim();
    return /[\u4e00-\u9fa5]/.test(q) ? q : '';
  }

  function initAudioBaseline(rows, { getText, audioKey = 'audio' }) {
    (Array.isArray(rows) ? rows : []).forEach((row) => {
      if (!row || typeof row !== 'object') return;
      audioBaselineMap.set(row, {
        origText: normTextForAudioTracker(getText(row)),
        origVoice: normVoiceForAudioTracker(row.audioVoice || row.audio_voice),
        origAudio: getRowAudioValByField(row, audioKey),
        manualAudioEdited: false,
        autoCleared: false
      });
    });
  }

  function markManualAudioEdit(row, nextAudioVal, audioKey = 'audio') {
    if (!row || typeof row !== 'object') return;
    setRowAudioValByField(row, audioKey, nextAudioVal);
    let meta = audioBaselineMap.get(row);
    if (!meta) {
      meta = {
        origText: '',
        origVoice: normVoiceForAudioTracker(row.audioVoice || row.audio_voice),
        origAudio: '',
        manualAudioEdited: true,
        autoCleared: false
      };
      audioBaselineMap.set(row, meta);
    } else {
      meta.manualAudioEdited = true;
      meta.autoCleared = false;
    }
  }

  function reconcileRowAudioOnTextOrVoiceChange(row, { getText, audioKey = 'audio' }) {
    if (!row || typeof row !== 'object') return { changed: false, autoCleared: false, restored: false, nextAudio: '' };
    const meta = audioBaselineMap.get(row);
    if (!meta || meta.manualAudioEdited) {
      return { changed: false, autoCleared: false, restored: false, nextAudio: getRowAudioValByField(row, audioKey) };
    }
    const curText = normTextForAudioTracker(getText(row));
    const curVoice = normVoiceForAudioTracker(row.audioVoice || row.audio_voice);
    const matchesOrig = curText === meta.origText && curVoice === meta.origVoice;
    const curAudio = getRowAudioValByField(row, audioKey);

    if (!matchesOrig) {
      if (meta.origAudio && curAudio === meta.origAudio) {
        setRowAudioValByField(row, audioKey, '');
        meta.autoCleared = true;
        return { changed: true, autoCleared: true, restored: false, nextAudio: '' };
      }
      return { changed: false, autoCleared: Boolean(meta.autoCleared), restored: false, nextAudio: curAudio };
    }

    if (meta.autoCleared && meta.origAudio && !curAudio) {
      setRowAudioValByField(row, audioKey, meta.origAudio);
      meta.autoCleared = false;
      return { changed: true, autoCleared: false, restored: true, nextAudio: meta.origAudio };
    }
    meta.autoCleared = false;
    return { changed: false, autoCleared: false, restored: false, nextAudio: curAudio };
  }

  function syncPickerAudioInputUi(inp, nextAudio, autoCleared) {
    if (!inp) return;
    if (!inp.dataset.origPlaceholder) {
      inp.dataset.origPlaceholder = inp.getAttribute('placeholder') || '';
    }
    inp.dataset.programmaticAudioSync = '1';
    applyMediaInputValue(inp, nextAudio || '', 'audio');
    inp.placeholder = autoCleared
      ? 'Audio cleared for edit — will auto-regenerate on save/sync'
      : inp.dataset.origPlaceholder;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function syncExerciseAudioPreviewUi(container, gIdx, nextAudio, autoCleared) {
    if (!container) return;
    const audInp = container.querySelector(`[data-ex-field="${gIdx}:audioUrl"]`);
    if (!audInp) return;
    audInp.value = nextAudio || '';
    if (!audInp.dataset.origPlaceholder) {
      audInp.dataset.origPlaceholder = audInp.getAttribute('placeholder') || '/audio/q01.mp3 or assets/audio/... (optional)';
    }
    audInp.placeholder = autoCleared
      ? 'Audio cleared for edit — will auto-regenerate on save/sync'
      : audInp.dataset.origPlaceholder;

    const fieldWrap = audInp.closest('div')?.parentElement;
    if (!fieldWrap) return;
    const inputRow = audInp.parentElement;
    let clearBtn = fieldWrap.querySelector(`[data-ex-clear-img="${gIdx}:audioUrl"]`);
    let previewAudio = fieldWrap.querySelector('audio');

    if (!nextAudio) {
      if (clearBtn) clearBtn.hidden = true;
      if (previewAudio) {
        try {
          previewAudio.pause();
        } catch (_) {}
        previewAudio.hidden = true;
      }
      return;
    }

    if (!clearBtn && inputRow) {
      clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'admin-btn admin-btn-secondary admin-btn-sm';
      clearBtn.setAttribute('data-ex-clear-img', `${gIdx}:audioUrl`);
      clearBtn.title = 'Clear audio';
      clearBtn.style.cssText = 'white-space:nowrap; color:#b91c1c;';
      clearBtn.textContent = 'Clear';
      clearBtn.onclick = () => {
        const row = state.editingExercisesList[gIdx];
        if (!row) return;
        markManualAudioEdit(row, '', 'audioUrl');
        syncExerciseAudioPreviewUi(container, gIdx, '', false);
        toast('Cleared question audio. Click Save All Exercises to persist.');
      };
      inputRow.appendChild(clearBtn);
    }
    if (clearBtn) clearBtn.hidden = false;

    const resolvedSrc = assetUrl(nextAudio);
    if (!previewAudio) {
      previewAudio = document.createElement('audio');
      previewAudio.controls = true;
      previewAudio.preload = 'none';
      previewAudio.style.cssText = 'height:28px; width:100%; margin-top:4px;';
      previewAudio.setAttribute(
        'onerror',
        'if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this)) return;'
      );
      fieldWrap.appendChild(previewAudio);
    }
    previewAudio.setAttribute('src', resolvedSrc);
    previewAudio.setAttribute('data-lp-media-raw', nextAudio);
    previewAudio.hidden = false;
    try {
      previewAudio.load();
    } catch (_) {}
  }

  async function requestAdminGenerateAudioItems(items) {
    const cleanItems = Array.isArray(items) ? items : [];
    if (!cleanItems.length) {
      return { success: true, generatedCount: 0, reusedCount: 0, failedCount: 0, results: [] };
    }
    const headers = Object.assign({ 'Content-Type': 'application/json' }, await buildAdminAuthHeaders());
    const body = JSON.stringify({ items: cleanItems });
    let res;
    let json = null;
    if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
      const attempt = await window.LinguaBackend.fetchApiWithFailover(
        '/api/admin/generate-audio',
        { method: 'POST', headers, body },
        { retries: 0, timeoutMs: 60000 }
      );
      res = attempt.res;
      json = attempt.parsed && attempt.parsed.data ? attempt.parsed.data : null;
    } else {
      res = await fetch(apiUrl('/api/admin/generate-audio'), { method: 'POST', headers, body });
      json = await res.json().catch(() => null);
    }
    if (!res || !res.ok || !json || !json.success) {
      throw new Error((json && json.error) || `Audio generation failed (HTTP ${res ? res.status : 'error'}).`);
    }
    return json;
  }

  function syncAudioBaselineAfterGenerate(row, { spokenText, voice, url, audioKey = 'audio' }) {
    if (!row || typeof row !== 'object') return;
    setRowAudioValByField(row, audioKey, url);
    audioBaselineMap.set(row, {
      origText: normTextForAudioTracker(spokenText),
      origVoice: normVoiceForAudioTracker(voice),
      origAudio: String(url || '').trim(),
      manualAudioEdited: false,
      autoCleared: false
    });
  }

  async function generateAndSelectAudioForRow({ row, prefix, lessonId, order, text, voice, audioKey = 'audio' }) {
    const cleanText = normTextForAudioTracker(text);
    if (!cleanText) {
      throw new Error('Enter a Mandarin sentence or word first before generating audio.');
    }
    const voiceNorm = normVoiceForAudioTracker(voice) || 'female';
    const json = await requestAdminGenerateAudioItems([
      {
        prefix,
        lessonId: String(lessonId || 'item').trim() || 'item',
        order: Number.isFinite(Number(order)) ? Number(order) : 1,
        text: cleanText,
        voice: voiceNorm
      }
    ]);
    const first = Array.isArray(json.results) ? json.results[0] : null;
    if (!first || !first.ok || !first.url) {
      throw new Error((first && (first.error || first.reason)) || 'Could not generate natural Mandarin audio.');
    }
    if (row) {
      syncAudioBaselineAfterGenerate(row, {
        spokenText: cleanText,
        voice: voiceNorm,
        url: first.url,
        audioKey
      });
    }
    return {
      url: first.url,
      reused: Boolean(first.reused),
      voice: voiceNorm,
      githubSynced: Boolean(first.githubSynced)
    };
  }

  async function autoGeneratePendingRowsForSave({
    rows,
    prefix,
    lessonId,
    audioKey = 'audio',
    getText,
    getOrder,
    onProgress
  }) {
    const list = Array.isArray(rows) ? rows : [];
    const pending = [];
    list.forEach((row, idx) => {
      if (!row || typeof row !== 'object') return;
      const text = normTextForAudioTracker(typeof getText === 'function' ? getText(row, idx) : '');
      const existingAudio = getRowAudioValByField(row, audioKey);
      if (!text || existingAudio) return;
      const itemLessonId = String(row.lessonId || lessonId || 'item').trim() || 'item';
      const itemOrder = typeof getOrder === 'function' ? getOrder(row, idx) : Number(row.order) || idx + 1;
      const voice = normVoiceForAudioTracker(row.audioVoice || row.audio_voice) || 'female';
      pending.push({ row, idx, prefix, lessonId: itemLessonId, order: itemOrder, text, voice });
    });

    if (!pending.length) {
      return { total: 0, generatedCount: 0, reusedCount: 0, failedCount: 0, updatedIndices: [] };
    }

    let generatedCount = 0;
    let reusedCount = 0;
    let failedCount = 0;
    let lastError = '';
    const updatedIndices = [];
    const batchSize = 8;

    try {
      for (let start = 0; start < pending.length; start += batchSize) {
        const chunk = pending.slice(start, start + batchSize);
        if (typeof onProgress === 'function') {
          onProgress({ done: start, total: pending.length });
        }
        const json = await requestAdminGenerateAudioItems(
          chunk.map((item, cIdx) => ({
            id: cIdx,
            prefix: item.prefix,
            lessonId: item.lessonId,
            order: item.order,
            text: item.text,
            voice: item.voice
          }))
        );
        const results = Array.isArray(json.results) ? json.results : [];
        chunk.forEach((item, cIdx) => {
          const r = results[cIdx];
          if (r && r.ok && r.url) {
            syncAudioBaselineAfterGenerate(item.row, {
              spokenText: item.text,
              voice: item.voice,
              url: r.url,
              audioKey
            });
            updatedIndices.push(item.idx);
            if (r.reused) reusedCount += 1;
            else generatedCount += 1;
          } else {
            failedCount += 1;
            if (r && r.error) lastError = r.error;
          }
        });
      }
      if (typeof onProgress === 'function') {
        onProgress({ done: pending.length, total: pending.length });
      }
    } catch (err) {
      failedCount = Math.max(failedCount, pending.length - generatedCount - reusedCount);
      lastError = err instanceof Error ? err.message : 'Audio generation unavailable.';
    }

    return {
      total: pending.length,
      generatedCount,
      reusedCount,
      failedCount,
      lastError,
      updatedIndices
    };
  }

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isGameActiveFlag(val) {
    if (val === false || val === 0) return false;
    const s = String(val ?? 'TRUE').trim().toLowerCase();
    return s !== 'false' && s !== '0' && s !== 'hidden' && s !== 'inactive';
  }

  function parsePriceInput(val, defaultVal = 0) {
    if (typeof val === 'number') return Math.max(0, val);
    const clean = String(val || '').replace(/,/g, '').replace(/[^0-9.]/g, '').trim();
    const num = Number(clean);
    return Number.isFinite(num) ? Math.max(0, Math.round(num)) : defaultVal;
  }

  function formatPriceInput(val) {
    const num = parsePriceInput(val);
    return num.toLocaleString();
  }

  function getCoursePriceFromMap(map, courseName, fallback) {
    const targetSlug = courseSlug(courseName);
    if (map && typeof map === 'object') {
      for (const [k, v] of Object.entries(map)) {
        if (courseSlug(k) === targetSlug && v !== undefined && v !== null && v !== '') {
          const n = parsePriceInput(v, NaN);
          if (Number.isFinite(n) && n >= 0) return n;
        }
      }
    }
    return fallback;
  }

  function toast(msg, type = 'success') {
    if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
      window.LinguaAuthUI.showToast(msg, type);
    }
  }

  function setSyncStatus(text) {
    const el = document.getElementById('adminSyncStatus');
    if (el) el.textContent = text;
  }

  function isOptionalGithubSkipMessage(msg) {
    return /github_token.*not\s+configured|github\s+not\s+configured/i.test(String(msg || ''));
  }

  function isGithubTokenPermissionError(msg, errorCode) {
    const code = String(errorCode || '').trim().toLowerCase();
    if (code === 'insufficient_permissions' || code === 'invalid_token' || code === 'missing_token') {
      return true;
    }
    return /resource not accessible by personal access token|insufficient_permissions|missing_token|invalid_token|contents:\s*read and write|http\s*40[13]|bad credentials|forbidden|permission denied/i.test(
      String(msg || '')
    );
  }

  function formatMediaUploadGithubNote(fileName, ghErrText) {
    if (isGithubTokenPermissionError(ghErrText)) {
      return `Saved ${fileName} safely to Cloudflare storage (loads now). GitHub backup needs "Contents: Read and write" permission — open Site Settings → How to Fix Token, then click Sync Unsynced Media.`;
    }
    return `Uploaded ${fileName} to Cloudflare storage (GitHub sync note: ${ghErrText}).`;
  }

  function setGithubTokenFixGuideVisible(visible) {
    const guideEl = document.getElementById('cfgGithubTokenFixGuide');
    const toggleBtn = document.getElementById('btnToggleGithubFixGuide');
    if (!guideEl) return;
    guideEl.hidden = !visible;
    if (toggleBtn) {
      toggleBtn.textContent = visible ? 'Hide Token Guide' : 'How to Fix Token';
    }
  }

  function renderGithubTokenFixGuideHtml() {
    const cmd = 'npx wrangler secret put GITHUB_TOKEN';
    return `
      <div id="cfgGithubTokenFixGuide" style="margin-top:12px; padding:14px 16px; border:1px solid #f59e0b; background:#fffbeb; border-radius:10px; font-size:0.83rem; color:#451a03;" hidden>
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
          <div>
            <strong style="font-size:0.9rem; color:#92400e;">Fix "Resource not accessible by personal access token" (GitHub Sync)</strong>
            <div style="color:#78350f; margin-top:2px;">Your uploaded images are already safe on Cloudflare and load right now. Update your Worker's <code>GITHUB_TOKEN</code> secret once so GitHub mirrors all images &amp; Excel files cleanly:</div>
          </div>
          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnCloseGithubFixGuide">Dismiss</button>
        </div>
        <ol style="margin:8px 0 0 18px; padding:0; display:grid; gap:7px; line-height:1.45;">
          <li>
            Create or edit a <strong>Fine-grained Personal Access Token</strong> on GitHub:
            <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer" style="color:#b45309; font-weight:700; text-decoration:underline;">Open GitHub Token Settings ↗</a>
          </li>
          <li>
            Under <strong>Repository access</strong>, select <code>suyi-kyaw/edu-learning-hub</code>. Under <strong>Repository permissions</strong>, set <strong>Contents</strong> to <strong>Read and write</strong> (Metadata stays Read-only), then generate &amp; copy the token.
          </li>
          <li>
            Save the new token to your Cloudflare Worker secret (run in your project terminal, or update <code>GITHUB_TOKEN</code> in Cloudflare Dashboard → Workers → <code>edu-learning-hub</code> → Settings → Variables and Secrets):
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:6px;">
              <code style="background:#fef3c7; border:1px solid #fcd34d; color:#78350f; padding:4px 9px; border-radius:6px; font-size:0.8rem;">${cmd}</code>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnCopyWranglerTokenCmd">Copy Command</button>
            </div>
          </li>
          <li>
            Click <strong>Test GitHub Sync</strong> above to verify write access, then click <strong>Sync Unsynced Media to GitHub</strong> below to migrate all Cloudflare-only images and automatically update links across lessons, stories, reels, and site settings.
          </li>
        </ol>
      </div>
    `;
  }

  const RECENT_GH_SYNC_STORAGE_KEY = 'jiede_admin_recent_github_sync_stamps_v1';
  const RECENT_GH_SYNC_TTL_MS = 15 * 60 * 1000;
  const PAGES_DEPLOY_WINDOW_MS = 3 * 60 * 1000;
  let recentGithubSyncMemory = null;

  function normalizeSyncDomainKey(key) {
    const k = String(key || '').trim().toLowerCase();
    if (k === 'siteconfig' || k === 'site-config' || k === 'homepage') return 'homepage';
    if (k === 'games' || k === 'lessons') return 'lessons';
    if (k === 'stories') return 'stories';
    if (k === 'reels') return 'reels';
    if (k === 'users') return 'users';
    return k;
  }

  function parseSyncIsoMs(iso) {
    const ms = Date.parse(String(iso || ''));
    return Number.isFinite(ms) ? ms : 0;
  }

  function readRecentGithubSyncMap() {
    if (recentGithubSyncMemory && typeof recentGithubSyncMemory === 'object') {
      return recentGithubSyncMemory;
    }
    let parsed = {};
    try {
      const raw = window.sessionStorage ? window.sessionStorage.getItem(RECENT_GH_SYNC_STORAGE_KEY) : '';
      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') parsed = obj;
      }
    } catch (_) {}
    recentGithubSyncMemory = parsed;
    return recentGithubSyncMemory;
  }

  function recordRecentGithubSyncStamp(domainKey, isoStamp) {
    const norm = normalizeSyncDomainKey(domainKey);
    if (!norm || !isoStamp) return;
    const ms = parseSyncIsoMs(isoStamp);
    if (!ms) return;
    const map = readRecentGithubSyncMap();
    const prev = map[norm];
    const prevMs = prev ? parseSyncIsoMs(prev.updatedAt) : 0;
    if (ms >= prevMs) {
      map[norm] = {
        updatedAt: String(isoStamp),
        committedAt: Date.now()
      };
      try {
        if (window.sessionStorage) {
          window.sessionStorage.setItem(RECENT_GH_SYNC_STORAGE_KEY, JSON.stringify(map));
        }
      } catch (_) {}
    }
  }

  function getRecentGithubSyncEntry(domainKey) {
    const norm = normalizeSyncDomainKey(domainKey);
    const map = readRecentGithubSyncMap();
    const entry = map[norm];
    if (!entry || !entry.updatedAt) return null;
    if (Date.now() - Number(entry.committedAt || 0) > RECENT_GH_SYNC_TTL_MS) {
      return null;
    }
    return entry;
  }

  function getEffectiveGithubSyncStamp(domainKey, serverGhTs, verifiedGhTs) {
    const recent = getRecentGithubSyncEntry(domainKey);
    const candidates = [serverGhTs, verifiedGhTs, recent ? recent.updatedAt : ''].filter((s) => Boolean(String(s || '').trim()));
    let best = '';
    let bestMs = 0;
    for (const c of candidates) {
      const ms = parseSyncIsoMs(c);
      if (ms > bestMs) {
        bestMs = ms;
        best = String(c);
      }
    }
    return best || candidates[0] || '';
  }

  function isDomainCoveredByVerifiedGithubSync(domainKey, d1UpdatedAt, verifiedGhTs) {
    const d1Ms = parseSyncIsoMs(d1UpdatedAt);
    if (!d1Ms) return false;
    const recent = getRecentGithubSyncEntry(domainKey);
    const bestVerifiedMs = Math.max(parseSyncIsoMs(verifiedGhTs), recent ? parseSyncIsoMs(recent.updatedAt) : 0);
    return bestVerifiedMs > 0 && bestVerifiedMs >= d1Ms - 2000;
  }

  function summarizeConnectionPendingDomains(domainsObj) {
    const domains = domainsObj && typeof domainsObj === 'object' ? domainsObj : {};
    const order = ['homepage', 'stories', 'reels', 'lessons', 'users', 'media'];
    const defaultLabels = {
      homepage: 'Homepage & Contact',
      stories: 'Stories & Exercises',
      reels: 'Short Reels',
      lessons: 'Lessons & Games',
      users: 'Users & Memberships',
      media: 'Uploaded Media Files'
    };
    const pendingItems = [];
    const deployingItems = [];

    for (const key of order) {
      const d = domains[key];
      if (!d) continue;
      const label = String(d.label || defaultLabels[key] || key);
      if (key === 'media') {
        const activeUnsynced = Number(
          d.activeUnsyncedCount !== undefined ? d.activeUnsyncedCount : d.unsyncedCount || 0
        );
        if (activeUnsynced > 0) {
          pendingItems.push({
            key,
            label,
            direction: 'd1-to-github',
            reason: `${activeUnsynced} active uploaded file(s) on Cloudflare only`
          });
        }
        continue;
      }
      const needsSync = d.direction !== 'in-sync' || Boolean(d.mirrorMismatch);
      if (!needsSync) continue;
      if (
        (d.direction === 'd1-to-github' || d.mirrorMismatch) &&
        isDomainCoveredByVerifiedGithubSync(key, d.d1UpdatedAt, d.verifiedGithubSyncedAt)
      ) {
        deployingItems.push({
          key,
          label,
          reason: 'Committed to GitHub · waiting for CDN/Pages refresh'
        });
        continue;
      }
      pendingItems.push({
        key,
        label,
        direction: d.direction || 'd1-to-github',
        reason: String(d.reason || '').trim()
      });
    }
    return { pendingItems, deployingItems };
  }

  function formatPendingDomainsBannerMessage(pendingItems) {
    if (!Array.isArray(pendingItems) || pendingItems.length === 0) return '';
    const mediaItem = pendingItems.find((p) => p.key === 'media');
    if (pendingItems.length === 1) {
      const only = pendingItems[0];
      const reasonSuffix = only.reason ? ` (${only.reason.replace(/\.$/, '')})` : '';
      return `1 domain needs sync between Cloudflare and GitHub/Excel: ${only.label}${reasonSuffix}. Click "Sync to GitHub Now" so all devices stay identical.`;
    }
    const names = pendingItems.map((p) => p.label).join(', ');
    if (mediaItem) {
      return `${pendingItems.length} domains need sync (${names}) — including ${mediaItem.reason}. Click "Sync to GitHub Now" so all devices stay identical.`;
    }
    return `${pendingItems.length} domains need sync between Cloudflare and GitHub/Excel: ${names}. Click "Sync to GitHub Now" so all devices stay identical.`;
  }

  function showAdminGithubSyncAlert(message) {
    const banner = document.getElementById('adminGithubSyncAlertBanner');
    const textEl = document.getElementById('adminGithubSyncAlertText');
    if (!banner) return;
    if (textEl && message) {
      textEl.textContent = String(message);
    }
    banner.hidden = false;
    banner.style.display = 'flex';
  }

  function clearAdminGithubSyncAlert() {
    const banner = document.getElementById('adminGithubSyncAlertBanner');
    if (!banner) return;
    banner.hidden = true;
    banner.style.display = 'none';
  }

  let bgConnectionCheckInFlight = false;
  async function checkAdminSyncAlertInBackground() {
    if (bgConnectionCheckInFlight) return;
    if (!state.authState || !state.authState.isAdmin) return;
    bgConnectionCheckInFlight = true;
    try {
      const authHeaders = await buildAdminAuthHeaders();
      const attempt =
        window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function'
          ? await window.LinguaBackend.fetchApiWithFailover('/api/admin/connection-status?t=' + Date.now(), {
              method: 'GET',
              headers: authHeaders
            }, { retries: 0, timeoutMs: 6000 })
          : null;
      const res = attempt
        ? attempt.res
        : await fetch(apiUrl('/api/admin/connection-status') + '?t=' + Date.now(), {
            method: 'GET',
            headers: authHeaders
          });
      if (!res.ok) return;
      const data = attempt ? attempt.parsed && attempt.parsed.data : await res.json().catch(() => null);
      if (!data || !data.success || !data.domains) return;
      const { pendingItems } = summarizeConnectionPendingDomains(data.domains);
      const pending = pendingItems.length;
      const navBadge = document.getElementById('countConnection');
      if (navBadge) {
        navBadge.textContent = pending > 0 ? String(pending) : 'OK';
      }
      if (pending > 0) {
        showAdminGithubSyncAlert(formatPendingDomainsBannerMessage(pendingItems));
      } else {
        clearAdminGithubSyncAlert();
      }
    } catch (_) {
      // Silent background check
    } finally {
      bgConnectionCheckInFlight = false;
    }
  }

  function applySyncFeedback(res, syncedMsg, localMsg) {
    if (res && res.syncedToServer) {
      const ghOk = Boolean(res.githubSync && res.githubSync.ok);
      const ghErrText = String((res.githubSync && (res.githubSync.error || res.githubSync.reason)) || '').trim();
      const ghSkipped = Boolean(res.githubSync && res.githubSync.skipped) || isOptionalGithubSkipMessage(ghErrText);
      const unsyncedMedia = Array.isArray(res.unsyncedMedia) ? res.unsyncedMedia : [];
      const healedMediaCount = Number(res.healedMediaCount || 0);
      const healedSuffix = healedMediaCount > 0 ? ` (${healedMediaCount} media link(s) healed to GitHub)` : '';
      state.lastSyncNotice = null;
      if (ghOk && unsyncedMedia.length === 0) {
        clearAdminGithubSyncAlert();
        setSyncStatus('Synced to Cloudflare DB & GitHub Excel');
        toast(syncedMsg + healedSuffix);
      } else if (unsyncedMedia.length > 0) {
        const firstFile = unsyncedMedia[0] && (unsyncedMedia[0].filename || unsyncedMedia[0].mediaId) ? String(unsyncedMedia[0].filename || unsyncedMedia[0].mediaId) : 'uploaded file';
        const alertMsg = `${unsyncedMedia.length} active uploaded file(s) (e.g. ${firstFile}) could not commit to GitHub yet. Click "Sync to GitHub Now" so non-VPN devices load them.`;
        showAdminGithubSyncAlert(alertMsg);
        setSyncStatus('Saved to Cloudflare (GitHub media sync pending)');
        toast(`${syncedMsg.replace(/\.$/, '')}${healedSuffix} — ${alertMsg}`, 'info');
      } else if (res.githubSync && !ghOk && !ghSkipped && ghErrText) {
        setSyncStatus('Saved to Cloudflare DB');
        if (isGithubTokenPermissionError(ghErrText)) {
          showAdminGithubSyncAlert('GitHub backup needs "Contents: Read and write" permission. Open Connection tab → How to Fix Token, then click Sync to GitHub Now.');
          toast(
            `${syncedMsg.replace(/\.$/, '')} — Saved live to Cloudflare DB. GitHub backup needs "Contents: Read and write" permission (open Connection tab → How to Fix Token).`,
            'info'
          );
        } else {
          showAdminGithubSyncAlert(`Saved to Cloudflare DB, but GitHub mirror failed (${ghErrText}). Click "Sync to GitHub Now" so non-VPN devices get this update.`);
          toast(`${syncedMsg.replace(/\.$/, '')} — Saved live to Cloudflare DB (GitHub sync note: ${ghErrText}).`, 'info');
        }
      } else if (res.githubSync && !ghOk) {
        setSyncStatus('Saved to Cloudflare DB');
        toast(syncedMsg + healedSuffix);
      } else {
        setSyncStatus('Synced to Excel & DB');
        toast(syncedMsg + healedSuffix);
      }
    } else if (res && res.firebaseSynced) {
      state.lastSyncNotice = {
        syncedToServer: false,
        firebaseSynced: true,
        reason: 'firebase-cloud-relay',
        error: res.workerError || ''
      };
      setSyncStatus('Synced to Firebase Cloud (GitHub Mirror Pending)');
      toast(
        `${syncedMsg.replace(/\.$/, '')} — Published via Firebase Cloud! All browsers and devices can see this immediately. Click Connection → Sync on a connected/VPN browser to mirror to GitHub Excel.`,
        'success'
      );
    } else {
      state.lastSyncNotice = {
        syncedToServer: false,
        reason: (res && res.syncReason) || 'local-only',
        error: res && res.syncError
      };
      const needsAuth = res && (res.syncReason === 'auth-required' || res.syncReason === 'firebase-auth-required' || res.needsGoogleAuth);
      const isStaticHost = res && res.syncReason === 'static-host';
      setSyncStatus(
        needsAuth
          ? 'Saved locally · Click Upload Local Draft to sign in with Google'
          : isStaticHost
          ? 'Saved locally (Export Excel to publish)'
          : 'Saved locally (pending sync)'
      );
      let msg = localMsg;
      if (res && (res.syncReason === 'firebase-auth-required' || res.needsGoogleAuth)) {
        msg = `${localMsg} (Worker offline without VPN — click "Upload Local Draft" to sign in with Google syndkyaw@gmail.com and publish via Firebase Cloud.)`;
      } else if (needsAuth) {
        msg = `${localMsg} (Sign out & sign back in once to auto-sync to Excel & DB.)`;
      } else if (res && res.syncError) {
        msg = `${localMsg} (${res.syncError})`;
      }
      toast(msg, needsAuth || isStaticHost ? 'info' : res && res.syncReason === 'server-error' ? 'error' : 'success');
    }
  }

  function apiUrl(path) {
    if (window.LinguaBackend && typeof window.LinguaBackend.apiUrl === 'function') {
      return window.LinguaBackend.apiUrl(path);
    }
    return path;
  }

  function assetUrl(url) {
    if (window.LinguaBackend && typeof window.LinguaBackend.assetUrl === 'function') {
      return window.LinguaBackend.assetUrl(url);
    }
    return url;
  }

  const resolveAssetUrl = assetUrl;

  function hasBackend() {
    if (window.LinguaBackend && typeof window.LinguaBackend.hasBackend === 'function') {
      return window.LinguaBackend.hasBackend();
    }
    return true;
  }

  function getActiveWorkbookFileName() {
    if (state.activeTab === 'reels') return 'reels_stories.xlsx';
    if (state.activeTab === 'lessons' || state.activeTab === 'games') return 'lessons.xlsx';
    if (state.activeTab === 'home') return 'site-config.json';
    return 'stories.xlsx';
  }

  async function updateBackendBadge() {
    const badge = document.getElementById('adminBackendBadge');
    if (!badge) return;
    const isStatic =
      window.LinguaBackend &&
      typeof window.LinguaBackend.isStaticGithubHost === 'function' &&
      window.LinguaBackend.isStaticGithubHost();
    const remoteBase =
      window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
        ? window.LinguaBackend.getApiBase()
        : '';

    if (isStatic && !remoteBase) {
      badge.classList.remove('is-connected');
      badge.classList.add('is-warning');
      badge.textContent = 'Static GitHub Pages (No Worker)';
      return;
    }

    try {
      const check =
        window.LinguaBackend && typeof window.LinguaBackend.testConnection === 'function'
          ? await window.LinguaBackend.testConnection()
          : await fetch(apiUrl('/api/database/status?t=' + Date.now()), { cache: 'no-store' }).then(async (r) => {
              const json = await r.json().catch(() => null);
              return json ? { ok: Boolean(r.ok && json.success && json.status !== 'disconnected'), ...json } : { ok: false };
            });

      if (check && check.ok) {
        badge.classList.remove('is-warning');
        badge.classList.add('is-connected');
        const hasR2 = Boolean(check.storage && check.storage.r2);
        const limitMb = Math.round((Number(check.maxUploadBytes) || 50 * 1024 * 1024) / (1024 * 1024));
        const modeLabel = hasR2 ? 'D1 + R2' : 'D1';
        const tblCount = Array.isArray(check.tables)
          ? check.tables.length
          : (Number(check.tableCount) || 0);
        const tblSuffix = tblCount > 0 ? `${tblCount} tbl · ` : '';
        badge.textContent = remoteBase
          ? `Remote Worker ${modeLabel} (${tblSuffix}${limitMb}MB)`
          : `Cloudflare ${modeLabel} & Excel (${tblSuffix}${limitMb}MB)`;
        return;
      }
    } catch (_) {}

    // Worker is unreachable (e.g., non-VPN ISP blocking *.workers.dev) — check Firebase Cloud Relay availability
    try {
      if (window.LinguaAuth && typeof window.LinguaAuth.checkFirestoreRelayAvailable === 'function') {
        const fbStatus = await window.LinguaAuth.checkFirestoreRelayAvailable(false);
        if (fbStatus && fbStatus.reachable) {
          if (fbStatus.adminReady) {
            badge.classList.remove('is-warning');
            badge.classList.add('is-connected');
            badge.textContent = 'Firebase Cloud Sync Active (Worker Offline · Non-VPN)';
            badge.title = 'Cloudflare Worker is unreachable on this network, so edits sync live via Firebase Cloud across all browsers and devices.';
            return;
          }
          badge.classList.remove('is-connected');
          badge.classList.add('is-warning');
          badge.textContent = 'Firebase Cloud Ready (Worker Offline · Click Upload to Sign in Google)';
          badge.title = 'Cloudflare Worker is unreachable without VPN. Click Upload Local Draft to sign in with Google (syndkyaw@gmail.com) and sync via Firebase Cloud.';
          return;
        }
      }
    } catch (_) {}

    badge.classList.remove('is-connected');
    badge.classList.add('is-warning');
    badge.textContent = remoteBase
      ? 'Remote Worker Disconnected (Excel Fallback)'
      : 'D1 Disconnected (Excel Fallback)';
  }

  function isSameId(a, b) {
    return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  }

  function normalizeCourseName(val) {
    if (window.LinguaAuth && typeof window.LinguaAuth.normalizeCourseName === 'function') {
      return window.LinguaAuth.normalizeCourseName(val);
    }
    const raw = String(val || '').trim();
    if (!raw) return 'HSK 2';
    const compact = raw.toLowerCase().replace(/[\s_-]+/g, '');
    if (compact === 'hsk1') return 'HSK 1';
    if (compact === 'hsk2') return 'HSK 2';
    if (compact === 'hsk3') return 'HSK 3';
    if (compact === 'hsk4') return 'HSK 4';
    return raw.slice(0, 80);
  }

  function courseSlug(val) {
    return String(val || '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  }

  function getLessonCourse(lesson) {
    if (window.LinguaAuth && typeof window.LinguaAuth.getLessonCourseName === 'function') {
      return window.LinguaAuth.getLessonCourseName(lesson);
    }
    if (!lesson || typeof lesson !== 'object') return 'HSK 2';
    const raw = String(lesson.course || lesson.courseName || lesson.category || '').trim();
    if (raw) return normalizeCourseName(raw);
    return 'HSK 2';
  }

  function getAdminCoursesList() {
    const out = [];
    const seen = new Set();
    const pushCourse = (name) => {
      const raw = String(name || '').trim();
      if (!raw) return;
      const norm = normalizeCourseName(raw);
      const slug = courseSlug(norm);
      if (slug && !seen.has(slug)) {
        seen.add(slug);
        out.push(norm);
      }
    };
    const cfg = state.siteConfig || {};
    if (Array.isArray(cfg.courses)) {
      cfg.courses.forEach(pushCourse);
    }
    if (cfg.coursePrices && typeof cfg.coursePrices === 'object') {
      Object.keys(cfg.coursePrices).forEach(pushCourse);
    }
    (state.lessonsData.Lessons || []).forEach((l) => pushCourse(getLessonCourse(l)));
    if (!out.length && !Array.isArray(cfg.courses)) {
      pushCourse('HSK 2');
    }
    return out;
  }

  function getCourseExerciseCountAdmin(courseName) {
    const targetSlug = courseSlug(courseName);
    if (!targetSlug) return 0;
    const courseLessonIds = new Set(
      (state.lessonsData.Lessons || [])
        .filter((l) => courseSlug(getLessonCourse(l)) === targetSlug)
        .map((l) => String(l.id || '').trim().toLowerCase())
        .filter(Boolean)
    );
    if (!courseLessonIds.size) return 0;
    return (state.lessonsData.Exercises || []).filter((ex) =>
      courseLessonIds.has(String(ex?.lessonId || '').trim().toLowerCase())
    ).length;
  }

  function getLessonExerciseCountAdmin(lessonId) {
    const idKey = String(lessonId || '').trim().toLowerCase();
    if (!idKey) return 0;
    return (state.lessonsData.Exercises || []).filter((ex) => isSameId(ex?.lessonId, idKey)).length;
  }

  function getDefaultLessonPriceAdmin() {
    if (window.LinguaAuth && typeof window.LinguaAuth.getDefaultLessonPrice === 'function') {
      return window.LinguaAuth.getDefaultLessonPrice();
    }
    const cfg = state.siteConfig || {};
    const p = Number(cfg.lessonPrice);
    return Number.isFinite(p) && p >= 0 ? Math.round(p) : 75000;
  }

  function getDefaultPracticePriceAdmin() {
    if (window.LinguaAuth && typeof window.LinguaAuth.getDefaultPracticePrice === 'function') {
      return window.LinguaAuth.getDefaultPracticePrice();
    }
    const cfg = state.siteConfig || {};
    const p = Number(cfg.practicePrice);
    return Number.isFinite(p) && p >= 0 ? Math.round(p) : 55000;
  }

  function getCoursePracticePriceAdmin(courseName) {
    if (window.LinguaAuth && typeof window.LinguaAuth.getCoursePracticePrice === 'function') {
      return window.LinguaAuth.getCoursePracticePrice(courseName);
    }
    const cfg = state.siteConfig || {};
    const defCoursePrac = courseSlug(courseName) === 'hsk2' ? 200000 : getDefaultPracticePriceAdmin();
    return getCoursePriceFromMap(cfg.coursePracticePrices || {}, courseName, defCoursePrac);
  }

  async function syncPaidLessonsWithDefaultPrices(prevLessonPrice, prevPracticePrice, nextLessonPrice, nextPracticePrice, forceApplyAllPaid = false) {
    const lessonsArr = Array.isArray(state.lessonsData?.Lessons) ? state.lessonsData.Lessons : [];
    if (!lessonsArr.length) return;
    const nowIso = new Date().toISOString();
    let lessonsChanged = false;
    const catalogUpdates = [];
    const nextLessons = lessonsArr.map((l) => {
      if (!l || typeof l !== 'object') return l;
      const id = String(l.id || l.lessonId || '').trim();
      if (!id) return l;
      const cName = getLessonCourse(l);
      const exCount = getLessonExerciseCountAdmin(id);
      const pricing = window.LinguaAuth
        ? window.LinguaAuth.getLessonPricing({ ...l, course: cName, exerciseCount: exCount })
        : { accessType: String(l.accessType || 'paid').toLowerCase() === 'free' ? 'free' : 'paid', price: Number(l.price) || prevLessonPrice, practicePrice: Number(l.practicePrice) || 0, hasExercises: exCount > 0 };
      if (pricing.accessType !== 'paid') return l;

      let curFull = Number(pricing.price) > 0 ? Math.round(Number(pricing.price)) : prevLessonPrice;
      let curPrac = Number.isFinite(Number(pricing.practicePrice)) && Number(pricing.practicePrice) >= 0 ? Math.round(Number(pricing.practicePrice)) : 0;

      let updatedFull = curFull;
      let updatedPrac = curPrac;

      if (forceApplyAllPaid || curFull === prevLessonPrice || curFull === 75000 || Number(l.price) <= 0) {
        updatedFull = nextLessonPrice;
      }
      if (exCount > 0 && (forceApplyAllPaid || curPrac === prevPracticePrice || (curPrac === 55000 && prevPracticePrice === 55000))) {
        updatedPrac = nextPracticePrice;
      }

      const rowNeedUpdate =
        Number(l.price) !== updatedFull ||
        Number(l.practicePrice) !== updatedPrac ||
        String(l.accessType || '').toLowerCase() !== 'paid';

      const updatedRow = rowNeedUpdate
        ? {
            ...l,
            accessType: 'paid',
            price: updatedFull,
            practicePrice: updatedPrac,
            updatedAt: nowIso
          }
        : l;
      if (rowNeedUpdate) lessonsChanged = true;

      catalogUpdates.push({
        lessonId: id,
        title: String(l.title || id).trim(),
        course: cName,
        accessType: 'paid',
        price: updatedFull,
        practicePrice: updatedPrac,
        hasExercises: exCount > 0
      });
      return updatedRow;
    });

    if (lessonsChanged) {
      try {
        const res = await getContentStore().saveLessonsSheets({
          ...state.lessonsData,
          Lessons: nextLessons
        });
        if (res && res.sheets) {
          state.lessonsData = { ...state.lessonsData, ...res.sheets };
        } else {
          state.lessonsData.Lessons = nextLessons;
        }
      } catch (_) {
        state.lessonsData.Lessons = nextLessons;
      }
    }
    if (catalogUpdates.length > 0 && window.LinguaAuth && typeof window.LinguaAuth.saveLessonCatalogItems === 'function') {
      try {
        await window.LinguaAuth.saveLessonCatalogItems(catalogUpdates);
      } catch (_) {}
    }
    try {
      localStorage.removeItem('linguapath_local_lesson_pricing');
    } catch (_) {}
  }

  function parseShowInLessonPageAdmin(valOrRow, defaultVal = true) {
    let raw = valOrRow;
    if (valOrRow && typeof valOrRow === 'object') {
      raw =
        valOrRow.showInLessonPage !== undefined
          ? valOrRow.showInLessonPage
          : valOrRow.show_in_lesson_page !== undefined
          ? valOrRow.show_in_lesson_page
          : valOrRow['Show In Lesson Page'];
    }
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      return Boolean(defaultVal);
    }
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw !== 0;
    const s = String(raw).trim().toLowerCase();
    if (s === 'false' || s === '0' || s === 'no' || s === 'off' || s === 'hidden' || s === 'draft') {
      return false;
    }
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on' || s === 'visible' || s === 'published') {
      return true;
    }
    return Boolean(defaultVal);
  }

  function parseShowInStoryPageAdmin(valOrRow, defaultVal = true) {
    let raw = valOrRow;
    if (valOrRow && typeof valOrRow === 'object') {
      raw =
        valOrRow.showInStoryPage !== undefined
          ? valOrRow.showInStoryPage
          : valOrRow.show_in_story_page !== undefined
          ? valOrRow.show_in_story_page
          : valOrRow['Show In Story Page'] !== undefined
          ? valOrRow['Show In Story Page']
          : valOrRow['Show in Story Page'];
    }
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      return Boolean(defaultVal);
    }
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw !== 0;
    const s = String(raw).trim().toLowerCase();
    if (s === 'false' || s === '0' || s === 'no' || s === 'off' || s === 'hidden' || s === 'draft') {
      return false;
    }
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on' || s === 'visible' || s === 'published') {
      return true;
    }
    return Boolean(defaultVal);
  }

  function isCourseHiddenAdmin(courseName) {
    const slug = courseSlug(courseName);
    if (!slug) return false;
    const cfg = state.siteConfig || (window.LinguaAuth && window.LinguaAuth.getSiteConfig ? window.LinguaAuth.getSiteConfig() : {});
    const hiddenList = Array.isArray(cfg && cfg.hiddenCourses) ? cfg.hiddenCourses : [];
    return hiddenList.some((c) => courseSlug(c) === slug);
  }

  function renderShowInLessonPageBanner({ checkboxId, badgeId, noteId = '', checked, label = 'Show in Lesson page for students', noteHtml = '', warningHtml = '' }) {
    const isChecked = Boolean(checked);
    return `
      <div style="margin-bottom:14px; padding:12px 14px; border-radius:10px; border:1px solid ${isChecked ? '#bbf7d0' : '#fde68a'}; background:${isChecked ? '#f0fdf4' : '#fffbeb'}; transition:background 0.15s, border-color 0.15s;" id="${escapeHTML(checkboxId)}_wrap">
        <label for="${escapeHTML(checkboxId)}" style="display:flex; align-items:flex-start; gap:10px; margin:0; cursor:pointer;">
          <input type="checkbox" id="${escapeHTML(checkboxId)}" ${isChecked ? 'checked' : ''} style="width:18px; height:18px; margin-top:2px; accent-color:#ea580c; cursor:pointer; flex-shrink:0;" />
          <div style="flex:1; min-width:0;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <strong style="font-size:0.92rem; color:#0f172a;">${escapeHTML(label)}</strong>
              <span id="${escapeHTML(badgeId)}" style="display:inline-block; padding:2px 8px; border-radius:999px; font-size:0.72rem; font-weight:700; ${
                isChecked
                  ? 'background:#dcfce7; color:#15803d; border:1px solid #86efac;'
                  : 'background:#fef3c7; color:#b45309; border:1px solid #fcd34d;'
              }">
                ${isChecked ? 'Visible to students' : 'Hidden draft'}
              </span>
            </div>
            ${noteHtml ? `<div ${noteId ? `id="${escapeHTML(noteId)}"` : ''} style="font-size:0.78rem; color:#475569; margin-top:4px; line-height:1.4;">${noteHtml}</div>` : ''}
            ${warningHtml ? `<div id="${escapeHTML(checkboxId)}_warn" style="font-size:0.76rem; color:#b45309; font-weight:600; margin-top:5px;">${warningHtml}</div>` : `<div id="${escapeHTML(checkboxId)}_warn" style="font-size:0.76rem; color:#b45309; font-weight:600; margin-top:5px;" hidden></div>`}
          </div>
        </label>
      </div>
    `;
  }

  function bindShowInLessonPageToggle(checkboxId, badgeId, onToggle) {
    const cb = document.getElementById(checkboxId);
    const badge = document.getElementById(badgeId);
    const wrap = document.getElementById(`${checkboxId}_wrap`);
    if (!cb) return;
    const syncStyle = () => {
      const isChecked = Boolean(cb.checked);
      if (badge) {
        badge.textContent = isChecked ? 'Visible to students' : 'Hidden draft';
        badge.style.background = isChecked ? '#dcfce7' : '#fef3c7';
        badge.style.color = isChecked ? '#15803d' : '#b45309';
        badge.style.borderColor = isChecked ? '#86efac' : '#fcd34d';
      }
      if (wrap) {
        wrap.style.background = isChecked ? '#f0fdf4' : '#fffbeb';
        wrap.style.borderColor = isChecked ? '#bbf7d0' : '#fde68a';
      }
      if (typeof onToggle === 'function') onToggle(isChecked);
    };
    cb.addEventListener('change', syncStyle);
    syncStyle();
  }

  function getCourseIntroVideoAdmin(courseName) {
    const slug = courseSlug(courseName);
    if (!slug) return '';
    const cfg = state.siteConfig || (window.LinguaAuth && window.LinguaAuth.getSiteConfig ? window.LinguaAuth.getSiteConfig() : {});
    const map = cfg && cfg.courseIntroVideos && typeof cfg.courseIntroVideos === 'object' ? cfg.courseIntroVideos : {};
    for (const [k, v] of Object.entries(map)) {
      if (courseSlug(k) === slug && typeof v === 'string' && v.trim()) {
        return v.trim();
      }
    }
    return '';
  }

  async function doCreateCourse(name, price, lessons, practicePrice, introVideoUrl, showInLessonPage = false) {
    if (window.LinguaAuth && typeof window.LinguaAuth.createCourseAdmin === 'function') {
      return await window.LinguaAuth.createCourseAdmin(name, price, lessons, practicePrice, introVideoUrl, Boolean(showInLessonPage));
    }
    const cfg = state.siteConfig || (window.LinguaAuth && window.LinguaAuth.getSiteConfig ? window.LinguaAuth.getSiteConfig() : {});
    const currentCourses = Array.isArray(cfg.courses) ? [...cfg.courses] : ['HSK 2'];
    const trimmed = normalizeCourseName(name);
    const slug = courseSlug(trimmed);
    const nextCourses = currentCourses.some((c) => courseSlug(c) === slug)
      ? currentCourses
      : [...currentCourses, trimmed];
    const nextPrices = Object.assign({}, cfg.coursePrices || {});
    nextPrices[trimmed] = Math.max(0, Number(price) || 0);
    const nextPracticePrices = Object.assign({}, cfg.coursePracticePrices || {});
    nextPracticePrices[trimmed] =
      Number(practicePrice) > 0 ? Math.round(Number(practicePrice)) : getDefaultPracticePriceAdmin();
    const nextIntroVideos = Object.assign({}, cfg.courseIntroVideos || {});
    const cleanIntro = typeof introVideoUrl === 'string' ? introVideoUrl.trim().slice(0, 1000) : '';
    if (cleanIntro) {
      nextIntroVideos[trimmed] = cleanIntro;
    }
    const nextHiddenCourses = (Array.isArray(cfg.hiddenCourses) ? cfg.hiddenCourses : [])
      .filter((c) => courseSlug(c) !== slug);
    if (!showInLessonPage) {
      nextHiddenCourses.push(trimmed);
    }

    let updatedConfig = Object.assign({}, cfg, {
      courses: nextCourses,
      coursePrices: nextPrices,
      coursePracticePrices: nextPracticePrices,
      courseIntroVideos: nextIntroVideos,
      hiddenCourses: nextHiddenCourses
    });
    if (window.LinguaAuth && typeof window.LinguaAuth.saveSiteConfig === 'function') {
      updatedConfig = await window.LinguaAuth.saveSiteConfig({
        courses: nextCourses,
        coursePrices: nextPrices,
        coursePracticePrices: nextPracticePrices,
        courseIntroVideos: nextIntroVideos,
        hiddenCourses: nextHiddenCourses
      });
    }
    return { config: updatedConfig };
  }

  async function doRenameCourse(oldName, newName, price, lessons, practicePrice, introVideoUrl, showInLessonPage) {
    if (window.LinguaAuth && typeof window.LinguaAuth.renameCourseAdmin === 'function') {
      return await window.LinguaAuth.renameCourseAdmin(oldName, newName, price, lessons, practicePrice, introVideoUrl, showInLessonPage);
    }
    const cfg = state.siteConfig || (window.LinguaAuth && window.LinguaAuth.getSiteConfig ? window.LinguaAuth.getSiteConfig() : {});
    const currentCourses = Array.isArray(cfg.courses) ? [...cfg.courses] : ['HSK 2'];
    const oldTrimmed = String(oldName || '').trim();
    const newTrimmed = normalizeCourseName(newName);
    const oldSlug = courseSlug(oldTrimmed);
    const newSlug = courseSlug(newTrimmed);
    const nextCourses = currentCourses.map((c) => (courseSlug(c) === oldSlug ? newTrimmed : c));
    if (!nextCourses.some((c) => courseSlug(c) === newSlug)) {
      nextCourses.push(newTrimmed);
    }
    const nextPrices = Object.assign({}, cfg.coursePrices || {});
    if (oldSlug !== newSlug && nextPrices[oldTrimmed] !== undefined) {
      delete nextPrices[oldTrimmed];
    }
    nextPrices[newTrimmed] = Math.max(0, Number(price) || 0);

    const prevPrac = getCoursePracticePriceAdmin(oldTrimmed);
    const nextPracticePrices = Object.assign({}, cfg.coursePracticePrices || {});
    if (oldSlug !== newSlug && nextPracticePrices[oldTrimmed] !== undefined) {
      delete nextPracticePrices[oldTrimmed];
    }
    nextPracticePrices[newTrimmed] =
      Number(practicePrice) > 0 ? Math.round(Number(practicePrice)) : prevPrac;

    const prevIntro = getCourseIntroVideoAdmin(oldTrimmed);
    const nextIntroVideos = {};
    Object.entries(cfg.courseIntroVideos || {}).forEach(([k, v]) => {
      const kSlug = courseSlug(k);
      if (kSlug !== oldSlug && kSlug !== newSlug && typeof v === 'string' && v.trim()) {
        nextIntroVideos[k] = v.trim().slice(0, 1000);
      }
    });
    const resolvedIntro =
      introVideoUrl !== undefined ? String(introVideoUrl || '').trim().slice(0, 1000) : prevIntro;
    if (resolvedIntro) {
      nextIntroVideos[newTrimmed] = resolvedIntro;
    }

    const prevHidden = Array.isArray(cfg.hiddenCourses) ? cfg.hiddenCourses : [];
    const wasHidden = prevHidden.some((c) => courseSlug(c) === oldSlug || courseSlug(c) === newSlug);
    const shouldShow = showInLessonPage !== undefined ? Boolean(showInLessonPage) : !wasHidden;
    const nextHiddenCourses = prevHidden.filter((c) => {
      const s = courseSlug(c);
      return s !== oldSlug && s !== newSlug;
    });
    if (!shouldShow) {
      nextHiddenCourses.push(newTrimmed);
    }

    let updatedConfig = Object.assign({}, cfg, {
      courses: nextCourses,
      coursePrices: nextPrices,
      coursePracticePrices: nextPracticePrices,
      courseIntroVideos: nextIntroVideos,
      hiddenCourses: nextHiddenCourses
    });
    if (window.LinguaAuth && typeof window.LinguaAuth.saveSiteConfig === 'function') {
      updatedConfig = await window.LinguaAuth.saveSiteConfig({
        courses: nextCourses,
        coursePrices: nextPrices,
        coursePracticePrices: nextPracticePrices,
        courseIntroVideos: nextIntroVideos,
        hiddenCourses: nextHiddenCourses
      });
    }

    let updatedLessons;
    if (Array.isArray(lessons) && oldSlug !== newSlug) {
      updatedLessons = lessons.map((l) => {
        if (courseSlug(getLessonCourse(l)) !== oldSlug) return l;
        return Object.assign({}, l, {
          course: newTrimmed,
          category: newTrimmed,
          categoryKey: newSlug || 'course',
          categoryNum: newTrimmed,
          level: (!l.level || courseSlug(l.level) === oldSlug) ? newTrimmed : l.level
        });
      });
    }

    return { config: updatedConfig, lessonsSheets: updatedLessons ? { Lessons: updatedLessons } : undefined };
  }

  async function doDeleteCourse(courseName, lessons) {
    if (window.LinguaAuth && typeof window.LinguaAuth.deleteCourseAdmin === 'function') {
      return await window.LinguaAuth.deleteCourseAdmin(courseName, lessons);
    }
    const cfg = state.siteConfig || (window.LinguaAuth && window.LinguaAuth.getSiteConfig ? window.LinguaAuth.getSiteConfig() : {});
    const currentCourses = Array.isArray(cfg.courses) ? [...cfg.courses] : ['HSK 2'];
    const trimmed = String(courseName || '').trim();
    const delSlug = courseSlug(trimmed);
    const nextCourses = currentCourses.filter((c) => courseSlug(c) !== delSlug);
    const nextPrices = Object.assign({}, cfg.coursePrices || {});
    delete nextPrices[trimmed];
    const nextPracticePrices = Object.assign({}, cfg.coursePracticePrices || {});
    delete nextPracticePrices[trimmed];
    const nextIntroVideos = {};
    Object.entries(cfg.courseIntroVideos || {}).forEach(([k, v]) => {
      if (courseSlug(k) !== delSlug && typeof v === 'string' && v.trim()) {
        nextIntroVideos[k] = v.trim().slice(0, 1000);
      }
    });
    const nextHiddenCourses = (Array.isArray(cfg.hiddenCourses) ? cfg.hiddenCourses : [])
      .filter((c) => courseSlug(c) !== delSlug);

    let updatedConfig = Object.assign({}, cfg, {
      courses: nextCourses,
      coursePrices: nextPrices,
      coursePracticePrices: nextPracticePrices,
      courseIntroVideos: nextIntroVideos,
      hiddenCourses: nextHiddenCourses
    });
    if (window.LinguaAuth && typeof window.LinguaAuth.saveSiteConfig === 'function') {
      updatedConfig = await window.LinguaAuth.saveSiteConfig({
        courses: nextCourses,
        coursePrices: nextPrices,
        coursePracticePrices: nextPracticePrices,
        courseIntroVideos: nextIntroVideos,
        hiddenCourses: nextHiddenCourses
      });
    }
    return { config: updatedConfig };
  }

  function parseCsvList(str) {
    return String(str || '')
      .split(/\r?\n|,/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function extractIframeUrl(input) {
    const val = String(input || '').trim();
    if (!val) return '';
    if (val.toLowerCase().includes('<iframe')) {
      const m = val.match(/src\s*=\s*["']([^"']+)["']/i);
      return m ? m[1].trim() : '';
    }
    return val;
  }

  function buildIframeHtml(embedUrl, width = 500, height = 380) {
    const safeUrl = extractIframeUrl(embedUrl);
    if (!safeUrl) return '';
    return `<iframe style="max-width:100%" src="${safeUrl}" width="${Number(width) || 500}" height="${
      Number(height) || 380
    }" frameborder="0" allowfullscreen></iframe>`;
  }

  function getContentStore() {
    if (!window.LinguaContentStore) {
      throw new Error('Static Excel content store is not loaded.');
    }
    return window.LinguaContentStore;
  }

  function triggerBlobFileDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 500);
  }

  async function runAdminSyncAllToGitHub(btn, statusEl) {
    const origText = btn ? btn.textContent : 'Sync All Live Data to GitHub';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Syncing All 5 Domains…';
    }
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.style.color = '#64748b';
      statusEl.textContent = 'Pushing Stories, Reels, Lessons, Site Settings, and Users from Cloudflare D1 to GitHub…';
    }
    try {
      const workerInp = document.getElementById('cfgWorkerApiBaseUrl');
      const candidate = workerInp ? String(workerInp.value || '').trim().replace(/\/+$/, '') : '';
      const explicitBase = candidate && !/^https?:\/\/api\.jiede-edu\.com(\/|$)/i.test(candidate) ? candidate : undefined;
      const authHeaders = await buildAdminAuthHeaders();
      let res = null;
      let data = null;
      if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
        const attempt = await window.LinguaBackend.fetchApiWithFailover(
          '/api/admin/sync-all-to-github',
          {
            method: 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
            body: '{}'
          },
          Object.assign({ retries: 1, timeoutMs: 180000 }, explicitBase ? { base: explicitBase } : {})
        );
        res = attempt.res;
        data = attempt.parsed ? attempt.parsed.data : null;
      } else {
        const endpoint = candidate ? `${candidate}/api/admin/sync-all-to-github` : apiUrl('/api/admin/sync-all-to-github');
        res = await fetch(endpoint, {
          method: 'POST',
          headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
          body: '{}'
        });
        data = await res.json().catch(() => null);
      }
      if (!res.ok || !data) {
        throw new Error((data && data.error) || `GitHub bulk sync failed (HTTP ${res.status}).`);
      }
      const results = data.results || {};
      const fallbackStamp = data.timestamp || new Date().toISOString();
      ['stories', 'reels', 'lessons', 'siteConfig', 'users'].forEach((k) => {
        const item = results[k];
        if (item && item.ok) {
          recordRecentGithubSyncStamp(k, item.updatedAt || fallbackStamp);
        }
      });
      const parts = ['stories', 'reels', 'lessons', 'siteConfig', 'users']
        .filter((k) => results[k])
        .map((k) => {
          const item = results[k];
          return item.ok ? `${item.fileName} ✓` : `${item.fileName} ✗ (${item.error || 'failed'})`;
        });
      const summaryMsg = data.ok
        ? `Synced all ${data.syncedCount || 5}/${data.totalCount || 5} live datasets to GitHub (${parts.join(', ')}). GitHub Pages will finish deploying in ~1–3 minutes.`
        : `Synced ${data.syncedCount || 0}/${data.totalCount || 5} datasets to GitHub: ${parts.join(', ')}.`;

      if (statusEl) {
        statusEl.hidden = false;
        statusEl.style.color = data.ok ? '#059669' : '#d97706';
        statusEl.textContent = summaryMsg;
      }

      // Reload workbook statuses so toolbar banners immediately reflect synced GitHub state
      if (window.LinguaContentStore && typeof window.LinguaContentStore.loadWorkbook === 'function') {
        try {
          await Promise.all([
            window.LinguaContentStore.loadStoriesWorkbook({ skipDraft: true }),
            window.LinguaContentStore.loadReelsWorkbook({ skipDraft: true }),
            window.LinguaContentStore.loadLessonsWorkbook({ skipDraft: true })
          ]);
        } catch (_) {}
      }

      setSyncStatus(data.ok ? 'All 5 domains synced to GitHub (Deploying…)' : 'Partial GitHub sync');
      if (!data.ok) {
        const anyPermErr = Object.values(results).some((r) => r && !r.ok && isGithubTokenPermissionError(r.error));
        if (anyPermErr) {
          setGithubTokenFixGuideVisible(true);
        }
      } else {
        setGithubTokenFixGuideVisible(false);
        clearAdminGithubSyncAlert();
      }
      void checkAdminSyncAlertInBackground();
      toast(summaryMsg, data.ok ? 'success' : 'info');
      if (state.activeTab !== 'home') {
        renderActiveTab();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync live data to GitHub.';
      if (isGithubTokenPermissionError(msg)) {
        setGithubTokenFixGuideVisible(true);
      }
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.style.color = '#dc2626';
        statusEl.textContent = `Sync Error: ${msg}`;
      }
      toast(msg, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  }

  async function postAdminJsonWithTimeout(path, payload, authHeaders, timeoutMs = 180000, explicitBase = undefined) {
    const runOnce = async (hdrs) => {
      const init = {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, hdrs || {}),
        body: JSON.stringify(payload || {})
      };
      if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
        const attempt = await window.LinguaBackend.fetchApiWithFailover(
          path,
          init,
          Object.assign({ retries: 0, timeoutMs }, explicitBase ? { base: explicitBase } : {})
        );
        return {
          res: attempt.res,
          data: attempt.parsed ? attempt.parsed.data : null,
          error: attempt.parsed ? attempt.parsed.error : ''
        };
      }
      const endpoint = explicitBase ? `${explicitBase}${path}` : apiUrl(path);
      const res = await fetch(endpoint, init);
      const data = await res.json().catch(() => null);
      return { res, data, error: (data && data.error) || '' };
    };

    let result = await runOnce(authHeaders);
    if (result.res && result.res.status === 401) {
      const refreshedHeaders = await recoverAdminAuthHeadersOn401(explicitBase);
      if (refreshedHeaders && refreshedHeaders['Authorization']) {
        Object.assign(authHeaders || {}, refreshedHeaders);
        result = await runOnce(refreshedHeaders);
      }
    }
    return result;
  }

  function collectActiveInMemoryMediaIds(extraSources) {
    const ids = new Set();
    const scanVal = (val) => {
      if (!val) return;
      if (typeof val === 'string') {
        const re = /\/api\/media\/([a-zA-Z0-9._-]+)/g;
        let m;
        while ((m = re.exec(val)) !== null) {
          if (m[1]) ids.add(m[1]);
        }
        const assetRe = /(?:^|\/)assets\/(?:video|images|audio|documents)\/([a-zA-Z0-9._-]+)(?:\.[a-z0-9]+)?(?=[/?#"'\s\\<>)]|$)/gi;
        let am;
        while ((am = assetRe.exec(val)) !== null) {
          if (am[1]) {
            const rawName = am[1].replace(/\.[a-z0-9]+$/i, '');
            ids.add(rawName);
            ids.add(am[1]);
          }
        }
        return;
      }
      if (Array.isArray(val)) {
        for (let idx = 0; idx < val.length; idx++) scanVal(val[idx]);
        return;
      }
      if (typeof val === 'object') {
        const keys = Object.keys(val);
        for (let idx = 0; idx < keys.length; idx++) scanVal(val[keys[idx]]);
      }
    };
    scanVal(state.lessonsData);
    scanVal(state.storiesData);
    scanVal(state.reelsData);
    scanVal(state.siteConfig);
    try {
      const store = getContentStore();
      if (store && typeof store.getPendingDraftSummary === 'function') {
        scanVal(store.getPendingDraftSummary());
      }
    } catch (_) {}
    if (Array.isArray(extraSources)) {
      for (let i = 0; i < extraSources.length; i++) {
        scanVal(extraSources[i]);
      }
    }
    return Array.from(ids);
  }

  async function runBatchedAdminReclaimStorage(options) {
    const opts = options || {};
    const authHeaders = opts.authHeaders || (await buildAdminAuthHeaders());
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 180000;
    const maxOffloadBatch = Number(opts.maxOffloadBatch) > 0 ? Number(opts.maxOffloadBatch) : 5;
    const aggressive = opts.aggressive !== false;
    const preserveMediaIds = Array.isArray(opts.preserveMediaIds)
      ? opts.preserveMediaIds
      : collectActiveInMemoryMediaIds();
    const explicitBase = opts.explicitBase;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

    let totalFreedMb = 0;
    let totalStaleDeleted = 0;
    let totalDuplicatesDeleted = 0;
    let totalOffloadedCount = 0;
    let totalMigratedToR2Count = 0;
    let lastAfterStats = null;
    let lastBeforeStats = null;

    for (let batchIdx = 0; batchIdx < 40; batchIdx++) {
      const { res, data, error } = await postAdminJsonWithTimeout(
        '/api/admin/reclaim-storage',
        {
          aggressive,
          offloadSynced: true,
          migrateToR2: true,
          cleanupUnusedDuplicates: batchIdx === 0,
          maxOffloadBatch,
          preserveMediaIds
        },
        authHeaders,
        timeoutMs,
        explicitBase
      );
      if (!res.ok || !data || !data.success) {
        if (batchIdx > 0) break;
        const err = new Error(error || (data && data.error) || `Reclaim failed (HTTP ${res.status}).`);
        err.httpStatus = res.status;
        throw err;
      }
      if (!lastBeforeStats && data.before) lastBeforeStats = data.before;
      if (data.after) lastAfterStats = data.after;
      totalFreedMb = Number((totalFreedMb + Number(data.freedMb || 0)).toFixed(2));
      totalStaleDeleted += Number(data.staleDeleted || 0);
      totalDuplicatesDeleted += Number(data.duplicatesDeleted || 0);
      totalOffloadedCount += Number(data.offloadedCount || 0);
      totalMigratedToR2Count += Number(data.migratedToR2Count || 0);

      const remainingToOffload = Number(data.remainingToOffload || 0);
      const batchMoved = Number(data.offloadedCount || 0) + Number(data.migratedToR2Count || 0);
      if (onProgress) {
        onProgress({
          batchIdx: batchIdx + 1,
          freedMb: totalFreedMb,
          staleDeleted: totalStaleDeleted,
          duplicatesDeleted: totalDuplicatesDeleted,
          offloadedCount: totalOffloadedCount,
          migratedToR2Count: totalMigratedToR2Count,
          remainingToOffload
        });
      }
      if (remainingToOffload <= 0 || batchMoved <= 0) {
        break;
      }
    }

    if (lastBeforeStats && lastAfterStats && Number.isFinite(lastBeforeStats.d1ChunkBytes) && Number.isFinite(lastAfterStats.d1ChunkBytes)) {
      const netBytes = Math.max(0, lastBeforeStats.d1ChunkBytes - lastAfterStats.d1ChunkBytes);
      const netMb = Number((netBytes / (1024 * 1024)).toFixed(2));
      if (netMb > totalFreedMb) totalFreedMb = netMb;
    }

    return {
      success: true,
      freedMb: totalFreedMb,
      staleDeleted: totalStaleDeleted,
      duplicatesDeleted: totalDuplicatesDeleted,
      offloadedCount: totalOffloadedCount,
      migratedToR2Count: totalMigratedToR2Count,
      before: lastBeforeStats,
      after: lastAfterStats
    };
  }

  async function runAdminSyncMediaToGitHub(btn, statusEl) {
    const origText = btn ? btn.textContent : 'Sync Unsynced Media to GitHub';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Syncing Media…';
    }
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.style.color = '#64748b';
      statusEl.textContent = 'Scanning Cloudflare storage for active unsynced media files…';
    }

    let totalSynced = 0;
    let totalRewritten = 0;
    let lastRemaining = 0;
    let lastOversized = 0;
    let lastUnusedSkipped = 0;
    const rebuiltDomainsSet = new Set();
    const failedNotes = [];
    const skippedMediaIds = new Set();

    try {
      const workerInp = document.getElementById('cfgWorkerApiBaseUrl');
      const candidate = workerInp ? String(workerInp.value || '').trim().replace(/\/+$/, '') : '';
      const explicitBase = candidate && !/^https?:\/\/api\.jiede-edu\.com(\/|$)/i.test(candidate) ? candidate : undefined;
      const authHeaders = await buildAdminAuthHeaders();

      const applyBatchResponse = (data) => {
        if (!data) return 0;
        const batchSynced = Number(data.syncedCount || 0);
        const batchRewritten = Number(data.rewrittenRefs || 0);
        lastRemaining = Number(data.remainingCount || 0);
        lastOversized = Number(data.oversizedCount || 0);
        lastUnusedSkipped = Number(data.unusedSkippedCount || 0);
        totalSynced += batchSynced;
        totalRewritten += batchRewritten;
        if (Array.isArray(data.rebuiltDomains)) {
          data.rebuiltDomains.forEach((d) => {
            if (d) rebuiltDomainsSet.add(String(d));
          });
        }
        if (Array.isArray(data.failedItems) && data.failedItems.length) {
          data.failedItems.forEach((f) => {
            if (f && f.filename) failedNotes.push(`${f.filename}: ${f.error || 'failed'}`);
          });
        }
        return batchSynced;
      };

      const checkTokenPermissionStop = (res, data, errMsg) => {
        const errText = String((data && data.error) || errMsg || '').trim();
        if (isGithubTokenPermissionError(errText, data && data.errorCode)) {
          setGithubTokenFixGuideVisible(true);
          const isBadCreds = (data && data.errorCode === 'invalid_token') || /bad credentials|401/i.test(errText);
          const permMsg = isBadCreds
            ? `GitHub rejected GITHUB_TOKEN (${errText || 'Bad credentials'}). Paste the raw github_pat_... token in Cloudflare Secrets and Save & Deploy.`
            : errText || 'GitHub token lacks Contents: Read and write permission. Follow the Token Fix Guide above, then retry.';
          if (statusEl) {
            statusEl.hidden = false;
            statusEl.style.color = '#dc2626';
            statusEl.textContent = isBadCreds ? `GitHub Token Invalid: ${permMsg}` : `GitHub Token Permission Needed: ${permMsg}`;
          }
          setSyncStatus(isBadCreds ? 'GitHub token invalid' : 'GitHub token permission needed');
          toast(permMsg, 'error');
          return true;
        }
        return false;
      };

      // Step A: Plan active queue (or execute first item if running against an older Worker)
      let plannedQueue = null;
      try {
        const planCall = await postAdminJsonWithTimeout(
          '/api/admin/sync-media-to-github',
          { planOnly: true, batchSize: 1, activeOnly: true, skipReclaim: true },
          authHeaders,
          180000,
          explicitBase
        );
        if (checkTokenPermissionStop(planCall.res, planCall.data, planCall.error)) {
          return { ok: false, permissionError: true, totalSynced };
        }
        if (planCall.res.ok && planCall.data) {
          applyBatchResponse(planCall.data);
          if (Array.isArray(planCall.data.plannedQueue)) {
            plannedQueue = planCall.data.plannedQueue;
          }
        }
      } catch (_) {}

      if (Array.isArray(plannedQueue)) {
        for (let idx = 0; idx < plannedQueue.length; idx++) {
          const item = plannedQueue[idx];
          const fileLabel = item && item.filename ? item.filename : `file #${idx + 1}`;
          const sizeMb = item && item.sizeBytes ? `${(Number(item.sizeBytes) / (1024 * 1024)).toFixed(1)} MB` : '';
          let itemDone = false;
          let lastItemErr = '';

          for (let attempt = 0; attempt < 2; attempt++) {
            if (statusEl) {
              statusEl.hidden = false;
              statusEl.style.color = '#64748b';
              statusEl.textContent =
                attempt === 0
                  ? `Migrating "${fileLabel}"${sizeMb ? ` (${sizeMb})` : ''} to GitHub (${idx + 1}/${plannedQueue.length})…`
                  : `Retrying "${fileLabel}" (attempt 2/2)…`;
            }
            try {
              const stepCall = await postAdminJsonWithTimeout(
                '/api/admin/sync-media-to-github',
                {
                  targetMediaId: item.id,
                  batchSize: 1,
                  activeOnly: true,
                  skipReclaim: true,
                  skipMediaIds: Array.from(skippedMediaIds)
                },
                authHeaders,
                180000,
                explicitBase
              );
              if (checkTokenPermissionStop(stepCall.res, stepCall.data, stepCall.error)) {
                return { ok: false, permissionError: true, totalSynced };
              }
              if (stepCall.res.ok && stepCall.data) {
                const failedInStep = Array.isArray(stepCall.data.failedItems) && stepCall.data.failedItems.length > 0;
                if (!failedInStep) {
                  applyBatchResponse(stepCall.data);
                  itemDone = true;
                  break;
                }
                lastItemErr = String(stepCall.data.failedItems[0].error || stepCall.data.error || 'GitHub upload failed');
              } else {
                lastItemErr = String(stepCall.error || (stepCall.data && stepCall.data.error) || `HTTP ${stepCall.res.status}`);
              }
            } catch (stepErr) {
              lastItemErr = stepErr instanceof Error ? stepErr.message : 'Request timed out';
            }
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 1200));
            }
          }

          if (!itemDone) {
            if (item && item.id) skippedMediaIds.add(String(item.id));
            failedNotes.push(`${fileLabel}: ${lastItemErr || 'Skipped after retry'}`);
          }
        }
      } else {
        // Fallback sequential loop when Worker does not yet return plannedQueue
        for (let round = 0; round < 120; round++) {
          if (lastRemaining <= 0 && round > 0) break;
          let roundDone = false;
          let lastRoundErr = '';
          for (let attempt = 0; attempt < 2; attempt++) {
            if (statusEl && attempt === 1) {
              statusEl.hidden = false;
              statusEl.style.color = '#64748b';
              statusEl.textContent = `Retrying active media migration batch #${round + 1} (attempt 2/2)…`;
            }
            try {
              const call = await postAdminJsonWithTimeout(
                '/api/admin/sync-media-to-github',
                {
                  batchSize: 1,
                  activeOnly: true,
                  skipReclaim: true,
                  skipMediaIds: Array.from(skippedMediaIds)
                },
                authHeaders,
                180000,
                explicitBase
              );
              if (checkTokenPermissionStop(call.res, call.data, call.error)) {
                return { ok: false, permissionError: true, totalSynced };
              }
              if (call.res.ok && call.data) {
                const batchSynced = applyBatchResponse(call.data);
                roundDone = true;
                if (statusEl) {
                  statusEl.hidden = false;
                  statusEl.style.color = '#64748b';
                  statusEl.textContent = `Migrating active unsynced media to GitHub… (${totalSynced} synced, ${lastRemaining} active remaining)`;
                }
                if (lastRemaining <= 0 || batchSynced <= 0) {
                  round = 999;
                }
                break;
              }
              lastRoundErr = String(call.error || (call.data && call.data.error) || `HTTP ${call.res.status}`);
            } catch (netErr) {
              lastRoundErr = netErr instanceof Error ? netErr.message : 'Request timed out';
            }
            if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
          }
          if (!roundDone) {
            failedNotes.push(`Batch #${round + 1}: ${lastRoundErr || 'Skipped after retry'}`);
            break;
          }
        }
      }

      if (totalSynced > 0 || totalRewritten > 0) {
        try {
          if (typeof loadAllContentData === 'function') {
            await loadAllContentData(true);
          }
        } catch (_) {}
      }

      const rebuiltList = Array.from(rebuiltDomainsSet);
      const rewriteNote = totalRewritten > 0 ? `, updated ${totalRewritten} content link(s)` : '';
      const domainNote = rebuiltList.length ? ` and refreshed ${rebuiltList.join(', ')}` : '';
      const unusedNote = lastUnusedSkipped > 0 ? ` (${lastUnusedSkipped} old unused duplicate(s) skipped)` : '';
      const oversizedNote = lastOversized > 0 ? ` (${lastOversized} large file(s) >100 MB stay on Cloudflare)` : '';
      const failedNote = failedNotes.length ? ` · ${failedNotes.length} file(s) skipped (${failedNotes[0]})` : '';

      const doneMsg =
        totalSynced === 0 && totalRewritten === 0
          ? `All active uploaded media files are already synced to GitHub${unusedNote}${oversizedNote}${failedNote}.`
          : `Migrated ${totalSynced} active media file(s) to GitHub${rewriteNote}${domainNote}${unusedNote}${oversizedNote}${failedNote}.`;

      if (statusEl) {
        statusEl.hidden = false;
        statusEl.style.color = failedNotes.length ? '#d97706' : '#059669';
        statusEl.textContent = doneMsg;
      }
      if (!failedNotes.length && lastRemaining <= 0) {
        setGithubTokenFixGuideVisible(false);
        clearAdminGithubSyncAlert();
      }
      setSyncStatus(failedNotes.length ? 'Media sync completed with notes' : 'Uploaded media synced to GitHub');
      toast(doneMsg, failedNotes.length ? 'info' : 'success');
      return { ok: !failedNotes.length, totalSynced, totalRewritten, unusedSkipped: lastUnusedSkipped };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to migrate media to GitHub.';
      if (isGithubTokenPermissionError(msg)) {
        setGithubTokenFixGuideVisible(true);
      }
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.style.color = '#dc2626';
        statusEl.textContent = `Media Sync Error: ${msg}`;
      }
      toast(msg, 'error');
      return { ok: false, error: msg };
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  }

  async function runAdminExportAllLiveFiles(btn, statusEl) {
    const origText = btn ? btn.textContent : 'Export All Live Files';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Exporting…';
    }
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.style.color = '#64748b';
      statusEl.textContent = 'Building fresh Excel workbooks & site-config.json from live Cloudflare D1…';
    }
    try {
      const workerInp = document.getElementById('cfgWorkerApiBaseUrl');
      const candidate = workerInp ? String(workerInp.value || '').trim().replace(/\/+$/, '') : '';
      const endpoint = candidate ? `${candidate}/api/admin/export-all` : apiUrl('/api/admin/export-all');
      const authHeaders = await buildAdminAuthHeaders();
      const res = await fetch(endpoint + '?t=' + Date.now(), {
        method: 'GET',
        headers: authHeaders
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && data.success && Array.isArray(data.files) && data.files.length > 0) {
        for (let i = 0; i < data.files.length; i++) {
          const f = data.files[i];
          let blob;
          if (f.encoding === 'base64') {
            const bin = atob(String(f.content || ''));
            const bytes = new Uint8Array(bin.length);
            for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
            blob = new Blob([bytes], { type: f.mimeType || 'application/octet-stream' });
          } else {
            blob = new Blob([String(f.content || '')], { type: f.mimeType || 'application/json' });
          }
          triggerBlobFileDownload(blob, f.fileName);
          await new Promise((r) => setTimeout(r, 220));
        }
        const okMsg = `Downloaded all ${data.files.length} live files (stories.xlsx, reels_stories.xlsx, lessons.xlsx, users.xlsx, site-config.json).`;
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.style.color = '#059669';
          statusEl.textContent = okMsg;
        }
        toast(okMsg);
        return;
      }
      throw new Error((data && data.error) || `Live export failed (HTTP ${res.status}).`);
    } catch (err) {
      // Fallback to client-side export of loaded workbooks + site-config
      try {
        const store = getContentStore();
        await store.exportWorkbook('stories', state.storiesData);
        await new Promise((r) => setTimeout(r, 220));
        await store.exportWorkbook('reels', state.reelsData);
        await new Promise((r) => setTimeout(r, 220));
        await store.exportWorkbook('lessons', state.lessonsData);
        await new Promise((r) => setTimeout(r, 220));
        if (window.LinguaAuth && typeof window.LinguaAuth.exportSiteConfigJson === 'function') {
          window.LinguaAuth.exportSiteConfigJson();
        }
        if (window.LinguaAuth && typeof window.LinguaAuth.exportUsersExcel === 'function') {
          await new Promise((r) => setTimeout(r, 220));
          await window.LinguaAuth.exportUsersExcel();
        }
        const fbMsg = 'Exported all 5 loaded workbooks & settings locally.';
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.style.color = '#059669';
          statusEl.textContent = fbMsg;
        }
        toast(fbMsg);
      } catch (fbErr) {
        const msg = (err instanceof Error ? err.message : '') || (fbErr instanceof Error ? fbErr.message : 'Export failed.');
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.style.color = '#dc2626';
          statusEl.textContent = `Export Error: ${msg}`;
        }
        toast(msg, 'error');
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  }

  function refreshLocalDraftBanner() {
    const banner = document.getElementById('adminLocalDraftBanner');
    const textEl = document.getElementById('adminLocalDraftText');
    const topBtn = document.getElementById('btnAdminTopUploadDraft');
    const store = window.LinguaContentStore;
    const pending =
      store && typeof store.getPendingDraftSummary === 'function' ? store.getPendingDraftSummary() : [];
    const unsyncedEverywhere = pending.filter((item) => !item.firebaseSynced);
    const allCloudSynced = pending.length > 0 && unsyncedEverywhere.length === 0;
    if (topBtn) {
      if (unsyncedEverywhere.length > 0) {
        topBtn.textContent = `Upload Local Draft (${unsyncedEverywhere.length})`;
        topBtn.classList.remove('admin-btn-secondary');
        topBtn.classList.add('admin-btn-primary');
        topBtn.title = `Upload ${unsyncedEverywhere.length} unsynced local draft(s) from this browser to Firebase Cloud, Cloudflare, and GitHub Excel`;
      } else if (allCloudSynced) {
        topBtn.textContent = `Mirror to GitHub (${pending.length})`;
        topBtn.classList.remove('admin-btn-primary');
        topBtn.classList.add('admin-btn-secondary');
        topBtn.title = `Synced to Firebase Cloud across all devices (${pending.length}). Click to mirror to Cloudflare & GitHub Excel when connected.`;
      } else {
        topBtn.textContent = 'Upload Local Draft';
        topBtn.classList.remove('admin-btn-primary');
        topBtn.classList.add('admin-btn-secondary');
        topBtn.title = 'Checks this browser for any unsynced local edits and uploads them to Firebase Cloud, Cloudflare, and GitHub Excel';
      }
    }
    if (!banner) return;
    if (!pending.length) {
      banner.hidden = true;
      banner.style.display = 'none';
      return;
    }
    const labels = {
      lessons: 'Lessons, Writing & Games',
      stories: 'Stories',
      reels: 'Short Reels'
    };
    const desc = pending
      .map((item) => `${labels[item.domain] || item.domain} (${item.summaryText})`)
      .join(' • ');
    if (textEl) {
      if (allCloudSynced) {
        textEl.textContent = `${desc} — synced to Firebase Cloud (live across all browsers & devices). When Cloudflare Worker is reachable, click "Mirror to GitHub" or Connection → Sync to update GitHub Excel.`;
      } else {
        textEl.textContent = `${desc} — saved only in this browser. Click "Upload Local Draft" to publish to Firebase Cloud (works without VPN), Cloudflare, and GitHub Excel so every browser and device sees these updates.`;
      }
    }
    banner.hidden = false;
    banner.style.display = 'flex';
  }

  async function syncSingleDomainWithCloudFallback(domain, sheets, updatedAt) {
    const store = getContentStore();
    if (!store || typeof store.syncDomainToServer !== 'function') {
      return { syncedToServer: false, firebaseSynced: false, error: 'Content store unavailable.' };
    }
    const opts = Object.assign({ timeoutMs: 180000 }, updatedAt ? { updatedAt } : {});
    let syncRes = await store.syncDomainToServer(domain, sheets, opts);
    if (
      syncRes &&
      !syncRes.syncedToServer &&
      !syncRes.firebaseSynced &&
      syncRes.needsGoogleAuth &&
      window.LinguaAuth &&
      typeof window.LinguaAuth.verifyAdminWithGoogle === 'function'
    ) {
      toast('Sign in with syndkyaw@gmail.com to enable Firebase Cloud Sync (works without VPN)…', 'info');
      try {
        const verifiedNow = await window.LinguaAuth.verifyAdminWithGoogle({
          allowRedirect: true,
          resumeKey: 'upload_drafts'
        });
        if (!verifiedNow) {
          return {
            syncedToServer: false,
            firebaseSynced: false,
            redirecting: true,
            syncReason: 'redirecting',
            error: 'Redirecting to Google verification for syndkyaw@gmail.com…'
          };
        }
        syncRes = await store.syncDomainToServer(domain, sheets, opts);
      } catch (authErr) {
        const isUnauthorizedDomain = Boolean(
          authErr && (authErr.code === 'auth/unauthorized-domain' || authErr.unauthorizedDomain)
        );
        return {
          syncedToServer: false,
          firebaseSynced: false,
          needsGoogleAuth: true,
          unauthorizedDomain: isUnauthorizedDomain ? authErr.unauthorizedDomain || window.location.hostname : '',
          syncReason: isUnauthorizedDomain ? 'unauthorized-domain' : 'auth-required',
          error:
            (authErr && authErr.message) ||
            'Admin Google verification was cancelled. Sign in as syndkyaw@gmail.com to sync via Firebase Cloud.'
        };
      }
    }
    if (syncRes && (syncRes.syncedToServer || syncRes.firebaseSynced) && syncRes.sheets) {
      if (domain === 'stories') state.storiesData = syncRes.sheets;
      else if (domain === 'reels') state.reelsData = syncRes.sheets;
      else if (domain === 'lessons') {
        state.lessonsData = syncRes.sheets;
        if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
          window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
            allowEmpty: true,
            exercises: state.lessonsData.Exercises || []
          });
        }
      }
    }
    return syncRes;
  }

  async function uploadAllLocalDrafts(triggerBtn) {
    const store = getContentStore();
    if (!store || typeof store.getPendingDraftSummary !== 'function') {
      toast('Local draft sync helper is unavailable. Please reload the page.', 'error');
      return;
    }
    const pending = store.getPendingDraftSummary();
    if (!pending.length) {
      refreshLocalDraftBanner();
      toast(
        'No unsynced local draft found in this browser. Open Admin Portal on the browser where the edits were saved (signed in as syndkyaw@gmail.com) and click Upload Local Draft.',
        'info'
      );
      return;
    }
    const origText = triggerBtn ? triggerBtn.textContent : 'Upload Local Draft';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Syncing Draft…';
    }
    try {
      const fullSynced = [];
      const cloudSynced = [];
      const failed = [];
      for (const item of pending) {
        const sheets =
          item.sheets ||
          (item.domain === 'stories'
            ? state.storiesData
            : item.domain === 'reels'
            ? state.reelsData
            : state.lessonsData);
        const syncRes = await syncSingleDomainWithCloudFallback(item.domain, sheets, item.updatedAt);
        if (syncRes && syncRes.redirecting) {
          toast('Continuing Google Admin verification… Your draft upload will resume automatically.', 'info');
          return;
        }
        if (syncRes && syncRes.syncedToServer) {
          fullSynced.push(item.domain);
        } else if (syncRes && syncRes.firebaseSynced) {
          cloudSynced.push(item.domain);
        } else {
          failed.push({
            domain: item.domain,
            reason: (syncRes && syncRes.syncReason) || 'error',
            error: (syncRes && syncRes.error) || 'Upload failed'
          });
        }
      }

      if (failed.length === 0 && cloudSynced.length === 0 && fullSynced.length > 0) {
        state.lastSyncNotice = null;
        setSyncStatus('Synced to Firebase Cloud, Cloudflare & GitHub Excel');
        toast(`Uploaded local draft (${fullSynced.join(', ')}) to Cloudflare, GitHub, and Excel!`);
      } else if (failed.length === 0 && cloudSynced.length > 0) {
        state.lastSyncNotice = null;
        setSyncStatus('Synced via Firebase Cloud (All Devices · Worker Offline)');
        const syncedAll = fullSynced.concat(cloudSynced);
        toast(
          `Synced ${syncedAll.join(', ')} to Firebase Cloud! All browsers and devices will now see these updates immediately. GitHub Excel will mirror automatically once Cloudflare Worker is reachable.`
        );
      } else {
        const firstFail = failed[0];
        state.lastSyncNotice = {
          syncedToServer: false,
          reason: firstFail.reason,
          error: firstFail.error
        };
        const authHint =
          firstFail.reason === 'unauthorized-domain'
            ? ' Open Connection → Non-VPN Domain Checklist for the 1-step Firebase Authorized Domains fix.'
            : /403|401|admin|auth|sign in|token/i.test(String(firstFail.error || ''))
            ? ' Please sign in as syndkyaw@gmail.com, then click Upload Local Draft again.'
            : '';
        toast(`Could not upload ${firstFail.domain}: ${firstFail.error}${authHint}`, 'error');
      }
      updateNavCounts();
      refreshLocalDraftBanner();
      updateBackendBadge();
      renderActiveTab();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to upload local draft.', 'error');
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origText;
      }
      refreshLocalDraftBanner();
    }
  }

  function renderWorkbookSyncToolbar(domain, fileName) {
    const store = window.LinguaContentStore;
    const hasDraft = store && typeof store.hasDraft === 'function' ? store.hasDraft(domain) : false;
    const pendingList =
      hasDraft && store && typeof store.getPendingDraftSummary === 'function'
        ? store.getPendingDraftSummary().filter((item) => item.domain === domain)
        : [];
    const pendingItem = pendingList[0] || null;
    const pendingSummary = pendingItem ? pendingItem.summaryText : '';
    const isDraftCloudSynced = Boolean(pendingItem && pendingItem.firebaseSynced);
    const dsInfo = store && typeof store.getDataSourceStatus === 'function' ? store.getDataSourceStatus(domain) : { source: 'xlsx-fallback', database: 'edu-hub-db', githubSynced: true };
    const isFirebaseCloudLive = String(dsInfo.source || '').indexOf('firebase-cloud') === 0 || isDraftCloudSynced;
    const isD1Protected = dsInfo.source === 'cloudflare-d1-protected';
    const isD1Ahead =
      isD1Protected ||
      dsInfo.source === 'cloudflare-d1-ahead' ||
      (dsInfo.source.indexOf('cloudflare-d1') === 0 && dsInfo.githubSynced === false);
    const isExcelAhead = dsInfo.source === 'excel-ahead';
    const isSynced = !hasDraft && !isD1Ahead && !isExcelAhead && (dsInfo.source === 'cloudflare-d1' || dsInfo.source === 'auto-synced');
    const isLocalOnlyDraft = hasDraft && !isDraftCloudSynced;
    const isWarningState = isLocalOnlyDraft || isD1Ahead || isExcelAhead;
    const needsAuthNotice = isLocalOnlyDraft && state.lastSyncNotice && state.lastSyncNotice.reason === 'auth-required';

    return `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; background:${
        isLocalOnlyDraft ? '#fef9c3' : isFirebaseCloudLive ? '#ecfeff' : isD1Ahead || isExcelAhead ? '#fffbeb' : '#f0fdf4'
      }; border:1px solid ${
        isLocalOnlyDraft ? '#fde047' : isFirebaseCloudLive ? '#a5f3fc' : isD1Ahead || isExcelAhead ? '#fcd34d' : '#bbf7d0'
      }; border-radius:12px; padding:10px 14px; margin-bottom:14px;">
        <div style="font-size:0.84rem; color:${
          isLocalOnlyDraft ? '#854d0e' : isFirebaseCloudLive ? '#155e75' : isWarningState ? '#92400e' : '#166534'
        }; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <span style="display:inline-flex; align-items:center; gap:5px; font-weight:600; color:${
            isLocalOnlyDraft ? '#b45309' : isFirebaseCloudLive ? '#0e7490' : isWarningState ? '#d97706' : isSynced ? '#059669' : '#0284c7'
          };">
            ${
              isLocalOnlyDraft
                ? '● Pending Cloud Sync (Browser Draft — Protected)'
                : isFirebaseCloudLive
                ? '● Synced via Firebase Cloud (Live Across All Devices)'
                : isD1Protected
                ? '● Live Cloudflare DB Protected (' + escapeHTML(dsInfo.database || 'edu-hub-db') + ')'
                : isD1Ahead
                ? '● Live Cloudflare DB Ahead of GitHub Excel (' + escapeHTML(dsInfo.database || 'edu-hub-db') + ')'
                : isExcelAhead
                ? '● GitHub Excel Ahead of Cloudflare DB (data/' + escapeHTML(fileName) + ')'
                : isSynced
                ? '● Synced: GitHub Excel (data/' + escapeHTML(fileName) + ') & Cloudflare DB (' + escapeHTML(dsInfo.database || 'edu-hub-db') + ')'
                : '● Loaded: GitHub Excel (data/' + escapeHTML(fileName) + ')'
            }
          </span>
          <span style="color:#94a3b8;">|</span>
          <span>
            ${
              needsAuthNotice
                ? `<strong>Admin Google verification needed:</strong> Sign in as <code>syndkyaw@gmail.com</code> and click <strong>Upload Local Draft</strong> to publish browser changes across all devices.`
                : isLocalOnlyDraft
                ? `<strong>Local browser draft active${pendingSummary ? ` (${escapeHTML(pendingSummary)})` : ''}:</strong> Click <strong>Upload Local Draft</strong> to sync to Firebase Cloud (works without VPN), Cloudflare, and GitHub Excel.`
                : isFirebaseCloudLive
                ? `Your latest edits${pendingSummary ? ` (${escapeHTML(pendingSummary)})` : ''} are live across every browser and device via Firebase Cloud. GitHub Excel (<code>data/${escapeHTML(
                    fileName
                  )}</code>) will mirror automatically when Cloudflare Worker is reachable.`
                : isD1Protected
                ? `Your live edits are safely preserved in Cloudflare DB and protected from a newer code-push snapshot on GitHub. Click <strong>Sync All to GitHub</strong> to update GitHub Excel files.`
                : isD1Ahead
                ? `Your live updates are safely preserved in Cloudflare DB (newer than GitHub <code>data/${escapeHTML(
                    fileName
                  )}</code>). Click <strong>Sync All to GitHub</strong> to update GitHub Excel files.`
                : isExcelAhead
                ? `Repository Excel (<code>data/${escapeHTML(
                    fileName
                  )}</code>) has newer data than Cloudflare DB. Click <strong>Force Sync Excel → DB</strong> to load it into Cloudflare DB.`
                : `GitHub Excel (<code>data/${escapeHTML(fileName)}</code>) and Cloudflare DB are in sync.`
            }
          </span>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          ${
            hasDraft
              ? `<button type="button" class="admin-btn ${
                  isLocalOnlyDraft ? 'admin-btn-primary' : 'admin-btn-secondary'
                } admin-btn-sm" data-cms-sync="${escapeHTML(domain)}">${
                  isLocalOnlyDraft ? 'Upload Local Draft' : 'Mirror to GitHub'
                }</button>`
              : ''
          }
          ${
            isD1Ahead
              ? `<button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-cms-sync-all-github="true" title="Push all 5 live Cloudflare DB datasets (Stories, Reels, Lessons, Settings, Users) to GitHub Excel">Sync All to GitHub</button>`
              : ''
          }
          <button type="button" class="admin-btn ${isExcelAhead ? 'admin-btn-primary' : 'admin-btn-secondary'} admin-btn-sm" data-cms-force-sync="${escapeHTML(
            domain
          )}" title="Timestamp-guarded: syncs repository Excel (${escapeHTML(fileName)}) into Cloudflare D1 only when Excel is strictly newer">Force Sync Excel → DB</button>
          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-cms-test-db="true" title="Verify connection to Cloudflare D1 edu-hub-db">Test D1 DB</button>
          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-cms-export="${escapeHTML(
            domain
          )}">Export ${escapeHTML(fileName)}</button>
          <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer;">
            <span>Import ${escapeHTML(fileName)}</span>
            <input type="file" accept=".xlsx,.xls" data-cms-import="${escapeHTML(domain)}" hidden />
          </label>
          ${
            hasDraft
              ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-cms-reset="${escapeHTML(
                  domain
                )}">Reset Draft</button>`
              : ''
          }
        </div>
      </div>
    `;
  }

  function wireWorkbookSyncToolbar(viewport) {
    if (!viewport) return;

    viewport.querySelectorAll('[data-cms-sync]').forEach((btn) => {
      btn.onclick = async () => {
        const domain = btn.getAttribute('data-cms-sync');
        const origLabel = btn.textContent || 'Upload Local Draft';
        const sheets =
          domain === 'stories'
            ? state.storiesData
            : domain === 'reels'
            ? state.reelsData
            : state.lessonsData;
        btn.disabled = true;
        btn.textContent = 'Syncing Draft…';
        try {
          const store = getContentStore();
          const pendingItem =
            store && typeof store.getPendingDraftSummary === 'function'
              ? store.getPendingDraftSummary().find((item) => item.domain === domain)
              : null;
          const syncRes = await syncSingleDomainWithCloudFallback(
            domain,
            sheets,
            pendingItem && pendingItem.updatedAt
          );
          if (syncRes && syncRes.syncedToServer) {
            state.lastSyncNotice = null;
            updateNavCounts();
            refreshLocalDraftBanner();
            updateBackendBadge();
            renderActiveTab();
            setSyncStatus('Synced to Firebase Cloud, Cloudflare & GitHub Excel');
            toast(`Uploaded ${domain} draft to Cloudflare, GitHub & Excel!`);
          } else if (syncRes && syncRes.firebaseSynced) {
            state.lastSyncNotice = null;
            updateNavCounts();
            refreshLocalDraftBanner();
            updateBackendBadge();
            renderActiveTab();
            setSyncStatus('Synced via Firebase Cloud (All Devices · Worker Offline)');
            toast(
              `Synced ${domain} to Firebase Cloud! All browsers and devices now see these updates immediately (GitHub Excel will mirror automatically once Cloudflare Worker is reachable).`
            );
          } else {
            state.lastSyncNotice = {
              syncedToServer: false,
              reason: (syncRes && syncRes.syncReason) || 'error',
              error: syncRes && syncRes.error
            };
            refreshLocalDraftBanner();
            renderActiveTab();
            const errMsg = (syncRes && syncRes.error) || 'Could not upload local draft.';
            const authHint = /403|401|admin|auth|sign in|token/i.test(String(errMsg))
              ? ' Sign in as syndkyaw@gmail.com, then click Upload Local Draft again.'
              : '';
            toast(errMsg + authHint, 'error');
          }
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Sync failed.', 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = origLabel;
        }
      };
    });

    viewport.querySelectorAll('[data-cms-sync-all-github]').forEach((btn) => {
      btn.onclick = async () => {
        await runAdminSyncAllToGitHub(btn);
      };
    });

    viewport.querySelectorAll('[data-cms-force-sync]').forEach((btn) => {
      btn.onclick = async () => {
        const domain = btn.getAttribute('data-cms-force-sync');
        const store = getContentStore();
        if (!store || typeof store.forceSyncRepoToD1 !== 'function') {
          toast('Force sync helper unavailable. Reload page and try again.', 'error');
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Force Syncing…';
        try {
          const res = await store.forceSyncRepoToD1(domain);
          if (res && res.blockedByTimestamp) {
            if (res.sheets) {
              if (domain === 'stories') state.storiesData = res.sheets;
              else if (domain === 'reels') state.reelsData = res.sheets;
              else if (domain === 'lessons') state.lessonsData = res.sheets;
            }
            setSyncStatus('Protected: Cloudflare DB is newer');
            toast(
              res.error ||
                'Blocked: Live Cloudflare DB has newer updates than the Excel file. Open the Connection tab to sync Cloudflare → GitHub safely.',
              'info'
            );
            renderActiveTab();
            return;
          }
          if (domain === 'stories' && res.sheets) state.storiesData = res.sheets;
          else if (domain === 'reels' && res.sheets) state.reelsData = res.sheets;
          else if (domain === 'lessons' && res.sheets) {
            state.lessonsData = res.sheets;
            if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
              window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
                allowEmpty: true,
                exercises: state.lessonsData.Exercises || []
              });
            }
          }
          state.lastSyncNotice = null;
          updateNavCounts();
          renderActiveTab();
          if (res.syncedToServer) {
            setSyncStatus('Synced newer Excel → DB');
            toast(`Synced newer ${domain} Excel workbook into Cloudflare D1!`);
          } else {
            setSyncStatus('Cache cleared');
            toast(
              res.error ||
                `Cleared local browser drafts and reloaded ${domain} directly from repository workbook.`
            );
          }
        } catch (err) {
          setSyncStatus('Force sync failed');
          toast(err instanceof Error ? err.message : 'Force sync failed.', 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Force Sync Excel → DB';
        }
      };
    });

    viewport.querySelectorAll('[data-cms-test-db]').forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = 'Testing D1…';
        try {
          const check =
            window.LinguaBackend && typeof window.LinguaBackend.testConnection === 'function'
              ? await window.LinguaBackend.testConnection()
              : await fetch(apiUrl('/api/database/status?t=' + Date.now())).then(async (r) => {
                  const txt = await r.text();
                  if (/^<(?:!doctype|html)/i.test(txt.trim())) {
                    return { ok: false, error: 'Worker API returned HTML instead of JSON.' };
                  }
                  const parsed = JSON.parse(txt);
                  return { ok: Boolean(r.ok && parsed && parsed.success && parsed.status !== 'disconnected'), ...parsed };
                });
          updateBackendBadge();
          if (check && check.ok) {
            const tblCount = Array.isArray(check.tables)
              ? check.tables.length
              : (Number(check.tableCount) || 0);
            const rc = check.rowCounts || null;
            const rowSummary = rc
              ? ` · Lessons: ${Number(rc.lessons || 0)}, Stories: ${Number(rc.stories_lessons || 0)}, Reels: ${Number(rc.reels_videos || 0)}, Games: ${Number(rc.games || 0)}, Users: ${Number(rc.users || 0)}`
              : '';
            toast(
              `Connected to D1 ${check.database || 'edu-hub-db'} [${check.binding || 'DB'}] (${tblCount} tables${rowSummary}).`
            );
          } else {
            toast(
              `D1 disconnected: ${(check && (check.error || check.message)) || 'offline'}. Using Excel fallback for reading.`,
              'info'
            );
          }
        } catch (err) {
          toast(`D1 test failed: ${err && err.message ? err.message : 'Server error'}. Using Excel fallback.`, 'info');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Test D1 DB';
        }
      };
    });

    viewport.querySelectorAll('[data-cms-export]').forEach((btn) => {
      btn.onclick = async () => {
        const domain = btn.getAttribute('data-cms-export');
        try {
          const res = await getContentStore().exportWorkbook(domain);
          toast(`Downloaded ${res.fileName}.`);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Could not export Excel workbook.', 'error');
        }
      };
    });
    viewport.querySelectorAll('[data-cms-import]').forEach((input) => {
      input.onchange = async () => {
        const file = input.files && input.files[0];
        const domain = input.getAttribute('data-cms-import');
        if (!file) return;
        try {
          setSyncStatus(`Importing ${file.name}…`);
          const buf = await file.arrayBuffer();
          const res = await getContentStore().importWorkbookFile(domain, buf);
          if (domain === 'stories') state.storiesData = res.sheets;
          else if (domain === 'reels') state.reelsData = res.sheets;
          else if (domain === 'lessons') {
            state.lessonsData = res.sheets;
            if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
              window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
                allowEmpty: true,
                exercises: state.lessonsData.Exercises || []
              });
            }
          }
          updateNavCounts();
          applySyncFeedback(
            res,
            `Imported ${file.name} and synced to Excel & DB.`,
            `Imported ${file.name} into local preview.`
          );
          renderActiveTab();
        } catch (err) {
          setSyncStatus('Import failed');
          toast(err instanceof Error ? err.message : 'Failed to import Excel workbook.', 'error');
        } finally {
          input.value = '';
        }
      };
    });
    viewport.querySelectorAll('[data-cms-reset]').forEach((btn) => {
      btn.onclick = () => {
        const domain = btn.getAttribute('data-cms-reset');
        openConfirmDialog({
          title: 'Reset local browser edits?',
          message: 'This clears pending browser changes for this section and reloads directly from the server Excel workbook.',
          confirmLabel: 'Reset to Repo File',
          onConfirm: async () => {
            try {
              const res = await getContentStore().clearDraft(domain);
              if (domain === 'stories') state.storiesData = res.sheets;
              else if (domain === 'reels') state.reelsData = res.sheets;
              else if (domain === 'lessons') {
                state.lessonsData = res.sheets;
                if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
                  window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
                    allowEmpty: true,
                    exercises: state.lessonsData.Exercises || []
                  });
                }
              }
              state.lastSyncNotice = null;
              updateNavCounts();
              renderActiveTab();
              toast('Reverted to server Excel workbook.');
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to reset draft.', 'error');
            }
          }
        });
      };
    });
  }

  // --- Data Loading ---
  async function loadAllContentData(force = false) {
    if (state.loading && !force) return;
    state.loading = true;
    setSyncStatus(force ? 'Refreshing live data…' : 'Loading…');
    updateBackendBadge();
    try {
      const store = getContentStore();
      const loadOpts = { forceNetwork: Boolean(force) };
      const siteCfgPromise =
        window.LinguaBackend && typeof window.LinguaBackend.loadSiteConfigFast === 'function'
          ? window.LinguaBackend.loadSiteConfigFast({ force: Boolean(force) }).catch(() => null)
          : Promise.resolve(null);
      if (force && window.LinguaAuth && typeof window.LinguaAuth.reloadSiteConfig === 'function') {
        void window.LinguaAuth.reloadSiteConfig().catch(() => {});
      }
      void loadAdminClassesData(Boolean(force), {
        silent: state.activeTab !== 'classes'
      });

      const [storiesRes, reelsRes, lessonsRes, fastSiteCfg] = await Promise.all([
        store.loadStoriesWorkbook(loadOpts),
        store.loadReelsWorkbook(loadOpts),
        store.loadLessonsWorkbook(loadOpts),
        siteCfgPromise
      ]);

      const authGetCfg =
        window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === 'function'
          ? window.LinguaAuth.getSiteConfig()
          : null;
      const siteCfgCandidates = [state.siteConfig, authGetCfg, fastSiteCfg].filter(
        (c) => c && typeof c === 'object' && Object.keys(c).length > 0
      );
      let newestSiteCfg = state.siteConfig || {};
      let newestSiteMs = parseSyncIsoMs(newestSiteCfg && newestSiteCfg.updatedAt);
      for (const cand of siteCfgCandidates) {
        const cMs = parseSyncIsoMs(cand.updatedAt);
        if (
          cMs > newestSiteMs ||
          (cMs > 0 && newestSiteMs === 0) ||
          (Object.keys(newestSiteCfg).length === 0 && Object.keys(cand).length > 0)
        ) {
          newestSiteCfg = cand;
          newestSiteMs = cMs;
        }
      }
      state.siteConfig = newestSiteCfg;

      if (storiesRes && storiesRes.sheets) {
        state.storiesData = {
          Lessons: Array.isArray(storiesRes.sheets.Lessons) ? storiesRes.sheets.Lessons : [],
          Story: Array.isArray(storiesRes.sheets.Story) ? storiesRes.sheets.Story : [],
          Vocabulary: Array.isArray(storiesRes.sheets.Vocabulary) ? storiesRes.sheets.Vocabulary : [],
          Exercises: Array.isArray(storiesRes.sheets.Exercises) ? storiesRes.sheets.Exercises : []
        };
      }
      if (reelsRes && reelsRes.sheets) {
        state.reelsData = {
          Videos: Array.isArray(reelsRes.sheets.Videos) ? reelsRes.sheets.Videos : []
        };
      }
      if (lessonsRes && lessonsRes.sheets) {
        state.lessonsData = {
          Lessons: Array.isArray(lessonsRes.sheets.Lessons) ? lessonsRes.sheets.Lessons : [],
          Vocabulary: Array.isArray(lessonsRes.sheets.Vocabulary) ? lessonsRes.sheets.Vocabulary : [],
          Writing: Array.isArray(lessonsRes.sheets.Writing) ? lessonsRes.sheets.Writing : [],
          Exercises: Array.isArray(lessonsRes.sheets.Exercises) ? lessonsRes.sheets.Exercises : [],
          Games: Array.isArray(lessonsRes.sheets.Games) ? lessonsRes.sheets.Games : [],
          Pronunciation: Array.isArray(lessonsRes.sheets.Pronunciation) ? lessonsRes.sheets.Pronunciation : [],
          Bonus: Array.isArray(lessonsRes.sheets.Bonus) ? lessonsRes.sheets.Bonus : []
        };
        if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
          window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
            allowEmpty: true,
            exercises: state.lessonsData.Exercises || []
          });
        }
      }

      state.loadedOnce = true;
      updateBackendBadge();
      const draftSummary = store.getDraftStatusSummary();
      const hasAnyDraft = draftSummary.lessons || draftSummary.stories || draftSummary.reels;
      const sourceList = ['lessons', 'stories', 'reels'].map((d) =>
        store.getDataSourceStatus ? String((store.getDataSourceStatus(d) || {}).source || '') : ''
      );
      const loadedFromD1 = sourceList.some((s) => s.indexOf('cloudflare-d1') === 0);
      const loadedFromFallback = sourceList.some((s) => s.indexOf('-fallback') !== -1);
      if (hasAnyDraft) {
        setSyncStatus(loadedFromD1 ? 'Local Drafts + Cloudflare D1' : 'Local Drafts + Excel');
      } else if (loadedFromD1) {
        setSyncStatus('Cloudflare D1 Live (edu-hub-db)');
      } else if (loadedFromFallback) {
        setSyncStatus('Excel Fallback Active');
      } else {
        setSyncStatus('Static Excel Loaded');
      }
      updateNavCounts();
      renderActiveTab();
      hydrateUntouchedHomepageFormFields(state.siteConfig);
      void checkAdminSyncAlertInBackground();
    } catch (err) {
      setSyncStatus('Load warning');
      toast(err instanceof Error ? err.message : 'Could not load content workbooks.', 'error');
    } finally {
      state.loading = false;
    }
  }

  function updateNavCounts() {
    const cStories = document.getElementById('countStories');
    const cReels = document.getElementById('countReels');
    const cLessons = document.getElementById('countLessons');
    const cGames = document.getElementById('countGames');
    const cUsers = document.getElementById('countUsers');
    const cClasses = document.getElementById('countClasses');
    if (cStories) cStories.textContent = String(state.storiesData.Lessons.length);
    if (cReels) cReels.textContent = String(state.reelsData.Videos.length);
    if (cLessons) cLessons.textContent = String(state.lessonsData.Lessons.length);
    if (cGames) cGames.textContent = String(state.lessonsData.Games.length);
    if (cClasses) cClasses.textContent = String((state.classesData?.batches || []).length);
    if (cUsers) {
      const pending = (state.authState?.allRequests || []).filter((r) => r.status === 'pending').length;
      const totalU = (state.authState?.allUsers || []).length;
      cUsers.textContent = pending > 0 ? `${pending} req · ${totalU}` : String(totalU);
    }
    const badgeNewUsers = document.getElementById('badgeNewUsers');
    if (badgeNewUsers) {
      const newCount = (state.authState?.allUsers || []).filter((u) => u && u.isNewUser === true).length;
      badgeNewUsers.hidden = newCount === 0;
      badgeNewUsers.textContent = 'New';
      badgeNewUsers.title =
        newCount > 0 ? `${newCount} newly registered user${newCount === 1 ? '' : 's'} awaiting review` : '';
    }
  }

  // --- Reusable Media Picker Helper (File Upload + URL Input + Preview) ---
  function getMediaInputValue(inputEl) {
    if (!inputEl) return '';
    if (inputEl.dataset && inputEl.dataset.inlineValue) {
      return String(inputEl.dataset.inlineValue).trim();
    }
    return String(inputEl.value || '').trim();
  }

  function applyMediaInputValue(inputEl, rawVal, kind, fileNameHint) {
    if (!inputEl) return;
    const clean = String(rawVal || '').trim();
    if (/^data:/i.test(clean)) {
      inputEl.dataset.inlineValue = clean;
      inputEl.value = fileNameHint
        ? `Inline file: ${fileNameHint}`
        : formatMediaPreviewLabel(clean, kind);
    } else {
      if (inputEl.dataset) delete inputEl.dataset.inlineValue;
      inputEl.value = clean;
    }
  }

  function parseAdminVideoSource(url) {
    const clean = String(url || '').trim();
    if (window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === 'function') {
      return window.LinguaBackend.parseExternalVideoSource(clean);
    }
    if (!clean) {
      return {
        raw: '',
        mode: 'video',
        provider: 'none',
        label: '',
        streamUrl: '',
        embedUrl: '',
        autoplayEmbedUrl: '',
        isExternal: false,
        isEmbed: false
      };
    }
    return {
      raw: clean,
      mode: 'video',
      provider: /^https?:\/\//i.test(clean) ? 'direct' : 'uploaded',
      label: /^https?:\/\//i.test(clean) ? 'External Video URL' : 'Uploaded Video',
      streamUrl: assetUrl(clean),
      embedUrl: '',
      autoplayEmbedUrl: '',
      isExternal: false,
      isEmbed: false
    };
  }

  function renderMediaPickerField(opts) {
    const { id, label, value, accept, kind, placeholder, videoModeToggle } = opts;
    const val = String(value || '').trim();
    const isData = /^data:/i.test(val);
    const displayVal = isData ? formatMediaPreviewLabel(val, kind) : val;
    const useVideoToggle = Boolean(videoModeToggle && kind === 'video');
    const parsedVid = useVideoToggle ? parseAdminVideoSource(val) : null;
    const initialMode = useVideoToggle && val && parsedVid && parsedVid.isExternal ? 'link' : 'upload';
    const uploadPlaceholder = useVideoToggle
      ? 'assets/video/... (click Upload or Browse)'
      : placeholder || 'assets/... or https://...';
    const linkPlaceholder = 'https://youtube.com/..., drive.google.com/..., gs://..., or .mp4 URL';
    return `
      <div class="admin-field">
        <label for="${escapeHTML(id)}">${escapeHTML(label)}</label>
        <div class="admin-media-picker" data-picker-root="${escapeHTML(id)}" ${
          useVideoToggle ? `data-video-mode-toggle="1" data-video-input-mode="${initialMode}"` : ''
        }>
          ${
            useVideoToggle
              ? `<div class="admin-video-mode-tabs" role="tablist" aria-label="Video source type">
                  <button type="button" class="admin-video-mode-tab ${initialMode === 'upload' ? 'is-active' : ''}" data-video-mode-btn="upload" role="tab" aria-selected="${initialMode === 'upload'}">Upload File</button>
                  <button type="button" class="admin-video-mode-tab ${initialMode === 'link' ? 'is-active' : ''}" data-video-mode-btn="link" role="tab" aria-selected="${initialMode === 'link'}">Paste Link</button>
                </div>`
              : ''
          }
          <div class="admin-media-row">
            <input type="text" class="admin-input" id="${escapeHTML(id)}" value="${escapeHTML(displayVal)}" ${
              isData ? `data-inline-value="${escapeHTML(val)}"` : ''
            } placeholder="${escapeHTML(
              useVideoToggle ? (initialMode === 'link' ? linkPlaceholder : uploadPlaceholder) : placeholder || 'assets/... or https://...'
            )}" data-upload-placeholder="${escapeHTML(uploadPlaceholder)}" data-link-placeholder="${escapeHTML(linkPlaceholder)}" />
            <label class="admin-btn admin-btn-secondary admin-btn-sm" data-media-upload-btn-for="${escapeHTML(id)}" ${
              useVideoToggle ? 'data-upload-only-control="1"' : ''
            } ${useVideoToggle && initialMode === 'link' ? 'hidden' : ''} style="margin:0; cursor:pointer;">
              <span>Upload</span>
              <input type="file" accept="${escapeHTML(accept)}" data-media-upload-for="${escapeHTML(id)}" data-media-kind="${escapeHTML(
                kind
              )}" hidden />
            </label>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-media-browse-for="${escapeHTML(
              id
            )}" data-media-kind="${escapeHTML(kind)}" ${useVideoToggle ? 'data-upload-only-control="1"' : ''} ${
              useVideoToggle && initialMode === 'link' ? 'hidden' : ''
            }>Browse</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-media-clear-for="${escapeHTML(
              id
            )}" ${val ? '' : 'hidden'} title="Clear / detach ${escapeHTML(kind || 'media')}" style="color:#b91c1c;">Clear</button>
          </div>
          <div class="admin-media-progress" id="${escapeHTML(id)}Progress" hidden>
            <div class="admin-media-progress-head">
              <span class="admin-media-progress-label">Preparing upload…</span>
              <span class="admin-media-progress-pct">0%</span>
            </div>
            <div class="admin-media-progress-track">
              <div class="admin-media-progress-fill" style="width:0%;"></div>
            </div>
          </div>
          <div class="admin-media-hint" ${
            useVideoToggle ? 'data-upload-only-control="1"' : ''
          } ${useVideoToggle && initialMode === 'link' ? 'hidden' : ''} style="font-size:0.73rem; color:#64748b; margin-top:4px;">Max 100 MB (≤25 MB GitHub repo + Cloudflare · 25–100 MB GitHub Releases + Cloudflare)</div>
          ${
            useVideoToggle
              ? `<div class="admin-media-hint" data-link-only-control="1" ${
                  initialMode === 'link' ? '' : 'hidden'
                } style="font-size:0.73rem; color:#64748b; margin-top:4px;">Supports YouTube, Google Drive share links, Google Cloud Storage (gs:// or storage.googleapis.com), or direct .mp4/.webm URLs.</div>`
              : ''
          }
          <div class="admin-media-library" id="${escapeHTML(id)}Library" hidden></div>
          <div class="admin-media-preview" id="${escapeHTML(id)}Preview">
            ${renderMediaPreviewInner(val, kind)}
          </div>
        </div>
      </div>
    `;
  }

  function formatMediaPreviewLabel(url, kind) {
    const clean = String(url || '').trim();
    if (!clean) return '';
    if (/^data:/i.test(clean)) {
      const mimeMatch = clean.match(/^data:([^;,]+)/i);
      const mime = (mimeMatch && mimeMatch[1] ? mimeMatch[1] : `${kind || 'media'}`).toLowerCase();
      const subtypeRaw = mime.includes('/') ? mime.split('/')[1] : mime;
      const subtype = subtypeRaw.replace(/\+.*$/, '').toUpperCase() || 'MEDIA';
      const commaIdx = clean.indexOf(',');
      const payloadLen = commaIdx >= 0 ? Math.max(0, clean.length - commaIdx - 1) : clean.length;
      const approxBytes = clean.includes(';base64,') ? Math.round((payloadLen * 3) / 4) : payloadLen;
      const sizeLabel =
        approxBytes >= 1024 * 1024
          ? `${(approxBytes / (1024 * 1024)).toFixed(1)} MB`
          : approxBytes >= 1024
          ? `${Math.max(1, Math.round(approxBytes / 1024))} KB`
          : `${approxBytes} B`;
      const kindLabel = kind === 'video' ? 'video' : kind === 'audio' ? 'audio' : 'image';
      return `Inline ${subtype} ${kindLabel} (~${sizeLabel})`;
    }
    if (/^fb-media:\/\//i.test(clean)) {
      return `Firebase Cloud ${kind || 'image'} (all devices / no VPN)`;
    }
    return clean;
  }

  function handleAdminPreviewMediaError(el, kind) {
    if (!el) return;
    if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === 'function') {
      if (window.LinguaBackend.tryNextMediaFallback(el, el.getAttribute('data-raw-media-url') || '')) {
        return;
      }
    }
    const localBlob = el.getAttribute('data-local-blob-url') || '';
    if (localBlob && el.getAttribute('src') !== localBlob) {
      el.setAttribute('src', localBlob);
      if (typeof el.load === 'function') {
        try {
          el.load();
        } catch (_) {}
      }
      if (el.nextElementSibling) {
        el.nextElementSibling.textContent = 'Previewing local copy while remote CDN propagates — uploaded URL is saved.';
      }
      return;
    }
    el.style.opacity = '0.35';
    if (el.nextElementSibling) {
      if (kind === 'video') {
        const code = el.error && el.error.code;
        el.nextElementSibling.textContent =
          code === 3
            ? 'Browser could not decode this video codec (re-export as H.264/AAC MP4)'
            : 'Video could not be loaded — check URL or re-upload';
      } else if (kind === 'audio') {
        el.nextElementSibling.textContent = 'Audio could not be loaded from GitHub or Cloudflare — check URL or re-upload';
      } else {
        el.nextElementSibling.textContent = 'Image could not be loaded from GitHub or Cloudflare — please re-upload';
      }
    }
  }
  window.__lpAdminMediaPreviewError = handleAdminPreviewMediaError;

  function renderMediaPreviewInner(url, kind, localBlobUrl = '') {
    const clean = String(url || '').trim();
    if (!clean) {
      return `<span class="admin-media-preview-label">No ${escapeHTML(kind)} selected</span>`;
    }
    const resolved = assetUrl(clean);
    const labelText = formatMediaPreviewLabel(clean, kind);
    const titleText = /^data:/i.test(clean) ? labelText : clean;
    const blobAttr = localBlobUrl ? ` data-local-blob-url="${escapeHTML(localBlobUrl)}"` : '';
    const rawAttr = ` data-raw-media-url="${escapeHTML(clean)}" data-lp-media-raw="${escapeHTML(clean)}"`;
    if (kind === 'video') {
      const parsed = parseAdminVideoSource(clean);
      if (parsed.isEmbed && parsed.embedUrl) {
        return `
          <iframe src="${escapeHTML(parsed.embedUrl)}" title="${escapeHTML(parsed.label)} Preview" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen loading="lazy"></iframe>
          <div style="display:flex; flex-direction:column; gap:2px; min-width:0; flex:1;">
            <span class="admin-media-provider-badge is-${escapeHTML(parsed.provider)}">${escapeHTML(parsed.label)}</span>
            <span class="admin-media-preview-label" title="${escapeHTML(titleText)}">${escapeHTML(labelText)}</span>
          </div>
          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-lp-video-fs data-lp-video-title="${escapeHTML(parsed.label + ' Preview')}" style="margin-left:auto; flex-shrink:0;">⛶ Fullscreen</button>
        `;
      }
      const streamSrc = parsed.isExternal && parsed.streamUrl ? parsed.streamUrl : resolved;
      return `
        <video src="${escapeHTML(streamSrc)}"${rawAttr}${blobAttr} muted playsinline controls preload="none" onloadedmetadata="this.style.opacity='1';" onerror="window.__lpAdminMediaPreviewError && window.__lpAdminMediaPreviewError(this,'video');"></video>
        <div style="display:flex; flex-direction:column; gap:2px; min-width:0; flex:1;">
          ${
            parsed.isExternal
              ? `<span class="admin-media-provider-badge is-${escapeHTML(parsed.provider)}">${escapeHTML(parsed.label)}</span>`
              : ''
          }
          <span class="admin-media-preview-label" title="${escapeHTML(titleText)}">${escapeHTML(labelText)}</span>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-lp-video-fs data-lp-video-title="${escapeHTML(labelText)}" style="margin-left:auto; flex-shrink:0;">⛶ Fullscreen</button>
      `;
    }
    if (kind === 'audio') {
      return `
        <audio src="${escapeHTML(resolved)}"${rawAttr}${blobAttr} controls preload="none" style="height:32px; max-width:220px; flex-shrink:0;" onerror="window.__lpAdminMediaPreviewError && window.__lpAdminMediaPreviewError(this,'audio');"></audio>
        <span class="admin-media-preview-label" title="${escapeHTML(titleText)}">${escapeHTML(labelText)}</span>
      `;
    }
    return `
      <img src="${escapeHTML(resolved)}"${rawAttr}${blobAttr} alt="Preview" loading="lazy" decoding="async" onload="this.style.opacity='1';" onerror="window.__lpAdminMediaPreviewError && window.__lpAdminMediaPreviewError(this,'image');" />
      <span class="admin-media-preview-label" title="${escapeHTML(titleText)}">${escapeHTML(labelText)}</span>
    `;
  }

  function getSuggestedRepoPath(fileName, kind) {
    const cleanName = String(fileName || 'media').trim().split(/[\\/]/).pop() || 'media';
    if (kind === 'video') return `assets/video/${cleanName}`;
    if (kind === 'audio') return `assets/audio/${cleanName}`;
    return `assets/images/${cleanName}`;
  }

  async function probeExistingRepoMedia(file, kind) {
    const rawName = String(file && file.name ? file.name : '').trim().split(/[\\/]/).pop();
    if (!rawName) return '';
    const dotIdx = rawName.lastIndexOf('.');
    const ext = dotIdx >= 0 ? rawName.slice(dotIdx).toLowerCase() : '';
    const slug = (dotIdx >= 0 ? rawName.slice(0, dotIdx) : rawName)
      .toLowerCase()
      .replace(/[^a-z0-9_\-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const names = Array.from(new Set([rawName, slug ? `${slug}${ext}` : ''].filter(Boolean)));
    const prefixes =
      kind === 'video'
        ? ['assets/video', 'assets/uploads/videos']
        : kind === 'audio'
        ? ['assets/audio', 'assets/uploads/audio']
        : ['assets/images', 'assets/uploads/images', 'assets'];

    for (const prefix of prefixes) {
      for (const nm of names) {
        const candidate = `${prefix}/${nm}`;
        try {
          const res = await fetch(assetUrl(candidate), { method: 'HEAD', cache: 'no-store' });
          const ctype = String(res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && !ctype.includes('text/html')) {
            return candidate;
          }
        } catch (_) {}
      }
    }
    return '';
  }

  async function loadMediaLibraryChoices(kind) {
    const seen = new Set();
    const out = [];
    const add = (url, label) => {
      const clean = String(url || '').trim();
      if (!clean || /^data:/i.test(clean) || seen.has(clean)) return;
      seen.add(clean);
      out.push({ url: clean, label: label || clean.split('/').pop() || clean });
    };

    try {
      const attempt =
        window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function'
          ? await window.LinguaBackend.fetchApiWithFailover('/api/admin/media-library', { cache: 'no-store' }, { retries: 0, timeoutMs: 6000 })
          : null;
      const res = attempt ? attempt.res : await fetch(apiUrl('/api/admin/media-library'), { cache: 'no-store' });
      const data = attempt ? attempt.parsed && attempt.parsed.data : await res.json().catch(() => null);
      if (res.ok && data && Array.isArray(data.items)) {
        data.items.forEach((it) => {
          if (!kind || !it.kind || it.kind === kind) add(it.url, it.name);
        });
      }
    } catch (_) {}

    if (kind === 'video') {
      (state.storiesData?.Lessons || []).forEach((s) => add(s.video || s.videoUrl || s.video_url));
      (state.reelsData?.Videos || []).forEach((r) => add(r.video_path));
      (state.lessonsData?.Lessons || []).forEach((l) => {
        add(l.videoUrl);
        if (window.LinguaBackend && typeof window.LinguaBackend.parseLessonVideoItems === 'function') {
          window.LinguaBackend.parseLessonVideoItems(l).forEach((vi) => add(vi.url, vi.title));
        }
      });
      (state.lessonsData?.Bonus || []).forEach((b) => add(b.url || b.videoUrl));
      Object.values(state.siteConfig?.courseIntroVideos || {}).forEach((u) => add(u));
    } else if (kind === 'audio') {
      (state.storiesData?.Story || []).forEach((s) => add(s.audio));
      (state.storiesData?.Vocabulary || []).forEach((v) => add(v.audio));
      (state.lessonsData?.Lessons || []).forEach((l) => add(l.fullAudio));
    } else {
      (state.storiesData?.Lessons || []).forEach((s) => add(s.poster || s.posterUrl));
      (state.storiesData?.Story || []).forEach((s) => add(s.image));
      (state.lessonsData?.Lessons || []).forEach((l) => add(l.posterUrl));
    }

    return out;
  }

  function canvasToBlobAsync(canvas, mime, quality) {
    return new Promise((resolve) => {
      try {
        if (!canvas || typeof canvas.toBlob !== 'function') {
          resolve(null);
          return;
        }
        canvas.toBlob((blob) => resolve(blob || null), mime, quality);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function optimizeImageFileForUpload(file) {
    try {
      if (!file || typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
        return file;
      }
      const mime = String(file.type || '').toLowerCase();
      const nameLower = String(file.name || '').toLowerCase();
      const isSvgOrGif = mime.includes('svg') || mime.includes('gif') || /\.(svg|gif)$/i.test(nameLower);
      const isRaster = /^image\/(png|jpeg|jpg|webp|bmp)$/i.test(mime) || /\.(png|jpe?g|webp|bmp)$/i.test(nameLower);
      if (isSvgOrGif || !isRaster || file.size <= 240 * 1024) {
        return file;
      }

      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image decode failed'));
          el.src = objectUrl;
        });

        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (!w || !h) return file;

        const maxDim = 1200;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));

        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (!ctx) return file;
        ctx.drawImage(img, 0, 0, tw, th);

        let hasAlpha = false;
        if (mime.includes('png') || mime.includes('webp') || /\.(png|webp)$/i.test(nameLower)) {
          try {
            const pixels = ctx.getImageData(0, 0, tw, th).data;
            for (let i = 3; i < pixels.length; i += 16) {
              if (pixels[i] < 250) {
                hasAlpha = true;
                break;
              }
            }
          } catch (_) {
            hasAlpha = true;
          }
        }

        let bestBlob = null;
        if (hasAlpha) {
          const webpBlob = await canvasToBlobAsync(canvas, 'image/webp', 0.88);
          if (webpBlob && webpBlob.type === 'image/webp') {
            bestBlob = webpBlob;
          }
          if (!bestBlob || bestBlob.size >= file.size * 0.92) {
            const pngBlob = await canvasToBlobAsync(canvas, 'image/png');
            if (pngBlob && (!bestBlob || pngBlob.size < bestBlob.size)) {
              bestBlob = pngBlob;
            }
          }
        } else {
          const outMime = mime.includes('webp') ? 'image/webp' : 'image/jpeg';
          bestBlob = await canvasToBlobAsync(canvas, outMime, 0.86);
        }

        const maxInlineBytes = 1.5 * 1024 * 1024;
        const worthReplacing =
          bestBlob &&
          bestBlob.size > 0 &&
          (bestBlob.size < file.size * 0.92 || (file.size > maxInlineBytes && bestBlob.size <= maxInlineBytes));
        if (!worthReplacing) {
          return file;
        }

        const extMap = {
          'image/webp': '.webp',
          'image/png': '.png',
          'image/jpeg': '.jpg'
        };
        const nextExt = extMap[bestBlob.type] || '';
        const baseName = String(file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
        const nextName = nextExt ? `${baseName}${nextExt}` : file.name;
        return new File([bestBlob], nextName, { type: bestBlob.type, lastModified: Date.now() });
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch (_) {
      return file;
    }
  }

  const MAX_ADMIN_UPLOAD_BYTES = 100 * 1024 * 1024;
  const CHUNKED_UPLOAD_THRESHOLD_BYTES = 512 * 1024;
  const FIREBASE_MEDIA_MAX_DATA_URL_CHARS = 480000;
  const FIREBASE_MEDIA_MAX_BYTES = 360000;
  const FIREBASE_MEDIA_ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

  async function checkMp4FastStartHint(file) {
    if (!file || !/(\.mp4|\.m4v|\.mov)$/i.test(String(file.name || '')) && !/video\/(mp4|quicktime)/i.test(String(file.type || ''))) {
      return;
    }
    try {
      const headSlice = file.slice(0, Math.min(file.size, 131072));
      const buf = await headSlice.arrayBuffer();
      if (!buf || buf.byteLength < 16) return;
      const view = new DataView(buf);
      let offset = 0;
      let sawMoov = false;
      let sawMdat = false;
      while (offset + 8 <= buf.byteLength) {
        let boxSize = view.getUint32(offset, false);
        const type =
          String.fromCharCode(view.getUint8(offset + 4)) +
          String.fromCharCode(view.getUint8(offset + 5)) +
          String.fromCharCode(view.getUint8(offset + 6)) +
          String.fromCharCode(view.getUint8(offset + 7));
        if (type === 'moov') {
          sawMoov = true;
          break;
        }
        if (type === 'mdat') {
          sawMdat = true;
          break;
        }
        if (boxSize === 1 && offset + 16 <= buf.byteLength) {
          const high = view.getUint32(offset + 8, false);
          const low = view.getUint32(offset + 12, false);
          boxSize = high * 4294967296 + low;
        }
        if (!boxSize || boxSize < 8) break;
        offset += boxSize;
      }
      if (sawMdat && !sawMoov) {
        toast(
          `Tip: "${file.name}" has its MP4 index at the end of the file. Re-exporting with Fast-Start (moov atom first) helps students start playback sooner.`,
          'info'
        );
      }
    } catch (_) {}
  }

  function readBlobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.readAsDataURL(blob);
    });
  }

  async function compressImageForFirebaseMedia(file) {
    if (!file) return null;
    try {
      const origMime = String(file.type || '').toLowerCase();
      const normalizedOrigMime = origMime === 'image/jpg' ? 'image/jpeg' : origMime;

      if (FIREBASE_MEDIA_ALLOWED_MIMES.has(normalizedOrigMime) && file.size <= 320 * 1024) {
        const directUrl = await readBlobAsDataUrl(file);
        if (directUrl.startsWith('data:image/') && directUrl.length <= FIREBASE_MEDIA_MAX_DATA_URL_CHARS) {
          return {
            dataUrl: directUrl,
            mimeType: normalizedOrigMime,
            sizeBytes: file.size,
            filename: String(file.name || 'image').slice(0, 150)
          };
        }
      }

      if (typeof document === 'undefined' || typeof Image === 'undefined') {
        return null;
      }
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image decode failed'));
          el.src = objectUrl;
        });
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (!w || !h) return null;

        const maxDims = [1080, 880, 720, 560, 440];
        const qualities = [0.82, 0.72, 0.62, 0.5];
        for (const maxDim of maxDims) {
          const scale = Math.min(1, maxDim / Math.max(w, h));
          const tw = Math.max(1, Math.round(w * scale));
          const th = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = tw;
          canvas.height = th;
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, tw, th);
          ctx.drawImage(img, 0, 0, tw, th);

          for (const q of qualities) {
            const outMime = 'image/jpeg';
            const blob = await canvasToBlobAsync(canvas, outMime, q);
            if (!blob || blob.size > FIREBASE_MEDIA_MAX_BYTES) continue;
            const dataUrl = await readBlobAsDataUrl(blob);
            if (dataUrl.startsWith('data:image/') && dataUrl.length <= FIREBASE_MEDIA_MAX_DATA_URL_CHARS) {
              return {
                dataUrl,
                mimeType: outMime,
                sizeBytes: blob.size,
                filename: String(file.name || 'image.jpg').slice(0, 150)
              };
            }
          }
        }
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch (_) {}
    return null;
  }

  async function mirrorImageToFirebaseCloud(file, extraMeta) {
    if (
      !window.LinguaAuth ||
      typeof window.LinguaAuth.saveMediaAssetToFirestore !== 'function'
    ) {
      return { ok: false, error: 'Firebase Cloud media storage unavailable' };
    }
    try {
      const prepared = await compressImageForFirebaseMedia(file);
      if (!prepared || !prepared.dataUrl) {
        return { ok: false, error: 'Image could not be compressed within Firebase Cloud size limit' };
      }
      const res = await window.LinguaAuth.saveMediaAssetToFirestore({
        dataUrl: prepared.dataUrl,
        mimeType: prepared.mimeType,
        filename: prepared.filename,
        githubPath: extraMeta && extraMeta.githubPath ? String(extraMeta.githubPath) : '',
        cloudflareUrl: extraMeta && extraMeta.cloudflareUrl ? String(extraMeta.cloudflareUrl) : ''
      });
      if (res && res.ok && res.mediaId) {
        return { ok: true, mediaId: String(res.mediaId), sizeBytes: prepared.sizeBytes };
      }
      return { ok: false, error: (res && res.error) || 'Firebase Cloud media save failed' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err || 'Firebase Cloud media error') };
    }
  }

  let pendingAdminWorkerPromptPromise = null;

  function promptAdminWorkerTokenOnce(explicitBase) {
    if (pendingAdminWorkerPromptPromise) return pendingAdminWorkerPromptPromise;
    pendingAdminWorkerPromptPromise = new Promise((resolve) => {
      const currentUser =
        window.LinguaAuth && typeof window.LinguaAuth.getState === 'function' ? window.LinguaAuth.getState().user : null;
      const adminEmail = (currentUser && currentUser.email) || 'syndkyaw@gmail.com';
      const existingOverlay = document.getElementById('adminWorkerAuthModalOverlay');
      if (existingOverlay) existingOverlay.remove();

      const overlay = document.createElement('div');
      overlay.id = 'adminWorkerAuthModalOverlay';
      overlay.style.cssText =
        'position:fixed; inset:0; z-index:99999; background:rgba(15,23,42,0.55); display:flex; align-items:center; justify-content:center; padding:16px;';
      overlay.innerHTML = `
        <div style="background:#ffffff; border-radius:12px; max-width:440px; width:100%; padding:20px; box-shadow:0 20px 40px rgba(15,23,42,0.25); border:1px solid #e2e8f0;">
          <h3 style="margin:0 0 6px; font-size:1.05rem; font-weight:700; color:#0f172a;">Activate Cloudflare Worker Admin Token</h3>
          <p style="margin:0 0 14px; font-size:0.84rem; color:#475569; line-height:1.5;">
            You signed in using instant offline/non-VPN mode before connecting to Cloudflare. Confirm your Admin password for <strong>${escapeHTML(
              adminEmail
            )}</strong> once to activate live Cloudflare Worker &amp; GitHub Sync for this browser session.
          </p>
          <form id="adminWorkerTokenConfirmForm">
            <div style="margin-bottom:12px;">
              <label for="adminWorkerConfirmPwInput" style="display:block; font-size:0.78rem; font-weight:700; color:#334155; margin-bottom:4px;">Admin Password</label>
              <input type="password" id="adminWorkerConfirmPwInput" class="admin-input" placeholder="Enter your Admin password" required style="width:100%;" />
            </div>
            <div id="adminWorkerConfirmErr" style="margin-bottom:10px; font-size:0.8rem; color:#dc2626; font-weight:600;" hidden></div>
            <div style="display:flex; justify-content:flex-end; gap:8px;">
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="adminWorkerConfirmCancelBtn">Cancel</button>
              <button type="submit" class="admin-btn admin-btn-primary admin-btn-sm" id="adminWorkerConfirmSubmitBtn">Connect &amp; Retry Now</button>
            </div>
          </form>
        </div>
      `;
      document.body.appendChild(overlay);

      const pwInput = document.getElementById('adminWorkerConfirmPwInput');
      const errEl = document.getElementById('adminWorkerConfirmErr');
      const cancelBtn = document.getElementById('adminWorkerConfirmCancelBtn');
      const submitBtn = document.getElementById('adminWorkerConfirmSubmitBtn');
      const form = document.getElementById('adminWorkerTokenConfirmForm');
      if (pwInput) setTimeout(() => pwInput.focus(), 30);

      const finish = (token) => {
        pendingAdminWorkerPromptPromise = null;
        if (overlay.parentNode) overlay.remove();
        resolve(token || '');
      };

      if (cancelBtn) {
        cancelBtn.onclick = () => finish('');
      }
      if (form) {
        form.onsubmit = async (e) => {
          e.preventDefault();
          const pw = pwInput ? String(pwInput.value || '') : '';
          if (!pw) return;
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Connecting…';
          }
          if (errEl) errEl.hidden = true;
          try {
            let tok = '';
            if (window.LinguaAuth && typeof window.LinguaAuth.ensureWorkerAuthToken === 'function') {
              tok = await window.LinguaAuth.ensureWorkerAuthToken({
                forceRefresh: true,
                email: adminEmail,
                password: pw,
                explicitBase
              });
            }
            if (tok) {
              toast('Cloudflare Worker Admin token activated.');
              finish(tok);
              return;
            }
            if (errEl) {
              errEl.hidden = false;
              errEl.textContent = 'Could not authenticate with Cloudflare Worker. Please check your password and Worker connection.';
            }
          } catch (err) {
            if (errEl) {
              errEl.hidden = false;
              errEl.textContent = err instanceof Error ? err.message : 'Authentication failed.';
            }
          } finally {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Connect & Retry Now';
            }
          }
        };
      }
    });
    return pendingAdminWorkerPromptPromise;
  }

  async function buildAdminAuthHeaders(options) {
    const opts = options || {};
    let token = '';
    if (!opts.forceRefresh) {
      if (window.LinguaAuth && typeof window.LinguaAuth.getIdToken === 'function') {
        try {
          token = (await window.LinguaAuth.getIdToken()) || '';
        } catch (_) {}
      }
      if (!token && window.LinguaContentStore && typeof window.LinguaContentStore.getAuthBearerToken === 'function') {
        try {
          token = (await window.LinguaContentStore.getAuthBearerToken()) || '';
        } catch (_) {}
      }
      if (!token) {
        try {
          token = localStorage.getItem('linguapath_api_token') || sessionStorage.getItem('linguapath_api_token') || '';
        } catch (_) {}
      }
    }
    if (!token && window.LinguaAuth && typeof window.LinguaAuth.ensureWorkerAuthToken === 'function') {
      try {
        token = await window.LinguaAuth.ensureWorkerAuthToken({
          forceRefresh: Boolean(opts.forceRefresh),
          explicitBase: opts.explicitBase
        });
      } catch (_) {}
    }
    if (!token && opts.interactive) {
      try {
        token = (await promptAdminWorkerTokenOnce(opts.explicitBase)) || '';
      } catch (_) {}
    }
    const headers = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const currentUser =
      window.LinguaAuth && typeof window.LinguaAuth.getState === 'function' ? window.LinguaAuth.getState().user : null;
    if (currentUser && currentUser.uid) {
      headers['X-Admin-Uid'] = currentUser.uid;
      headers['X-User-Uid'] = currentUser.uid;
    }
    return headers;
  }

  async function recoverAdminAuthHeadersOn401(explicitBase, allowPrompt = true) {
    let hdrs = await buildAdminAuthHeaders({ forceRefresh: true, explicitBase });
    if (hdrs['Authorization']) return hdrs;
    if (allowPrompt) {
      const promptedTok = await promptAdminWorkerTokenOnce(explicitBase);
      if (promptedTok) {
        hdrs = await buildAdminAuthHeaders({ forceRefresh: false, explicitBase });
        if (!hdrs['Authorization']) {
          hdrs['Authorization'] = `Bearer ${promptedTok}`;
        }
      }
    }
    return hdrs;
  }

  async function mirrorPdfToFirebaseCloud(file, meta, onProgress) {
    if (!window.LinguaAuth || typeof window.LinguaAuth.savePdfAssetToFirestore !== 'function') {
      return { ok: false, error: 'Firebase Cloud PDF relay is not loaded.' };
    }
    try {
      return await window.LinguaAuth.savePdfAssetToFirestore({
        file,
        filename: String((file && file.name) || 'lesson.pdf'),
        githubPath: String((meta && meta.githubPath) || ''),
        cloudflareUrl: String((meta && meta.cloudflareUrl) || ''),
        pendingMirror: meta && meta.pendingMirror === false ? false : true,
        onProgress: (pct, detail) => {
          if (typeof onProgress === 'function') {
            onProgress({ percent: pct, label: detail || `Saving ${file.name} to Firebase Cloud (${pct}%)…` });
          }
        }
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Firebase Cloud PDF upload failed.' };
    }
  }

  function collectPendingCloudPdfsInLessons(lessons) {
    const out = [];
    const seen = new Set();
    (lessons || []).forEach((lesson) => {
      if (!lesson || typeof lesson !== 'object') return;
      const items =
        window.LinguaBackend && typeof window.LinguaBackend.parseLessonPdfItems === 'function'
          ? window.LinguaBackend.parseLessonPdfItems(lesson)
          : lesson.pdfUrl
          ? [{ order: 1, title: lesson.title || 'Lesson PDF', url: String(lesson.pdfUrl), filename: '' }]
          : [];
      items.forEach((p) => {
        const u = String(p && p.url ? p.url : '').trim();
        if (!/^fb-pdf:\/\//i.test(u)) return;
        const mediaId = u.replace(/^fb-pdf:\/\//i, '').trim();
        if (!mediaId) return;
        const key = `${lesson.id}::${mediaId}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({
          lessonId: String(lesson.id || ''),
          lessonTitle: String(lesson.title || lesson.id || ''),
          mediaId,
          uri: u,
          title: String(p.title || ''),
          filename: String(p.filename || '')
        });
      });
    });
    return out;
  }

  let pendingPdfAutoMirrorAttempted = false;
  let pendingPdfMirrorRunning = false;

  async function syncPendingCloudPdfsToCloudflareAndGithub(options) {
    const opts = options || {};
    if (pendingPdfMirrorRunning) {
      return { synced: 0, total: 0, skipped: true };
    }
    const lessons = Array.isArray(state.lessonsData && state.lessonsData.Lessons) ? state.lessonsData.Lessons : [];
    const pendingList = collectPendingCloudPdfsInLessons(lessons);
    if (!pendingList.length) {
      return { synced: 0, total: 0 };
    }
    if (!hasBackend() || !window.LinguaAuth || typeof window.LinguaAuth.fetchPdfAssetFromFirestore !== 'function') {
      return { synced: 0, total: pendingList.length, error: 'Backend server is not configured.' };
    }

    pendingPdfMirrorRunning = true;
    const uniqueIds = Array.from(new Set(pendingList.map((p) => p.mediaId)));
    const rewrittenMap = {};
    let syncedCount = 0;
    let lastError = '';

    try {
      const headers = await buildAdminAuthHeaders();
      for (let i = 0; i < uniqueIds.length; i++) {
        const mediaId = uniqueIds[i];
        const refEntry = pendingList.find((p) => p.mediaId === mediaId);
        if (typeof opts.onProgress === 'function') {
          opts.onProgress(`Mirroring PDF ${i + 1}/${uniqueIds.length} to Cloudflare + GitHub…`);
        }
        try {
          const asset = await window.LinguaAuth.fetchPdfAssetFromFirestore(mediaId);
          if (!asset) {
            lastError = `Could not read cloud PDF "${mediaId}".`;
            continue;
          }
          if (!asset.pendingMirror && asset.githubPath) {
            rewrittenMap[`fb-pdf://${mediaId}`] = asset.githubPath;
            syncedCount += 1;
            continue;
          }
          if (!asset.blob || !asset.blob.size) {
            lastError = `Cloud PDF "${mediaId}" has no binary payload.`;
            continue;
          }
          const pdfFilename = asset.filename || (refEntry && refEntry.filename) || `${mediaId}.pdf`;
          const pdfFile = new File([asset.blob], pdfFilename, { type: 'application/pdf' });
          let uploadRes = null;
          if (pdfFile.size > CHUNKED_UPLOAD_THRESHOLD_BYTES) {
            uploadRes = await uploadAdminMediaChunked(pdfFile, headers, (prog) => {
              if (typeof opts.onProgress === 'function' && prog && prog.label) {
                opts.onProgress(`PDF ${i + 1}/${uniqueIds.length}: ${prog.label}`);
              }
            });
          } else {
            const fd = new FormData();
            fd.append('file', pdfFile);
            const attempt =
              window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function'
                ? await window.LinguaBackend.fetchApiWithFailover(
                    '/api/admin/upload-media',
                    { method: 'POST', headers, body: fd },
                    { retries: 1, timeoutMs: 60000 }
                  )
                : null;
            const res = attempt ? attempt.res : await fetch(apiUrl('/api/admin/upload-media'), { method: 'POST', headers, body: fd });
            const json = attempt ? attempt.parsed && attempt.parsed.data : await res.json().catch(() => null);
            if (!res.ok || !json || !json.success || !json.url) {
              throw new Error((json && json.error) || `Upload failed (HTTP ${res.status})`);
            }
            uploadRes = {
              url: String(json.url),
              githubPath: String(json.githubPath || ''),
              cloudflareUrl: String(json.cloudflareUrl || ''),
              githubSynced: Boolean(json.githubSynced)
            };
          }
          const finalUrl = String(uploadRes.githubPath || uploadRes.url || '').trim();
          if (finalUrl && !/^fb-pdf:\/\//i.test(finalUrl)) {
            rewrittenMap[`fb-pdf://${mediaId}`] = finalUrl;
            if (typeof window.LinguaAuth.markPdfAssetMirroredInFirestore === 'function') {
              await window.LinguaAuth
                .markPdfAssetMirroredInFirestore(mediaId, {
                  githubPath: String(uploadRes.githubPath || finalUrl),
                  cloudflareUrl: String(uploadRes.cloudflareUrl || '')
                })
                .catch(() => {});
            }
            syncedCount += 1;
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Cloudflare + GitHub PDF mirror failed.';
          if (/failed to fetch|timed out|unreachable|network/i.test(lastError)) {
            break;
          }
        }
      }

      if (Object.keys(rewrittenMap).length > 0) {
        const latestLessons = Array.isArray(state.lessonsData && state.lessonsData.Lessons)
          ? state.lessonsData.Lessons
          : lessons;
        const nextLessons = latestLessons.map((lesson) => {
          if (!lesson || typeof lesson !== 'object') return lesson;
          let changed = false;
          const patched = Object.assign({}, lesson);
          const rawPdfUrl = String(patched.pdfUrl || '').trim();
          if (rawPdfUrl && rewrittenMap[rawPdfUrl]) {
            patched.pdfUrl = rewrittenMap[rawPdfUrl];
            changed = true;
          }
          const rawPdfsJson = String(patched.pdfsJson || '').trim();
          if (rawPdfsJson) {
            try {
              const arr = JSON.parse(rawPdfsJson);
              if (Array.isArray(arr)) {
                const nextArr = arr.map((item) => {
                  if (item && item.url && rewrittenMap[String(item.url).trim()]) {
                    changed = true;
                    return Object.assign({}, item, { url: rewrittenMap[String(item.url).trim()] });
                  }
                  return item;
                });
                if (changed) {
                  patched.pdfsJson = JSON.stringify(nextArr);
                  if (nextArr[0] && nextArr[0].url) {
                    patched.pdfUrl = String(nextArr[0].url);
                  }
                }
              }
            } catch (_) {}
          }
          return changed ? Object.assign(patched, { updatedAt: new Date().toISOString() }) : lesson;
        });

        const saveRes = await getContentStore().saveLessonsSheets({ Lessons: nextLessons });
        state.lessonsData = { ...state.lessonsData, ...saveRes.sheets };
        const savedStampMs = Date.parse(String(saveRes.updatedAt || ''));
        if (Number.isFinite(savedStampMs) && savedStampMs > 0) {
          state.lastAppliedDomainUpdatedMs = state.lastAppliedDomainUpdatedMs || {};
          state.lastAppliedDomainUpdatedMs.lessons = Math.max(
            Number(state.lastAppliedDomainUpdatedMs.lessons || 0),
            savedStampMs
          );
        }
      }

      return { synced: syncedCount, total: uniqueIds.length, error: lastError };
    } finally {
      pendingPdfMirrorRunning = false;
    }
  }

  async function uploadAdminMediaChunked(file, headers, onProgress) {
    const totalMb = (file.size / (1024 * 1024)).toFixed(2);
    if (typeof onProgress === 'function') {
      onProgress({ percent: 2, label: `Preparing ${file.name} (${totalMb} MB)…` });
    }

    const activeHeaders = Object.assign({}, headers || {});
    const initBody = JSON.stringify({
      filename: file.name || 'media',
      mimeType: file.type || 'application/octet-stream',
      size: file.size
    });

    const runInit = async (hdrs) => {
      if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
        const attempt = await window.LinguaBackend.fetchApiWithFailover(
          '/api/admin/upload-media/init',
          {
            method: 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json' }, hdrs),
            body: initBody
          },
          { retries: 1, timeoutMs: 45000 }
        );
        return {
          res: attempt.res,
          json: attempt.parsed && attempt.parsed.data,
          parsedError: attempt.parsed && attempt.parsed.error,
          base: typeof attempt.base === 'string' ? attempt.base : ''
        };
      }
      const res = await fetch(apiUrl('/api/admin/upload-media/init'), {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, hdrs),
        body: initBody
      });
      const json = await res.json().catch(() => null);
      return { res, json, parsedError: '', base: '' };
    };

    let initOut = await runInit(activeHeaders);
    if (initOut.res && initOut.res.status === 401) {
      const refreshed = await recoverAdminAuthHeadersOn401(initOut.base || undefined);
      if (refreshed && refreshed['Authorization']) {
        Object.assign(activeHeaders, refreshed);
        initOut = await runInit(activeHeaders);
      }
    }

    const initRes = initOut.res;
    const initJson = initOut.json;
    const pinnedBase = initOut.base || '';
    const pinnedUrl = (relPath) => (pinnedBase ? `${pinnedBase}${relPath}` : apiUrl(relPath));

    if (!initRes.ok || !initJson || !initJson.success || !initJson.mediaId) {
      const initMsg =
        (initJson && initJson.error) ||
        initOut.parsedError ||
        `Chunk init failed (HTTP ${initRes.status})`;
      const initErr = new Error(initMsg);
      initErr.httpStatus = initRes.status;
      if (
        initRes.status === 507 ||
        (initJson && initJson.errorCode === 'd1_quota_exceeded') ||
        /exceeded maximum db size|500 mb.*limit|database or disk is full/i.test(initMsg)
      ) {
        initErr.code = 'D1_QUOTA_EXCEEDED';
        initErr.mediaStorage = (initJson && initJson.mediaStorage) || null;
      }
      throw initErr;
    }

    const mediaId = String(initJson.mediaId);
    const chunkSize = Math.max(64 * 1024, Number(initJson.chunkSize) || 256 * 1024);
    const chunkCount = Math.max(1, Math.ceil(file.size / chunkSize));
    const storageLabel = initJson.storage === 'cloudflare-r2' ? 'R2' : initJson.storage === 'local-disk' ? 'Server' : 'D1';

    const fetchChunkWithTimeout = async (url, initObj, timeoutMs) => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      let timerId = null;
      let timedOut = false;
      try {
        const finalInit = Object.assign({ cache: 'no-store' }, initObj);
        if (controller) {
          finalInit.signal = controller.signal;
          timerId = setTimeout(() => {
            timedOut = true;
            try {
              controller.abort();
            } catch (_) {}
          }, timeoutMs);
        }
        const res = await fetch(url, finalInit);
        if (timerId) clearTimeout(timerId);
        return res;
      } catch (err) {
        if (timerId) clearTimeout(timerId);
        if (timedOut || (err && err.name === 'AbortError')) {
          const tErr = new Error(`Upload chunk timed out after ${Math.round(timeoutMs / 1000)}s.`);
          tErr.isTimeout = true;
          throw tErr;
        }
        throw err;
      }
    };

    try {
      for (let idx = 0; idx < chunkCount; idx++) {
        const start = idx * chunkSize;
        const end = Math.min(file.size, start + chunkSize);
        const sliceBlob = file.slice(start, end);
        const pctBefore = Math.max(3, Math.round((idx / chunkCount) * 94));
        const sentMb = (start / (1024 * 1024)).toFixed(1);
        if (typeof onProgress === 'function') {
          onProgress({
            percent: pctBefore,
            label: `Uploading to ${storageLabel}: chunk ${idx + 1} of ${chunkCount} (${sentMb} / ${totalMb} MB)`
          });
        }

        let partOk = false;
        let partError = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const putRes = await fetchChunkWithTimeout(
              pinnedUrl(`/api/admin/upload-media/chunk?mediaId=${encodeURIComponent(mediaId)}&index=${idx}`),
              {
                method: 'PUT',
                headers: Object.assign({ 'Content-Type': 'application/octet-stream' }, activeHeaders),
                body: sliceBlob
              },
              45000
            );
            if (putRes.status === 401 && attempt < 2) {
              const refreshed = await recoverAdminAuthHeadersOn401(pinnedBase || undefined);
              if (refreshed && refreshed['Authorization']) {
                Object.assign(activeHeaders, refreshed);
                continue;
              }
            }
            const putJson = await putRes.json().catch(() => null);
            if (putRes.ok && putJson && putJson.success) {
              partOk = true;
              break;
            }
            const msg = (putJson && putJson.error) || `HTTP ${putRes.status}`;
            partError = new Error(msg);
            partError.httpStatus = putRes.status;
            const isQuotaHit =
              putRes.status === 507 ||
              (putJson && putJson.errorCode === 'd1_quota_exceeded') ||
              /exceeded maximum db size|500 mb.*limit|database or disk is full/i.test(msg);
            if (isQuotaHit) {
              partError.code = 'D1_QUOTA_EXCEEDED';
              partError.mediaStorage = (putJson && putJson.mediaStorage) || null;
              break;
            }
            if (putRes.status >= 400 && putRes.status < 500 && putRes.status !== 408 && putRes.status !== 429) {
              break;
            }
          } catch (err) {
            partError = err;
          }
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        }
        if (!partOk) {
          throw partError || new Error(`Failed uploading chunk ${idx + 1} of ${chunkCount}.`);
        }

        const pctAfter = Math.min(96, Math.round(((idx + 1) / chunkCount) * 95));
        if (typeof onProgress === 'function') {
          onProgress({
            percent: pctAfter,
            label: `Uploaded ${(end / (1024 * 1024)).toFixed(1)} / ${totalMb} MB (${storageLabel})`
          });
        }
      }

      if (typeof onProgress === 'function') {
        onProgress({ percent: 98, label: `Finalizing ${file.name} (Cloudflare + GitHub)…` });
      }
      const completeCall = await postAdminJsonWithTimeout(
        '/api/admin/upload-media/complete',
        { mediaId },
        activeHeaders,
        180000,
        pinnedBase || undefined
      );
      const completeRes = completeCall.res;
      const completeJson = completeCall.data;
      if (!completeRes.ok || !completeJson || !completeJson.success || !completeJson.url) {
        throw new Error(completeCall.error || (completeJson && completeJson.error) || `Upload finalization failed (HTTP ${completeRes.status})`);
      }
      if (completeJson.githubPath && completeJson.cloudflareUrl && window.LinguaBackend && typeof window.LinguaBackend.registerMediaMapping === 'function') {
        window.LinguaBackend.registerMediaMapping(completeJson.githubPath, completeJson.cloudflareUrl);
      }
      const doneLabel =
        completeJson.storage === 'github+cloudflare'
          ? 'Saved to GitHub + Cloudflare'
          : completeJson.overGithubLimit
          ? 'Saved to Cloudflare (>100 MB)'
          : `Completed (${storageLabel})`;
      if (typeof onProgress === 'function') {
        onProgress({ percent: 100, label: doneLabel });
      }
      const rawGhErr = String(completeJson.githubError || '').trim();
      const ghSkipped = Boolean(completeJson.githubSkipped) || isOptionalGithubSkipMessage(rawGhErr);
      const realGhErr = completeJson.githubSynced || ghSkipped ? '' : rawGhErr;
      return {
        url: String(completeJson.url),
        githubPath: String(completeJson.githubPath || ''),
        githubUrl: String(completeJson.githubUrl || ''),
        cloudflareUrl: String(completeJson.cloudflareUrl || ''),
        githubSynced: Boolean(completeJson.githubSynced),
        githubSkipped: ghSkipped,
        overGithubLimit: Boolean(completeJson.overGithubLimit),
        githubError: realGhErr,
        uploadedToServer: true,
        storage: completeJson.storage || initJson.storage || 'cloudflare-d1'
      };
    } catch (err) {
      fetch(pinnedUrl('/api/admin/upload-media/abort'), {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, activeHeaders),
        body: JSON.stringify({ mediaId })
      }).catch(() => {});
      throw err;
    }
  }

  async function uploadAdminMediaFile(file, kindHint, onProgress) {
    const store = getContentStore();
    const maxInlineBytes = store.MAX_INLINE_MEDIA_BYTES || Math.round(1.5 * 1024 * 1024);
    const isImageUpload =
      kindHint === 'image' || /^image\//i.test(String(file && file.type ? file.type : ''));
    const isPdfUpload =
      kindHint === 'document' &&
      (/\.pdf$/i.test(String(file && file.name ? file.name : '')) ||
        String(file && file.type ? file.type : '').toLowerCase() === 'application/pdf');
    const isMp4VideoUpload =
      !isImageUpload &&
      !isPdfUpload &&
      (kindHint === 'video' ||
        /^video\/mp4$/i.test(String(file && file.type ? file.type : '')) ||
        /\.mp4$/i.test(String(file && file.name ? file.name : '')));
    let uploadCandidate = file;
    if (isImageUpload) {
      uploadCandidate = await optimizeImageFileForUpload(file);
    } else if (
      isMp4VideoUpload &&
      window.LinguaBackend &&
      typeof window.LinguaBackend.optimizeMp4ForFastStart === 'function'
    ) {
      if (typeof onProgress === 'function') {
        onProgress({ percent: 2, label: `Optimizing ${file.name} for fast web streaming…` });
      }
      uploadCandidate = await window.LinguaBackend.optimizeMp4ForFastStart(file);
    }

    if (uploadCandidate.size > MAX_ADMIN_UPLOAD_BYTES) {
      const mb = (uploadCandidate.size / (1024 * 1024)).toFixed(2);
      throw new Error(
        `File "${file.name}" (${mb} MB) exceeds the 100 MB upload limit. Compress the video under 100 MB or paste a hosted https:// URL.`
      );
    }

    const appendFbmHint = (baseUrl, mediaId) => {
      if (!mediaId) return baseUrl;
      if (window.LinguaBackend && typeof window.LinguaBackend.appendFirebaseMediaHint === 'function') {
        return window.LinguaBackend.appendFirebaseMediaHint(baseUrl, mediaId);
      }
      return baseUrl;
    };

    const tryPdfFirebaseCloudFallback = async (reasonErr) => {
      if (!isPdfUpload) return null;
      if (typeof onProgress === 'function') {
        onProgress({ percent: 10, label: `Server unreachable — saving ${file.name} to Firebase Cloud…` });
      }
      const fbPdf = await mirrorPdfToFirebaseCloud(
        uploadCandidate,
        { pendingMirror: true },
        onProgress
      );
      if (fbPdf && fbPdf.ok && fbPdf.mediaId) {
        if (typeof onProgress === 'function') {
          onProgress({ percent: 100, label: 'Saved to Firebase Cloud (queued for Cloudflare + GitHub)' });
        }
        return {
          url: `fb-pdf://${fbPdf.mediaId}`,
          firebaseMediaId: fbPdf.mediaId,
          firebasePdfPendingMirror: true,
          uploadedToServer: false,
          serverFallback: Boolean(reasonErr),
          storage: 'firebase-cloud-pdf',
          fallbackNotice: reasonErr instanceof Error ? reasonErr.message : String(reasonErr || '')
        };
      }
      if (fbPdf && fbPdf.needsGoogleAuth) {
        throw new Error(
          `Cloudflare server is unreachable (VPN off). Click "Sign in with Google" in the top bar once so PDFs up to 16 MB can save via Firebase Cloud without VPN, or turn on VPN to upload directly to Cloudflare + GitHub.`
        );
      }
      if (fbPdf && fbPdf.error) {
        const rawReason = reasonErr instanceof Error ? reasonErr.message : '';
        throw new Error(
          `Could not reach Cloudflare (${rawReason || 'network blocked'}) and Firebase Cloud PDF save failed: ${fbPdf.error}`
        );
      }
      return null;
    };

    const canUseBackend = hasBackend();
    if (!canUseBackend) {
      if (isImageUpload) {
        if (typeof onProgress === 'function') {
          onProgress({ percent: 45, label: `Saving ${file.name} to Firebase Cloud…` });
        }
        const fbOnly = await mirrorImageToFirebaseCloud(uploadCandidate);
        if (fbOnly.ok && fbOnly.mediaId) {
          if (typeof onProgress === 'function') {
            onProgress({ percent: 100, label: 'Saved to Firebase Cloud' });
          }
          return {
            url: `fb-media://${fbOnly.mediaId}`,
            firebaseMediaId: fbOnly.mediaId,
            firebaseMediaSynced: true,
            uploadedToServer: false,
            optimized: uploadCandidate !== file,
            storage: 'firebase-cloud'
          };
        }
      }
      if (isPdfUpload) {
        const fbPdfRes = await tryPdfFirebaseCloudFallback(null);
        if (fbPdfRes) return fbPdfRes;
      }
      if (uploadCandidate.size > maxInlineBytes) {
        const existingRepoPath = await probeExistingRepoMedia(file, kindHint);
        if (existingRepoPath) {
          return { url: existingRepoPath, uploadedToServer: false, matchedRepoFile: true };
        }
      }
      const inline = await store.readFileAsInlineMedia(uploadCandidate);
      return { url: inline.url, uploadedToServer: false };
    }

    const headers = await buildAdminAuthHeaders();

    if (uploadCandidate.size > CHUNKED_UPLOAD_THRESHOLD_BYTES) {
      try {
        const chunkedResult = await uploadAdminMediaChunked(uploadCandidate, headers, onProgress);
        chunkedResult.optimized = uploadCandidate !== file;
        if (isImageUpload) {
          const fbMirror = await mirrorImageToFirebaseCloud(uploadCandidate, {
            githubPath: chunkedResult.githubPath,
            cloudflareUrl: chunkedResult.cloudflareUrl
          });
          if (fbMirror.ok && fbMirror.mediaId) {
            chunkedResult.url = appendFbmHint(chunkedResult.url, fbMirror.mediaId);
            chunkedResult.firebaseMediaId = fbMirror.mediaId;
            chunkedResult.firebaseMediaSynced = true;
          }
        }
        return chunkedResult;
      } catch (chunkErr) {
        const status = Number(chunkErr && chunkErr.httpStatus) || 0;
        const canTrySingleShot = (status === 404 || status === 405) && uploadCandidate.size <= 4 * 1024 * 1024;
        if (!canTrySingleShot) {
          if (isImageUpload) {
            const fbFallback = await mirrorImageToFirebaseCloud(uploadCandidate);
            if (fbFallback.ok && fbFallback.mediaId) {
              if (typeof onProgress === 'function') {
                onProgress({ percent: 100, label: 'Saved to Firebase Cloud' });
              }
              return {
                url: `fb-media://${fbFallback.mediaId}`,
                firebaseMediaId: fbFallback.mediaId,
                firebaseMediaSynced: true,
                uploadedToServer: false,
                serverFallback: true,
                optimized: uploadCandidate !== file,
                storage: 'firebase-cloud',
                fallbackNotice: chunkErr instanceof Error ? chunkErr.message : ''
              };
            }
          }
          if (isPdfUpload) {
            const fbPdfRes = await tryPdfFirebaseCloudFallback(chunkErr);
            if (fbPdfRes) return fbPdfRes;
          }
          if (isImageUpload && uploadCandidate.size <= maxInlineBytes) {
            const inline = await store.readFileAsInlineMedia(uploadCandidate);
            return {
              url: inline.url,
              uploadedToServer: false,
              serverFallback: true,
              optimized: uploadCandidate !== file,
              fallbackNotice: chunkErr instanceof Error ? chunkErr.message : ''
            };
          }
          throw chunkErr;
        }
      }
    }

    if (typeof onProgress === 'function') {
      onProgress({ percent: 35, label: `Uploading ${uploadCandidate.name}…` });
    }

    let fallbackAllowed = false;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const formData = new FormData();
        formData.append('file', uploadCandidate);
        const uploadAttempt =
          window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function'
            ? await window.LinguaBackend.fetchApiWithFailover(
                '/api/admin/upload-media',
                {
                  method: 'POST',
                  headers: headers,
                  body: formData
                },
                { retries: 0, timeoutMs: 180000 }
              )
            : null;
        const res = uploadAttempt
          ? uploadAttempt.res
          : await fetch(apiUrl('/api/admin/upload-media'), {
              method: 'POST',
              headers: headers,
              body: formData
            });
        const json = uploadAttempt ? uploadAttempt.parsed && uploadAttempt.parsed.data : await res.json().catch(() => null);
        if (res.ok && json && json.success && json.url) {
          let returnedUrl = String(json.url);
          const isInline = /^data:/i.test(returnedUrl);
          if (isInline && returnedUrl.length > 2000000) {
            throw new Error(
              `File "${file.name}" exceeds the safe browser/database size limit. Commit the video under assets/video/ or paste a hosted https:// URL.`
            );
          }
          if (json.githubPath && json.cloudflareUrl && window.LinguaBackend && typeof window.LinguaBackend.registerMediaMapping === 'function') {
            window.LinguaBackend.registerMediaMapping(json.githubPath, json.cloudflareUrl);
          }

          let firebaseMediaId = '';
          let firebaseMediaSynced = false;
          if (isImageUpload) {
            if (typeof onProgress === 'function') {
              onProgress({ percent: 82, label: `Syncing ${uploadCandidate.name} to Firebase Cloud…` });
            }
            const fbMirror = await mirrorImageToFirebaseCloud(uploadCandidate, {
              githubPath: String(json.githubPath || ''),
              cloudflareUrl: String(json.cloudflareUrl || '')
            });
            if (fbMirror.ok && fbMirror.mediaId) {
              firebaseMediaId = fbMirror.mediaId;
              firebaseMediaSynced = true;
              returnedUrl = isInline
                ? `fb-media://${fbMirror.mediaId}`
                : appendFbmHint(returnedUrl, fbMirror.mediaId);
            }
          }

          if (typeof onProgress === 'function') {
            onProgress({
              percent: 100,
              label:
                firebaseMediaSynced && (json.storage === 'github+cloudflare' || json.githubSynced)
                  ? 'Saved to Firebase Cloud + GitHub/Cloudflare'
                  : firebaseMediaSynced
                  ? 'Saved to Firebase Cloud + Server'
                  : json.storage === 'github+cloudflare'
                  ? 'Saved to GitHub + Cloudflare'
                  : 'Upload complete'
            });
          }
          const rawSingleGhErr = String(json.githubError || '').trim();
          const singleGhSkipped = Boolean(json.githubSkipped) || isOptionalGithubSkipMessage(rawSingleGhErr);
          const singleRealGhErr = json.githubSynced || singleGhSkipped ? '' : rawSingleGhErr;
          return {
            url: returnedUrl,
            githubPath: String(json.githubPath || ''),
            githubUrl: String(json.githubUrl || ''),
            cloudflareUrl: String(json.cloudflareUrl || ''),
            githubSynced: Boolean(json.githubSynced),
            githubSkipped: singleGhSkipped,
            overGithubLimit: Boolean(json.overGithubLimit),
            githubError: singleRealGhErr,
            firebaseMediaId,
            firebaseMediaSynced,
            uploadedToServer: !isInline,
            optimized: uploadCandidate !== file,
            storage: firebaseMediaSynced && json.storage ? `firebase+${json.storage}` : json.storage || ''
          };
        }

        const errMsg =
          (json && json.error) || `Upload server responded with HTTP ${res.status}`;
        const isQuotaErr =
          res.status === 507 ||
          (json && json.errorCode === 'd1_quota_exceeded') ||
          /exceeded maximum db size|500 mb.*limit|database or disk is full/i.test(errMsg);
        if (isQuotaErr) {
          const qErr = new Error(errMsg);
          qErr.code = 'D1_QUOTA_EXCEEDED';
          qErr.httpStatus = res.status;
          qErr.mediaStorage = (json && json.mediaStorage) || null;
          throw qErr;
        }
        const isTransientOrSchemaErr =
          res.status >= 500 ||
          /no such table|sqlite_error|d1_error|database|timeout/i.test(errMsg);
        if (attempt === 0 && isTransientOrSchemaErr) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        if (res.status === 404 || res.status === 405 || res.status >= 500 || isImageUpload || isPdfUpload) {
          fallbackAllowed = true;
        }
        throw new Error(errMsg);
      } catch (uploadErr) {
        lastError = uploadErr;
        if (uploadErr && uploadErr.code === 'D1_QUOTA_EXCEEDED') {
          break;
        }
        const msg = uploadErr instanceof Error ? uploadErr.message : String(uploadErr || '');
        const isTransient =
          uploadErr?.name === 'TypeError' ||
          /no such table|sqlite_error|d1_error|database|timeout|http 5\d\d/i.test(msg);
        if (attempt === 0 && isTransient) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        if (uploadErr && uploadErr.name === 'TypeError') {
          fallbackAllowed = true;
        }
        break;
      }
    }

    if (isImageUpload) {
      if (typeof onProgress === 'function') {
        onProgress({ percent: 75, label: `Saving ${file.name} to Firebase Cloud…` });
      }
      const fbFallback = await mirrorImageToFirebaseCloud(uploadCandidate);
      if (fbFallback.ok && fbFallback.mediaId) {
        if (typeof onProgress === 'function') {
          onProgress({ percent: 100, label: 'Saved to Firebase Cloud' });
        }
        return {
          url: `fb-media://${fbFallback.mediaId}`,
          firebaseMediaId: fbFallback.mediaId,
          firebaseMediaSynced: true,
          uploadedToServer: false,
          serverFallback: Boolean(lastError),
          optimized: uploadCandidate !== file,
          storage: 'firebase-cloud',
          fallbackNotice: lastError ? lastError.message : ''
        };
      }
    }

    if (isPdfUpload) {
      const fbPdfRes = await tryPdfFirebaseCloudFallback(lastError);
      if (fbPdfRes) return fbPdfRes;
    }

    if ((fallbackAllowed || isImageUpload) && uploadCandidate.size <= maxInlineBytes) {
      const inline = await store.readFileAsInlineMedia(uploadCandidate);
      return {
        url: inline.url,
        uploadedToServer: false,
        serverFallback: Boolean(lastError),
        optimized: uploadCandidate !== file,
        fallbackNotice: lastError ? lastError.message : ''
      };
    }

    if (!fallbackAllowed && lastError) {
      throw lastError;
    }

    const existingRepoPath = await probeExistingRepoMedia(file, kindHint);
    if (existingRepoPath) {
      return { url: existingRepoPath, uploadedToServer: false, matchedRepoFile: true };
    }

    const mb = (file.size / (1024 * 1024)).toFixed(2);
    const err = new Error(
      (lastError && lastError.message) ||
        `File "${file.name}" (${mb} MB) exceeds the 1.5 MB browser storage limit and no disk upload server is active. Copy it to ${getSuggestedRepoPath(file.name, kindHint)} in your repository or enter a hosted https:// URL.`
    );
    err.code = 'STATIC_LARGE_MEDIA';
    err.fileName = file.name;
    err.fileSizeMb = mb;
    err.suggestedRepoPath = getSuggestedRepoPath(file.name, kindHint);
    throw err;
  }

  function wireMediaPickers(container) {
    if (!container) return;
    container.querySelectorAll('[data-picker-root]').forEach((root) => {
      const targetId = root.getAttribute('data-picker-root');
      const textInput = root.querySelector(`#${CSS.escape(targetId)}`);
      const fileInput = root.querySelector(`[data-media-upload-for="${CSS.escape(targetId)}"]`);
      const uploadLabelBtn = root.querySelector(`[data-media-upload-btn-for="${CSS.escape(targetId)}"]`);
      const browseBtn = root.querySelector(`[data-media-browse-for="${CSS.escape(targetId)}"]`);
      const progressEl = root.querySelector(`#${CSS.escape(targetId)}Progress`);
      const progressLabelEl = progressEl ? progressEl.querySelector('.admin-media-progress-label') : null;
      const progressPctEl = progressEl ? progressEl.querySelector('.admin-media-progress-pct') : null;
      const progressFillEl = progressEl ? progressEl.querySelector('.admin-media-progress-fill') : null;
      const libraryEl = root.querySelector(`#${CSS.escape(targetId)}Library`);
      const previewEl = root.querySelector(`#${CSS.escape(targetId)}Preview`);
      const kind = (fileInput || browseBtn)?.getAttribute('data-media-kind') || 'image';

      const clearBtn = root.querySelector(`[data-media-clear-for="${CSS.escape(targetId)}"]`);
      const modeButtons = root.querySelectorAll('[data-video-mode-btn]');
      const hasVideoToggle = root.getAttribute('data-video-mode-toggle') === '1';

      const syncClearBtn = () => {
        if (!clearBtn || !textInput) return;
        clearBtn.hidden = !getMediaInputValue(textInput);
      };

      const applyVideoModeUi = (nextMode, options = {}) => {
        if (!hasVideoToggle) return;
        const mode = nextMode === 'link' ? 'link' : 'upload';
        root.setAttribute('data-video-input-mode', mode);
        modeButtons.forEach((btn) => {
          const active = btn.getAttribute('data-video-mode-btn') === mode;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        root.querySelectorAll('[data-upload-only-control="1"]').forEach((el) => {
          el.hidden = mode === 'link';
        });
        root.querySelectorAll('[data-link-only-control="1"]').forEach((el) => {
          el.hidden = mode !== 'link';
        });
        if (mode === 'link' && libraryEl) {
          libraryEl.hidden = true;
        }
        if (textInput) {
          const nextPh =
            mode === 'link'
              ? textInput.getAttribute('data-link-placeholder') || 'https://...'
              : textInput.getAttribute('data-upload-placeholder') || 'assets/video/...';
          textInput.setAttribute('placeholder', nextPh);

          if (options.swapStashedValue) {
            const curVal = getMediaInputValue(textInput);
            const curParsed = parseAdminVideoSource(curVal);
            if (mode === 'link') {
              if (curVal && !curParsed.isExternal) {
                root._lastUploadVal = curVal;
                applyMediaInputValue(textInput, root._lastLinkVal || '', kind);
              }
            } else {
              if (curVal && curParsed.isExternal) {
                root._lastLinkVal = curVal;
                applyMediaInputValue(textInput, root._lastUploadVal || '', kind);
              }
            }
            if (previewEl) {
              previewEl.innerHTML = renderMediaPreviewInner(getMediaInputValue(textInput), kind);
              if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
                window.LinguaBackend.hydrateMediaElements(previewEl);
              }
            }
          }
          if (options.focusInput && mode === 'link') {
            try {
              textInput.focus();
            } catch (_) {}
          }
        }
        syncClearBtn();
      };

      if (hasVideoToggle) {
        modeButtons.forEach((btn) => {
          btn.addEventListener('click', () => {
            const targetMode = btn.getAttribute('data-video-mode-btn') || 'upload';
            if (root.getAttribute('data-video-input-mode') === targetMode) return;
            applyVideoModeUi(targetMode, { swapStashedValue: true, focusInput: targetMode === 'link' });
          });
        });
      }

      if (clearBtn && textInput) {
        clearBtn.addEventListener('click', () => {
          if (textInput.dataset && textInput.dataset.inlineValue) {
            delete textInput.dataset.inlineValue;
          }
          root._lastUploadVal = '';
          root._lastLinkVal = '';
          textInput.value = '';
          textInput.dispatchEvent(new Event('input', { bubbles: true }));
          syncClearBtn();
        });
      }

      const setProgressUi = (visible, pct, label) => {
        if (!progressEl) return;
        progressEl.hidden = !visible;
        if (visible) {
          const safePct = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
          if (progressLabelEl && label) progressLabelEl.textContent = label;
          if (progressPctEl) progressPctEl.textContent = `${safePct}%`;
          if (progressFillEl) progressFillEl.style.width = `${safePct}%`;
        }
      };

      const setUploadBusy = (busy) => {
        if (fileInput) fileInput.disabled = Boolean(busy);
        if (uploadLabelBtn) uploadLabelBtn.classList.toggle('is-disabled', Boolean(busy));
      };

      if (textInput && previewEl) {
        textInput.addEventListener('input', (e) => {
          if (e && e.isTrusted && textInput.dataset && textInput.dataset.inlineValue) {
            delete textInput.dataset.inlineValue;
          }
          const nextVal = getMediaInputValue(textInput);
          if (hasVideoToggle && nextVal) {
            const parsedVal = parseAdminVideoSource(nextVal);
            if (parsedVal.isExternal && root.getAttribute('data-video-input-mode') !== 'link') {
              applyVideoModeUi('link');
            }
          }
          syncClearBtn();
          if (previewEl.dataset && previewEl.dataset.skipNextInputPreview === '1') {
            delete previewEl.dataset.skipNextInputPreview;
            return;
          }
          previewEl.innerHTML = renderMediaPreviewInner(nextVal, kind);
          if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
            window.LinguaBackend.hydrateMediaElements(previewEl);
          }
        });
      }

      if (browseBtn && libraryEl) {
        browseBtn.addEventListener('click', async () => {
          if (!libraryEl.hidden) {
            libraryEl.hidden = true;
            return;
          }
          libraryEl.hidden = false;
          libraryEl.innerHTML = '<span class="admin-media-preview-label">Loading media library…</span>';
          const choices = await loadMediaLibraryChoices(kind);
          if (!choices.length) {
            libraryEl.innerHTML = `<span class="admin-media-preview-label">No existing ${escapeHTML(kind)} files found yet.</span>`;
            return;
          }
          libraryEl.innerHTML = choices
            .map(
              (c) =>
                `<button type="button" class="admin-media-chip" data-pick-media-url="${escapeHTML(c.url)}" title="${escapeHTML(
                  c.url
                )}">${escapeHTML(c.label)}</button>`
            )
            .join('');
          libraryEl.querySelectorAll('[data-pick-media-url]').forEach((chip) => {
            chip.addEventListener('click', () => {
              const picked = chip.getAttribute('data-pick-media-url') || '';
              if (textInput) {
                applyMediaInputValue(textInput, picked, kind);
                textInput.dispatchEvent(new Event('input', { bubbles: true }));
              }
              libraryEl.hidden = true;
            });
          });
        });
      }

      const executeUpload = async (file) => {
        if (kind === 'video' || /^video\//i.test(String(file && file.type ? file.type : ''))) {
          checkMp4FastStartHint(file).catch(() => {});
        }
        setUploadBusy(true);
        setSyncStatus(`Uploading ${file.name}…`);
        if (file.size > CHUNKED_UPLOAD_THRESHOLD_BYTES && hasBackend()) {
          setProgressUi(true, 1, `Preparing ${file.name}…`);
        }
        let localBlobUrl = '';
        try {
          if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            localBlobUrl = URL.createObjectURL(file);
          }
        } catch (_) {}
        try {
          const result = await uploadAdminMediaFile(file, kind, ({ percent, label }) => {
            setProgressUi(true, percent, label);
            if (label) setSyncStatus(label);
          });
          setProgressUi(false);
          if (previewEl) {
            const prevBlob = previewEl.dataset && previewEl.dataset.activeBlobUrl;
            if (prevBlob && prevBlob !== localBlobUrl) {
              try {
                URL.revokeObjectURL(prevBlob);
              } catch (_) {}
            }
            if (localBlobUrl) {
              previewEl.dataset.activeBlobUrl = localBlobUrl;
            }
            // Prevent textInput's 'input' listener from double-rendering and aborting the active video stream
            previewEl.dataset.skipNextInputPreview = '1';
          }
          if (textInput) {
            applyMediaInputValue(textInput, result.url, kind, file.name);
            if (hasVideoToggle) {
              applyVideoModeUi('upload');
            }
            textInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
          if (previewEl) {
            delete previewEl.dataset.skipNextInputPreview;
            previewEl.innerHTML = renderMediaPreviewInner(result.url, kind, localBlobUrl);
            if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
              window.LinguaBackend.hydrateMediaElements(previewEl);
            }
          }
          syncClearBtn();
          if (result.matchedRepoFile) {
            setSyncStatus('Matched repository media');
            toast(`Matched existing repository file (${result.url}). Click Save to keep.`);
          } else if (result.uploadedToServer) {
            if (result.storage === 'github+cloudflare' || result.githubSynced) {
              setSyncStatus(result.firebaseMediaSynced ? 'Saved to Firebase Cloud + GitHub/Cloudflare' : 'Saved to GitHub + Cloudflare');
              toast(
                result.firebaseMediaSynced
                  ? `Uploaded ${file.name} to Firebase Cloud + GitHub/Cloudflare.`
                  : `Uploaded ${file.name} to GitHub + Cloudflare storage.`
              );
            } else if (result.overGithubLimit) {
              setSyncStatus('Saved to Cloudflare storage (>100 MB)');
              toast(`Uploaded ${file.name} to Cloudflare storage (>100 MB).`);
            } else if (result.firebaseMediaSynced) {
              setSyncStatus('Saved to Firebase Cloud + Server');
              toast(`Uploaded ${file.name} to Firebase Cloud + Server (loads on all devices without VPN).`);
            } else if (result.githubError && !result.githubSkipped) {
              setSyncStatus('Saved to Cloudflare storage (GitHub retry pending)');
              showAdminGithubSyncAlert(
                `"${file.name}" saved to Cloudflare only (${result.githubError}). Saving will auto-retry GitHub commit, or click "Sync to GitHub Now" so non-VPN devices load it.`
              );
              toast(formatMediaUploadGithubNote(file.name, result.githubError), 'info');
            } else {
              setSyncStatus('Saved to Cloudflare storage (GitHub retry pending)');
              showAdminGithubSyncAlert(
                `"${file.name}" saved to Cloudflare only. Saving will auto-retry GitHub commit, or click "Sync to GitHub Now" so non-VPN devices load it.`
              );
              toast(`Uploaded ${file.name} to Cloudflare storage (will retry GitHub sync on Save).`, 'info');
            }
          } else if (result.firebaseMediaSynced) {
            setSyncStatus('Saved to Firebase Cloud');
            toast(`Saved ${file.name} to Firebase Cloud (visible across all devices without VPN). Click Save to keep.`);
          } else if (result.serverFallback) {
            setSyncStatus('Attached inline (fallback)');
            toast(
              `Server storage was unavailable, so ${file.name} was compressed and attached inline. Click Save to keep.`,
              'info'
            );
          } else {
            setSyncStatus('Media attached inline');
            toast(`Attached ${file.name} inline. Click Save to keep.`);
          }
        } catch (err) {
          setProgressUi(false);
          setSyncStatus('Upload error');
          const errMsg = err instanceof Error ? err.message : 'Could not attach media file.';
          toast(errMsg, 'error');
          if (
            previewEl &&
            err &&
            (err.code === 'D1_QUOTA_EXCEEDED' || /exceeded maximum db size|500 mb.*limit|d1_quota_exceeded/i.test(errMsg))
          ) {
            const ms = err.mediaStorage || {};
            const usedLabel = ms && ms.d1ChunkMb !== undefined ? `${ms.d1ChunkMb} MB / ${ms.d1LimitMb || 500} MB` : '500 MB limit reached';
            previewEl.innerHTML = `
              <div class="admin-media-recovery">
                <div>
                  <strong>Cloudflare D1 Database Full (${escapeHTML(usedLabel)})</strong>
                  <br/>Cloudflare D1's free plan caps total database size at 500 MB (+33% Base64 overhead). Click <strong>Free Up Cloudflare Space &amp; Retry</strong> below to delete unused duplicate uploads and offload already GitHub-synced videos out of D1.
                  <br/><span style="color:#64748b; font-size:0.78rem;">Long-term fix: run <code>npx wrangler r2 bucket create edu-hub-media</code> then <code>npx wrangler deploy</code> to enable 10 GB R2 storage (supports up to 100 MB per video in both Cloudflare and GitHub Releases).</span>
                </div>
                <div class="admin-media-recovery-actions">
                  <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-reclaim-retry-btn>Free Up Cloudflare Space &amp; Retry Upload</button>
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-open-browse>Browse Existing Media</button>
                </div>
              </div>
            `;
            const reclaimRetryBtn = previewEl.querySelector('[data-reclaim-retry-btn]');
            if (reclaimRetryBtn) {
              reclaimRetryBtn.addEventListener('click', async () => {
                reclaimRetryBtn.disabled = true;
                reclaimRetryBtn.textContent = 'Cleaning D1 & Migrating…';
                try {
                  const authHdrs = await buildAdminAuthHeaders();
                  const recJson = await runBatchedAdminReclaimStorage({
                    authHeaders: authHdrs,
                    aggressive: true,
                    timeoutMs: 180000,
                    maxOffloadBatch: 5,
                    onProgress: (p) => {
                      if (document.body.contains(reclaimRetryBtn)) {
                        reclaimRetryBtn.textContent = `Cleaning D1 & Offloading (${p.freedMb} MB freed)…`;
                      }
                    }
                  });
                  const freedText = recJson.freedMb ? `${recJson.freedMb} MB freed` : 'Cleanup finished';
                  toast(`${freedText} (${recJson.duplicatesDeleted || 0} duplicates cleaned, ${(recJson.offloadedCount || 0) + (recJson.migratedToR2Count || 0)} synced files offloaded). Retrying ${file.name}…`);
                  await executeUpload(file);
                } catch (recErr) {
                  toast(recErr instanceof Error ? recErr.message : 'Could not reclaim D1 space.', 'error');
                  if (document.body.contains(reclaimRetryBtn)) {
                    reclaimRetryBtn.disabled = false;
                    reclaimRetryBtn.textContent = 'Free Up Cloudflare Space & Retry Upload';
                  }
                }
              });
            }
            const openBrowseD1Btn = previewEl.querySelector('[data-open-browse]');
            if (openBrowseD1Btn && browseBtn) {
              openBrowseD1Btn.addEventListener('click', () => browseBtn.click());
            }
          } else if (previewEl && err && (err.code === 'STATIC_LARGE_MEDIA' || err.suggestedRepoPath)) {
            const suggested = err.suggestedRepoPath || getSuggestedRepoPath(file.name, kind);
            const activeWorkbook = getActiveWorkbookFileName();
            const currentWorkerBase =
              window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
                ? window.LinguaBackend.getApiBase()
                : '';
            previewEl.innerHTML = `
              <div class="admin-media-recovery">
                <div>
                  <strong>${escapeHTML(file.name)} (${escapeHTML(err.fileSizeMb || '')} MB)</strong> cannot be saved inside GitHub Pages browser storage (1.5 MB max).
                  <br/>Option 1: Click <strong>Use Repo Path</strong>, save &amp; export <code>${escapeHTML(
                    activeWorkbook
                  )}</code>, then commit <code>${escapeHTML(suggested)}</code> to your repository (works on both GitHub &amp; Cloudflare).
                  <br/>Option 2: Connect your Cloudflare Worker URL below to upload up to 100 MB directly from GitHub Pages, or paste a hosted <code>https://</code> URL above.
                </div>
                <div class="admin-media-recovery-connect">
                  <input type="url" class="admin-input admin-input-sm" data-worker-connect-input placeholder="https://your-worker.workers.dev" value="${escapeHTML(
                    currentWorkerBase
                  )}" />
                  <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-worker-connect-btn>Connect Worker &amp; Upload</button>
                </div>
                <div class="admin-media-recovery-actions">
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-use-repo-path="${escapeHTML(
                    suggested
                  )}">Use Repo Path: ${escapeHTML(suggested)}</button>
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-open-browse>Browse Existing Media</button>
                </div>
              </div>
            `;
            const useRepoBtn = previewEl.querySelector('[data-use-repo-path]');
            if (useRepoBtn && textInput) {
              useRepoBtn.addEventListener('click', () => {
                const chosenPath = useRepoBtn.getAttribute('data-use-repo-path') || suggested;
                applyMediaInputValue(textInput, chosenPath, kind);
                textInput.dispatchEvent(new Event('input', { bubbles: true }));
                toast(`Set path to ${chosenPath}. Save & commit this file under ${chosenPath} to publish.`);
              });
            }
            const openBrowseBtn = previewEl.querySelector('[data-open-browse]');
            if (openBrowseBtn && browseBtn) {
              openBrowseBtn.addEventListener('click', () => browseBtn.click());
            }
            const connectInput = previewEl.querySelector('[data-worker-connect-input]');
            const connectBtn = previewEl.querySelector('[data-worker-connect-btn]');
            if (connectInput && connectBtn) {
              connectBtn.addEventListener('click', async () => {
                const rawUrl = String(connectInput.value || '').trim();
                if (!rawUrl) {
                  toast('Enter your Cloudflare Worker https:// URL first.', 'error');
                  return;
                }
                connectBtn.disabled = true;
                connectBtn.textContent = 'Connecting…';
                try {
                  if (window.LinguaBackend && typeof window.LinguaBackend.testConnection === 'function') {
                    const check = await window.LinguaBackend.testConnection(rawUrl);
                    if (!check || !check.ok) {
                      throw new Error((check && check.error) || 'Could not reach Cloudflare Worker.');
                    }
                    window.LinguaBackend.setApiBase(rawUrl);
                    updateBackendBadge();
                    toast(`Connected to Worker (${check.storage && check.storage.r2 ? 'D1 + R2' : 'D1'}). Uploading ${file.name}…`);
                    await executeUpload(file);
                    return;
                  }
                } catch (connErr) {
                  toast(connErr instanceof Error ? connErr.message : 'Worker connection failed.', 'error');
                } finally {
                  if (document.body.contains(connectBtn)) {
                    connectBtn.disabled = false;
                    connectBtn.textContent = 'Connect Worker & Upload';
                  }
                }
              });
            }
          }
        } finally {
          setUploadBusy(false);
          fileInput.value = '';
        }
      };

      if (fileInput) {
        fileInput.addEventListener('change', async () => {
          const file = fileInput.files && fileInput.files[0];
          if (!file) return;
          await executeUpload(file);
        });
      }
    });
  }

  // --- Modal Helpers & Unsaved-Changes Close Guard (No window.alert / window.confirm / window.prompt) ---
  const modalDirtyGuard = {
    enabled: false,
    initialSnapshot: '',
    getSnapshot: null,
    warningOpen: false
  };

  function serializeModalFormSnapshot(rootEl) {
    if (!rootEl) return '';
    const controls = Array.from(rootEl.querySelectorAll('input, textarea, select'));
    const entries = controls
      .filter((el) => {
        if (!el) return false;
        if (el.id === 'exModalLessonSelect' || el.id === 'wmLessonSwitcher' || el.id === 'pmLessonSwitcher') return false;
        if (el.hasAttribute('data-modal-ignore-dirty')) return false;
        const t = String(el.type || '').toLowerCase();
        if (t === 'file' || t === 'button' || t === 'submit' || t === 'reset') return false;
        return true;
      })
      .map((el, idx) => {
        const t = String(el.type || '').toLowerCase();
        const key =
          el.id ||
          el.name ||
          el.getAttribute('data-ex-field') ||
          el.getAttribute('data-wm-field') ||
          el.getAttribute('data-pm-field') ||
          `${el.tagName}:${idx}`;
        if (t === 'checkbox' || t === 'radio') {
          return [key, Boolean(el.checked)];
        }
        const val =
          el.dataset && typeof el.dataset.mediaValue === 'string' && el.dataset.mediaValue
            ? el.dataset.mediaValue
            : String(el.value ?? '');
        return [key, val];
      });
    return JSON.stringify(entries);
  }

  function resetModalDirtyGuard() {
    modalDirtyGuard.enabled = false;
    modalDirtyGuard.initialSnapshot = '';
    modalDirtyGuard.getSnapshot = null;
    modalDirtyGuard.warningOpen = false;
  }

  function setModalDirtySnapshot(getSnapshotFn) {
    const dialog = document.getElementById('adminModalDialog');
    const fn = typeof getSnapshotFn === 'function' ? getSnapshotFn : () => serializeModalFormSnapshot(dialog);
    modalDirtyGuard.enabled = true;
    modalDirtyGuard.getSnapshot = fn;
    modalDirtyGuard.warningOpen = false;
    try {
      modalDirtyGuard.initialSnapshot = String(fn() || '');
    } catch (_) {
      modalDirtyGuard.initialSnapshot = '';
    }
  }

  function isModalDirty() {
    if (!modalDirtyGuard.enabled) return false;
    const backdrop = document.getElementById('adminModalBackdrop');
    const dialog = document.getElementById('adminModalDialog');
    if (!backdrop || !backdrop.classList.contains('is-open') || !dialog) return false;
    try {
      const fn = modalDirtyGuard.getSnapshot || (() => serializeModalFormSnapshot(dialog));
      const currentSnapshot = String(fn() || '');
      return currentSnapshot !== modalDirtyGuard.initialSnapshot;
    } catch (_) {
      return false;
    }
  }

  function dismissUnsavedWarningSubModal() {
    if (!modalDirtyGuard.warningOpen) return;
    modalDirtyGuard.warningOpen = false;
    closeSubModal();
  }

  function openUnsavedChangesWarning() {
    if (modalDirtyGuard.warningOpen) return;
    modalDirtyGuard.warningOpen = true;
    openSubModal(`
      <div class="admin-panel-head" style="margin-bottom:12px;">
        <div>
          <h2 style="display:flex; align-items:center; gap:8px;">⚠️ Unsaved Changes</h2>
          <p>You have unsaved changes in this editor. If you close now without saving, your updates will be lost.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="adminUnsavedCloseXBtn" aria-label="Keep Editing">✕</button>
      </div>
      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:20px; border-top:1px solid #e2e8f0; padding-top:14px;">
        <button type="button" class="admin-btn admin-btn-secondary" id="adminUnsavedKeepBtn">Keep Editing</button>
        <button type="button" class="admin-btn admin-btn-danger" id="adminUnsavedDiscardBtn">Discard Changes</button>
      </div>
    `);
    const keepBtn = document.getElementById('adminUnsavedKeepBtn');
    const keepXBtn = document.getElementById('adminUnsavedCloseXBtn');
    const discardBtn = document.getElementById('adminUnsavedDiscardBtn');
    if (keepBtn) {
      keepBtn.onclick = dismissUnsavedWarningSubModal;
      keepBtn.focus();
    }
    if (keepXBtn) {
      keepXBtn.onclick = dismissUnsavedWarningSubModal;
    }
    if (discardBtn) {
      discardBtn.onclick = () => {
        modalDirtyGuard.warningOpen = false;
        closeModal();
      };
    }
  }

  function requestCloseModal() {
    if (modalDirtyGuard.warningOpen) {
      dismissUnsavedWarningSubModal();
      return false;
    }
    if (isModalDirty()) {
      openUnsavedChangesWarning();
      return false;
    }
    closeModal();
    return true;
  }

  function openModal(html, options) {
    const backdrop = document.getElementById('adminModalBackdrop');
    const dialog = document.getElementById('adminModalDialog');
    if (!backdrop || !dialog) return;
    dialog.classList.toggle('admin-modal-dialog--wide', Boolean(options && options.wide));
    dialog.innerHTML = html;
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    wireMediaPickers(dialog);
    const guardEnabled = !options || options.guardUnsaved !== false;
    if (guardEnabled) {
      const customGetter = options && typeof options.getSnapshot === 'function' ? options.getSnapshot : null;
      setModalDirtySnapshot(customGetter);
    } else {
      resetModalDirtyGuard();
    }
  }

  function closeModal() {
    resetModalDirtyGuard();
    closeSubModal();
    const backdrop = document.getElementById('adminModalBackdrop');
    const dialog = document.getElementById('adminModalDialog');
    if (backdrop) {
      backdrop.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
    }
    if (dialog) {
      dialog.classList.remove('admin-modal-dialog--wide');
      dialog.innerHTML = '';
    }
  }

  function ensureSubModalDOM() {
    let backdrop = document.getElementById('adminSubModalBackdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'adminSubModalBackdrop';
      backdrop.className = 'admin-submodal-backdrop';
      backdrop.setAttribute('aria-hidden', 'true');
      backdrop.innerHTML = '<div class="admin-submodal-dialog" id="adminSubModalDialog" role="dialog" aria-modal="true"></div>';
      document.body.appendChild(backdrop);
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          if (modalDirtyGuard.warningOpen) {
            dismissUnsavedWarningSubModal();
          } else {
            closeSubModal();
          }
        }
      });
    }
    return {
      backdrop,
      dialog: document.getElementById('adminSubModalDialog')
    };
  }

  function openSubModal(html) {
    const { backdrop, dialog } = ensureSubModalDOM();
    if (!backdrop || !dialog) return;
    dialog.innerHTML = html;
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    wireMediaPickers(dialog);
  }

  function closeSubModal() {
    modalDirtyGuard.warningOpen = false;
    const backdrop = document.getElementById('adminSubModalBackdrop');
    const dialog = document.getElementById('adminSubModalDialog');
    if (backdrop) {
      backdrop.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
    }
    if (dialog) dialog.innerHTML = '';
  }

  function openConfirmDialog({ title, message, confirmLabel, onConfirm }) {
    openModal(`
      <div class="admin-panel-head" style="margin-bottom:12px;">
        <div>
          <h2>${escapeHTML(title)}</h2>
          <p>${escapeHTML(message)}</p>
        </div>
      </div>
      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:20px;">
        <button type="button" class="admin-btn admin-btn-secondary" id="adminConfirmCancelBtn">Cancel</button>
        <button type="button" class="admin-btn admin-btn-danger" id="adminConfirmProceedBtn">${escapeHTML(
          confirmLabel || 'Delete'
        )}</button>
      </div>
    `, { guardUnsaved: false });
    document.getElementById('adminConfirmCancelBtn').onclick = closeModal;
    document.getElementById('adminConfirmProceedBtn').onclick = async () => {
      closeModal();
      await onConfirm();
    };
  }

  function generateCopyId(baseId, existingIds) {
    const cleanBase = String(baseId || 'item')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item';
    const taken = new Set((existingIds || []).map((x) => String(x || '').trim().toLowerCase()));
    let candidate = `${cleanBase}-copy`;
    let n = 2;
    while (taken.has(candidate.toLowerCase())) {
      candidate = `${cleanBase}-copy-${n}`;
      n += 1;
    }
    return candidate;
  }

  function openDuplicateModal({
    entityLabel,
    sourceTitle,
    sourceId,
    existingIds,
    hideIdField,
    showTargetLessonSelect,
    lessonOptions,
    defaultLessonId,
    helpText,
    useSubModal,
    onConfirm
  }) {
    const openFn = useSubModal ? openSubModal : openModal;
    const closeFn = useSubModal ? closeSubModal : requestCloseModal;
    const forceCloseFn = useSubModal ? closeSubModal : closeModal;
    const defaultTitle = String(sourceTitle || '').trim() ? `${String(sourceTitle).trim()} (Copy)` : `New ${entityLabel} Copy`;
    const defaultId = hideIdField ? '' : generateCopyId(sourceId || 'copy', existingIds || []);
    const takenSet = new Set((existingIds || []).map((x) => String(x || '').trim().toLowerCase()));

    openFn(`
      <div class="admin-panel-head" style="margin-bottom:12px;">
        <div>
          <h2>Duplicate ${escapeHTML(entityLabel)}</h2>
          <p>${escapeHTML(helpText || `Enter a title for the duplicated ${entityLabel.toLowerCase()}. All other details will be copied and remain editable.`)}</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="dupCloseBtn">✕</button>
      </div>
      <form id="dupConfirmForm">
        <div class="admin-field">
          <label for="dupNewTitle">New ${escapeHTML(entityLabel)} Title *</label>
          <input type="text" class="admin-input" id="dupNewTitle" value="${escapeHTML(defaultTitle)}" required />
        </div>
        ${
          hideIdField
            ? ''
            : `
          <div class="admin-field" style="margin-top:10px;">
            <label for="dupNewId">New Unique ID *</label>
            <input type="text" class="admin-input" id="dupNewId" value="${escapeHTML(defaultId)}" required />
            <div style="font-size:0.76rem; color:#64748b; margin-top:4px;">Auto-generated unique slug (you can customize it before creating).</div>
          </div>
        `
        }
        ${
          showTargetLessonSelect
            ? `
          <div class="admin-field" style="margin-top:10px;">
            <label for="dupTargetLesson">Target Lesson</label>
            <select class="admin-select" id="dupTargetLesson">
              ${(lessonOptions || [])
                .map(
                  (l) =>
                    `<option value="${escapeHTML(l.id)}" ${isSameId(l.id, defaultLessonId) ? 'selected' : ''}>${escapeHTML(
                      l.id
                    )} — ${escapeHTML(l.title || l.id)}</option>`
                )
                .join('')}
            </select>
          </div>
        `
            : ''
        }
        <div id="dupErrorBox" class="admin-backend-status is-error" hidden style="margin-top:10px;"></div>
        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:18px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="dupCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="dupSubmitBtn">Create Duplicate</button>
        </div>
      </form>
    `);

    const titleInp = document.getElementById('dupNewTitle');
    if (titleInp) {
      titleInp.focus();
      titleInp.select();
    }
    document.getElementById('dupCloseBtn').onclick = closeFn;
    document.getElementById('dupCancelBtn').onclick = closeFn;
    document.getElementById('dupConfirmForm').onsubmit = async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('dupErrorBox');
      const submitBtn = document.getElementById('dupSubmitBtn');
      const newTitle = (document.getElementById('dupNewTitle')?.value || '').trim();
      const newId = hideIdField ? '' : (document.getElementById('dupNewId')?.value || '').trim();
      const targetLessonId = showTargetLessonSelect ? (document.getElementById('dupTargetLesson')?.value || '').trim() : '';

      if (!newTitle) {
        errBox.hidden = false;
        errBox.textContent = 'Please enter a title for the duplicate.';
        return;
      }
      if (!hideIdField) {
        if (!newId) {
          errBox.hidden = false;
          errBox.textContent = 'Please enter a unique ID.';
          return;
        }
        if (takenSet.has(newId.toLowerCase())) {
          errBox.hidden = false;
          errBox.textContent = `ID "${newId}" already exists. Please choose another ID.`;
          return;
        }
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Duplicating…';
      errBox.hidden = true;
      try {
        await onConfirm({ newTitle, newId, targetLessonId });
        forceCloseFn();
      } catch (err) {
        errBox.hidden = false;
        errBox.textContent = err instanceof Error ? err.message : 'Failed to duplicate item.';
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create Duplicate';
      }
    };
  }

  // --- Tab 1: Homepage & Contact ---
  function renderBrandLogoPreviewMarkup(logoUrl, darkSurface) {
    const clean = String(logoUrl || '').trim();
    if (clean) {
      const resolved = assetUrl(clean);
      const fbGuard = 'if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this)) return;';
      return `
        <span class="logo has-custom-logo" style="${darkSurface ? 'background:rgba(255,255,255,0.96); padding:4px 10px; border-radius:10px;' : ''}">
          <img src="${escapeHTML(resolved)}" alt="Custom Brand Logo" class="site-brand-logo-img" onerror="${fbGuard} this.style.display='none'; this.parentElement && this.parentElement.insertAdjacentHTML('beforeend', '<span style=&quot;font-size:0.8rem;color:#dc2626;font-weight:600;&quot;>Unable to load image — please re-upload</span>');" />
        </span>
      `;
    }
    return `
      <span class="logo" style="pointer-events:none;">
        <span class="logo-chinese">语</span>
        <span class="logo-text" style="${darkSurface ? 'color:#f8fafc;' : ''}">JiedeEdu</span>
      </span>
    `;
  }

  function renderHomeTab(viewport) {
    const cfg = state.siteConfig || {};
    const stories = state.storiesData.Lessons || [];
    const reels = state.reelsData.Videos || [];
    const games = state.lessonsData.Games || [];
    const coursesList = getAdminCoursesList();
    const coursePricesMap = cfg.coursePrices && typeof cfg.coursePrices === 'object' ? cfg.coursePrices : {};
    const coursePracticePricesMap =
      cfg.coursePracticePrices && typeof cfg.coursePracticePrices === 'object' ? cfg.coursePracticePrices : {};
    const currentLogoUrl = String(cfg.siteLogoUrl || '').trim();

    const featStories = new Set((cfg.featuredStoryIds || []).map((x) => x.toLowerCase()));
    const featReels = new Set((cfg.featuredReelIds || []).map((x) => x.toLowerCase()));
    const featGames = new Set((cfg.featuredGameIds || []).map((x) => x.toLowerCase()));

    const currentWorkerUrl =
      (window.LinguaBackend && typeof window.LinguaBackend.getStoredOverride === 'function' && window.LinguaBackend.getStoredOverride()) ||
      String(cfg.workerApiBaseUrl || '').trim();

    viewport.innerHTML = `
      <form id="adminHomeForm">
        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Cloudflare Worker Media &amp; DB Connection</h2>
              <p>Connect GitHub Pages Admin to your live Cloudflare Worker URL to upload videos up to 100 MB (synced to GitHub / GitHub Releases for VPN-free playback).</p>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnTestWorkerConnect">Test &amp; Connect</button>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnTestGithubSync">Test GitHub Sync</button>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnToggleGithubFixGuide">How to Fix Token</button>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnClearWorkerConnect">Disconnect</button>
            </div>
          </div>
          <div class="admin-field">
            <label for="cfgWorkerApiBaseUrl">Cloudflare Worker URL (Optional for GitHub Pages)</label>
            <input type="url" class="admin-input" id="cfgWorkerApiBaseUrl" value="${escapeHTML(
              currentWorkerUrl
            )}" placeholder="https://your-worker-name.your-subdomain.workers.dev" />
          </div>
          <div id="cfgWorkerStatusText" style="margin-top:8px; font-size:0.82rem; color:#64748b; font-weight:600;">
            ${
              currentWorkerUrl
                ? `Configured: ${escapeHTML(currentWorkerUrl)}`
                : hasBackend()
                ? 'Using same-origin server backend (up to 100 MB chunked uploads enabled).'
                : 'Not connected — uploads on GitHub Pages are limited to 1.5 MB browser storage.'
            }
          </div>
          <div id="cfgGithubTestStatus" style="margin-top:6px; font-size:0.82rem; color:#64748b; font-weight:600;" hidden></div>
          ${renderGithubTokenFixGuideHtml()}
        </div>

        <div class="admin-panel-card" id="adminLiveSyncProtectionCard">
          <div class="admin-panel-head">
            <div>
              <h2>Live Data Protection &amp; GitHub Sync</h2>
              <p>GitHub Excel &amp; media files load fastest for visitors. Whenever live Cloudflare DB has newer data or Cloudflare-only uploads, use the one-click buttons below to publish all live datasets and migrate unsynced images to GitHub.</p>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnSyncAllToGithub">Sync All Live Data to GitHub</button>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnSyncMediaToGithub">Sync Unsynced Media to GitHub</button>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnExportAllLiveData">Export All Live Files</button>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnRefreshSyncStatus">Refresh Status</button>
            </div>
          </div>
          <div id="adminLiveSyncStatusBody" style="margin-top:10px; font-size:0.83rem; color:#475569;">
            Loading live sync comparison across Stories, Reels, Lessons, Site Settings, Users, and Uploaded Media…
          </div>
          <div id="adminSyncAllResultText" style="margin-top:8px; font-size:0.82rem; font-weight:600;" hidden></div>
        </div>

        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Site Branding &amp; Custom Logo</h2>
              <p>Upload a custom logo lockup to replace the <code>语 JiedeEdu</code> brand mark in both header and footer sitewide.</p>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnUseSampleLogo">Use Default Brand SVG</button>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnResetSiteLogo">Reset to Default</button>
              <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnSaveLogoOnly">Save Logo</button>
            </div>
          </div>

          ${renderMediaPickerField({
            id: 'cfgSiteLogoUrl',
            label: 'Site Brand Logo Image (Upload PNG/SVG/WebP or Paste URL)',
            value: currentLogoUrl,
            accept: 'image/*',
            kind: 'image',
            placeholder: 'Leave blank for default 语 JiedeEdu lockup, or upload custom logo...'
          })}

          <div class="admin-logo-preview-grid" id="cfgLogoDualPreview">
            <div class="admin-logo-preview-card">
              <span class="admin-logo-preview-label">Header Bar Preview (Light)</span>
              <div class="admin-logo-preview-stage" id="cfgLogoPreviewLight">
                ${renderBrandLogoPreviewMarkup(currentLogoUrl, false)}
              </div>
            </div>
            <div class="admin-logo-preview-card is-dark">
              <span class="admin-logo-preview-label">Footer &amp; Dark Header Preview</span>
              <div class="admin-logo-preview-stage" id="cfgLogoPreviewDark">
                ${renderBrandLogoPreviewMarkup(currentLogoUrl, true)}
              </div>
            </div>
          </div>
        </div>

        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Hero Section Copy &amp; Banner Image</h2>
              <p>Controls the top headline, CTA buttons, and main hero illustration on index.html. Saves locally and lets you export <code>site-config.json</code>.</p>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="admin-btn admin-btn-secondary" id="btnExportSiteConfig">Export site-config.json</button>
              <button type="submit" class="admin-btn admin-btn-primary">Save All Homepage Settings</button>
            </div>
          </div>

          <div class="admin-grid-2">
            <div class="admin-field">
              <label for="cfgHeroEyebrow">Eyebrow Label</label>
              <input type="text" class="admin-input" id="cfgHeroEyebrow" value="${escapeHTML(cfg.heroEyebrow || '')}" required />
            </div>
            <div class="admin-field">
              <label for="cfgHeroTitle1">Headline Line 1</label>
              <input type="text" class="admin-input" id="cfgHeroTitle1" value="${escapeHTML(cfg.heroTitleLine1 || '')}" required />
            </div>
            <div class="admin-field">
              <label for="cfgHeroTitleHi">Headline Highlight</label>
              <input type="text" class="admin-input" id="cfgHeroTitleHi" value="${escapeHTML(cfg.heroTitleHighlight || '')}" required />
            </div>
            <div class="admin-grid-2">
              <div class="admin-field">
                <label for="cfgHeroCta1">Primary CTA Button</label>
                <input type="text" class="admin-input" id="cfgHeroCta1" value="${escapeHTML(cfg.heroPrimaryCta || '')}" required />
              </div>
              <div class="admin-field">
                <label for="cfgHeroCta2">Secondary CTA Button</label>
                <input type="text" class="admin-input" id="cfgHeroCta2" value="${escapeHTML(cfg.heroSecondaryCta || '')}" required />
              </div>
            </div>
          </div>

          <div class="admin-field" style="margin-top:12px;">
            <label for="cfgHeroSubtitle">Hero Subtitle</label>
            <textarea class="admin-textarea" id="cfgHeroSubtitle" required>${escapeHTML(cfg.heroSubtitle || '')}</textarea>
          </div>

          <div style="margin-top:12px;">
            ${renderMediaPickerField({
              id: 'cfgHeroBannerUrl',
              label: 'Hero Banner Image (Upload File or Paste URL)',
              value: cfg.heroBannerUrl || 'assets/images/img-01-mx4bupah-lbpl.jpg',
              accept: 'image/*',
              kind: 'image'
            })}
          </div>
        </div>

        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Homepage Section Headings</h2>
              <p>Customize every standalone section label, title, and description shown on the home page.</p>
            </div>
          </div>

          <div class="admin-grid-2">
            <div class="admin-subrow">
              <strong style="font-size:0.86rem;">Chinese Stories Section</strong>
              <div class="admin-field">
                <label for="cfgStoriesLabel">Eyebrow Label</label>
                <input type="text" class="admin-input" id="cfgStoriesLabel" value="${escapeHTML(cfg.storiesLabel || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgStoriesTitle">Section Title</label>
                <input type="text" class="admin-input" id="cfgStoriesTitle" value="${escapeHTML(cfg.storiesTitle || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgStoriesSub">Section Description</label>
                <textarea class="admin-textarea" id="cfgStoriesSub">${escapeHTML(cfg.storiesSubtitle || '')}</textarea>
              </div>
            </div>

            <div class="admin-subrow">
              <strong style="font-size:0.86rem;">Short Mandarin Reels Section</strong>
              <div class="admin-field">
                <label for="cfgReelsLabel">Eyebrow Label</label>
                <input type="text" class="admin-input" id="cfgReelsLabel" value="${escapeHTML(cfg.reelsLabel || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgReelsTitle">Section Title</label>
                <input type="text" class="admin-input" id="cfgReelsTitle" value="${escapeHTML(cfg.reelsTitle || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgReelsSub">Section Description</label>
                <textarea class="admin-textarea" id="cfgReelsSub">${escapeHTML(cfg.reelsSubtitle || '')}</textarea>
              </div>
            </div>

            <div class="admin-subrow">
              <strong style="font-size:0.86rem;">Play &amp; Practice Games Section</strong>
              <div class="admin-field">
                <label for="cfgGamesLabel">Eyebrow Label</label>
                <input type="text" class="admin-input" id="cfgGamesLabel" value="${escapeHTML(cfg.gamesLabel || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgGamesTitle">Section Title</label>
                <input type="text" class="admin-input" id="cfgGamesTitle" value="${escapeHTML(cfg.gamesTitle || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgGamesSub">Section Description</label>
                <textarea class="admin-textarea" id="cfgGamesSub">${escapeHTML(cfg.gamesSubtitle || '')}</textarea>
              </div>
            </div>

            <div class="admin-subrow">
              <strong style="font-size:0.86rem;">Mandarin Lessons Section</strong>
              <div class="admin-field">
                <label for="cfgLessonsLabel">Eyebrow Label</label>
                <input type="text" class="admin-input" id="cfgLessonsLabel" value="${escapeHTML(cfg.lessonsLabel || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgLessonsTitle">Section Title</label>
                <input type="text" class="admin-input" id="cfgLessonsTitle" value="${escapeHTML(cfg.lessonsTitle || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgLessonsSub">Section Description</label>
                <textarea class="admin-textarea" id="cfgLessonsSub">${escapeHTML(cfg.lessonsSubtitle || '')}</textarea>
              </div>
            </div>
          </div>
        </div>

        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Homepage Lessons Card &amp; Course Pass Pricing (Kyat)</h2>
              <p>Edit the unified Lessons gateway card on index.html and set Course Pass prices in Kyat (unlocking all lessons in each course).</p>
            </div>
          </div>

          <div class="admin-grid-2">
            <div class="admin-subrow">
              <strong>Unified Lessons Card</strong>
              <div class="admin-grid-2">
                <div class="admin-field">
                  <label for="cfgLessonsBadge">Badge</label>
                  <input type="text" class="admin-input" id="cfgLessonsBadge" value="${escapeHTML(cfg.lessonsBadge || '')}" />
                </div>
                <div class="admin-field">
                  <label for="cfgLessonsCta">Button Label</label>
                  <input type="text" class="admin-input" id="cfgLessonsCta" value="${escapeHTML(cfg.lessonsCta || '')}" />
                </div>
              </div>
              <div class="admin-field">
                <label for="cfgLessonsCardTitle">Card Title</label>
                <input type="text" class="admin-input" id="cfgLessonsCardTitle" value="${escapeHTML(cfg.lessonsCardTitle || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgLessonsCardSub">Chinese Subtitle</label>
                <input type="text" class="admin-input" id="cfgLessonsCardSub" value="${escapeHTML(cfg.lessonsCardSubtitle || '')}" />
              </div>
              <div class="admin-field">
                <label for="cfgLessonsCardDesc">Description</label>
                <textarea class="admin-textarea" id="cfgLessonsCardDesc">${escapeHTML(cfg.lessonsCardDesc || '')}</textarea>
              </div>
              <div class="admin-field">
                <label for="cfgLessonsBullets">Bullet Highlights (one per line)</label>
                <textarea class="admin-textarea" id="cfgLessonsBullets">${escapeHTML(
                  (cfg.lessonsBullets || []).join('\n')
                )}</textarea>
              </div>
            </div>

            <div class="admin-subrow">
              <strong>Single Lesson &amp; Course Pricing (Kyat)</strong>
              <p style="font-size:0.82rem; color:#64748b; margin:4px 0 12px;">
                Configure global Single Lesson Full Access &amp; Practice Only prices, plus per-course Full Course &amp; Course Practice Only prices in Kyat.
              </p>
              <div class="admin-grid-2" style="margin-bottom:12px; padding-bottom:12px; border-bottom:1px dashed #e2e8f0;">
                <div class="admin-field" style="margin:0;">
                  <label for="cfgDefaultLessonPrice">Single Lesson · Full Access (Kyat)</label>
                  <div style="display:flex; align-items:center; gap:6px;">
                    <input type="text" inputmode="numeric" class="admin-input" id="cfgDefaultLessonPrice" style="text-align:right;" value="${escapeHTML(
                      Number(getDefaultLessonPriceAdmin()).toLocaleString()
                    )}" placeholder="75,000" />
                    <span style="font-size:0.78rem; color:#64748b;">Kyat</span>
                  </div>
                </div>
                <div class="admin-field" style="margin:0;">
                  <label for="cfgDefaultPracticePrice">Single Lesson · Practice Only (Kyat)</label>
                  <div style="display:flex; align-items:center; gap:6px;">
                    <input type="text" inputmode="numeric" class="admin-input" id="cfgDefaultPracticePrice" style="text-align:right;" value="${escapeHTML(
                      Number(getDefaultPracticePriceAdmin()).toLocaleString()
                    )}" placeholder="55,000" />
                    <span style="font-size:0.78rem; color:#64748b;">Kyat</span>
                  </div>
                </div>
              </div>
              <div style="display:flex; flex-direction:column; gap:10px;">
                ${
                  coursesList.length
                    ? coursesList
                        .map((cName) => {
                          const fallbackVal = courseSlug(cName) === 'hsk2' ? 280000 : 100;
                          const fallbackPracVal = courseSlug(cName) === 'hsk2' ? 200000 : getDefaultPracticePriceAdmin();
                          const curPrice = getCoursePriceFromMap(coursePricesMap, cName, fallbackVal);
                          const curPracticePrice = getCoursePriceFromMap(
                            coursePracticePricesMap,
                            cName,
                            fallbackPracVal
                          );
                          const courseExCount = getCourseExerciseCountAdmin(cName);
                          return `
                      <div class="admin-field" style="display:grid; grid-template-columns: 1fr auto auto; gap:10px; align-items:center;">
                        <label style="margin:0; font-weight:700;">${escapeHTML(cName)}</label>
                        <div style="display:flex; align-items:center; gap:6px;">
                          <span style="font-size:0.75rem; color:#64748b; font-weight:600;">Course Full</span>
                          <input type="text" inputmode="numeric" class="admin-input" style="width:110px; text-align:right;" data-cfg-course-price="${escapeHTML(
                            cName
                          )}" value="${escapeHTML(Number(curPrice).toLocaleString())}" placeholder="0" />
                          <span style="font-size:0.78rem; color:#64748b;">Kyat</span>
                        </div>
                        <div style="display:flex; align-items:center; gap:6px;">
                          <span style="font-size:0.75rem; color:#64748b; font-weight:600;">Course Practice</span>
                          ${
                            courseExCount > 0
                              ? `<input type="text" inputmode="numeric" class="admin-input" style="width:110px; text-align:right;" data-cfg-course-practice-price="${escapeHTML(
                                  cName
                                )}" value="${escapeHTML(Number(curPracticePrice).toLocaleString())}" placeholder="${escapeHTML(
                                  fallbackPracVal.toLocaleString()
                                )}" />
                                <span style="font-size:0.78rem; color:#64748b;">Kyat</span>`
                              : `<span style="font-size:0.78rem; color:#94a3b8; white-space:nowrap;">No exercises yet</span>`
                          }
                        </div>
                      </div>
                    `;
                        })
                        .join('')
                    : `<span style="font-size:0.84rem; color:#64748b;">No courses defined yet. Add a course in the Lessons tab.</span>`
                }
              </div>
            </div>
          </div>
        </div>

        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Footer Brand Text &amp; Copyright</h2>
              <p>Edit the text shown directly below the logo in the footer and the bottom copyright line across all pages.</p>
            </div>
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnSaveFooterTextOnly">Save Footer Text</button>
          </div>

          <div class="admin-field">
            <label for="cfgFooterDescription">Text Below Footer Logo (one line per paragraph)</label>
            <textarea
              class="admin-textarea"
              id="cfgFooterDescription"
              rows="4"
              maxlength="1000"
              placeholder="Enter one paragraph per line (e.g. Chinese, English, Myanmar descriptions)…"
            >${escapeHTML(
              typeof cfg.footerDescription === 'string'
                ? cfg.footerDescription
                : '杰德浯玉 — 用短片、故事、词汇和互动游戏，轻松快乐学中文。\nJiede Education — Learn Chinese step by step through short reels, stories, vocabulary, and interactive games.\nJiede Education — တိုတောင်းသော ဗီဒီယိုများ၊ ပုံပြင်များ၊ ဝေါဟာရများနှင့် ဂိမ်းများဖြင့် တရုတ်စာကို လွယ်ကူပျော်ရွှင်စွာ လေ့လာပါ။'
            )}</textarea>
            <div style="font-size:0.78rem; color:#64748b; margin-top:4px;">Each line becomes a separate paragraph directly beneath the logo in the sitewide footer.</div>
          </div>

          <div class="admin-field" style="margin-top:12px;">
            <label for="cfgFooterCopyright">Footer Copyright Line</label>
            <input
              type="text"
              class="admin-input"
              id="cfgFooterCopyright"
              maxlength="200"
              value="${escapeHTML(
                typeof cfg.footerCopyright === 'string'
                  ? cfg.footerCopyright
                  : '© 2026 JiedeEdu. All rights reserved. Practical Chinese Learning.'
              )}"
              placeholder="© 2026 JiedeEdu. All rights reserved. Practical Chinese Learning."
            />
          </div>
        </div>

        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Contact Us Details</h2>
              <p>Updates the footer across all pages, Telegram &amp; Email QR payment instructions, and lesson review email destination.</p>
            </div>
          </div>

          <div class="admin-grid-3">
            <div class="admin-field">
              <label for="cfgContactEmail">Contact &amp; Review Email *</label>
              <input type="email" class="admin-input" id="cfgContactEmail" value="${escapeHTML(cfg.contactEmail || '')}" required />
            </div>
            <div class="admin-field">
              <label for="cfgContactPhone">Phone Number *</label>
              <input type="text" class="admin-input" id="cfgContactPhone" value="${escapeHTML(cfg.contactPhone || '')}" placeholder="e.g. +95 9 773 914 087" required />
            </div>
            <div class="admin-field">
              <label for="cfgContactTelegram">Telegram Number or @username *</label>
              <input type="text" class="admin-input" id="cfgContactTelegram" value="${escapeHTML(cfg.contactTelegram || cfg.contactPhone || cfg.contactViber || '')}" placeholder="e.g. +95 9 773 914 087 or @jiedeedu" required />
            </div>
          </div>
        </div>

        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Featured on Homepage (Check Items to Showcase)</h2>
              <p>Checked Stories, Short Reels, and Wordwall Games appear immediately on the home page.</p>
            </div>
            <button type="submit" class="admin-btn admin-btn-primary">Save Homepage &amp; Featured</button>
          </div>

          <div style="margin-bottom:16px;">
            <strong style="display:flex; align-items:center; gap:8px; font-size:0.86rem; margin-bottom:8px;">
              <span>Featured Stories</span>
              <span class="admin-feat-count-pill" data-featured-count-badge="featuredStoryIds">${featStories.size} featured of ${stories.length}</span>
            </strong>
            <div class="admin-featured-checklist">
              ${
                stories.length
                  ? stories
                      .map((s) => {
                        const storyShown = parseShowInStoryPageAdmin(s, true);
                        return `
                  <label class="admin-featured-item">
                    <input type="checkbox" name="featStory" value="${escapeHTML(s.id)}" ${
                          featStories.has(String(s.id || '').trim().toLowerCase()) ? 'checked' : ''
                        } />
                    <span>${escapeHTML(s.title || s.id)} (${escapeHTML(s.chineseTitle || '')})${!storyShown ? ' <em style="color:#b45309; font-style:normal; font-size:0.76rem; font-weight:600;">· Hidden draft</em>' : ''}</span>
                  </label>
                `;
                      })
                      .join('')
                  : `<span style="font-size:0.84rem; color:#64748b;">No stories uploaded yet.</span>`
              }
            </div>
          </div>

          <div style="margin-bottom:16px;">
            <strong style="display:flex; align-items:center; gap:8px; font-size:0.86rem; margin-bottom:8px;">
              <span>Featured Short Reels</span>
              <span class="admin-feat-count-pill" data-featured-count-badge="featuredReelIds">${featReels.size} featured of ${reels.length}</span>
            </strong>
            <div class="admin-featured-checklist">
              ${
                reels.length
                  ? reels
                      .map((r) => {
                        const isInactive = String(r.status || 'active').toLowerCase() === 'inactive';
                        return `
                  <label class="admin-featured-item">
                    <input type="checkbox" name="featReel" value="${escapeHTML(r.id)}" ${
                          featReels.has(String(r.id || '').trim().toLowerCase()) ? 'checked' : ''
                        } />
                    <span>${escapeHTML(r.title || r.id)}${isInactive ? ' <em class="admin-feat-warn">(Inactive)</em>' : ''}</span>
                  </label>
                `;
                      })
                      .join('')
                  : `<span style="font-size:0.84rem; color:#64748b;">No reels uploaded yet.</span>`
              }
            </div>
          </div>

          <div>
            <strong style="display:flex; align-items:center; gap:8px; font-size:0.86rem; margin-bottom:8px;">
              <span>Featured Wordwall Games</span>
              <span class="admin-feat-count-pill" data-featured-count-badge="featuredGameIds">${featGames.size} featured of ${games.length}</span>
            </strong>
            <div class="admin-featured-checklist">
              ${
                games.length
                  ? games
                      .map((g) => {
                        const isHidden = !isGameActiveFlag(g.active);
                        return `
                  <label class="admin-featured-item">
                    <input type="checkbox" name="featGame" value="${escapeHTML(g.id)}" ${
                          featGames.has(String(g.id || '').trim().toLowerCase()) ? 'checked' : ''
                        } />
                    <span>${escapeHTML(g.title || g.id)}${isHidden ? ' <em class="admin-feat-warn">(Hidden)</em>' : ''}</span>
                  </label>
                `;
                      })
                      .join('')
                  : `<span style="font-size:0.84rem; color:#64748b;">No games added yet.</span>`
              }
            </div>
          </div>
        </div>
      </form>
    `;

    wireMediaPickers(viewport);

    const watchedHomeFields = [
      'cfgFooterDescription',
      'cfgFooterCopyright',
      'cfgContactEmail',
      'cfgContactPhone',
      'cfgContactTelegram',
      'cfgHeroEyebrow',
      'cfgHeroTitle1',
      'cfgHeroTitleHi',
      'cfgHeroSubtitle',
      'cfgHeroCta1',
      'cfgHeroCta2',
      'cfgDefaultLessonPrice',
      'cfgDefaultPracticePrice'
    ];
    watchedHomeFields.forEach((fieldId) => {
      const el = document.getElementById(fieldId);
      if (!el) return;
      el.dataset.userEdited = '';
      const markDirty = () => {
        el.dataset.userEdited = 'true';
      };
      el.addEventListener('input', markDirty);
      el.addEventListener('change', markDirty);
    });

    viewport.querySelectorAll('[data-cfg-course-price]').forEach((inp) => {
      inp.addEventListener('blur', () => {
        inp.value = formatPriceInput(inp.value);
      });
    });

    const logoInput = document.getElementById('cfgSiteLogoUrl');
    const syncLogoDualPreview = () => {
      const urlVal = getMediaInputValue(logoInput);
      const lightBox = document.getElementById('cfgLogoPreviewLight');
      const darkBox = document.getElementById('cfgLogoPreviewDark');
      if (lightBox) lightBox.innerHTML = renderBrandLogoPreviewMarkup(urlVal, false);
      if (darkBox) darkBox.innerHTML = renderBrandLogoPreviewMarkup(urlVal, true);
    };
    if (logoInput) {
      logoInput.addEventListener('input', syncLogoDualPreview);
    }

    const useSampleBtn = document.getElementById('btnUseSampleLogo');
    if (useSampleBtn && logoInput) {
      useSampleBtn.onclick = () => {
        applyMediaInputValue(logoInput, 'assets/images/logo.jpeg', 'image');
        logoInput.dispatchEvent(new Event('input', { bubbles: true }));
      };
    }

    const resetLogoBtn = document.getElementById('btnResetSiteLogo');
    if (resetLogoBtn && logoInput) {
      resetLogoBtn.onclick = () => {
        applyMediaInputValue(logoInput, '', 'image');
        logoInput.dispatchEvent(new Event('input', { bubbles: true }));
        toast('Logo field cleared — click Save Logo to restore default 语 JiedeEdu lockup.');
      };
    }

    const dataUrlToFile = (dataUrl, fallbackName = 'site-logo.png') => {
      const str = String(dataUrl || '').trim();
      const match = str.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/i);
      if (!match) return null;
      const mime = match[1] || 'image/png';
      const ext = (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
      const binStr = atob(match[2]);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) {
        bytes[i] = binStr.charCodeAt(i);
      }
      return new File([bytes], fallbackName.replace(/\.[^.]+$/, '') + '.' + ext, { type: mime });
    };

    const ensureHostedLogoUrl = async (rawLogoUrl, fallbackFileName = 'site-logo.png') => {
      const valStr = String(rawLogoUrl || '').trim();
      if (!valStr || !/^data:image\//i.test(valStr) || valStr.length <= 1950 || !hasBackend()) {
        return valStr;
      }
      const file = dataUrlToFile(valStr, fallbackFileName);
      if (!file) return valStr;
      const uploaded = await uploadAdminMediaFile(file, 'image');
      return uploaded && uploaded.url ? uploaded.url : valStr;
    };

    const saveLogoOnlyBtn = document.getElementById('btnSaveLogoOnly');
    if (saveLogoOnlyBtn && logoInput) {
      saveLogoOnlyBtn.onclick = async () => {
        saveLogoOnlyBtn.disabled = true;
        saveLogoOnlyBtn.textContent = 'Saving…';
        try {
          setSyncStatus('Saving brand logo…');
          const nextLogoUrl = await ensureHostedLogoUrl(getMediaInputValue(logoInput), 'site-logo.png');
          const saved = await window.LinguaAuth.saveSiteConfig({ siteLogoUrl: nextLogoUrl });
          state.siteConfig = saved;
          applyMediaInputValue(logoInput, saved.siteLogoUrl || '', 'image');
          syncLogoDualPreview();
          const gh = saved && saved._githubSync;
          const ghErr = String((gh && (gh.error || gh.reason)) || '').trim();
          if (gh && gh.ok) {
            recordRecentGithubSyncStamp('homepage', saved.updatedAt || new Date().toISOString());
          }
          if (saved && saved._savedLocallyOnly) {
            setSyncStatus('Saved locally (Offline)');
            toast(
              'Logo saved in this browser only — connect Worker or check Connection tab to publish across devices.',
              'info'
            );
          } else if (gh && !gh.ok && !gh.skipped && ghErr) {
            setSyncStatus('Saved to Cloudflare DB');
            if (isGithubTokenPermissionError(ghErr)) {
              toast(
                'Logo saved live to Cloudflare DB. GitHub backup needs "Contents: Read and write" permission — open Connection tab → How to Fix Token.',
                'info'
              );
            } else {
              toast(`Logo saved live to Cloudflare DB (GitHub sync note: ${ghErr}).`, 'info');
            }
          } else {
            setSyncStatus('Logo saved & synced');
            toast(nextLogoUrl ? 'Custom site logo saved & synced to Cloudflare & GitHub.' : 'Restored default 语 JiedeEdu brand lockup.');
          }
        } catch (err) {
          setSyncStatus('Save failed');
          toast(err instanceof Error ? err.message : 'Failed to save logo.', 'error');
        } finally {
          saveLogoOnlyBtn.disabled = false;
          saveLogoOnlyBtn.textContent = 'Save Logo';
        }
      };
    }

    const saveFooterTextBtn = document.getElementById('btnSaveFooterTextOnly');
    if (saveFooterTextBtn) {
      saveFooterTextBtn.onclick = async () => {
        saveFooterTextBtn.disabled = true;
        saveFooterTextBtn.textContent = 'Saving…';
        try {
          setSyncStatus('Saving footer text…');
          const descEl = document.getElementById('cfgFooterDescription');
          const copyEl = document.getElementById('cfgFooterCopyright');
          const footerDescription = String(descEl ? descEl.value : '').replace(/\r\n?/g, '\n').trim().slice(0, 1000);
          const footerCopyright = String(copyEl ? copyEl.value : '').trim().slice(0, 200);
          const saved = await window.LinguaAuth.saveSiteConfig({
            footerDescription,
            footerCopyright
          });
          state.siteConfig = saved;
          if (descEl && descEl.dataset) descEl.dataset.userEdited = '';
          if (copyEl && copyEl.dataset) copyEl.dataset.userEdited = '';
          if (descEl && typeof saved?.footerDescription === 'string') descEl.value = saved.footerDescription;
          if (copyEl && typeof saved?.footerCopyright === 'string') copyEl.value = saved.footerCopyright;
          const gh = saved && saved._githubSync;
          const ghErr = String((gh && (gh.error || gh.reason)) || '').trim();
          const ghSkipped = Boolean(gh && gh.skipped) || isOptionalGithubSkipMessage(ghErr);
          if (gh && gh.ok) {
            recordRecentGithubSyncStamp('homepage', saved.updatedAt || new Date().toISOString());
          }
          if (saved && saved._savedLocallyOnly) {
            setSyncStatus('Saved locally (Sign in with Google for Firebase Cloud)');
            toast('Footer text saved in this browser only — sign in as verified admin or connect Worker to publish across devices.', 'info');
          } else if (saved && saved._firebaseSynced && !gh) {
            setSyncStatus('Saved to Firebase Cloud (Live Across All Devices)');
            toast('Footer text & copyright saved to Firebase Cloud across all pages and devices.');
          } else if (gh && !gh.ok && !ghSkipped && ghErr) {
            setSyncStatus('Saved to Cloudflare DB');
            if (isGithubTokenPermissionError(ghErr)) {
              showAdminGithubSyncAlert('GitHub backup needs "Contents: Read and write" permission — open Connection tab → How to Fix Token.');
              toast(
                'Footer text saved live to Cloudflare DB. GitHub backup needs "Contents: Read and write" permission — open Connection tab → How to Fix Token.',
                'info'
              );
            } else {
              showAdminGithubSyncAlert(`Footer text saved to Cloudflare DB, but GitHub sync failed (${ghErr}). Click "Sync to GitHub Now" so non-VPN devices update.`);
              toast(`Footer text saved live to Cloudflare DB (GitHub sync note: ${ghErr}).`, 'info');
            }
          } else {
            clearAdminGithubSyncAlert();
            setSyncStatus('Footer text saved & synced');
            toast('Footer text & copyright saved & synced to Cloudflare, GitHub, and Firebase Cloud across all pages.');
          }
        } catch (err) {
          setSyncStatus('Save failed');
          toast(err instanceof Error ? err.message : 'Failed to save footer text.', 'error');
        } finally {
          saveFooterTextBtn.disabled = false;
          saveFooterTextBtn.textContent = 'Save Footer Text';
        }
      };
    }

    const exportSiteCfgBtn = document.getElementById('btnExportSiteConfig');
    if (exportSiteCfgBtn) {
      exportSiteCfgBtn.onclick = () => {
        if (window.LinguaAuth && typeof window.LinguaAuth.exportSiteConfigJson === 'function') {
          window.LinguaAuth.exportSiteConfigJson();
          toast('Downloaded site-config.json — replace data/site-config.json to publish globally.');
        }
      };
    }

    const workerInput = document.getElementById('cfgWorkerApiBaseUrl');
    const workerStatusEl = document.getElementById('cfgWorkerStatusText');
    const githubTestStatusEl = document.getElementById('cfgGithubTestStatus');
    const testWorkerBtn = document.getElementById('btnTestWorkerConnect');
    const testGithubBtn = document.getElementById('btnTestGithubSync');
    const toggleFixGuideBtn = document.getElementById('btnToggleGithubFixGuide');
    const closeFixGuideBtn = document.getElementById('btnCloseGithubFixGuide');
    const copyWranglerCmdBtn = document.getElementById('btnCopyWranglerTokenCmd');
    const clearWorkerBtn = document.getElementById('btnClearWorkerConnect');

    if (toggleFixGuideBtn) {
      toggleFixGuideBtn.onclick = () => {
        const guideEl = document.getElementById('cfgGithubTokenFixGuide');
        setGithubTokenFixGuideVisible(Boolean(guideEl && guideEl.hidden));
      };
    }

    if (closeFixGuideBtn) {
      closeFixGuideBtn.onclick = () => {
        setGithubTokenFixGuideVisible(false);
      };
    }

    if (copyWranglerCmdBtn) {
      copyWranglerCmdBtn.onclick = async () => {
        const cmdText = 'npx wrangler secret put GITHUB_TOKEN';
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(cmdText);
          } else {
            const ta = document.createElement('textarea');
            ta.value = cmdText;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          const orig = copyWranglerCmdBtn.textContent;
          copyWranglerCmdBtn.textContent = 'Copied ✓';
          toast('Copied command: npx wrangler secret put GITHUB_TOKEN');
          setTimeout(() => {
            copyWranglerCmdBtn.textContent = orig;
          }, 1800);
        } catch (_) {
          toast('Run in terminal: npx wrangler secret put GITHUB_TOKEN', 'info');
        }
      };
    }

    if (testGithubBtn) {
      testGithubBtn.onclick = async () => {
        testGithubBtn.disabled = true;
        testGithubBtn.textContent = 'Testing GitHub…';
        if (githubTestStatusEl) {
          githubTestStatusEl.hidden = false;
          githubTestStatusEl.style.color = '#64748b';
          githubTestStatusEl.textContent = 'Verifying GITHUB_TOKEN read & write commit permissions…';
        }
        try {
          const candidate = workerInput ? String(workerInput.value || '').trim().replace(/\/+$/, '') : '';
          const endpoint = candidate ? `${candidate}/api/admin/github-test` : apiUrl('/api/admin/github-test');
          const authHeaders = await buildAdminAuthHeaders();
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
            body: '{}'
          });
          const data = await res.json().catch(() => null);
          if (!res.ok) {
            throw new Error((data && data.error) || `GitHub sync test failed (HTTP ${res.status}).`);
          }
          if (data && data.ok && data.canWriteCommit) {
            const shortSha = data.commitSha ? ` (commit ${String(data.commitSha).slice(0, 7)})` : '';
            const okMsg = `GitHub Sync Verified: read & write commit succeeded on ${data.repo || 'suyi-kyaw/edu-learning-hub'} (${data.branch || 'main'})${shortSha}.`;
            if (githubTestStatusEl) {
              githubTestStatusEl.hidden = false;
              githubTestStatusEl.style.color = '#059669';
              githubTestStatusEl.textContent = okMsg;
            }
            setGithubTokenFixGuideVisible(false);
            toast(okMsg);
          } else {
            const failMsg = (data && data.error) || 'GitHub write permission test failed.';
            if (githubTestStatusEl) {
              githubTestStatusEl.hidden = false;
              githubTestStatusEl.style.color = '#dc2626';
              githubTestStatusEl.textContent = `GitHub Sync Check Failed: ${failMsg}`;
            }
            if (isGithubTokenPermissionError(failMsg, data && data.errorCode)) {
              setGithubTokenFixGuideVisible(true);
            }
            toast(failMsg, 'error');
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'GitHub sync test failed.';
          if (githubTestStatusEl) {
            githubTestStatusEl.hidden = false;
            githubTestStatusEl.style.color = '#dc2626';
            githubTestStatusEl.textContent = `GitHub Sync Check Error: ${msg}`;
          }
          if (isGithubTokenPermissionError(msg)) {
            setGithubTokenFixGuideVisible(true);
          }
          toast(msg, 'error');
        } finally {
          testGithubBtn.disabled = false;
          testGithubBtn.textContent = 'Test GitHub Sync';
        }
      };
    }

    const syncAllBtn = document.getElementById('btnSyncAllToGithub');
    const syncMediaBtn = document.getElementById('btnSyncMediaToGithub');
    const exportAllBtn = document.getElementById('btnExportAllLiveData');
    const refreshSyncStatusBtn = document.getElementById('btnRefreshSyncStatus');
    const syncStatusBodyEl = document.getElementById('adminLiveSyncStatusBody');
    const syncAllResultEl = document.getElementById('adminSyncAllResultText');

    async function loadLiveSyncComparisonTable() {
      if (!syncStatusBodyEl) return;
      syncStatusBodyEl.innerHTML = '<span style="color:#64748b;">Checking Cloudflare D1 vs GitHub Excel &amp; media status across all domains…</span>';
      try {
        const candidate = workerInput ? String(workerInput.value || '').trim().replace(/\/+$/, '') : '';
        const syncEndpoint = candidate ? `${candidate}/api/admin/sync-status` : apiUrl('/api/admin/sync-status');
        const connEndpoint = candidate ? `${candidate}/api/admin/connection-status` : apiUrl('/api/admin/connection-status');
        const authHeaders = await buildAdminAuthHeaders();
        const tsParam = '?t=' + Date.now();
        const [res, connRes] = await Promise.all([
          fetch(syncEndpoint + tsParam, { method: 'GET', headers: authHeaders }),
          fetch(connEndpoint + tsParam, { method: 'GET', headers: authHeaders }).catch(() => null)
        ]);
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || !data.success) {
          throw new Error((data && data.error) || `Status check failed (HTTP ${res.status})`);
        }
        const connData = connRes && connRes.ok ? await connRes.json().catch(() => null) : null;
        const connDomains = (connData && connData.success && connData.domains) ? connData.domains : {};

        const localStatuses =
          window.LinguaContentStore && typeof window.LinguaContentStore.getAllDataSourceStatuses === 'function'
            ? window.LinguaContentStore.getAllDataSourceStatuses()
            : {};
        const fmtTime = (iso) => {
          if (!iso) return 'Not stamped';
          const ms = parseSyncIsoMs(iso);
          return ms ? new Date(ms).toLocaleString() : String(iso);
        };

        const rows = [
          {
            key: 'homepage',
            label: 'Homepage & Contact',
            file: 'data/site-config.json',
            d1: data.domains?.siteConfig,
            conn: connDomains.homepage || null,
            local: null
          },
          {
            key: 'stories',
            label: 'Stories & Exercises',
            file: 'data/stories.xlsx + stories.json',
            d1: data.domains?.stories,
            conn: connDomains.stories || null,
            local: localStatuses.stories || null
          },
          {
            key: 'reels',
            label: 'Short Reels',
            file: 'data/reels_stories.xlsx + .json',
            d1: data.domains?.reels,
            conn: connDomains.reels || null,
            local: localStatuses.reels || null
          },
          {
            key: 'lessons',
            label: 'Lessons & Games',
            file: 'data/lessons.xlsx + lessons.json',
            d1: data.domains?.lessons,
            conn: connDomains.lessons || null,
            local: localStatuses.lessons || null
          },
          {
            key: 'users',
            label: 'Users & Memberships',
            file: 'data/users.xlsx + users.json',
            d1: data.domains?.users,
            conn: connDomains.users || null,
            local: null
          }
        ];

        const pendingItemsForSummary = [];
        const deployingItemsForSummary = [];
        const TOLERANCE_MS = 2000;

        const tableRows = rows
          .map((item) => {
            const d1Ts = String(item.d1?.updatedAt || item.conn?.d1UpdatedAt || '');
            const pagesTs = String(item.local?.excelUpdatedAt || '');
            const serverGhTs = String(item.conn?.githubUpdatedAt || item.conn?.excelUpdatedAt || '');
            const verifiedGhTs = String(item.d1?.githubSyncedAt || item.conn?.verifiedGithubSyncedAt || '');
            const effectiveGhTs = getEffectiveGithubSyncStamp(item.key, serverGhTs, verifiedGhTs);
            const recentEntry = getRecentGithubSyncEntry(item.key);

            const d1Ms = parseSyncIsoMs(d1Ts);
            const pagesMs = parseSyncIsoMs(pagesTs);
            const ghMs = parseSyncIsoMs(effectiveGhTs);

            const countLabel =
              item.conn && item.conn.d1CountLabel
                ? item.conn.d1CountLabel
                : item.d1 && typeof item.d1.rowCount === 'number'
                ? `${item.d1.rowCount} rows`
                : item.d1 && item.d1.siteLogoUrl
                ? 'Configured'
                : 'Active';

            const coveredByVerifiedCommit = isDomainCoveredByVerifiedGithubSync(item.key, d1Ts, verifiedGhTs);
            const githubMatchesD1 =
              coveredByVerifiedCommit ||
              (d1Ms > 0 && ghMs > 0 && ghMs >= d1Ms - TOLERANCE_MS && ghMs <= d1Ms + TOLERANCE_MS);
            const githubAheadOfD1 =
              (ghMs > d1Ms + TOLERANCE_MS) ||
              (item.conn && item.conn.direction === 'github-to-d1' && !coveredByVerifiedCommit);
            const d1AheadOfGitHub =
              !coveredByVerifiedCommit &&
              (
                (d1Ms > 0 && ghMs > 0 && d1Ms > ghMs + TOLERANCE_MS) ||
                (d1Ms > 0 && ghMs === 0 && (Boolean(item.conn) || Boolean(pagesTs))) ||
                (item.conn && (item.conn.direction === 'd1-to-github' || Boolean(item.conn.mirrorMismatch)))
              );

            const pagesBehindD1 =
              (pagesMs > 0 && d1Ms > pagesMs + TOLERANCE_MS) ||
              Boolean(item.local && item.local.source === 'cloudflare-d1-ahead');
            const recentlyCommitted = Boolean(
              recentEntry && Date.now() - Number(recentEntry.committedAt || 0) < PAGES_DEPLOY_WINDOW_MS
            );

            let badge = '';
            let note = '';

            if (d1AheadOfGitHub) {
              const reasonText =
                ghMs === 0
                  ? 'GitHub / Excel lacks a sync timestamp'
                  : item.conn && item.conn.mirrorMismatch
                  ? 'JSON/Excel mirror out of sync'
                  : 'Newer in Cloudflare D1 than GitHub';
              badge = '<span style="color:#b45309; background:#fef3c7; padding:2px 8px; border-radius:6px; font-weight:600; display:inline-block;">D1 Ahead — Sync Needed</span>';
              note = reasonText;
              pendingItemsForSummary.push({
                key: item.key,
                label: item.label,
                direction: 'd1-to-github',
                reason: reasonText
              });
            } else if (githubAheadOfD1) {
              badge = '<span style="color:#4338ca; background:#e0e7ff; padding:2px 8px; border-radius:6px; font-weight:600; display:inline-block;">GitHub Ahead — Pull Needed</span>';
              note = 'GitHub / Excel has a newer timestamp';
              pendingItemsForSummary.push({
                key: item.key,
                label: item.label,
                direction: 'github-to-d1',
                reason: 'GitHub / Excel has a newer timestamp'
              });
            } else if (githubMatchesD1 && (pagesBehindD1 || recentlyCommitted)) {
              badge = '<span style="color:#0369a1; background:#e0f2fe; padding:2px 8px; border-radius:6px; font-weight:600; display:inline-block;">Synced to GitHub (Deploying…)</span>';
              note = 'Committed to GitHub · GitHub Pages rebuilding (~1–3 min)';
              deployingItemsForSummary.push({ key: item.key, label: item.label });
            } else {
              badge = '<span style="color:#047857; background:#d1fae5; padding:2px 8px; border-radius:6px; font-weight:600; display:inline-block;">Synced / Protected</span>';
              note = effectiveGhTs ? `GitHub: ${fmtTime(effectiveGhTs)}` : 'Timestamps match';
            }

            return `
              <tr style="border-top:1px solid #e2e8f0;">
                <td style="padding:7px 8px; font-weight:600; color:#0f172a;">${escapeHTML(item.label)}<br/><code style="font-size:0.75rem; color:#64748b;">${escapeHTML(item.file)}</code></td>
                <td style="padding:7px 8px;">${escapeHTML(countLabel)}</td>
                <td style="padding:7px 8px; font-size:0.78rem;">${escapeHTML(fmtTime(d1Ts))}</td>
                <td style="padding:7px 8px;">
                  ${badge}
                  ${note ? `<div style="font-size:0.72rem; color:#64748b; margin-top:2px;">${escapeHTML(note)}</div>` : ''}
                </td>
              </tr>
            `;
          })
          .join('');

        const mediaInfo = connDomains.media || data.media || null;
        let mediaRowHtml = '';
        if (mediaInfo) {
          const totalCount = Number(mediaInfo.totalCount || 0);
          const syncedCount = Number(mediaInfo.syncedCount || 0);
          const unsyncedCount = Number(
            mediaInfo.activeUnsyncedCount !== undefined ? mediaInfo.activeUnsyncedCount : mediaInfo.unsyncedCount || 0
          );
          const unusedSkipped = Number(mediaInfo.unusedUnsyncedCount || 0);
          const oversizedCount = Number(mediaInfo.oversizedCount || 0);
          const maxGithubMb = Number(mediaInfo.maxGithubMb || 100);
          const mediaParts = [];
          if (totalCount === 0) {
            mediaParts.push('No uploads yet');
          } else {
            mediaParts.push(`${syncedCount} synced`);
            if (unsyncedCount > 0) mediaParts.push(`${unsyncedCount} active Cloudflare-only`);
            if (unusedSkipped > 0) mediaParts.push(`${unusedSkipped} unused duplicates skipped`);
            if (oversizedCount > 0) mediaParts.push(`${oversizedCount} >${maxGithubMb} MB`);
          }
          let mediaBadge = '';
          let mediaNote = '';
          if (unsyncedCount > 0) {
            mediaBadge = `<span style="color:#b45309; background:#fef3c7; padding:2px 8px; border-radius:6px; font-weight:600; display:inline-block;">${unsyncedCount} Active Unsynced — Sync Needed</span>`;
            mediaNote = 'Active page media only on Cloudflare';
            pendingItemsForSummary.push({
              key: 'media',
              label: 'Uploaded Media Files',
              direction: 'd1-to-github',
              reason: `${unsyncedCount} active uploaded file(s) on Cloudflare only`
            });
          } else if (oversizedCount > 0) {
            mediaBadge = `<span style="color:#0369a1; background:#e0f2fe; padding:2px 8px; border-radius:6px; font-weight:600; display:inline-block;">Synced (${oversizedCount} &gt;${maxGithubMb} MB on CF)</span>`;
          } else {
            mediaBadge = '<span style="color:#047857; background:#d1fae5; padding:2px 8px; border-radius:6px; font-weight:600; display:inline-block;">All Active Synced</span>';
            if (unusedSkipped > 0) mediaNote = `${unusedSkipped} old unused duplicate(s) skipped`;
          }

          mediaRowHtml = `
            <tr style="border-top:1px solid #e2e8f0;">
              <td style="padding:7px 8px; font-weight:600; color:#0f172a;">Uploaded Media Files<br/><code style="font-size:0.75rem; color:#64748b;">assets/images, video, audio</code></td>
              <td style="padding:7px 8px;">${escapeHTML(mediaParts.join(' · '))}</td>
              <td style="padding:7px 8px; font-size:0.78rem;">${escapeHTML(fmtTime(mediaInfo.d1UpdatedAt || mediaInfo.updatedAt || ''))}</td>
              <td style="padding:7px 8px;">
                ${mediaBadge}
                ${mediaNote ? `<div style="font-size:0.72rem; color:#64748b; margin-top:2px;">${escapeHTML(mediaNote)}</div>` : ''}
              </td>
            </tr>
          `;
          if (syncMediaBtn && !syncMediaBtn.disabled) {
            syncMediaBtn.textContent =
              unsyncedCount > 0
                ? `Sync Unsynced Media (${unsyncedCount})`
                : 'Sync Unsynced Media to GitHub';
          }
        }

        const summaryBannerHtml = pendingItemsForSummary.length > 0
          ? `<div style="margin-top:10px; padding:8px 10px; border-radius:8px; background:#fffbeb; border:1px solid #fde68a; color:#92400e; font-size:0.79rem;">
               <strong>Remaining unsynced (${pendingItemsForSummary.length}):</strong> ${escapeHTML(pendingItemsForSummary.map((p) => `${p.label}${p.reason ? ` (${p.reason})` : ''}`).join(' · '))}
             </div>`
          : deployingItemsForSummary.length > 0
          ? `<div style="margin-top:10px; padding:8px 10px; border-radius:8px; background:#f0f9ff; border:1px solid #bae6fd; color:#0369a1; font-size:0.79rem;">
               <strong>All changes committed to GitHub.</strong> GitHub Pages is rebuilding (${escapeHTML(deployingItemsForSummary.map((d) => d.label).join(', '))}) — click <strong>Refresh Status</strong> in 1–3 minutes to confirm live deployment.
             </div>`
          : `<div style="margin-top:10px; padding:8px 10px; border-radius:8px; background:#ecfdf5; border:1px solid #a7f3d0; color:#065f46; font-size:0.79rem;">
               <strong>All 6 domains are in sync</strong> across Cloudflare D1, GitHub, and Excel backups.
             </div>`;

        if (pendingItemsForSummary.length > 0) {
          showAdminGithubSyncAlert(formatPendingDomainsBannerMessage(pendingItemsForSummary));
        } else {
          clearAdminGithubSyncAlert();
        }
        const navBadge = document.getElementById('countConnection');
        if (navBadge) {
          navBadge.textContent = pendingItemsForSummary.length > 0 ? String(pendingItemsForSummary.length) : 'OK';
        }

        syncStatusBodyEl.innerHTML = `
          <div style="overflow-x:auto;">
            <table style="width:100%; border-collapse:collapse; font-size:0.82rem;">
              <thead>
                <tr style="text-align:left; color:#64748b;">
                  <th style="padding:6px 8px;">Domain</th>
                  <th style="padding:6px 8px;">Live D1</th>
                  <th style="padding:6px 8px;">Last Live Update</th>
                  <th style="padding:6px 8px;">Status</th>
                </tr>
              </thead>
              <tbody>${tableRows}${mediaRowHtml}</tbody>
            </table>
          </div>
          ${summaryBannerHtml}
        `;
      } catch (err) {
        syncStatusBodyEl.innerHTML = `<span style="color:#64748b;">Live D1 status unavailable (${escapeHTML(
          err instanceof Error ? err.message : 'offline'
        )}). Click <strong>Sync All Live Data to GitHub</strong> after connecting your Worker.</span>`;
      }
    }

    if (syncAllBtn) {
      syncAllBtn.onclick = async () => {
        await runAdminSyncAllToGitHub(syncAllBtn, syncAllResultEl);
        await loadLiveSyncComparisonTable();
      };
    }

    if (syncMediaBtn) {
      syncMediaBtn.onclick = async () => {
        await runAdminSyncMediaToGitHub(syncMediaBtn, syncAllResultEl);
        await loadLiveSyncComparisonTable();
      };
    }

    if (exportAllBtn) {
      exportAllBtn.onclick = async () => {
        await runAdminExportAllLiveFiles(exportAllBtn, syncAllResultEl);
      };
    }

    if (refreshSyncStatusBtn) {
      refreshSyncStatusBtn.onclick = () => {
        void loadLiveSyncComparisonTable();
      };
    }

    void loadLiveSyncComparisonTable();

    if (testWorkerBtn && workerInput) {
      testWorkerBtn.onclick = async () => {
        const candidate = String(workerInput.value || '').trim();
        testWorkerBtn.disabled = true;
        testWorkerBtn.textContent = 'Testing…';
        try {
          const check = await window.LinguaBackend.testConnection(candidate);
          if (!check || !check.ok) {
            updateBackendBadge();
            throw new Error((check && check.error) || 'Worker unreachable.');
          }
          if (candidate) {
            window.LinguaBackend.setApiBase(candidate);
          }
          updateBackendBadge();
          const modeParts = [check.storage && check.storage.r2 ? 'D1 + R2' : 'D1'];
          if (check.github && check.github.configured) {
            modeParts.push(`GitHub (${check.github.repo || 'suyi-kyaw/edu-learning-hub'})`);
          } else if (check.github) {
            modeParts.push('GitHub auto-sync: optional (off)');
          }
          const modeTxt = modeParts.join(' · ');
          const limitMb = Math.round((Number(check.maxUploadBytes) || 50 * 1024 * 1024) / (1024 * 1024));
          const tblCount = Array.isArray(check.tables) ? check.tables.length : (Number(check.tableCount) || 0);
          const rc = check.rowCounts || null;
          const rowInfo = rc
            ? ` · ${Number(rc.lessons || 0)} lessons, ${Number(rc.stories_lessons || 0)} stories, ${Number(rc.reels_videos || 0)} reels, ${Number(rc.games || 0)} games, ${Number(rc.users || 0)} users`
            : '';
          if (workerStatusEl) {
            workerStatusEl.textContent = `Connected: ${check.url || 'same-origin'} (${modeTxt}, ${tblCount} tables${rowInfo}, max ${limitMb} MB)`;
          }
          if (candidate && state.authState?.isAdmin && window.LinguaAuth?.saveSiteConfig) {
            try {
              const savedCfg = await window.LinguaAuth.saveSiteConfig({
                workerApiBaseUrl: candidate.replace(/\/+$/, '')
              });
              state.siteConfig = savedCfg;
            } catch (_) {}
          }
          toast(`Connected to Cloudflare D1 ${check.database || 'edu-hub-db'} (${modeTxt}, ${tblCount} tables).`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Worker connection failed.';
          if (workerStatusEl) workerStatusEl.textContent = `Connection failed: ${msg}`;
          toast(msg, 'error');
        } finally {
          testWorkerBtn.disabled = false;
          testWorkerBtn.textContent = 'Test & Connect';
        }
      };
    }

    if (clearWorkerBtn && workerInput) {
      clearWorkerBtn.onclick = () => {
        workerInput.value = '';
        if (window.LinguaBackend && typeof window.LinguaBackend.clearApiBase === 'function') {
          window.LinguaBackend.clearApiBase();
        }
        updateBackendBadge();
        if (workerStatusEl) {
          workerStatusEl.textContent = 'Disconnected remote Worker URL.';
        }
        toast('Disconnected remote Worker URL.');
      };
    }

    const form = document.getElementById('adminHomeForm');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const val = (id) => (document.getElementById(id)?.value || '').trim();
      const lines = (id) =>
        (document.getElementById(id)?.value || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);

      const coursePrices = {};
      Object.entries(coursePricesMap).forEach(([k, v]) => {
        const kSlug = courseSlug(k);
        if (!coursesList.some((c) => courseSlug(c) === kSlug)) {
          coursePrices[k] = parsePriceInput(v);
        }
      });
      form.querySelectorAll('[data-cfg-course-price]').forEach((inp) => {
        const cname = inp.getAttribute('data-cfg-course-price');
        if (cname) {
          coursePrices[cname] = parsePriceInput(inp.value);
        }
      });

      const prevLessonPrice = getDefaultLessonPriceAdmin();
      const prevPracticePrice = getDefaultPracticePriceAdmin();
      const lessonPrice = parsePriceInput(val('cfgDefaultLessonPrice'), prevLessonPrice);
      const practicePrice = parsePriceInput(val('cfgDefaultPracticePrice'), prevPracticePrice);

      const coursePracticePrices = {};
      Object.entries(coursePracticePricesMap).forEach(([k, v]) => {
        coursePracticePrices[k] = parsePriceInput(v);
      });
      form.querySelectorAll('[data-cfg-course-practice-price]').forEach((inp) => {
        const cname = inp.getAttribute('data-cfg-course-practice-price');
        if (cname) {
          const fallbackCoursePrac = courseSlug(cname) === 'hsk2' ? 200000 : practicePrice;
          const parsedVal = parsePriceInput(inp.value, fallbackCoursePrac);
          coursePracticePrices[cname] = parsedVal >= 0 ? parsedVal : fallbackCoursePrac;
        }
      });

      const featuredStoryIds = Array.from(form.querySelectorAll('input[name="featStory"]:checked')).map((c) => c.value);
      const featuredReelIds = Array.from(form.querySelectorAll('input[name="featReel"]:checked')).map((c) => c.value);
      const featuredGameIds = Array.from(form.querySelectorAll('input[name="featGame"]:checked')).map((c) => c.value);
      const workerApiBaseUrl = val('cfgWorkerApiBaseUrl').replace(/\/+$/, '');

      try {
        if (window.LinguaBackend) {
          if (workerApiBaseUrl) {
            window.LinguaBackend.setApiBase(workerApiBaseUrl);
          } else {
            window.LinguaBackend.clearApiBase();
          }
          updateBackendBadge();
        }
      } catch (urlErr) {
        toast(urlErr instanceof Error ? urlErr.message : 'Invalid Worker URL.', 'error');
        return;
      }

      const nextPayload = {
        workerApiBaseUrl,
        siteLogoUrl: getMediaInputValue(document.getElementById('cfgSiteLogoUrl')),
        courses: coursesList,
        heroEyebrow: val('cfgHeroEyebrow'),
        heroTitleLine1: val('cfgHeroTitle1'),
        heroTitleHighlight: val('cfgHeroTitleHi'),
        heroSubtitle: val('cfgHeroSubtitle'),
        heroPrimaryCta: val('cfgHeroCta1'),
        heroSecondaryCta: val('cfgHeroCta2'),
        heroBannerUrl: getMediaInputValue(document.getElementById('cfgHeroBannerUrl')),
        storiesLabel: val('cfgStoriesLabel'),
        storiesTitle: val('cfgStoriesTitle'),
        storiesSubtitle: val('cfgStoriesSub'),
        reelsLabel: val('cfgReelsLabel'),
        reelsTitle: val('cfgReelsTitle'),
        reelsSubtitle: val('cfgReelsSub'),
        gamesLabel: val('cfgGamesLabel'),
        gamesTitle: val('cfgGamesTitle'),
        gamesSubtitle: val('cfgGamesSub'),
        lessonsLabel: val('cfgLessonsLabel'),
        lessonsTitle: val('cfgLessonsTitle'),
        lessonsSubtitle: val('cfgLessonsSub'),
        lessonsBadge: val('cfgLessonsBadge'),
        lessonsCardTitle: val('cfgLessonsCardTitle'),
        lessonsCardSubtitle: val('cfgLessonsCardSub'),
        lessonsCardDesc: val('cfgLessonsCardDesc'),
        lessonsBullets: lines('cfgLessonsBullets'),
        lessonsCta: val('cfgLessonsCta'),
        lessonPrice,
        practicePrice,
        coursePrices,
        coursePracticePrices,
        courseIntroVideos: state.siteConfig?.courseIntroVideos || {},
        contactEmail: val('cfgContactEmail'),
        contactPhone: val('cfgContactPhone'),
        contactTelegram: val('cfgContactTelegram') || val('cfgContactPhone'),
        contactViber: val('cfgContactTelegram') || val('cfgContactPhone'),
        footerDescription: String(document.getElementById('cfgFooterDescription')?.value ?? '')
          .replace(/\r\n?/g, '\n')
          .trim()
          .slice(0, 1000),
        footerCopyright: val('cfgFooterCopyright').slice(0, 200),
        featuredStoryIds,
        featuredReelIds,
        featuredGameIds
      };

      try {
        setSyncStatus('Saving…');
        nextPayload.siteLogoUrl = await ensureHostedLogoUrl(nextPayload.siteLogoUrl, 'site-logo.png');
        nextPayload.heroBannerUrl = await ensureHostedLogoUrl(nextPayload.heroBannerUrl, 'hero-banner.png');
        const saved = await window.LinguaAuth.saveSiteConfig(nextPayload);
        state.siteConfig = saved;
        await syncPaidLessonsWithDefaultPrices(
          prevLessonPrice,
          prevPracticePrice,
          lessonPrice,
          practicePrice,
          prevLessonPrice !== lessonPrice || prevPracticePrice !== practicePrice
        );
        if (logoInput) {
          applyMediaInputValue(logoInput, saved.siteLogoUrl || '', 'image');
          syncLogoDualPreview();
        }
        const heroBannerInput = document.getElementById('cfgHeroBannerUrl');
        if (heroBannerInput) {
          applyMediaInputValue(heroBannerInput, saved.heroBannerUrl || '', 'image');
        }
        watchedHomeFields.forEach((fieldId) => {
          const el = document.getElementById(fieldId);
          if (el && el.dataset) el.dataset.userEdited = '';
        });
        refreshFeaturedCountBadges();
        const gh = saved && saved._githubSync;
        const ghErr = String((gh && (gh.error || gh.reason)) || '').trim();
        const unsyncedHomeMedia = Array.isArray(saved && saved._unsyncedMedia) ? saved._unsyncedMedia : [];
        if (gh && gh.ok && unsyncedHomeMedia.length === 0) {
          recordRecentGithubSyncStamp('homepage', saved.updatedAt || new Date().toISOString());
        }
        if (saved && saved._savedLocallyOnly) {
          setSyncStatus('Saved locally (Sign in with Google for Firebase Cloud)');
          toast('Saved in browser storage only — verify Google Admin (syndkyaw@gmail.com) or connect Worker URL so all devices update.', 'info');
        } else if (saved && saved._firebaseSynced && !gh) {
          setSyncStatus('Saved to Firebase Cloud (Live Across All Devices)');
          toast('Homepage & Contact saved to Firebase Cloud! All browsers and devices now see this update (GitHub Excel will mirror automatically when connected).');
        } else if (unsyncedHomeMedia.length > 0) {
          setSyncStatus('Saved to Cloudflare (GitHub media sync pending)');
          showAdminGithubSyncAlert(
            `${unsyncedHomeMedia.length} homepage image(s) saved to Cloudflare only. Click "Sync to GitHub Now" so non-VPN devices display them.`
          );
          toast(`Homepage saved to Cloudflare, but ${unsyncedHomeMedia.length} image(s) still need GitHub sync for non-VPN devices.`, 'info');
        } else if (gh && !gh.ok && !gh.skipped && ghErr) {
          setSyncStatus('Saved to Cloudflare DB');
          if (isGithubTokenPermissionError(ghErr)) {
            showAdminGithubSyncAlert('GitHub backup needs "Contents: Read and write" permission — open Connection tab → How to Fix Token.');
            toast(
              'Homepage & Contact saved live to Cloudflare DB. GitHub backup needs "Contents: Read and write" permission — open Connection tab → How to Fix Token.',
              'info'
            );
          } else {
            showAdminGithubSyncAlert(`Homepage saved to Cloudflare DB, but GitHub sync failed (${ghErr}). Click "Sync to GitHub Now" so non-VPN devices update.`);
            toast(`Homepage & Contact saved live to Cloudflare DB (GitHub sync note: ${ghErr}).`, 'info');
          }
        } else {
          clearAdminGithubSyncAlert();
          setSyncStatus('Saved & Synced to Cloudflare + GitHub');
          toast('Branding logo, Hero banner, Homepage settings, Course prices, Contact Us & Featured items saved to Cloudflare & GitHub.');
        }
      } catch (err) {
        setSyncStatus('Save failed');
        toast(err instanceof Error ? err.message : 'Failed to save homepage settings.', 'error');
      }
    };

    const bindChecklistCount = (inputName, listKey, total) => {
      form.querySelectorAll(`input[name="${inputName}"]`).forEach((cb) => {
        cb.addEventListener('change', () => {
          const checkedCount = form.querySelectorAll(`input[name="${inputName}"]:checked`).length;
          const badge = form.querySelector(`[data-featured-count-badge="${listKey}"]`);
          if (badge) badge.textContent = `${checkedCount} featured of ${total}`;
        });
      });
    };
    bindChecklistCount('featStory', 'featuredStoryIds', stories.length);
    bindChecklistCount('featReel', 'featuredReelIds', reels.length);
    bindChecklistCount('featGame', 'featuredGameIds', games.length);
  }

  function hydrateUntouchedHomepageFormFields(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    const form = document.getElementById('adminHomeForm');
    if (!form || state.activeTab !== 'home') return;

    const defaultFooterDesc =
      '杰德浯玉 — 用短片、故事、词汇和互动游戏，轻松快乐学中文。\nJiede Education — Learn Chinese step by step through short reels, stories, vocabulary, and interactive games.\nJiede Education — တိုတောင်းသော ဗီဒီယိုများ၊ ပုံပြင်များ၊ ဝေါဟာရများနှင့် ဂိမ်းများဖြင့် တရုတ်စာကို လွယ်ကူပျော်ရွှင်စွာ လေ့လာပါ။';
    const defaultFooterCopy = '© 2026 JiedeEdu. All rights reserved. Practical Chinese Learning.';

    const setIfUntouched = (id, nextValue) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (el.dataset && el.dataset.userEdited === 'true') return;
      if (typeof document !== 'undefined' && document.activeElement === el) return;
      const strVal = nextValue == null ? '' : String(nextValue);
      if (el.value !== strVal) {
        el.value = strVal;
      }
    };

    setIfUntouched(
      'cfgFooterDescription',
      typeof cfg.footerDescription === 'string' ? cfg.footerDescription : defaultFooterDesc
    );
    setIfUntouched(
      'cfgFooterCopyright',
      typeof cfg.footerCopyright === 'string' ? cfg.footerCopyright : defaultFooterCopy
    );
    if (typeof cfg.contactEmail === 'string') setIfUntouched('cfgContactEmail', cfg.contactEmail);
    if (typeof cfg.contactPhone === 'string') setIfUntouched('cfgContactPhone', cfg.contactPhone);
    if (typeof cfg.contactTelegram === 'string' || typeof cfg.contactPhone === 'string' || typeof cfg.contactViber === 'string') {
      setIfUntouched('cfgContactTelegram', cfg.contactTelegram || cfg.contactPhone || cfg.contactViber || '');
    }
    if (typeof cfg.heroEyebrow === 'string') setIfUntouched('cfgHeroEyebrow', cfg.heroEyebrow);
    if (typeof cfg.heroTitleLine1 === 'string') setIfUntouched('cfgHeroTitle1', cfg.heroTitleLine1);
    if (typeof cfg.heroTitleHighlight === 'string') setIfUntouched('cfgHeroTitleHi', cfg.heroTitleHighlight);
    if (typeof cfg.heroSubtitle === 'string') setIfUntouched('cfgHeroSubtitle', cfg.heroSubtitle);
    if (typeof cfg.heroPrimaryCta === 'string') setIfUntouched('cfgHeroCta1', cfg.heroPrimaryCta);
    if (typeof cfg.heroSecondaryCta === 'string') setIfUntouched('cfgHeroCta2', cfg.heroSecondaryCta);
    if (typeof cfg.lessonPrice === 'number' && Number.isFinite(cfg.lessonPrice)) {
      setIfUntouched('cfgDefaultLessonPrice', Number(cfg.lessonPrice).toLocaleString());
    }
    if (typeof cfg.practicePrice === 'number' && Number.isFinite(cfg.practicePrice)) {
      setIfUntouched('cfgDefaultPracticePrice', Number(cfg.practicePrice).toLocaleString());
    }
  }

  function refreshFeaturedCountBadges() {
    const cfg = state.siteConfig || {};
    const storiesTotal = (state.storiesData.Lessons || []).length;
    const reelsTotal = (state.reelsData.Videos || []).length;
    const gamesTotal = (state.lessonsData.Games || []).length;
    const map = {
      featuredStoryIds: { count: Array.isArray(cfg.featuredStoryIds) ? cfg.featuredStoryIds.length : 0, total: storiesTotal },
      featuredReelIds: { count: Array.isArray(cfg.featuredReelIds) ? cfg.featuredReelIds.length : 0, total: reelsTotal },
      featuredGameIds: { count: Array.isArray(cfg.featuredGameIds) ? cfg.featuredGameIds.length : 0, total: gamesTotal }
    };
    Object.keys(map).forEach((key) => {
      document.querySelectorAll(`[data-featured-count-badge="${key}"]`).forEach((el) => {
        if (el.closest('#adminHomeForm')) {
          el.textContent = `${map[key].count} featured of ${map[key].total}`;
        } else {
          el.textContent = `${map[key].count} Featured on Home`;
        }
      });
    });
  }

  // --- Shared Featured Toggle Helper (Serialized per-list queue to prevent race overwrites) ---
  const featuredMutationQueue = {};

  function toggleFeaturedId(listKey, itemId, checked, checkboxEl = null) {
    const cleanId = String(itemId || '').trim();
    if (!cleanId) return Promise.resolve();

    const prevTask = featuredMutationQueue[listKey] || Promise.resolve();
    const nextTask = prevTask
      .catch(() => {})
      .then(async () => {
        const cfg = state.siteConfig || (window.LinguaAuth?.getSiteConfig?.() || {});
        const current = Array.isArray(cfg[listKey]) ? [...cfg[listKey]] : [];
        const deduped = [];
        const seen = new Set();
        for (const id of current) {
          const k = String(id || '').trim().toLowerCase();
          if (!k || seen.has(k)) continue;
          seen.add(k);
          deduped.push(String(id).trim());
        }

        let next;
        if (checked) {
          next = seen.has(cleanId.toLowerCase()) ? deduped : [...deduped, cleanId];
        } else {
          next = deduped.filter((x) => !isSameId(x, cleanId));
        }

        try {
          setSyncStatus('Updating featured…');
          const saved = await window.LinguaAuth.saveSiteConfig({ [listKey]: next });
          state.siteConfig = saved;
          refreshFeaturedCountBadges();

          let inactiveWarning = '';
          if (checked && listKey === 'featuredReelIds') {
            const reel = (state.reelsData.Videos || []).find((r) => isSameId(r.id, cleanId));
            if (reel && String(reel.status || 'active').toLowerCase() === 'inactive') {
              inactiveWarning = ' (Note: this Reel is currently Inactive — set it Active to show on Homepage.)';
            }
          } else if (checked && listKey === 'featuredGameIds') {
            const game = (state.lessonsData.Games || []).find((g) => isSameId(g.id, cleanId));
            if (game && !isGameActiveFlag(game.active)) {
              inactiveWarning = ' (Note: this Game is currently Hidden — set it Active to show on Homepage.)';
            }
          }

          if (saved && saved._savedLocallyOnly) {
            setSyncStatus('Saved locally (Static Host)');
            toast(
              (checked ? `Pinned "${cleanId}" locally` : `Removed "${cleanId}" locally`) +
                ' — connect Worker URL or Export site-config.json to update visitors.' +
                inactiveWarning,
              'info'
            );
          } else if (inactiveWarning) {
            setSyncStatus('Synced (Item inactive)');
            toast(`Pinned "${cleanId}"${inactiveWarning}`, 'info');
          } else {
            setSyncStatus('Synced');
            toast(checked ? `Pinned "${cleanId}" to Homepage (${next.length} featured).` : `Removed "${cleanId}" from Homepage (${next.length} featured).`);
          }
        } catch (err) {
          if (checkboxEl && typeof checkboxEl.checked === 'boolean') {
            checkboxEl.checked = !checked;
          }
          setSyncStatus('Update error');
          toast(err instanceof Error ? err.message : 'Could not update featured state.', 'error');
        }
      });

    featuredMutationQueue[listKey] = nextTask;
    return nextTask;
  }

  // --- Shared Fill-in-Blank Multi-Slot Helpers (Exercises Modal & Writing Editor) ---
  const ADMIN_FILL_BLANK_RE = /(\(\s*\)|（\s*）|\[\s*(?:blank)?\s*\]|_{2,}|＿{2,})/gi;

  function countAdminFillBlanks(questionText) {
    const m = String(questionText || '').match(ADMIN_FILL_BLANK_RE);
    return m ? m.length : 0;
  }

  function splitAdminAnswerSlots(rawAnswer, slotCount) {
    const count = Math.max(1, Number(slotCount) || 1);
    const raw = String(rawAnswer || '').trim();
    let parts = [];
    if (count > 1) {
      if (raw.includes(';;')) {
        parts = raw.split(';;');
      } else if (/[;；]/.test(raw)) {
        parts = raw.split(/[;；]/);
      } else {
        parts = [raw];
      }
    } else {
      parts = [raw];
    }
    const out = [];
    for (let i = 0; i < count; i++) {
      out.push(String(parts[i] || '').trim());
    }
    return out;
  }

  function joinAdminAnswerSlots(slots) {
    const arr = Array.isArray(slots) ? slots.map((s) => String(s || '').trim()) : [];
    if (arr.length <= 1) return arr[0] || '';
    return arr.join(';;');
  }

  function renderAdminBlankAnswerInputsHTML({ prefixAttr, itemIndex, questionText, rawAnswer }) {
    const detected = countAdminFillBlanks(questionText);
    const slotCount = Math.max(1, detected);
    const slots = splitAdminAnswerSlots(rawAnswer, slotCount);
    const badgeNote =
      detected > 1
        ? `${detected} blanks detected — enter accepted Chinese answer(s) per blank (separate alternate answers with |)`
        : detected === 1
        ? '1 blank detected — enter accepted Chinese answer(s) (separate alternate answers with |)'
        : 'Add ____ or ( ) in the Chinese sentence above to place inline blanks (separate alternate answers with |)';
    return `
      <div style="display:flex; flex-direction:column; gap:6px;">
        <div style="font-size:0.74rem; font-weight:700; color:#475569;">
          Accepted Chinese Answer(s) · <span style="font-weight:500; color:#64748b;">${escapeHTML(badgeNote)}</span>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(190px, 1fr)); gap:8px;">
          ${slots
            .map(
              (val, bIdx) => `
            <div>
              ${
                slotCount > 1
                  ? `<label style="display:block; font-size:0.72rem; font-weight:700; color:#c2410c; margin-bottom:2px;">Blank ${bIdx + 1} Answer(s)</label>`
                  : ''
              }
              <input
                type="text"
                class="admin-input"
                placeholder="${bIdx === 0 ? 'e.g. 去旅游|去旅行' : 'e.g. 做饭|做晚饭'}"
                ${prefixAttr}="${itemIndex}:${bIdx}"
                value="${escapeHTML(val)}"
              />
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  // --- Reusable Exercise Spreadsheet Importer Modal ---
  function openExerciseSpreadsheetModal(target = 'lessons', presetLessonId = '', initialTab = 'reading') {
    try {
      const isStories = target === 'stories';
      const dataObj = isStories ? (state.storiesData || {}) : (state.lessonsData || {});
      const safeClone = typeof cloneArray === 'function' ? cloneArray : (arr) => (Array.isArray(arr) ? arr.slice() : []);
      const firstNonEmptyEx = (...vals) => {
        for (let i = 0; i < vals.length; i++) {
          const v = vals[i];
          if (v === undefined || v === null) continue;
          const s = String(v).trim();
          if (s !== '') return s;
        }
        return '';
      };

      const isTextOnlyExType = (t) => {
        const v = String(t || '').trim().toLowerCase();
        return (
          v === 'listening' ||
          v === 'multiple-choice' ||
          v === 'shared-text-match' ||
          v === 'fill-blank' ||
          v === 'pinyin-write' ||
          v === 'write-hanzi'
        );
      };

      const isSharedBankExType = (t) => {
        const v = String(t || '').trim().toLowerCase();
        return v === 'shared-image-match' || v === 'shared-text-match' || v === 'listening-shared-image';
      };

      const normalizeAdminExerciseItem = (r, idx = 0) => {
        const type = (firstNonEmptyEx(r.type, r.Type) || 'multiple-choice').toLowerCase();
        const isTextOnly = isTextOnlyExType(type);
        const isSharedBank = isSharedBankExType(type);
        return {
          lessonId: firstNonEmptyEx(r.lessonId, r.lesson_id, r.LessonId, r['Lesson ID']),
          order: Number(r.order || r.order_num || r.Order) || idx + 1,
          type,
          groupId: isSharedBank ? firstNonEmptyEx(r.groupId, r.group_id, r.GroupId) : '',
          groupTitle: isSharedBank ? firstNonEmptyEx(r.groupTitle, r.group_title, r.GroupTitle) : '',
          pinyin: firstNonEmptyEx(r.pinyin, r.Pinyin, r.pinyinHint, r.pinyin_hint),
          question: firstNonEmptyEx(r.question, r.Question),
          imageUrl: firstNonEmptyEx(r.imageUrl, r.image_url, r.ImageUrl, r['Image URL'], r.questionImage, r.question_image),
          videoUrl: firstNonEmptyEx(r.videoUrl, r.video_url, r.VideoUrl, r.video),
          audioUrl: firstNonEmptyEx(r.audioUrl, r.audio_url, r.AudioUrl, r.audio),
          audioText: firstNonEmptyEx(
            r.audioText,
            r.audio_text,
            r.AudioText,
            r.listeningSentence,
            r.listening_sentence,
            r.audioSentence,
            r['Audio Sentence'],
            r['Listening Sentence']
          ),
          audioVoice: (() => {
            const rawV = firstNonEmptyEx(r.audioVoice, r.audio_voice, r.AudioVoice).toLowerCase();
            return rawV === 'male' ? 'male' : rawV === 'female' ? 'female' : '';
          })(),
          optionA: firstNonEmptyEx(r.optionA, r.OptionA, r['Option A'], r.option_a),
          optionB: firstNonEmptyEx(r.optionB, r.OptionB, r['Option B'], r.option_b),
          optionC: firstNonEmptyEx(r.optionC, r.OptionC, r['Option C'], r.option_c),
          optionD: firstNonEmptyEx(r.optionD, r.OptionD, r['Option D'], r.option_d),
          optionE: firstNonEmptyEx(r.optionE, r.OptionE, r['Option E'], r.option_e),
          optionAImage: isTextOnly ? '' : firstNonEmptyEx(r.optionAImage, r.OptionAImage, r['Option A Image'], r.option_a_image),
          optionBImage: isTextOnly ? '' : firstNonEmptyEx(r.optionBImage, r.OptionBImage, r['Option B Image'], r.option_b_image),
          optionCImage: isTextOnly ? '' : firstNonEmptyEx(r.optionCImage, r.OptionCImage, r['Option C Image'], r.option_c_image),
          optionDImage: isTextOnly ? '' : firstNonEmptyEx(r.optionDImage, r.OptionDImage, r['Option D Image'], r.option_d_image),
          optionEImage: isTextOnly ? '' : firstNonEmptyEx(r.optionEImage, r.OptionEImage, r['Option E Image'], r.option_e_image),
          answer: firstNonEmptyEx(r.answer, r.Answer, r.correct, r.correctAnswer),
          explanation: firstNonEmptyEx(r.explanation, r.Explanation)
        };
      };

      const prepareCleanedExercises = (rawList, { strictValidate = false } = {}) => {
        const cleaned = (rawList || [])
          .map((r, i) => normalizeAdminExerciseItem(r, i))
          .filter(
            (r) =>
              r.question ||
              r.pinyin ||
              r.imageUrl ||
              r.videoUrl ||
              r.audioUrl ||
              r.audioText ||
              r.optionAImage ||
              r.optionBImage ||
              r.optionCImage ||
              r.optionDImage ||
              r.optionEImage
          );

        // Propagate shared-bank options across sibling rows sharing (lessonId, bankKind, groupId)
        // Text-only banks (shared-text-match or text-only shared banks) never mix with or inherit images from image banks.
        const getSharedSyncKind = (ex) => {
          const t = String(ex.type || '').trim().toLowerCase();
          if (t === 'listening-shared-image') return 'listening-image';
          if (t === 'shared-text-match') return 'shared-text';
          const hasImg = ['A', 'B', 'C', 'D', 'E'].some((L) => Boolean(ex[`option${L}Image`]));
          const hasText = ['A', 'B', 'C', 'D', 'E'].some((L) => Boolean(ex[`option${L}`]));
          if (!hasImg && hasText) return 'shared-text';
          return 'shared-image';
        };
        const sharedMap = new Map();
        cleaned.forEach((ex) => {
          if (isTextOnlyExType(ex.type)) {
            ['A', 'B', 'C', 'D', 'E'].forEach((L) => {
              ex[`option${L}Image`] = '';
            });
          }
          if (!isSharedBankExType(ex.type)) {
            ex.groupId = '';
            ex.groupTitle = '';
          }
          if (
            (ex.type === 'shared-image-match' ||
              ex.type === 'shared-text-match' ||
              ex.type === 'listening-shared-image') &&
            ex.groupId
          ) {
            const syncKind = getSharedSyncKind(ex);
            const key = `${ex.lessonId.toLowerCase()}::${syncKind}::${ex.groupId.toLowerCase()}`;
            if (!sharedMap.has(key)) sharedMap.set(key, {});
            const shared = sharedMap.get(key);
            ['A', 'B', 'C', 'D', 'E'].forEach((L) => {
              if (!shared[`option${L}`] && ex[`option${L}`]) shared[`option${L}`] = ex[`option${L}`];
              if (syncKind !== 'shared-text' && !shared[`option${L}Image`] && ex[`option${L}Image`]) {
                shared[`option${L}Image`] = ex[`option${L}Image`];
              }
            });
          }
        });
        cleaned.forEach((ex) => {
          if (
            (ex.type === 'shared-image-match' ||
              ex.type === 'shared-text-match' ||
              ex.type === 'listening-shared-image') &&
            ex.groupId
          ) {
            const syncKind = getSharedSyncKind(ex);
            const key = `${ex.lessonId.toLowerCase()}::${syncKind}::${ex.groupId.toLowerCase()}`;
            const shared = sharedMap.get(key);
            if (!shared) return;
            ['A', 'B', 'C', 'D', 'E'].forEach((L) => {
              if (!ex[`option${L}`] && shared[`option${L}`]) ex[`option${L}`] = shared[`option${L}`];
              if (syncKind !== 'shared-text' && !ex[`option${L}Image`] && shared[`option${L}Image`]) {
                ex[`option${L}Image`] = shared[`option${L}Image`];
              }
            });
          }
        });

        // Auto-sequence per-lesson order when all rows for a lesson share duplicate/missing order values
        const byLesson = new Map();
        cleaned.forEach((ex) => {
          const k = ex.lessonId.toLowerCase();
          if (!byLesson.has(k)) byLesson.set(k, []);
          byLesson.get(k).push(ex);
        });
        byLesson.forEach((list) => {
          const uniq = new Set(list.map((x) => Number(x.order) || 0).filter((n) => n > 0));
          const hasInvalid = list.some((x) => !Number.isFinite(Number(x.order)) || Number(x.order) <= 0);
          if (hasInvalid || (list.length > 1 && uniq.size <= 1)) {
            list.forEach((x, idx) => {
              x.order = idx + 1;
            });
          }
        });

        if (strictValidate) {
          for (let i = 0; i < cleaned.length; i++) {
            const ex = cleaned[i];
            const isFill = ex.type === 'fill-blank' || ex.type === 'pinyin-write' || ex.type === 'write-hanzi';
            if (isFill) continue;
            const hasAnyOption = ['A', 'B', 'C', 'D', 'E'].some(
              (L) => Boolean(ex[`option${L}`]) || Boolean(ex[`option${L}Image`])
            );
            if (!hasAnyOption) {
              throw new Error(
                `Exercise #${ex.order} (${ex.lessonId || 'unknown lesson'}) is "${ex.type}" but has no Option A–E text or images. Add at least one option or switch its type to "Write Chinese / Fill Blank" before saving.`
              );
            }
          }
        }

        return cleaned;
      };

      const allExercises = safeClone(dataObj.Exercises || []).map((r, i) => normalizeAdminExerciseItem(r, i));
      const lessonsList = safeClone(dataObj.Lessons || []);

      state.editingExercisesTarget = target;
      state.editingExercisesLessonId = presetLessonId || (lessonsList[0] ? lessonsList[0].id : '');
      state.editingExercisesList = allExercises;
      initAudioBaseline(state.editingExercisesList, {
        getText: computeExerciseSpokenTrackerText,
        audioKey: 'audioUrl'
      });
      const normalizedInitTab = String(initialTab || '').trim().toLowerCase();
      const lockedTab =
        normalizedInitTab === 'listening' || normalizedInitTab === 'reading' ? normalizedInitTab : '';
      let activeExEditorTab = lockedTab || 'reading';

      const modalHeading =
        lockedTab === 'listening'
          ? `🎧 Listening Exercise Editor &amp; Importer (${String(target || 'lessons').toUpperCase()})`
          : lockedTab === 'reading'
          ? `📖 Reading Exercise Editor &amp; Importer (${String(target || 'lessons').toUpperCase()})`
          : `Interactive Exercise Editor &amp; Importer (${String(target || 'lessons').toUpperCase()})`;
      const modalSubheading =
        lockedTab === 'listening'
          ? 'Add Top Images (A–E) once at the top with listening questions below, or create text-choice listening questions. Reading exercises remain untouched.'
          : lockedTab === 'reading'
          ? 'View, edit, add, or delete reading exercises for lessons. Listening exercises remain untouched.'
          : 'View, edit, add, or delete quiz exercises for lessons. Use Excel import/export as an optional helper.';

      openModal(`
        <div class="admin-panel-head" style="margin-bottom:14px;">
          <div>
            <h2>${modalHeading}</h2>
            <p>${modalSubheading}</p>
          </div>
          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exCloseModalBtn">✕</button>
        </div>

        <div id="exEditorContent"></div>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px; border-top:1px solid #e2e8f0; padding-top:14px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="exCancelBtn">Cancel</button>
          <button type="button" class="admin-btn admin-btn-primary" id="exCommitBtn">💾 Save All Exercises</button>
        </div>
      `);

      const isListeningExType = (t) => {
        const v = String(t || '').trim().toLowerCase();
        return v === 'listening' || v === 'listening-shared-image' || v === 'listening-image-choice';
      };

      const isWritingExType = (t) => {
        const v = String(t || '').trim().toLowerCase();
        return v === 'pinyin-write' || v === 'write-hanzi' || v === 'component-match';
      };

      const isReadingExType = (t) => {
        const v = String(t || '').trim().toLowerCase();
        return !isListeningExType(v) && !isWritingExType(v);
      };

      const normalizeMediaBaseSig = (url) => {
        const s = String(url || '').trim();
        if (!s) return '';
        const file = s.split('?')[0].split('/').pop() || s;
        return file.replace(/-[a-z0-9]{6,10}-[a-z0-9]{4}(?=\.[a-z0-9]+$)/i, '').toLowerCase();
      };

      const getSharedImageSig = (ex) => {
        return ['A', 'B', 'C', 'D', 'E']
          .map((L) => normalizeMediaBaseSig(ex[`option${L}Image`]))
          .filter(Boolean)
          .join('|');
      };

      // UI-only maps keep exercise video mode & stashed values completely off persisted row objects
      const exVideoModeMap = new WeakMap();
      const exVideoUploadStashMap = new WeakMap();
      const exVideoLinkStashMap = new WeakMap();

      const getExVideoMode = (ex) => {
        if (!ex || typeof ex !== 'object') return 'upload';
        if (exVideoModeMap.has(ex)) return exVideoModeMap.get(ex);
        const raw = String(ex.videoUrl || ex.video_url || ex.video || '').trim();
        const parsed = parseAdminVideoSource(raw);
        const mode = raw && parsed.isExternal ? 'link' : 'upload';
        exVideoModeMap.set(ex, mode);
        return mode;
      };

      const renderExVideoPreviewInnerHTML = (rawVal) => {
        const clean = String(rawVal || '').trim();
        if (!clean) return '';
        const parsed = parseAdminVideoSource(clean);
        if (parsed.isEmbed && parsed.embedUrl) {
          return `
            <div class="lp-video-fs-host" style="margin-top:4px; border-radius:8px; overflow:hidden; background:#0f172a; border:1px solid #cbd5e1;">
              <iframe src="${escapeHTML(parsed.embedUrl)}" title="${escapeHTML(parsed.label)} Preview" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen loading="lazy" style="width:100%; aspect-ratio:16/9; max-height:170px; display:block; border:0; background:#000000;"></iframe>
              <div class="lp-video-fs-inline-bar" style="padding:4px 8px; display:flex; align-items:center; justify-content:space-between; gap:8px;">
                <span class="admin-media-provider-badge is-${escapeHTML(parsed.provider)}">${escapeHTML(parsed.label)}</span>
                <button type="button" class="lp-video-fs-inline-btn" data-lp-video-fs data-lp-video-title="Exercise Video Preview" style="min-height:28px; padding:3px 10px; font-size:0.74rem;">⛶ Fullscreen</button>
              </div>
            </div>
          `;
        }
        const streamSrc = parsed.isExternal && parsed.streamUrl ? parsed.streamUrl : assetUrl(clean);
        return `
          <div class="lp-video-fs-host" style="margin-top:4px; border-radius:8px; overflow:hidden; background:#0f172a;">
            <video src="${escapeHTML(streamSrc)}" data-lp-media-raw="${escapeHTML(clean)}" muted playsinline controls preload="metadata" style="max-height:150px; width:100%; display:block; background:#0f172a;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw'))) return;"></video>
            <div class="lp-video-fs-inline-bar" style="padding:4px 8px; display:flex; align-items:center; justify-content:space-between; gap:8px;">
              ${
                parsed.isExternal
                  ? `<span class="admin-media-provider-badge is-${escapeHTML(parsed.provider)}">${escapeHTML(parsed.label)}</span>`
                  : '<span></span>'
              }
              <button type="button" class="lp-video-fs-inline-btn" data-lp-video-fs data-lp-video-title="Exercise Video Preview" style="min-height:28px; padding:3px 10px; font-size:0.74rem;">⛶ Fullscreen</button>
            </div>
          </div>
        `;
      };

      const renderExVideoPickerHTML = (ex, gIdx, compact) => {
        const videoVal = String(ex.videoUrl || ex.video_url || ex.video || '').trim();
        const mode = getExVideoMode(ex);
        const uploadPh = compact ? 'assets/video/... (optional)' : 'assets/video/... (click Upload or Browse)';
        const linkPh = 'https://youtube.com/..., drive.google.com/..., gs://..., or .mp4 URL';
        return `
          <div data-ex-video-picker="${gIdx}">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
              <label style="display:block; font-size:${compact ? '0.72rem' : '0.74rem'}; font-weight:700; color:${compact ? '#64748b' : '#475569'}; margin:0;">Optional Exercise Video (Upload or Link)</label>
              <div class="admin-video-mode-tabs" role="tablist" aria-label="Exercise video source type">
                <button type="button" class="admin-video-mode-tab ${mode === 'upload' ? 'is-active' : ''}" data-ex-video-mode="${gIdx}:upload" role="tab" aria-selected="${mode === 'upload'}">Upload File</button>
                <button type="button" class="admin-video-mode-tab ${mode === 'link' ? 'is-active' : ''}" data-ex-video-mode="${gIdx}:link" role="tab" aria-selected="${mode === 'link'}">Paste Link</button>
              </div>
            </div>
            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
              <input type="text" class="admin-input" style="font-size:${compact ? '0.78rem' : '0.8rem'}; flex:1; min-width:160px;" placeholder="${escapeHTML(mode === 'link' ? linkPh : uploadPh)}" data-ex-field="${gIdx}:videoUrl" value="${escapeHTML(videoVal)}" />
              <label class="admin-btn admin-btn-secondary admin-btn-sm" ${mode === 'link' ? 'hidden' : ''} style="margin:0; cursor:pointer; white-space:nowrap;">
                <span>Upload</span>
                <input type="file" accept="video/*" data-ex-upload="${gIdx}:videoUrl" hidden />
              </label>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-video-browse="${gIdx}" ${mode === 'link' ? 'hidden' : ''} style="white-space:nowrap;">Browse</button>
              ${
                videoVal
                  ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-clear-img="${gIdx}:videoUrl" title="Clear video" style="white-space:nowrap; color:#b91c1c;">Clear</button>`
                  : ''
              }
            </div>
            <div style="font-size:0.71rem; color:#64748b; margin-top:3px;">
              ${
                mode === 'link'
                  ? 'Supports YouTube, Google Drive share links, Google Cloud Storage (gs:// or storage.googleapis.com), or direct .mp4/.webm URLs.'
                  : 'Upload MP4 / WebM up to 100 MB or browse existing files.'
              }
            </div>
            <div class="admin-media-library" data-ex-video-lib="${gIdx}" hidden style="margin-top:6px;"></div>
            ${
              compact
                ? ''
                : `<div class="admin-media-progress" data-ex-progress="${gIdx}" hidden style="margin-top:6px;">
                     <div class="admin-media-progress-head">
                       <span class="admin-media-progress-label">Uploading…</span>
                       <span class="admin-media-progress-pct">0%</span>
                     </div>
                     <div class="admin-media-progress-track">
                       <div class="admin-media-progress-fill" style="width:0%;"></div>
                     </div>
                   </div>`
            }
            <div data-ex-video-preview="${gIdx}">
              ${renderExVideoPreviewInnerHTML(videoVal)}
            </div>
          </div>
        `;
      };

      const renderEditorBody = () => {
        const activeLessonId = state.editingExercisesLessonId;
        const lessonExercises = (state.editingExercisesList || []).filter(
          (e) => !activeLessonId || isSameId(e.lessonId, activeLessonId)
        );
        const readingExercises = lessonExercises.filter((e) => isReadingExType(e.type));
        const listeningExercises = lessonExercises.filter((e) => isListeningExType(e.type));
        const writingExercises = lessonExercises.filter((e) => isWritingExType(e.type));
        const filtered =
          activeExEditorTab === 'listening'
            ? listeningExercises
            : activeExEditorTab === 'writing'
            ? writingExercises
            : readingExercises;

        const container = document.getElementById('exEditorContent');
        if (!container) return;

        const renderTypeSelectOptionsHTML = (qType) => {
          const isListeningSharedImg = qType === 'listening-shared-image';
          const isListeningImgChoice = qType === 'listening-image-choice';
          const isListeningText = qType === 'listening';
          const listeningImgOptHTML = !isStories
            ? `<option value="listening-image-choice" ${isListeningImgChoice ? 'selected' : ''}>Listening: Question + Audio Line + Image Options (A–E)</option>`
            : '';
          if (lockedTab === 'listening' || (activeExEditorTab === 'listening' && isListeningExType(qType))) {
            return `
              <option value="listening-shared-image" ${isListeningSharedImg ? 'selected' : ''}>Listening: Top Uploaded Images (A–E) + Listening Questions Below</option>
              ${listeningImgOptHTML}
              <option value="listening" ${isListeningText ? 'selected' : ''}>Listening: Question + Audio Line + Text Options (A–E)</option>
            `;
          }
          if (activeExEditorTab === 'writing' || isWritingExType(qType)) {
            return `
              <option value="pinyin-write" ${qType === 'pinyin-write' || qType === 'write-hanzi' ? 'selected' : ''}>Writing: Fill in Blank</option>
              <option value="component-match" ${qType === 'component-match' ? 'selected' : ''}>Writing: Component Assembly</option>
            `;
          }
          if (lockedTab === 'reading' || activeExEditorTab === 'reading') {
            return `
              <option value="multiple-choice" ${qType === 'multiple-choice' ? 'selected' : ''}>Reading: Multiple Choice (Text)</option>
              <option value="image-choice" ${qType === 'image-choice' ? 'selected' : ''}>Reading: Image Choice (Per Question)</option>
              <option value="shared-image-match" ${qType === 'shared-image-match' ? 'selected' : ''}>Reading: Shared Top Bank (Images or Text)</option>
              <option value="shared-text-match" ${qType === 'shared-text-match' ? 'selected' : ''}>Reading: Shared Top Text Bank (Words / Sentences)</option>
              <option value="fill-blank" ${qType === 'fill-blank' ? 'selected' : ''}>Reading: Fill in Blank</option>
            `;
          }
          return `
            <option value="multiple-choice" ${qType === 'multiple-choice' ? 'selected' : ''}>Reading: Multiple Choice (Text)</option>
            <option value="image-choice" ${qType === 'image-choice' ? 'selected' : ''}>Reading: Image Choice (Per Question)</option>
            <option value="shared-image-match" ${qType === 'shared-image-match' ? 'selected' : ''}>Reading: Shared Top Bank (Images or Text)</option>
            <option value="shared-text-match" ${qType === 'shared-text-match' ? 'selected' : ''}>Reading: Shared Top Text Bank (Words / Sentences)</option>
            <option value="fill-blank" ${qType === 'fill-blank' ? 'selected' : ''}>Reading: Fill in Blank</option>
            <option value="pinyin-write" ${qType === 'pinyin-write' || qType === 'write-hanzi' ? 'selected' : ''}>Writing: Fill in Blank</option>
            <option value="component-match" ${qType === 'component-match' ? 'selected' : ''}>Writing: Component Assembly</option>
          `;
        };

        const renderOptionCardHTML = (ex, attrPrefix, dataAttrName, letter, showImageControls) => {
          const optKey = `option${letter}`;
          const imgKey = `option${letter}Image`;
          const imgVal = String(ex[imgKey] || '').trim();
          const resolvedImg = imgVal ? assetUrl(imgVal) : '';
          const isGroupField = dataAttrName === 'data-ex-group-field';
          return `
            <div style="background:#ffffff; border:1px solid #e2e8f0; border-radius:8px; padding:8px; display:flex; flex-direction:column; gap:6px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                <strong style="font-size:0.78rem; color:#334155;">Option ${letter}</strong>
                ${
                  showImageControls && resolvedImg
                    ? `<div style="display:flex; align-items:center; gap:6px;">
                         <img src="${escapeHTML(resolvedImg)}" data-lp-media-raw="${escapeHTML(imgVal)}" alt="Option ${letter}" style="width:44px; height:32px; object-fit:cover; border-radius:4px; border:1px solid #cbd5e1;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw'))) return; this.style.display='none';" />
                       </div>`
                    : ''
                }
              </div>
              <input type="text" class="admin-input" placeholder="Caption / Option ${letter} text ${showImageControls ? '(optional)' : ''}" ${dataAttrName}="${escapeHTML(attrPrefix)}:${optKey}" value="${escapeHTML(
            ex[optKey] || ''
          )}" />
              ${
                showImageControls
                  ? `
                <div style="display:flex; gap:6px; align-items:center;">
                  <input type="text" class="admin-input" style="font-size:0.78rem;" placeholder="Image URL or assets/..." ${dataAttrName}="${escapeHTML(attrPrefix)}:${imgKey}" value="${escapeHTML(
                      imgVal
                    )}" />
                  <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; white-space:nowrap;">
                    <span>Upload</span>
                    <input type="file" accept="image/*" ${isGroupField ? 'data-ex-group-upload' : 'data-ex-upload'}="${escapeHTML(attrPrefix)}:${imgKey}" hidden />
                  </label>
                  ${
                    imgVal
                      ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" ${isGroupField ? 'data-ex-group-clear-img' : 'data-ex-clear-img'}="${escapeHTML(attrPrefix)}:${imgKey}" title="Remove Option ${letter} image" style="white-space:nowrap; color:#b91c1c;">Remove Image</button>`
                      : ''
                  }
                </div>
              `
                  : ''
              }
            </div>
          `;
        };

        // Group listening-shared-image rows so Top Images (A-E) upload once at the top and all listening questions render underneath
        const renderEntries = [];
        const listeningGroupMap = new Map();
        const listeningGroupList = [];
        filtered.forEach((ex, idx) => {
          const globalIndex = state.editingExercisesList.indexOf(ex);
          const qType = String(ex.type || 'multiple-choice').trim().toLowerCase();
          if (qType === 'listening-shared-image') {
            const lessonKey = String(ex.lessonId || activeLessonId || '').trim().toLowerCase();
            const rawGid = String(ex.groupId || '').trim() || 'listen-part-1';
            const explicitKey = `${lessonKey}::${rawGid.toLowerCase()}`;
            const imgSig = getSharedImageSig(ex);
            let groupObj = listeningGroupMap.get(explicitKey);
            if (!groupObj && imgSig) {
              const prevEntry = renderEntries[renderEntries.length - 1];
              if (
                prevEntry &&
                prevEntry.kind === 'listening-group' &&
                prevEntry.lessonKey === lessonKey &&
                prevEntry.imgSig === imgSig
              ) {
                groupObj = prevEntry;
                ex.groupId = groupObj.groupId;
                listeningGroupMap.set(explicitKey, groupObj);
              }
            }
            if (!groupObj) {
              groupObj = {
                kind: 'listening-group',
                key: `lgrp_${listeningGroupList.length}`,
                lessonKey,
                lessonId: ex.lessonId || activeLessonId || '',
                groupId: rawGid,
                imgSig,
                members: []
              };
              listeningGroupMap.set(explicitKey, groupObj);
              listeningGroupList.push(groupObj);
              renderEntries.push(groupObj);
            }
            groupObj.members.push({ ex, globalIndex, filteredIdx: idx });
          } else {
            renderEntries.push({ kind: 'single', ex, globalIndex, filteredIdx: idx });
          }
        });

        const renderListeningGroupCardHTML = (groupObj) => {
          const firstMember = groupObj.members[0];
          const repEx = firstMember.ex;
          const groupKey = groupObj.key;
          const memberGlobalIndices = groupObj.members.map((m) => m.globalIndex);
          const groupTitleVal =
            groupObj.members.map((m) => String(m.ex.groupTitle || '').trim()).find(Boolean) || '';
          const effectiveGroupId = String(repEx.groupId || groupObj.groupId || 'listen-part-1').trim();
          const minOrder = groupObj.members[0].ex.order || groupObj.members[0].filteredIdx + 1;
          const maxOrder =
            groupObj.members[groupObj.members.length - 1].ex.order ||
            groupObj.members[groupObj.members.length - 1].filteredIdx + 1;
          const rangeLabel =
            groupObj.members.length > 1 ? `Questions #${minOrder}–#${maxOrder}` : `Question #${minOrder}`;
          const hasAnyGroupImg = ['A', 'B', 'C', 'D', 'E'].some((L) => Boolean(String(repEx[`option${L}Image`] || '').trim()));

          return `
            <div style="background:#f8fafc; border:1.5px solid #fb923c; border-radius:12px; padding:14px; display:flex; flex-direction:column; gap:12px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; border-bottom:1px solid #e2e8f0; padding-bottom:8px;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <span style="display:inline-flex; align-items:center; gap:5px; padding:4px 10px; border-radius:999px; background:#fff7ed; border:1px solid #fdba74; color:#9a3412; font-size:0.78rem; font-weight:800;">
                    🎧 Top Images Group • ${escapeHTML(rangeLabel)} (${groupObj.members.length} Question${groupObj.members.length === 1 ? '' : 's'})
                  </span>
                  <span style="font-size:0.76rem; color:#64748b;">Images below are uploaded once at the top for all questions in this group.</span>
                </div>
                <div style="display:flex; gap:6px; align-items:center;">
                  ${
                    hasAnyGroupImg
                      ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-group-clear-all-imgs="${escapeHTML(groupKey)}" style="color:#b91c1c;">Clear All Images</button>`
                      : ''
                  }
                  <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-ex-group-add="${escapeHTML(groupKey)}">+ Add Question Below</button>
                  <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-ex-group-del="${escapeHTML(groupKey)}">Delete Group</button>
                </div>
              </div>

              <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:10px 12px; display:flex; flex-direction:column; gap:8px;">
                <div style="display:grid; grid-template-columns:170px 1fr; gap:8px; align-items:center;">
                  <div>
                    <label style="display:block; font-size:0.74rem; font-weight:700; color:#1e40af; margin-bottom:2px;">Group ID *</label>
                    <input type="text" class="admin-input" placeholder="e.g. listen-part-1" data-ex-group-field="${escapeHTML(groupKey)}:groupId" value="${escapeHTML(effectiveGroupId)}" />
                  </div>
                  <div>
                    <label style="display:block; font-size:0.74rem; font-weight:700; color:#1e40af; margin-bottom:2px;">Top Section Instruction (shown once above A–E images)</label>
                    <input type="text" class="admin-input" placeholder="e.g. 第1–3题：听对话，选择最匹配的图片 (Listen and choose the matching picture A–E)." data-ex-group-field="${escapeHTML(groupKey)}:groupTitle" value="${escapeHTML(groupTitleVal)}" />
                  </div>
                </div>
              </div>

              <div style="display:flex; flex-direction:column; gap:6px;">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                  <div style="font-size:0.76rem; font-weight:700; color:#1e40af;">
                    1. Top Uploaded Images (Upload once at the top: A, B, C, D, E — blank slots are hidden)
                  </div>
                </div>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                  ${renderOptionCardHTML(repEx, groupKey, 'data-ex-group-field', 'A', true)}
                  ${renderOptionCardHTML(repEx, groupKey, 'data-ex-group-field', 'B', true)}
                  ${renderOptionCardHTML(repEx, groupKey, 'data-ex-group-field', 'C', true)}
                  ${renderOptionCardHTML(repEx, groupKey, 'data-ex-group-field', 'D', true)}
                  ${renderOptionCardHTML(repEx, groupKey, 'data-ex-group-field', 'E', true)}
                </div>
              </div>

              <div style="display:flex; flex-direction:column; gap:8px; border-top:1px dashed #cbd5e1; padding-top:10px;">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                  <div style="font-size:0.78rem; font-weight:800; color:#9a3412;">
                    2. Listening Questions Below (${groupObj.members.length}) — using the top images A–E above
                  </div>
                </div>

                ${groupObj.members
                  .map((member, qPos) => {
                    const mEx = member.ex;
                    const gIdx = member.globalIndex;
                    const mType = String(mEx.type || 'listening-shared-image').trim().toLowerCase();
                    const audioVal = String(mEx.audioUrl || '').trim();
                    const videoVal = String(mEx.videoUrl || mEx.video_url || mEx.video || '').trim();
                    const audioTextVal = String(
                      mEx.audioText ||
                        mEx.audio_text ||
                        mEx.listeningSentence ||
                        mEx.listening_sentence ||
                        mEx.audioSentence ||
                        ''
                    ).trim();
                    const ansVal = String(mEx.answer || '').trim();
                    const ansUpper = ansVal.toUpperCase();
                    const mAudioVoiceVal = String(mEx.audioVoice || mEx.audio_voice || '').trim().toLowerCase();
                    return `
                      <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:10px; padding:10px 12px; display:flex; flex-direction:column; gap:8px;">
                        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; border-bottom:1px solid #fed7aa; padding-bottom:6px;">
                          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                            <span style="font-size:0.8rem; font-weight:800; color:#9a3412;">Question ${qPos + 1}</span>
                            <label style="font-size:0.76rem; font-weight:700; color:#475569;">#
                              <input type="number" class="admin-input" style="width:56px; display:inline-block; margin-left:3px;" data-ex-field="${gIdx}:order" value="${escapeHTML(mEx.order || member.filteredIdx + 1)}" />
                            </label>
                            <input type="text" class="admin-input" style="width:120px;" placeholder="Lesson ID" data-ex-field="${gIdx}:lessonId" value="${escapeHTML(mEx.lessonId || activeLessonId || '')}" />
                            <select class="admin-select" style="width:270px;" data-ex-type="${gIdx}">
                              ${renderTypeSelectOptionsHTML(mType)}
                            </select>
                          </div>
                          <div style="display:flex; gap:6px; align-items:center;">
                            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-dup="${gIdx}">Duplicate</button>
                            <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-ex-del="${gIdx}">Delete</button>
                          </div>
                        </div>

                        <div>
                          <label style="display:block; font-size:0.75rem; font-weight:700; color:#9a3412; margin-bottom:3px;">Line for Listening (Audio Sentence / Dialogue) *</label>
                          <div style="display:flex; gap:6px; align-items:center;">
                            <input type="text" class="admin-input" placeholder="e.g. 她请我们吃了北京烤鸭。(spoken aloud as listening audio)" data-ex-field="${gIdx}:audioText" value="${escapeHTML(audioTextVal)}" />
                            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-speak="${gIdx}" title="Preview Chinese audio playback" style="white-space:nowrap;">▶ Test Play</button>
                          </div>
                        </div>

                        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                          <div>
                            <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:2px;">Optional Pinyin Line</label>
                            <input type="text" class="admin-input" placeholder="e.g. Tā qǐng wǒmen chīle Běijīng kǎoyā." data-ex-field="${gIdx}:pinyin" value="${escapeHTML(mEx.pinyin || '')}" />
                          </div>
                          <div>
                            <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:2px;">Question Label / Prompt (optional)</label>
                            <input type="text" class="admin-input" placeholder="Leave blank for audio-only row" data-ex-field="${gIdx}:question" value="${escapeHTML(mEx.question || '')}" />
                          </div>
                        </div>

                        <div style="display:grid; grid-template-columns:230px 1fr; gap:8px; align-items:start;">
                          <div>
                            <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:2px;">Correct Answer (A–E) *</label>
                            <div style="display:flex; gap:4px; align-items:center;">
                              <select class="admin-select" style="width:76px;" data-ex-ans-letter="${gIdx}">
                                <option value="">Pick</option>
                                <option value="A" ${ansUpper === 'A' ? 'selected' : ''}>A</option>
                                <option value="B" ${ansUpper === 'B' ? 'selected' : ''}>B</option>
                                <option value="C" ${ansUpper === 'C' ? 'selected' : ''}>C</option>
                                <option value="D" ${ansUpper === 'D' ? 'selected' : ''}>D</option>
                                <option value="E" ${ansUpper === 'E' ? 'selected' : ''}>E</option>
                              </select>
                              <input type="text" class="admin-input" placeholder="e.g. A" data-ex-field="${gIdx}:answer" value="${escapeHTML(ansVal)}" />
                            </div>
                          </div>
                          <div>
                            <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:2px;">Explanation (Shown After Answer Check)</label>
                            <input type="text" class="admin-input" placeholder="Why is this picture the correct answer?" data-ex-field="${gIdx}:explanation" value="${escapeHTML(mEx.explanation || '')}" />
                          </div>
                        </div>

                        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; align-items:start;">
                          <div>
                            <label style="display:block; font-size:0.72rem; font-weight:700; color:#64748b; margin-bottom:2px;">Optional Audio File (e.g. /audio/q01.mp3 or assets/audio/...)</label>
                            <div style="display:flex; gap:6px; align-items:center;">
                              <input type="text" class="admin-input" style="font-size:0.78rem;" placeholder="/audio/q01.mp3 or assets/audio/... (optional)" data-ex-field="${gIdx}:audioUrl" value="${escapeHTML(audioVal)}" />
                              <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; white-space:nowrap;">
                                <span>Upload Audio</span>
                                <input type="file" accept="audio/*" data-ex-upload="${gIdx}:audioUrl" hidden />
                              </label>
                              ${
                                audioVal
                                  ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-clear-img="${gIdx}:audioUrl" title="Clear audio" style="white-space:nowrap; color:#b91c1c;">Clear</button>`
                                  : ''
                              }
                            </div>
                            ${
                              isStories
                                ? `
                            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:5px; flex-wrap:wrap;">
                              <span style="font-size:0.71rem; font-weight:700; color:#64748b;">Natural Mandarin Voice</span>
                              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                                <select class="admin-select" style="width:auto; min-width:185px; font-size:0.74rem; padding:3px 8px;" data-ex-field="${gIdx}:audioVoice">
                                  <option value="" ${mAudioVoiceVal !== 'male' ? 'selected' : ''}>Female — Xiaoxiao (-8%, Default)</option>
                                  <option value="male" ${mAudioVoiceVal === 'male' ? 'selected' : ''}>Male — Yunxi (-8%)</option>
                                </select>
                                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-gen-audio="${gIdx}" title="Generate and select natural Mandarin audio MP3">🔊 Generate Natural MP3</button>
                              </div>
                            </div>
                            `
                                : ''
                            }
                            ${
                              audioVal
                                ? `<audio src="${escapeHTML(assetUrl(audioVal))}" controls preload="none" style="height:28px; width:100%; margin-top:4px;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this)) return;"></audio>`
                                : ''
                            }
                          </div>
                          <div>
                            ${renderExVideoPickerHTML(mEx, gIdx, true)}
                          </div>
                        </div>
                        <div class="admin-media-progress" data-ex-progress="${gIdx}" hidden>
                          <div class="admin-media-progress-head">
                            <span class="admin-media-progress-label">Uploading…</span>
                            <span class="admin-media-progress-pct">0%</span>
                          </div>
                          <div class="admin-media-progress-track">
                            <div class="admin-media-progress-fill" style="width:0%;"></div>
                          </div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}

                <div style="display:flex; justify-content:flex-start; padding-top:2px;">
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-group-add="${escapeHTML(groupKey)}" data-group-indices="${escapeHTML(memberGlobalIndices.join(','))}">
                    + Add Another Listening Question Below (Uses Same Top Images)
                  </button>
                </div>
              </div>
            </div>
          `;
        };

        container.innerHTML = `
          <div style="margin-bottom:14px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:12px;">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
              <div>
                <strong style="font-size:0.86rem;">Optional: Bulk Excel Spreadsheet Import / Export</strong>
                <div style="font-size:0.78rem; color:#64748b;">Upload or download exercises as an Excel (.xlsx) file (supports video, audio &amp; image columns).</div>
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exDownloadTplBtn">Download Template</button>
                <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer;">
                  <span>Import .xlsx</span>
                  <input type="file" id="exFileInput" accept=".xlsx,.xls,.csv" hidden />
                </label>
              </div>
            </div>
          </div>

          ${
            lockedTab
              ? ''
              : `
          <div class="admin-ex-tabs">
            <button type="button" class="admin-ex-tab ${activeExEditorTab === 'reading' ? 'active' : ''}" data-ex-tab="reading">📖 Reading Exercises (${readingExercises.length})</button>
            <button type="button" class="admin-ex-tab ${activeExEditorTab === 'writing' ? 'active' : ''}" data-ex-tab="writing">✍️ Writing Exercises (${writingExercises.length})</button>
            <button type="button" class="admin-ex-tab ${activeExEditorTab === 'listening' ? 'active' : ''}" data-ex-tab="listening">🎧 Listening Exercises (${listeningExercises.length})</button>
          </div>
          `
          }

          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:10px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <strong>Exercises for:</strong>
              <select id="exModalLessonSelect" class="admin-select" style="max-width:280px;">
                <option value="">All Lessons / Stories (${(state.editingExercisesList || []).length} total)</option>
                ${lessonsList
                  .map(
                    (l) =>
                      `<option value="${escapeHTML(l.id)}" ${isSameId(l.id, activeLessonId) ? 'selected' : ''}>${escapeHTML(
                        l.id
                      )} — ${escapeHTML(l.title)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
              ${
                isStories && activeExEditorTab !== 'writing'
                  ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exGenMissingAudioBtn" title="Generate natural Mandarin audio MP3s for spoken story exercises missing audio">✨ Generate Missing Audio</button>`
                  : ''
              }
              ${
                activeExEditorTab === 'listening'
                  ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exAddListeningSharedBtn">+ Listening: Top Images (A–E)</button>
                     ${!isStories ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exAddListeningImageBtn">+ Listening: Image Options (A–E)</button>` : ''}
                     <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="exAddListeningBtn">+ Listening: Text Options (A–E)</button>`
                  : activeExEditorTab === 'writing'
                  ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exAddPinyinWriteBtn">+ Fill in Blank</button>
                     <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exAddCompMatchBtn">+ Component Assembly</button>
                     <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="exOpenStrokeEditorBtn">🖌️ Stroke Writing Editor</button>`
                  : `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exAddImgBtn">+ Image Choice</button>
                     <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exAddSharedBtn">+ Shared Image Bank</button>
                     <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="exAddSharedTextBtn">+ Shared Text Bank</button>
                     <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="exAddRowBtn">+ Add Reading Exercise</button>`
              }
            </div>
          </div>

          <div class="admin-media-progress" data-ex-progress="group-upload" hidden style="margin-bottom:10px;">
            <div class="admin-media-progress-head">
              <span class="admin-media-progress-label">Uploading…</span>
              <span class="admin-media-progress-pct">0%</span>
            </div>
            <div class="admin-media-progress-track">
              <div class="admin-media-progress-fill" style="width:0%;"></div>
            </div>
          </div>

          <div style="max-height:460px; overflow-y:auto; display:flex; flex-direction:column; gap:12px; padding-right:4px;">
            ${
              renderEntries.length
                ? renderEntries
                    .map((entry) => {
                      if (entry.kind === 'listening-group') {
                        return renderListeningGroupCardHTML(entry);
                      }
                      const { ex, globalIndex, filteredIdx: idx } = entry;
                      const qType = String(ex.type || 'multiple-choice').trim().toLowerCase();
                      const isListeningText = qType === 'listening';
                      const isListeningSharedImg = qType === 'listening-shared-image';
                      const isListeningImgChoice = qType === 'listening-image-choice';
                      const isListening = isListeningText || isListeningSharedImg || isListeningImgChoice;
                      const isImageChoice = qType === 'image-choice';
                      const isSharedImage = qType === 'shared-image-match' || isListeningSharedImg;
                      const isSharedText = qType === 'shared-text-match';
                      const isSharedBank = isSharedImage || isSharedText;
                      const isFillBlank = qType === 'fill-blank' || qType === 'pinyin-write' || qType === 'write-hanzi';
                      const isTextOnlyType = isTextOnlyExType(qType);
                      const hasAnyOptionImg = Boolean(
                        ex.optionAImage ||
                          ex.optionBImage ||
                          ex.optionCImage ||
                          ex.optionDImage ||
                          ex.optionEImage
                      );
                      const showImageControls =
                        !isTextOnlyType &&
                        (isImageChoice ||
                          isSharedImage ||
                          isListeningImgChoice ||
                          hasAnyOptionImg);
                      const imageVal = String(ex.imageUrl || ex.image_url || '').trim();
                      const videoVal = String(ex.videoUrl || ex.video_url || ex.video || '').trim();
                      const audioVal = String(ex.audioUrl || '').trim();
                      const audioTextVal = String(
                        ex.audioText ||
                          ex.audio_text ||
                          ex.listeningSentence ||
                          ex.listening_sentence ||
                          ex.audioSentence ||
                          ''
                      ).trim();
                      const ansVal = String(ex.answer || '').trim();
                      const ansUpper = ansVal.toUpperCase();
                      const audioVoiceVal = String(ex.audioVoice || ex.audio_voice || '').trim().toLowerCase();

                      const optionsGridBlockHTML = isFillBlank
                        ? ''
                        : `
                          <div style="display:flex; flex-direction:column; gap:6px;">
                            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                              <div style="font-size:0.75rem; font-weight:700; color:${isListeningSharedImg ? '#1e40af' : '#475569'};">
                                ${
                                  isListeningSharedImg
                                    ? 'Top Image Options (Upload up to 5 images: A, B, C, D, E — blank slots are hidden)'
                                    : isListeningImgChoice
                                    ? 'Picture Options Below (Upload up to 5 images: A, B, C, D, E — optional caption under each)'
                                    : isListeningText
                                    ? 'Answer Options Below (Fill in up to 5 text choices: A, B, C, D, E — text only, no images)'
                                    : isSharedText
                                    ? 'Shared Top Text Bank (Words / Sentences A–E — displayed at top above questions, no images)'
                                    : isSharedImage
                                    ? 'Shared Top Bank Images / Captions (A–E)'
                                    : isImageChoice
                                    ? 'Picture & Caption Options (A–E)'
                                    : 'Answer Options (A–E — text only, no images)'
                                }
                              </div>
                              ${
                                hasAnyOptionImg
                                  ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-clear-all-imgs="${globalIndex}" style="white-space:nowrap; color:#b91c1c;">Clear All Images</button>`
                                  : ''
                              }
                            </div>
                            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                              ${renderOptionCardHTML(ex, String(globalIndex), 'data-ex-field', 'A', showImageControls)}
                              ${renderOptionCardHTML(ex, String(globalIndex), 'data-ex-field', 'B', showImageControls)}
                              ${renderOptionCardHTML(ex, String(globalIndex), 'data-ex-field', 'C', showImageControls)}
                              ${renderOptionCardHTML(ex, String(globalIndex), 'data-ex-field', 'D', showImageControls)}
                              ${renderOptionCardHTML(ex, String(globalIndex), 'data-ex-field', 'E', showImageControls)}
                            </div>
                          </div>
                        `;

                      return `
                        <div style="background:#f8fafc; border:1px solid ${isListening ? '#fdba74' : '#cbd5e1'}; border-radius:12px; padding:12px; display:flex; flex-direction:column; gap:10px;">
                          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; border-bottom:1px solid #e2e8f0; padding-bottom:8px;">
                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                              <label style="font-size:0.78rem; font-weight:700; color:#475569;">#
                                <input type="number" class="admin-input" style="width:58px; display:inline-block; margin-left:4px;" data-ex-field="${globalIndex}:order" value="${escapeHTML(
                        ex.order || idx + 1
                      )}" />
                              </label>
                              <input type="text" class="admin-input" style="width:140px;" placeholder="Lesson ID" data-ex-field="${globalIndex}:lessonId" value="${escapeHTML(
                        ex.lessonId || activeLessonId || ''
                      )}" />
                              <select class="admin-select" style="width:310px;" data-ex-type="${globalIndex}">
                                ${renderTypeSelectOptionsHTML(qType)}
                              </select>
                            </div>
                            <div style="display:flex; gap:6px; align-items:center;">
                              ${
                                hasAnyOptionImg
                                  ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-clear-all-imgs="${globalIndex}" style="color:#b91c1c;">Clear All Images</button>`
                                  : ''
                              }
                              ${
                                isSharedBank
                                  ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-clone-group="${globalIndex}" title="Add another question below that uses the exact same top A–E choices">+ Question in Group</button>`
                                  : ''
                              }
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-dup="${globalIndex}">Duplicate</button>
                              <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-ex-del="${globalIndex}">Delete</button>
                            </div>
                          </div>

                          ${
                            isSharedBank
                              ? `
                            <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:8px 10px; display:flex; flex-direction:column; gap:6px;">
                              <div style="display:grid; grid-template-columns:160px 1fr; gap:8px; align-items:center;">
                                <div>
                                  <label style="display:block; font-size:0.74rem; font-weight:700; color:#1e40af; margin-bottom:2px;">Group ID *</label>
                                  <input type="text" class="admin-input" placeholder="${isListeningSharedImg ? 'e.g. listen-part-1' : isSharedText ? 'e.g. text-bank-1' : 'e.g. part-2'}" data-ex-field="${globalIndex}:groupId" value="${escapeHTML(
                                    ex.groupId || (isListeningSharedImg ? 'listen-part-1' : isSharedText ? 'text-bank-1' : 'part-2')
                                  )}" />
                                </div>
                                <div>
                                  <label style="display:block; font-size:0.74rem; font-weight:700; color:#1e40af; margin-bottom:2px;">Top Section Instruction (shared above A–E choices)</label>
                                  <input type="text" class="admin-input" placeholder="${
                                    isListeningSharedImg
                                      ? 'e.g. Listen to each dialogue and choose the matching picture (A–E).'
                                      : isSharedText
                                      ? 'e.g. Questions 14–17: Choose the correct answer to fill in each blank.'
                                      : 'e.g. Questions 1–3: Choose the matching picture for each sentence.'
                                  }" data-ex-field="${globalIndex}:groupTitle" value="${escapeHTML(
                                    ex.groupTitle || ''
                                  )}" />
                                </div>
                              </div>
                              <div style="font-size:0.74rem; color:#1e40af;">
                                ${
                                  isSharedText
                                    ? 'Text-only Shared Bank: Fill in choices A–E below, then click "+ Question in Group" to add more questions sharing these exact text choices.'
                                    : 'Upload A–E pictures above and click "+ Question in Group" to add more questions sharing the exact same images. Keep Group ID unique for separate sections.'
                                }
                              </div>
                            </div>
                          `
                              : ''
                          }

                          ${
                            isListening
                              ? `
                            <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:10px; padding:10px 12px; display:flex; flex-direction:column; gap:8px;">
                              <div>
                                <label style="display:block; font-size:0.76rem; font-weight:700; color:#9a3412; margin-bottom:3px;">Question Prompt (shown at top above listening line) *</label>
                                <input type="text" class="admin-input" placeholder="e.g. 女的要写什么？ What should the woman write?" data-ex-field="${globalIndex}:question" value="${escapeHTML(
                                  ex.question || ''
                                )}" />
                              </div>
                              <div>
                                <label style="display:block; font-size:0.76rem; font-weight:700; color:#9a3412; margin-bottom:3px;">Line for Listening (Audio Sentence / Dialogue) *</label>
                                <div style="display:flex; gap:6px; align-items:center;">
                                  <input type="text" class="admin-input" placeholder="e.g. 她请我们吃了北京烤鸭。(spoken aloud as listening audio)" data-ex-field="${globalIndex}:audioText" value="${escapeHTML(
                                    audioTextVal
                                  )}" />
                                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-speak="${globalIndex}" title="Preview Chinese audio playback" style="white-space:nowrap;">▶ Test Play</button>
                                </div>
                                <div style="font-size:0.73rem; color:#9a3412; margin-top:3px;">
                                  Played when the learner clicks Listen (transcript stays hidden until toggled). Optionally attach a recorded audio file below.
                                </div>
                              </div>
                              <div>
                                <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:3px;">Optional Audio File (e.g. /audio/q01.mp3 or assets/audio/...)</label>
                                <div style="display:flex; gap:6px; align-items:center;">
                                  <input type="text" class="admin-input" style="font-size:0.8rem;" placeholder="/audio/q01.mp3 or assets/audio/... (optional)" data-ex-field="${globalIndex}:audioUrl" value="${escapeHTML(
                                    audioVal
                                  )}" />
                                  <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; white-space:nowrap;">
                                    <span>Upload Audio</span>
                                    <input type="file" accept="audio/*" data-ex-upload="${globalIndex}:audioUrl" hidden />
                                  </label>
                                  ${
                                    audioVal
                                      ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-clear-img="${globalIndex}:audioUrl" title="Clear audio" style="white-space:nowrap; color:#b91c1c;">Clear</button>`
                                      : ''
                                  }
                                </div>
                                ${
                                  isStories
                                    ? `
                                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:5px; flex-wrap:wrap;">
                                  <span style="font-size:0.72rem; font-weight:700; color:#64748b;">Natural Mandarin Voice</span>
                                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                                    <select class="admin-select" style="width:auto; min-width:195px; font-size:0.76rem; padding:3px 8px;" data-ex-field="${globalIndex}:audioVoice">
                                      <option value="" ${audioVoiceVal !== 'male' ? 'selected' : ''}>Female — Xiaoxiao (-8%, Default)</option>
                                      <option value="male" ${audioVoiceVal === 'male' ? 'selected' : ''}>Male — Yunxi (-8%)</option>
                                    </select>
                                    <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-gen-audio="${globalIndex}" title="Generate and select natural Mandarin audio MP3">🔊 Generate Natural MP3</button>
                                  </div>
                                </div>
                                `
                                    : ''
                                }
                                ${
                                  audioVal
                                    ? `<audio src="${escapeHTML(assetUrl(audioVal))}" controls preload="none" style="height:28px; width:100%; margin-top:4px;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this)) return;"></audio>`
                                    : ''
                                }
                              </div>
                            </div>
                          `
                              : isFillBlank
                              ? `
                            <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:10px; padding:10px 12px; display:flex; flex-direction:column; gap:10px;">
                              <div>
                                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:4px;">
                                  <label style="font-size:0.75rem; font-weight:700; color:#9a3412;">Optional Picture (Describe the Picture / Workbook Image)</label>
                                  ${
                                    imageVal
                                      ? `<button type="button" class="admin-btn admin-btn-danger admin-btn-sm" style="padding:2px 8px; font-size:0.72rem;" data-ex-clear-img="${globalIndex}:imageUrl">Remove Image</button>`
                                      : ''
                                  }
                                </div>
                                <div style="display:flex; gap:6px; align-items:center;">
                                  <input type="text" class="admin-input" style="font-size:0.8rem;" placeholder="Optional image URL or click Upload Image..." data-ex-field="${globalIndex}:imageUrl" value="${escapeHTML(
                                    imageVal
                                  )}" />
                                  <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; white-space:nowrap;">
                                    <span>📷 Upload Image</span>
                                    <input type="file" accept="image/*" data-ex-upload="${globalIndex}:imageUrl" hidden />
                                  </label>
                                </div>
                                ${
                                  imageVal
                                    ? `<div style="margin-top:8px;"><img src="${escapeHTML(assetUrl(imageVal))}" data-lp-media-raw="${escapeHTML(imageVal)}" alt="Exercise picture preview" style="max-height:136px; max-width:240px; width:auto; border-radius:10px; border:1px solid #fdba74; object-fit:cover; display:block;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw'))) return;" /></div>`
                                    : ''
                                }
                              </div>

                              <div>
                                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:4px;">
                                  <label style="font-size:0.75rem; font-weight:700; color:#1e293b;">Chinese Sentence with Blank(s) * <span style="font-weight:500; color:#64748b;">(use ____ or ( ) for 1 or multiple blanks)</span></label>
                                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" style="padding:2px 8px; font-size:0.74rem;" data-ex-insert-blank="${globalIndex}">+ Insert Blank (____)</button>
                                </div>
                                <input type="text" class="admin-input chinese-kaiti" style="font-size:1rem;" placeholder="e.g. 妈妈 ____ 孩子们 ____。  or  他们是开车 ____。" data-ex-field="${globalIndex}:question" data-ex-blank-question="${globalIndex}" value="${escapeHTML(
                                  ex.question || ''
                                )}" />
                              </div>

                              <div data-ex-blank-answers-wrap="${globalIndex}">
                                ${renderAdminBlankAnswerInputsHTML({
                                  prefixAttr: 'data-ex-blank-ans',
                                  itemIndex: globalIndex,
                                  questionText: ex.question || '',
                                  rawAnswer: ansVal
                                })}
                              </div>

                              <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                                <div>
                                  <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:3px;">Optional Sentence Pinyin <span style="font-weight:400; color:#64748b;">(leave empty to hide)</span></label>
                                  <input type="text" class="admin-input" style="font-size:0.82rem;" placeholder="Optional: e.g. Tā yǒu shíhou bù chī wǎnfàn." data-ex-field="${globalIndex}:pinyin" value="${escapeHTML(
                                    ex.pinyin || ''
                                  )}" />
                                </div>
                                <div>
                                  <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:3px;">Optional Blank Pinyin Hint <span style="font-weight:400; color:#64748b;">(separate multi-blank hints with ;;)</span></label>
                                  <input type="text" class="admin-input" style="font-size:0.82rem;" placeholder="Optional: e.g. shíhou  or  gěi;;zuòfàn" data-ex-field="${globalIndex}:audioText" value="${escapeHTML(
                                    audioTextVal
                                  )}" />
                                </div>
                              </div>
                            </div>
                          `
                              : `
                            <div style="display:grid; grid-template-columns:1.3fr 1fr; gap:8px; align-items:start;">
                              <div>
                                <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:3px;">Question Text / Dialogue Prompt</label>
                                <input type="text" class="admin-input" placeholder="Enter question text or dialogue prompt..." data-ex-field="${globalIndex}:question" value="${escapeHTML(
                                  ex.question || ''
                                )}" />
                              </div>
                              <div>
                                <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:3px;">Optional Audio File (/audio/q01.mp3) or Audio Sentence</label>
                                <div style="display:flex; gap:6px; align-items:center; margin-bottom:4px;">
                                  <input type="text" class="admin-input" style="font-size:0.8rem;" placeholder="Optional spoken Chinese sentence..." data-ex-field="${globalIndex}:audioText" value="${escapeHTML(
                                    audioTextVal
                                  )}" />
                                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-speak="${globalIndex}" title="Preview audio" style="white-space:nowrap;">▶</button>
                                </div>
                                <div style="display:flex; gap:6px; align-items:center;">
                                  <input type="text" class="admin-input" style="font-size:0.8rem;" placeholder="/audio/q01.mp3 or assets/audio/... (optional)" data-ex-field="${globalIndex}:audioUrl" value="${escapeHTML(
                                    audioVal
                                  )}" />
                                  <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; white-space:nowrap;">
                                    <span>Upload Audio</span>
                                    <input type="file" accept="audio/*" data-ex-upload="${globalIndex}:audioUrl" hidden />
                                  </label>
                                  ${
                                    audioVal
                                      ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-clear-img="${globalIndex}:audioUrl" title="Clear audio" style="white-space:nowrap; color:#b91c1c;">Clear</button>`
                                      : ''
                                  }
                                </div>
                                ${
                                  isStories
                                    ? `
                                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:5px; flex-wrap:wrap;">
                                  <span style="font-size:0.72rem; font-weight:700; color:#64748b;">Natural Mandarin Voice</span>
                                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                                    <select class="admin-select" style="width:auto; min-width:190px; font-size:0.75rem; padding:3px 8px;" data-ex-field="${globalIndex}:audioVoice">
                                      <option value="" ${audioVoiceVal !== 'male' ? 'selected' : ''}>Female — Xiaoxiao (-8%, Default)</option>
                                      <option value="male" ${audioVoiceVal === 'male' ? 'selected' : ''}>Male — Yunxi (-8%)</option>
                                    </select>
                                    <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-gen-audio="${globalIndex}" title="Generate and select natural Mandarin audio MP3">🔊 Generate Natural MP3</button>
                                  </div>
                                </div>
                                `
                                    : ''
                                }
                                ${
                                  audioVal
                                    ? `<audio src="${escapeHTML(assetUrl(audioVal))}" controls preload="none" style="height:28px; width:100%; margin-top:4px;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this)) return;"></audio>`
                                    : ''
                                }
                              </div>
                            </div>
                          `
                          }

                          <div style="background:#ffffff; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px; display:flex; flex-direction:column; gap:6px;">
                            ${renderExVideoPickerHTML(ex, globalIndex, false)}
                          </div>

                          ${
                            !isFillBlank && (isSharedBank || isListening)
                              ? `
                            <div>
                              <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:3px;">Optional Pinyin Line (shown above/with question)</label>
                              <input type="text" class="admin-input" placeholder="e.g. Nǐ shì lái lǚyóu de ba?" data-ex-field="${globalIndex}:pinyin" value="${escapeHTML(
                                  ex.pinyin || ''
                                )}" />
                            </div>
                          `
                              : ''
                          }

                          ${optionsGridBlockHTML}

                          ${
                            isFillBlank
                              ? `
                            <div>
                              <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:3px;">Explanation (Optional — Shown After Answer Check)</label>
                              <input type="text" class="admin-input" placeholder="Optional grammar note or full model sentence explanation..." data-ex-field="${globalIndex}:explanation" value="${escapeHTML(
                                ex.explanation || ''
                              )}" />
                            </div>
                          `
                              : `
                            <div style="display:grid; grid-template-columns:280px 1fr; gap:8px; align-items:start;">
                              <div>
                                <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:3px;">Correct Answer (Letter A–E or Exact Text)</label>
                                <div style="display:flex; gap:4px; align-items:center;">
                                  <select class="admin-select" style="width:82px;" data-ex-ans-letter="${globalIndex}" title="Quick select correct letter A, B, C, D, or E">
                                    <option value="">Pick</option>
                                    <option value="A" ${ansUpper === 'A' ? 'selected' : ''}>A</option>
                                    <option value="B" ${ansUpper === 'B' ? 'selected' : ''}>B</option>
                                    <option value="C" ${ansUpper === 'C' ? 'selected' : ''}>C</option>
                                    <option value="D" ${ansUpper === 'D' ? 'selected' : ''}>D</option>
                                    <option value="E" ${ansUpper === 'E' ? 'selected' : ''}>E</option>
                                  </select>
                                  <input type="text" class="admin-input" placeholder="e.g. D or Option text" data-ex-field="${globalIndex}:answer" value="${escapeHTML(
                                    ansVal
                                  )}" />
                                </div>
                              </div>
                              <div>
                                <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:3px;">Explanation (Shown After Answer Check)</label>
                                <input type="text" class="admin-input" placeholder="Why is this the correct answer?" data-ex-field="${globalIndex}:explanation" value="${escapeHTML(
                                  ex.explanation || ''
                                )}" />
                              </div>
                            </div>
                          `
                          }
                        </div>
                      `;
                    })
                    .join('')
                : `<div style="text-align:center; color:#64748b; padding:28px; border:1px dashed #cbd5e1; border-radius:12px;">No ${activeExEditorTab} exercises found for this lesson. Use the buttons above to add one.</div>`
            }
          </div>
        `;

        const lessonDropdown = document.getElementById('exModalLessonSelect');
        if (lessonDropdown) {
          lessonDropdown.onchange = (e) => {
            state.editingExercisesLessonId = e.target.value;
            renderEditorBody();
          };
        }

        const pushNewExercise = (typePreset, extra = {}) => {
          const targetLesson = state.editingExercisesLessonId || (lessonsList[0] ? lessonsList[0].id : 'lesson-01');
          const lessonCount = state.editingExercisesList.filter((x) => isSameId(x.lessonId, targetLesson)).length;
          const isSharedPreset = isSharedBankExType(typePreset);
          const isListeningSharedPreset = typePreset === 'listening-shared-image';
          const isListeningPreset = isListeningExType(typePreset);
          const newRow = {
            lessonId: targetLesson,
            order: lessonCount + 1,
            type: typePreset,
            groupId: isListeningSharedPreset ? 'listen-part-1' : isSharedPreset ? 'part-2' : '',
            groupTitle: isListeningSharedPreset
              ? 'Listen to each dialogue and choose the matching picture (A–E).'
              : isSharedPreset
              ? 'Choose the matching option (A–E) from the choices above for each question.'
              : '',
            pinyin: '',
            question:
              typePreset === 'fill-blank' || typePreset === 'pinyin-write'
                ? '他们是开车 ____。'
                : isListeningSharedPreset
                ? ''
                : typePreset === 'listening-image-choice'
                ? 'Listen to each sentence and choose the correct picture.'
                : isListeningPreset
                ? 'Listen to the dialogue and choose the correct answer.'
                : '',
            imageUrl: '',
            videoUrl: '',
            audioUrl: '',
            audioText: '',
            audioVoice: '',
            optionA: '',
            optionB: '',
            optionC: '',
            optionD: '',
            optionE: '',
            optionAImage: '',
            optionBImage: '',
            optionCImage: '',
            optionDImage: '',
            optionEImage: '',
            answer: isListeningPreset || typePreset === 'image-choice' || isSharedPreset ? 'A' : '',
            explanation: '',
            ...extra
          };
          initAudioBaseline([newRow], {
            getText: computeExerciseSpokenTrackerText,
            audioKey: 'audioUrl'
          });
          state.editingExercisesList.push(newRow);
          renderEditorBody();
        };

        container.querySelectorAll('[data-ex-tab]').forEach((btn) => {
          btn.onclick = () => {
            activeExEditorTab = btn.getAttribute('data-ex-tab');
            renderEditorBody();
          };
        });

        const getNextUniqueGroupId = (lessonIdVal, prefix) => {
          const existingGroupIds = new Set(
            state.editingExercisesList
              .filter((x) => isSameId(x.lessonId, lessonIdVal))
              .map((x) => String(x.groupId || '').trim().toLowerCase())
              .filter(Boolean)
          );
          let num = 1;
          while (existingGroupIds.has(`${prefix}-${num}`.toLowerCase())) num++;
          return `${prefix}-${num}`;
        };

        const addListeningSharedBtn = document.getElementById('exAddListeningSharedBtn');
        if (addListeningSharedBtn) {
          addListeningSharedBtn.onclick = () => {
            const targetLesson = state.editingExercisesLessonId || (lessonsList[0] ? lessonsList[0].id : 'lesson-01');
            pushNewExercise('listening-shared-image', {
              groupId: getNextUniqueGroupId(targetLesson, 'listen-part')
            });
          };
        }

        const addListeningImageBtn = document.getElementById('exAddListeningImageBtn');
        if (addListeningImageBtn) addListeningImageBtn.onclick = () => pushNewExercise('listening-image-choice');

        const addListeningBtn = document.getElementById('exAddListeningBtn');
        if (addListeningBtn) addListeningBtn.onclick = () => pushNewExercise('listening');

        const addBtn = document.getElementById('exAddRowBtn');
        if (addBtn) addBtn.onclick = () => pushNewExercise('multiple-choice');

        const addImgBtn = document.getElementById('exAddImgBtn');
        if (addImgBtn) addImgBtn.onclick = () => pushNewExercise('image-choice');

        const addSharedBtn = document.getElementById('exAddSharedBtn');
        if (addSharedBtn) {
          addSharedBtn.onclick = () => {
            const targetLesson = state.editingExercisesLessonId || (lessonsList[0] ? lessonsList[0].id : 'lesson-01');
            pushNewExercise('shared-image-match', {
              groupId: getNextUniqueGroupId(targetLesson, 'part')
            });
          };
        }

        const addSharedTextBtn = document.getElementById('exAddSharedTextBtn');
        if (addSharedTextBtn) {
          addSharedTextBtn.onclick = () => {
            const targetLesson = state.editingExercisesLessonId || (lessonsList[0] ? lessonsList[0].id : 'lesson-01');
            pushNewExercise('shared-text-match', {
              groupId: getNextUniqueGroupId(targetLesson, 'text-bank'),
              groupTitle: 'Choose the correct answer (A–E) from the top word bank.'
            });
          };
        }

        const addPinyinWriteBtn = document.getElementById('exAddPinyinWriteBtn');
        if (addPinyinWriteBtn) addPinyinWriteBtn.onclick = () => pushNewExercise('pinyin-write');

        const addCompMatchBtn = document.getElementById('exAddCompMatchBtn');
        if (addCompMatchBtn) {
          addCompMatchBtn.onclick = () => {
            pushNewExercise('component-match', {
              groupTitle: 'Form Chinese characters using the given components.'
            });
          };
        }

        const openStrokeEditorBtn = document.getElementById('exOpenStrokeEditorBtn');
        if (openStrokeEditorBtn) {
          openStrokeEditorBtn.onclick = () => {
            closeModal();
            openWritingEditorModal(state.editingExercisesLessonId);
          };
        }

        container.querySelectorAll('[data-ex-speak]').forEach((btn) => {
          btn.onclick = () => {
            const gIdx = Number(btn.getAttribute('data-ex-speak'));
            const exRow = state.editingExercisesList[gIdx];
            if (!exRow) return;
            const spoken = String(exRow.audioText || exRow.question || '').trim();
            if (!spoken) {
              toast('Enter a sentence in the Listening Sentence field first to preview audio.', 'info');
              return;
            }
            if (window.LinguaAudio && typeof window.LinguaAudio.speak === 'function') {
              window.LinguaAudio.speak(spoken);
            } else if (typeof window !== 'undefined' && window.speechSynthesis) {
              try {
                window.speechSynthesis.cancel();
                const u = new SpeechSynthesisUtterance(spoken);
                u.lang = 'zh-CN';
                u.rate = 0.85;
                window.speechSynthesis.speak(u);
              } catch (_) {}
            }
          };
        });

        container.querySelectorAll('[data-ex-gen-audio]').forEach((btn) => {
          btn.onclick = async () => {
            const gIdx = Number(btn.getAttribute('data-ex-gen-audio'));
            const exRow = state.editingExercisesList[gIdx];
            if (!exRow) return;
            const spoken = computeExerciseSpokenTrackerText(exRow);
            if (!spoken) {
              toast('Enter a Mandarin listening sentence or Chinese question prompt first.', 'info');
              return;
            }
            const origLabel = btn.textContent;
            btn.disabled = true;
            btn.textContent = 'Generating…';
            try {
              const exLessonId = String(exRow.lessonId || activeLessonId || 'lesson-01').trim();
              const gen = await generateAndSelectAudioForRow({
                row: exRow,
                prefix: isStories ? 'story-ex' : 'lesson-ex',
                lessonId: exLessonId,
                order: Number(exRow.order) || gIdx + 1,
                text: spoken,
                voice: exRow.audioVoice || exRow.audio_voice || '',
                audioKey: 'audioUrl'
              });
              syncExerciseAudioPreviewUi(container, gIdx, gen.url, false);
              toast(`Generated & selected natural ${gen.voice === 'male' ? 'Yunxi' : 'Xiaoxiao (-8%)'} audio. Click Save All Exercises to persist.`);
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to generate exercise audio.', 'error');
            } finally {
              if (btn.isConnected) {
                btn.disabled = false;
                btn.textContent = origLabel;
              }
            }
          };
        });

        const exGenMissingBtn = document.getElementById('exGenMissingAudioBtn');
        if (exGenMissingBtn) {
          exGenMissingBtn.onclick = async () => {
            const visibleIndices = [];
            filtered.forEach((row) => {
              const gIdx = state.editingExercisesList.indexOf(row);
              if (gIdx < 0) return;
              reconcileRowAudioOnTextOrVoiceChange(row, {
                getText: computeExerciseSpokenTrackerText,
                audioKey: 'audioUrl'
              });
              if (computeExerciseSpokenTrackerText(row) && !getRowAudioValByField(row, 'audioUrl')) {
                visibleIndices.push(gIdx);
              }
            });
            if (!visibleIndices.length) {
              toast('All spoken exercises in this view already have audio selected.');
              return;
            }
            const targetRows = visibleIndices.map((gIdx) => state.editingExercisesList[gIdx]);
            const origLabel = exGenMissingBtn.textContent;
            exGenMissingBtn.disabled = true;
            try {
              const batchRes = await autoGeneratePendingRowsForSave({
                rows: targetRows,
                prefix: isStories ? 'story-ex' : 'lesson-ex',
                lessonId: activeLessonId || 'lesson-01',
                audioKey: 'audioUrl',
                getText: computeExerciseSpokenTrackerText,
                getOrder: (r, i) => Number(r.order) || visibleIndices[i] + 1,
                onProgress: ({ done, total }) => {
                  exGenMissingBtn.textContent = `Generating ${Math.min(done + 1, total)}/${total}…`;
                }
              });
              (batchRes.updatedIndices || []).forEach((subIdx) => {
                const gIdx = visibleIndices[subIdx];
                const r = state.editingExercisesList[gIdx];
                if (r) syncExerciseAudioPreviewUi(container, gIdx, getRowAudioValByField(r, 'audioUrl'), false);
              });
              if (batchRes.failedCount > 0) {
                toast(`Generated ${batchRes.generatedCount + batchRes.reusedCount} audio file(s); ${batchRes.failedCount} failed (${batchRes.lastError || 'retry'}).`, 'info');
              } else {
                toast(`Generated & selected natural audio for ${batchRes.generatedCount + batchRes.reusedCount} exercise(s). Click Save All Exercises to persist.`);
              }
            } finally {
              if (exGenMissingBtn.isConnected) {
                exGenMissingBtn.disabled = false;
                exGenMissingBtn.textContent = origLabel;
              }
            }
          };
        }

        container.querySelectorAll('[data-ex-clone-group]').forEach((btn) => {
          btn.onclick = () => {
            const srcIdx = Number(btn.getAttribute('data-ex-clone-group'));
            const src = state.editingExercisesList[srcIdx];
            if (!src) return;
            const isSrcTextBank = String(src.type || '').trim().toLowerCase() === 'shared-text-match';
            pushNewExercise(src.type || 'shared-image-match', {
              lessonId: src.lessonId,
              groupId: src.groupId || (isSrcTextBank ? 'text-bank-1' : 'part-1'),
              groupTitle: src.groupTitle || '',
              optionA: src.optionA || '',
              optionB: src.optionB || '',
              optionC: src.optionC || '',
              optionD: src.optionD || '',
              optionE: src.optionE || '',
              optionAImage: isSrcTextBank ? '' : src.optionAImage || '',
              optionBImage: isSrcTextBank ? '' : src.optionBImage || '',
              optionCImage: isSrcTextBank ? '' : src.optionCImage || '',
              optionDImage: isSrcTextBank ? '' : src.optionDImage || '',
              optionEImage: isSrcTextBank ? '' : src.optionEImage || '',
              answer: 'A'
            });
          };
        });

        container.querySelectorAll('[data-ex-type]').forEach((sel) => {
          sel.onchange = () => {
            const gIdx = Number(sel.getAttribute('data-ex-type'));
            const row = state.editingExercisesList[gIdx];
            if (row) {
              const prevType = String(row.type || '').trim().toLowerCase();
              const nextType = String(sel.value || '').trim().toLowerCase();
              row.type = nextType;
              const hadImages = ['A', 'B', 'C', 'D', 'E'].some((L) => Boolean(row[`option${L}Image`]));
              if (isTextOnlyExType(nextType)) {
                ['A', 'B', 'C', 'D', 'E'].forEach((L) => {
                  row[`option${L}Image`] = '';
                });
              }
              if (!isSharedBankExType(nextType)) {
                row.groupId = '';
                row.groupTitle = '';
                if (prevType === 'listening-shared-image') {
                  ['A', 'B', 'C', 'D', 'E'].forEach((L) => {
                    if (!isTextOnlyExType(nextType)) {
                      // When detaching a listening-shared-image question into a standalone picture choice, clear inherited group images unless explicitly kept
                    }
                    row[`option${L}Image`] = '';
                  });
                }
              } else if (nextType === 'shared-text-match') {
                const curGid = String(row.groupId || '').trim();
                const conflictWithImage = curGid && state.editingExercisesList.some((other, oIdx) =>
                  oIdx !== gIdx &&
                  isSameId(other.lessonId, row.lessonId) &&
                  (other.type === 'shared-image-match' || other.type === 'listening-shared-image') &&
                  String(other.groupId || '').trim().toLowerCase() === curGid.toLowerCase()
                );
                if (!curGid || conflictWithImage) {
                  row.groupId = getNextUniqueGroupId(row.lessonId, 'text-bank');
                }
              } else if (isSharedBankExType(nextType) && !row.groupId) {
                row.groupId = getNextUniqueGroupId(
                  row.lessonId,
                  nextType === 'listening-shared-image' ? 'listen-part' : 'part'
                );
              }
              reconcileRowAudioOnTextOrVoiceChange(row, {
                getText: computeExerciseSpokenTrackerText,
                audioKey: 'audioUrl'
              });
              renderEditorBody();
              if (hadImages && isTextOnlyExType(nextType)) {
                toast('Switched to text-only question type and cleared attached option images.');
              }
            }
          };
        });

        container.querySelectorAll('[data-ex-ans-letter]').forEach((sel) => {
          sel.onchange = () => {
            const gIdx = Number(sel.getAttribute('data-ex-ans-letter'));
            if (state.editingExercisesList[gIdx] && sel.value) {
              state.editingExercisesList[gIdx].answer = sel.value;
              const inp = container.querySelector(`[data-ex-field="${gIdx}:answer"]`);
              if (inp) inp.value = sel.value;
            }
          };
        });

        // Wire group-level Top Images handlers (Add question, Delete group, Group fields, Group image upload)
        const groupLookup = new Map(listeningGroupList.map((g) => [g.key, g]));

        container.querySelectorAll('[data-ex-group-add]').forEach((btn) => {
          btn.onclick = () => {
            const gKey = btn.getAttribute('data-ex-group-add');
            const grp = groupLookup.get(gKey);
            if (!grp || !grp.members.length) return;
            const rep = grp.members[0].ex;
            const lastMemberGlobalIdx = grp.members[grp.members.length - 1].globalIndex;
            const targetLesson = rep.lessonId || state.editingExercisesLessonId || (lessonsList[0] ? lessonsList[0].id : 'lesson-01');
            const sharedGroupId = String(rep.groupId || grp.groupId || 'listen-part-1').trim();
            const sharedGroupTitle =
              grp.members.map((m) => String(m.ex.groupTitle || '').trim()).find(Boolean) || '';
            // Ensure all current members share the same groupId before inserting the new row
            grp.members.forEach((m) => {
              m.ex.groupId = sharedGroupId;
              if (sharedGroupTitle && !m.ex.groupTitle) m.ex.groupTitle = sharedGroupTitle;
            });
            const lessonOrders = state.editingExercisesList
              .filter((x) => isSameId(x.lessonId, targetLesson))
              .map((x) => Number(x.order) || 0);
            const nextOrder = (lessonOrders.length ? Math.max(...lessonOrders) : 0) + 1;
            const newRow = {
              lessonId: targetLesson,
              order: nextOrder,
              type: 'listening-shared-image',
              groupId: sharedGroupId,
              groupTitle: sharedGroupTitle,
              pinyin: '',
              question: '',
              videoUrl: '',
              audioUrl: '',
              audioText: '',
              audioVoice: '',
              optionA: rep.optionA || '',
              optionB: rep.optionB || '',
              optionC: rep.optionC || '',
              optionD: rep.optionD || '',
              optionE: rep.optionE || '',
              optionAImage: rep.optionAImage || '',
              optionBImage: rep.optionBImage || '',
              optionCImage: rep.optionCImage || '',
              optionDImage: rep.optionDImage || '',
              optionEImage: rep.optionEImage || '',
              answer: 'A',
              explanation: ''
            };
            initAudioBaseline([newRow], {
              getText: computeExerciseSpokenTrackerText,
              audioKey: 'audioUrl'
            });
            state.editingExercisesList.splice(lastMemberGlobalIdx + 1, 0, newRow);
            renderEditorBody();
          };
        });

        container.querySelectorAll('[data-ex-group-del]').forEach((btn) => {
          btn.onclick = () => {
            const gKey = btn.getAttribute('data-ex-group-del');
            const grp = groupLookup.get(gKey);
            if (!grp) return;
            const idxSet = new Set(grp.members.map((m) => m.globalIndex));
            state.editingExercisesList = state.editingExercisesList.filter((_, idx) => !idxSet.has(idx));
            renderEditorBody();
          };
        });

        container.querySelectorAll('[data-ex-group-field]').forEach((inp) => {
          inp.oninput = () => {
            const [gKey, fieldKey] = inp.getAttribute('data-ex-group-field').split(':');
            const grp = groupLookup.get(gKey);
            if (!grp) return;
            const nextVal = inp.value;
            grp.members.forEach((m) => {
              m.ex[fieldKey] = nextVal;
            });
          };
        });

        container.querySelectorAll('[data-ex-group-upload]').forEach((fileInp) => {
          fileInp.onchange = async () => {
            const file = fileInp.files && fileInp.files[0];
            if (!file) return;
            const [gKey, fieldKey] = fileInp.getAttribute('data-ex-group-upload').split(':');
            const grp = groupLookup.get(gKey);
            const progEl = container.querySelector('[data-ex-progress="group-upload"]');
            const progLabelEl = progEl ? progEl.querySelector('.admin-media-progress-label') : null;
            const progPctEl = progEl ? progEl.querySelector('.admin-media-progress-pct') : null;
            const progFillEl = progEl ? progEl.querySelector('.admin-media-progress-fill') : null;
            const setGroupProg = (visible, pct, label) => {
              if (!progEl) return;
              progEl.hidden = !visible;
              if (visible) {
                const safePct = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
                if (progLabelEl && label) progLabelEl.textContent = label;
                if (progPctEl) progPctEl.textContent = `${safePct}%`;
                if (progFillEl) progFillEl.style.width = `${safePct}%`;
              }
            };
            try {
              setSyncStatus(`Uploading ${file.name}…`);
              if (file.size > CHUNKED_UPLOAD_THRESHOLD_BYTES && hasBackend()) {
                setGroupProg(true, 1, `Preparing ${file.name}…`);
              }
              const result = await uploadAdminMediaFile(file, 'image', ({ percent, label }) => {
                setGroupProg(true, percent, label);
                if (label) setSyncStatus(label);
              });
              setGroupProg(false);
              if (grp) {
                const sharedGroupId = String(grp.members[0]?.ex?.groupId || grp.groupId || 'listen-part-1').trim();
                grp.members.forEach((m) => {
                  m.ex.groupId = sharedGroupId;
                  m.ex[fieldKey] = result.url;
                });
              }
              renderEditorBody();
              if (result.uploadedToServer) {
                if (result.storage === 'github+cloudflare' || result.githubSynced) {
                  setSyncStatus('Saved to GitHub + Cloudflare');
                  toast(`Uploaded ${file.name} for all questions in this group.`);
                } else {
                  setSyncStatus('Saved to Cloudflare storage');
                  toast(`Uploaded ${file.name} for all questions in this group.`);
                }
              } else {
                setSyncStatus('Media attached');
                toast(`Attached ${file.name} to top images.`);
              }
            } catch (err) {
              setGroupProg(false);
              setSyncStatus('Media error');
              toast(err instanceof Error ? err.message : 'Failed to attach media.', 'error');
            } finally {
              fileInp.value = '';
            }
          };
        });

        container.querySelectorAll('[data-ex-upload]').forEach((fileInp) => {
          fileInp.onchange = async () => {
            const file = fileInp.files && fileInp.files[0];
            if (!file) return;
            const [gIdxStr, fieldKey] = fileInp.getAttribute('data-ex-upload').split(':');
            const gIdx = Number(gIdxStr);
            const kindHint =
              fieldKey === 'videoUrl' ? 'video' : fieldKey === 'audioUrl' ? 'audio' : 'image';
            const progEl = container.querySelector(`[data-ex-progress="${gIdx}"]`);
            const progLabelEl = progEl ? progEl.querySelector('.admin-media-progress-label') : null;
            const progPctEl = progEl ? progEl.querySelector('.admin-media-progress-pct') : null;
            const progFillEl = progEl ? progEl.querySelector('.admin-media-progress-fill') : null;
            const setExProgress = (visible, pct, label) => {
              if (!progEl) return;
              progEl.hidden = !visible;
              if (visible) {
                const safePct = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
                if (progLabelEl && label) progLabelEl.textContent = label;
                if (progPctEl) progPctEl.textContent = `${safePct}%`;
                if (progFillEl) progFillEl.style.width = `${safePct}%`;
              }
            };
            try {
              setSyncStatus(`Uploading ${file.name}…`);
              if (file.size > CHUNKED_UPLOAD_THRESHOLD_BYTES && hasBackend()) {
                setExProgress(true, 1, `Preparing ${file.name}…`);
              }
              const result = await uploadAdminMediaFile(file, kindHint, ({ percent, label }) => {
                setExProgress(true, percent, label);
                if (label) setSyncStatus(label);
              });
              setExProgress(false);
              if (state.editingExercisesList[gIdx]) {
                if (fieldKey === 'audioUrl') {
                  markManualAudioEdit(state.editingExercisesList[gIdx], result.url, 'audioUrl');
                } else {
                  state.editingExercisesList[gIdx][fieldKey] = result.url;
                }
                // If uploading an image for a shared-bank group (reading or listening), propagate to matching groupId siblings of the SAME type
                if (
                  isSharedBankExType(state.editingExercisesList[gIdx].type) &&
                  state.editingExercisesList[gIdx].groupId &&
                  fieldKey.endsWith('Image')
                ) {
                  const gId = String(state.editingExercisesList[gIdx].groupId).trim().toLowerCase();
                  const lId = String(state.editingExercisesList[gIdx].lessonId || '').trim().toLowerCase();
                  const srcType = String(state.editingExercisesList[gIdx].type || '').trim().toLowerCase();
                  state.editingExercisesList.forEach((row, rIdx) => {
                    if (
                      rIdx !== gIdx &&
                      String(row.type || '').trim().toLowerCase() === srcType &&
                      String(row.lessonId || '').trim().toLowerCase() === lId &&
                      String(row.groupId || '').trim().toLowerCase() === gId
                    ) {
                      row[fieldKey] = result.url;
                    }
                  });
                }
              }
              renderEditorBody();
              if (result.uploadedToServer) {
                if (result.storage === 'github+cloudflare' || result.githubSynced) {
                  setSyncStatus(result.firebaseMediaSynced ? 'Saved to Firebase Cloud + GitHub/Cloudflare' : 'Saved to GitHub + Cloudflare');
                  toast(
                    result.firebaseMediaSynced
                      ? `Uploaded ${file.name} to Firebase Cloud + GitHub/Cloudflare.`
                      : `Uploaded ${file.name} to GitHub + Cloudflare storage.`
                  );
                } else if (result.overGithubLimit) {
                  setSyncStatus('Saved to Cloudflare storage (>100 MB)');
                  toast(`Uploaded ${file.name} to Cloudflare storage (>100 MB).`);
                } else if (result.firebaseMediaSynced) {
                  setSyncStatus('Saved to Firebase Cloud + Server');
                  toast(`Uploaded ${file.name} to Firebase Cloud + Server (visible on all devices without VPN).`);
                } else if (result.githubError && !result.githubSkipped) {
                  setSyncStatus('Saved to Cloudflare storage (GitHub retry pending)');
                  showAdminGithubSyncAlert(
                    `"${file.name}" saved to Cloudflare only (${result.githubError}). Saving will auto-retry GitHub commit, or click "Sync to GitHub Now" so non-VPN devices load it.`
                  );
                  toast(formatMediaUploadGithubNote(file.name, result.githubError), 'info');
                } else {
                  setSyncStatus('Saved to Cloudflare storage (GitHub retry pending)');
                  showAdminGithubSyncAlert(
                    `"${file.name}" saved to Cloudflare only. Saving will auto-retry GitHub commit, or click "Sync to GitHub Now" so non-VPN devices load it.`
                  );
                  toast(`Uploaded ${file.name} to Cloudflare storage (will retry GitHub sync on Save).`, 'info');
                }
              } else if (result.firebaseMediaSynced) {
                setSyncStatus('Saved to Firebase Cloud');
                toast(`Saved ${file.name} to Firebase Cloud (loads across all devices without VPN). Click Save All Exercises to keep.`);
              } else {
                setSyncStatus('Media attached');
                toast(`Attached ${file.name} successfully.`);
              }
            } catch (err) {
              setExProgress(false);
              setSyncStatus('Media error');
              toast(err instanceof Error ? err.message : 'Failed to attach media.', 'error');
            } finally {
              fileInp.value = '';
            }
          };
        });

        container.querySelectorAll('[data-ex-field]').forEach((inp) => {
          inp.oninput = () => {
            const [gIdxStr, fieldKey] = inp.getAttribute('data-ex-field').split(':');
            const gIdx = Number(gIdxStr);
            const row = state.editingExercisesList[gIdx];
            if (!row) return;
            const prevVal = String(row[fieldKey] || '');
            const nextVal = inp.value;
            row[fieldKey] = nextVal;

            if (fieldKey === 'audioUrl') {
              markManualAudioEdit(row, nextVal, 'audioUrl');
              if (inp.dataset.origPlaceholder) {
                inp.placeholder = inp.dataset.origPlaceholder;
              }
            } else if (isStories && (fieldKey === 'question' || fieldKey === 'audioText' || fieldKey === 'audioVoice')) {
              const rec = reconcileRowAudioOnTextOrVoiceChange(row, {
                getText: computeExerciseSpokenTrackerText,
                audioKey: 'audioUrl'
              });
              if (rec.changed) {
                syncExerciseAudioPreviewUi(container, gIdx, rec.nextAudio, rec.autoCleared);
              }
            }

            if (fieldKey === 'videoUrl') {
              const parsedVal = parseAdminVideoSource(nextVal);
              if (nextVal && parsedVal.isExternal) {
                exVideoModeMap.set(row, 'link');
              }
              const previewHost = container.querySelector(`[data-ex-video-preview="${gIdx}"]`);
              if (previewHost) {
                previewHost.innerHTML = renderExVideoPreviewInnerHTML(nextVal);
                if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
                  window.LinguaBackend.hydrateMediaElements(previewHost);
                }
              }
            }

            if (fieldKey === 'question' && inp.hasAttribute('data-ex-blank-question')) {
              const wrap = container.querySelector(`[data-ex-blank-answers-wrap="${gIdx}"]`);
              if (wrap) {
                const prevSlots = Math.max(1, countAdminFillBlanks(prevVal));
                const nextSlots = Math.max(1, countAdminFillBlanks(nextVal));
                if (prevSlots !== nextSlots) {
                  wrap.innerHTML = renderAdminBlankAnswerInputsHTML({
                    prefixAttr: 'data-ex-blank-ans',
                    itemIndex: gIdx,
                    questionText: nextVal,
                    rawAnswer: row.answer || ''
                  });
                  bindExBlankAnswerInputs(wrap);
                }
              }
            }

            // Keep shared-bank Option A–E text/image/title fields synchronized across sibling rows of the SAME bank type & group
            if (
              isSharedBankExType(row.type) &&
              row.groupId &&
              (/^option[A-E](Image)?$/.test(fieldKey) || fieldKey === 'groupTitle')
            ) {
              const gId = String(row.groupId).trim().toLowerCase();
              const lId = String(row.lessonId || '').trim().toLowerCase();
              const rType = String(row.type || '').trim().toLowerCase();
              state.editingExercisesList.forEach((sib, sIdx) => {
                if (
                  sIdx !== gIdx &&
                  String(sib.type || '').trim().toLowerCase() === rType &&
                  String(sib.lessonId || '').trim().toLowerCase() === lId &&
                  String(sib.groupId || '').trim().toLowerCase() === gId &&
                  (!sib[fieldKey] || String(sib[fieldKey]) === prevVal)
                ) {
                  sib[fieldKey] = nextVal;
                  const sibInp = container.querySelector(`[data-ex-field="${sIdx}:${fieldKey}"]`);
                  if (sibInp && sibInp.value !== nextVal) sibInp.value = nextVal;
                }
              });
            }
          };
          const [, fk] = inp.getAttribute('data-ex-field').split(':');
          if (fk === 'imageUrl' || fk === 'audioUrl' || fk === 'videoUrl') {
            inp.onchange = () => renderEditorBody();
          } else if (inp.tagName === 'SELECT') {
            inp.onchange = inp.oninput;
          }
        });

        container.querySelectorAll('[data-ex-video-mode]').forEach((btn) => {
          btn.onclick = () => {
            const [gIdxStr, nextMode] = btn.getAttribute('data-ex-video-mode').split(':');
            const gIdx = Number(gIdxStr);
            const row = state.editingExercisesList[gIdx];
            if (!row) return;
            const prevMode = getExVideoMode(row);
            if (prevMode === nextMode) return;
            const curVal = String(row.videoUrl || row.video_url || row.video || '').trim();
            const parsedCur = parseAdminVideoSource(curVal);
            if (nextMode === 'link') {
              if (curVal && !parsedCur.isExternal) {
                exVideoUploadStashMap.set(row, curVal);
                row.videoUrl = exVideoLinkStashMap.get(row) || '';
              }
            } else {
              if (curVal && parsedCur.isExternal) {
                exVideoLinkStashMap.set(row, curVal);
                row.videoUrl = exVideoUploadStashMap.get(row) || '';
              }
            }
            exVideoModeMap.set(row, nextMode === 'link' ? 'link' : 'upload');
            renderEditorBody();
            if (nextMode === 'link') {
              const targetInp = container.querySelector(`[data-ex-field="${gIdx}:videoUrl"]`);
              if (targetInp) {
                try {
                  targetInp.focus();
                } catch (_) {}
              }
            }
          };
        });

        container.querySelectorAll('[data-ex-video-browse]').forEach((btn) => {
          btn.onclick = async () => {
            const gIdx = Number(btn.getAttribute('data-ex-video-browse'));
            const row = state.editingExercisesList[gIdx];
            const libEl = container.querySelector(`[data-ex-video-lib="${gIdx}"]`);
            if (!row || !libEl) return;
            if (!libEl.hidden) {
              libEl.hidden = true;
              return;
            }
            libEl.hidden = false;
            libEl.innerHTML = '<span class="admin-media-preview-label">Loading media library…</span>';
            const choices = await loadMediaLibraryChoices('video');
            if (!choices.length) {
              libEl.innerHTML = '<span class="admin-media-preview-label">No existing video files found yet.</span>';
              return;
            }
            libEl.innerHTML = choices
              .map(
                (c) =>
                  `<button type="button" class="admin-media-chip" data-pick-ex-video="${escapeHTML(c.url)}" title="${escapeHTML(
                    c.url
                  )}">${escapeHTML(c.label)}</button>`
              )
              .join('');
            libEl.querySelectorAll('[data-pick-ex-video]').forEach((chip) => {
              chip.onclick = () => {
                const picked = chip.getAttribute('data-pick-ex-video') || '';
                row.videoUrl = picked;
                exVideoModeMap.set(row, 'upload');
                renderEditorBody();
              };
            });
          };
        });

        const bindExBlankAnswerInputs = (rootEl) => {
          (rootEl || container).querySelectorAll('[data-ex-blank-ans]').forEach((ansInp) => {
            ansInp.oninput = () => {
              const [gIdxStr] = ansInp.getAttribute('data-ex-blank-ans').split(':');
              const gIdx = Number(gIdxStr);
              const row = state.editingExercisesList[gIdx];
              if (!row) return;
              const allSlotInputs = Array.from(
                container.querySelectorAll(`[data-ex-blank-ans^="${gIdx}:"]`)
              );
              row.answer = joinAdminAnswerSlots(allSlotInputs.map((el) => el.value));
            };
          });
        };
        bindExBlankAnswerInputs(container);

        container.querySelectorAll('[data-ex-insert-blank]').forEach((btn) => {
          btn.onclick = () => {
            const gIdx = Number(btn.getAttribute('data-ex-insert-blank'));
            const row = state.editingExercisesList[gIdx];
            const qInp = container.querySelector(`[data-ex-blank-question="${gIdx}"]`);
            if (!row || !qInp) return;
            const cur = String(qInp.value || '');
            const start = typeof qInp.selectionStart === 'number' ? qInp.selectionStart : cur.length;
            const end = typeof qInp.selectionEnd === 'number' ? qInp.selectionEnd : cur.length;
            const nextVal = `${cur.slice(0, start)} ____ ${cur.slice(end)}`.replace(/\s{2,}/g, ' ');
            qInp.value = nextVal;
            row.question = nextVal;
            const wrap = container.querySelector(`[data-ex-blank-answers-wrap="${gIdx}"]`);
            if (wrap) {
              wrap.innerHTML = renderAdminBlankAnswerInputsHTML({
                prefixAttr: 'data-ex-blank-ans',
                itemIndex: gIdx,
                questionText: nextVal,
                rawAnswer: row.answer || ''
              });
              bindExBlankAnswerInputs(wrap);
            }
            qInp.focus();
          };
        });

        container.querySelectorAll('[data-ex-clear-img]').forEach((btn) => {
          btn.onclick = () => {
            const [gIdxStr, fieldKey] = btn.getAttribute('data-ex-clear-img').split(':');
            const gIdx = Number(gIdxStr);
            const row = state.editingExercisesList[gIdx];
            if (!row || !fieldKey) return;
            if (fieldKey === 'audioUrl') {
              markManualAudioEdit(row, '', 'audioUrl');
            } else {
              row[fieldKey] = '';
            }
            if (fieldKey === 'videoUrl') {
              exVideoUploadStashMap.delete(row);
              exVideoLinkStashMap.delete(row);
            }
            if (
              isSharedBankExType(row.type) &&
              row.groupId &&
              fieldKey.endsWith('Image')
            ) {
              const gId = String(row.groupId).trim().toLowerCase();
              const lId = String(row.lessonId || '').trim().toLowerCase();
              const rType = String(row.type || '').trim().toLowerCase();
              state.editingExercisesList.forEach((sib, sIdx) => {
                if (
                  sIdx !== gIdx &&
                  String(sib.type || '').trim().toLowerCase() === rType &&
                  String(sib.lessonId || '').trim().toLowerCase() === lId &&
                  String(sib.groupId || '').trim().toLowerCase() === gId
                ) {
                  sib[fieldKey] = '';
                }
              });
            }
            renderEditorBody();
            toast(
              fieldKey === 'audioUrl'
                ? 'Cleared question audio. Click Save All Exercises to persist.'
                : fieldKey === 'videoUrl'
                ? 'Cleared question video. Click Save All Exercises to persist.'
                : fieldKey === 'imageUrl'
                ? 'Removed question image. Click Save All Exercises to persist.'
                : 'Removed option image. Click Save All Exercises to persist.'
            );
          };
        });

        container.querySelectorAll('[data-ex-group-clear-img]').forEach((btn) => {
          btn.onclick = () => {
            const [gKey, fieldKey] = btn.getAttribute('data-ex-group-clear-img').split(':');
            const grp = groupLookup.get(gKey);
            if (!grp || !fieldKey) return;
            grp.members.forEach((m) => {
              m.ex[fieldKey] = '';
            });
            renderEditorBody();
            toast('Removed group option image. Click Save All Exercises to persist.');
          };
        });

        container.querySelectorAll('[data-ex-group-clear-all-imgs]').forEach((btn) => {
          btn.onclick = () => {
            const gKey = btn.getAttribute('data-ex-group-clear-all-imgs');
            const grp = groupLookup.get(gKey);
            if (!grp) return;
            grp.members.forEach((m) => {
              ['A', 'B', 'C', 'D', 'E'].forEach((L) => {
                m.ex[`option${L}Image`] = '';
              });
            });
            renderEditorBody();
            toast('Cleared all top images in this group. Click Save All Exercises to persist.');
          };
        });

        container.querySelectorAll('[data-ex-clear-all-imgs]').forEach((btn) => {
          btn.onclick = () => {
            const gIdx = Number(btn.getAttribute('data-ex-clear-all-imgs'));
            const row = state.editingExercisesList[gIdx];
            if (!row) return;
            ['A', 'B', 'C', 'D', 'E'].forEach((L) => {
              row[`option${L}Image`] = '';
            });
            if (isSharedBankExType(row.type) && row.groupId) {
              const gId = String(row.groupId).trim().toLowerCase();
              const lId = String(row.lessonId || '').trim().toLowerCase();
              const rType = String(row.type || '').trim().toLowerCase();
              state.editingExercisesList.forEach((sib, sIdx) => {
                if (
                  sIdx !== gIdx &&
                  String(sib.type || '').trim().toLowerCase() === rType &&
                  String(sib.lessonId || '').trim().toLowerCase() === lId &&
                  String(sib.groupId || '').trim().toLowerCase() === gId
                ) {
                  ['A', 'B', 'C', 'D', 'E'].forEach((L) => {
                    sib[`option${L}Image`] = '';
                  });
                }
              });
            }
            renderEditorBody();
            toast('Cleared all option images on this question. Click Save All Exercises to persist.');
          };
        });

        container.querySelectorAll('[data-ex-dup]').forEach((btn) => {
          btn.onclick = () => {
            const gIdx = Number(btn.getAttribute('data-ex-dup'));
            const src = state.editingExercisesList[gIdx];
            if (!src) return;
            const currentLsnId = src.lessonId || state.editingExercisesLessonId || (lessonsList[0] ? lessonsList[0].id : '');
            openDuplicateModal({
              useSubModal: true,
              entityLabel: 'Exercise',
              sourceTitle: src.question || src.pinyin || 'Exercise Question',
              hideIdField: true,
              showTargetLessonSelect: lessonsList.length > 0,
              lessonOptions: lessonsList,
              defaultLessonId: currentLsnId,
              helpText: 'Enter the new question/title. Copies type, options A–E, images, audio, pinyin, answer & explanation into the chosen lesson.',
              onConfirm: async ({ newTitle, targetLessonId }) => {
                const destLesson = targetLessonId || currentLsnId;
                const sameLesson = isSameId(destLesson, currentLsnId);
                const destOrders = (state.editingExercisesList || [])
                  .filter((x) => isSameId(x.lessonId, destLesson))
                  .map((x) => Number(x.order) || 0);
                const nextOrder = (destOrders.length ? Math.max(...destOrders) : 0) + 1;
                const clone = {
                  ...src,
                  lessonId: destLesson,
                  question: newTitle,
                  order: nextOrder
                };
                if (computeExerciseSpokenTrackerText(clone) !== computeExerciseSpokenTrackerText(src)) {
                  clone.audioUrl = '';
                  if ('audio' in clone) clone.audio = '';
                  if ('audio_url' in clone) clone.audio_url = '';
                }
                if (sameLesson) {
                  state.editingExercisesList.splice(gIdx + 1, 0, clone);
                } else {
                  state.editingExercisesList.push(clone);
                }
                const cleaned = prepareCleanedExercises(state.editingExercisesList, { strictValidate: false });
                const res = await getContentStore().importExercisesLocal({
                  target: target,
                  mode: 'replace_all',
                  rows: cleaned
                });
                if (target === 'stories') {
                  state.storiesData.Exercises = res.exercises || cleaned;
                } else {
                  state.lessonsData.Exercises = res.exercises || cleaned;
                  if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
                    window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
                      allowEmpty: true,
                      exercises: state.lessonsData.Exercises || []
                    });
                  }
                }
                state.editingExercisesList = cloneArray(res.exercises || cleaned);
                initAudioBaseline(state.editingExercisesList, {
                  getText: computeExerciseSpokenTrackerText,
                  audioKey: 'audioUrl'
                });
                renderEditorBody();
                updateNavCounts();
                renderActiveTab();
                applySyncFeedback(
                  res,
                  `Duplicated exercise into "${destLesson}" & synced.`,
                  `Duplicated exercise into "${destLesson}" locally.`
                );
              }
            });
          };
        });

        container.querySelectorAll('[data-ex-del]').forEach((btn) => {
          btn.onclick = () => {
            const gIdx = Number(btn.getAttribute('data-ex-del'));
            state.editingExercisesList.splice(gIdx, 1);
            renderEditorBody();
          };
        });

        const fileInput = document.getElementById('exFileInput');
        if (fileInput) {
          fileInput.onchange = async () => {
            const file = fileInput.files && fileInput.files[0];
            if (!file) return;
            if (typeof window.XLSX === 'undefined' && window.LinguaContentStore && typeof window.LinguaContentStore.ensureXlsxLoaded === 'function') {
              await window.LinguaContentStore.ensureXlsxLoaded().catch(() => null);
            }
            if (typeof window.XLSX === 'undefined') {
              toast('Excel library could not be loaded.', 'error');
              return;
            }
            try {
              const buf = await file.arrayBuffer();
              const wb = window.XLSX.read(buf, { type: 'array' });
              const sheetName = wb.SheetNames.includes('Exercises') ? 'Exercises' : wb.SheetNames[0];
              if (!sheetName) {
                toast('No worksheet found in file.', 'error');
                return;
              }
              const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });
              const parsed = rows.map((r, i) =>
                normalizeAdminExerciseItem(
                  {
                    ...r,
                    lessonId: firstNonEmptyEx(r.lessonId, r.LessonId, r['Lesson ID'], r.lesson_id, state.editingExercisesLessonId)
                  },
                  i
                )
              );
              initAudioBaseline(parsed, {
                getText: computeExerciseSpokenTrackerText,
                audioKey: 'audioUrl'
              });
              state.editingExercisesList = state.editingExercisesList.concat(parsed);
              renderEditorBody();
              toast(`Imported ${parsed.length} exercise rows from ${file.name}. Review and click Save All Exercises to persist.`);
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to parse Excel file.', 'error');
            } finally {
              fileInput.value = '';
            }
          };
        }

        const tplBtn = document.getElementById('exDownloadTplBtn');
        if (tplBtn) {
          tplBtn.onclick = async () => {
            if (typeof window.XLSX === 'undefined' && window.LinguaContentStore && typeof window.LinguaContentStore.ensureXlsxLoaded === 'function') {
              await window.LinguaContentStore.ensureXlsxLoaded().catch(() => null);
            }
            if (typeof window.XLSX === 'undefined') {
              toast('Excel library could not be loaded.', 'error');
              return;
            }
            const sampleRows = filtered.length ? filtered : [
              {
                lessonId: state.editingExercisesLessonId || 'lesson-01',
                order: 1,
                type: 'listening',
                groupId: '',
                groupTitle: '',
                pinyin: '',
                question: 'Listen to the audio and choose the correct answer.',
                imageUrl: '',
                videoUrl: '',
                audioUrl: '',
                audioText: '我每天坐公交车去上班。',
                optionA: '北京',
                optionB: '上海',
                optionC: '西安',
                optionD: '',
                optionE: '',
                optionAImage: '',
                optionBImage: '',
                optionCImage: '',
                optionDImage: '',
                optionEImage: '',
                answer: 'A',
                explanation: '公交车 (gōngjiāochē) means bus.'
              },
              {
                lessonId: state.editingExercisesLessonId || 'lesson-01',
                order: 2,
                type: 'pinyin-write',
                groupId: '',
                groupTitle: '',
                pinyin: '',
                question: '妈妈 ____ 孩子们 ____。',
                imageUrl: '',
                videoUrl: '',
                audioUrl: '',
                audioText: '',
                optionA: '',
                optionB: '',
                optionC: '',
                optionD: '',
                optionE: '',
                optionAImage: '',
                optionBImage: '',
                optionCImage: '',
                optionDImage: '',
                optionEImage: '',
                answer: '给|为;;做饭|做晚饭',
                explanation: 'Use ;; to separate answers for multiple blanks and | for alternate accepted answers.'
              }
            ];
            const ws = window.XLSX.utils.json_to_sheet(sampleRows);
            const wb = window.XLSX.utils.book_new();
            window.XLSX.utils.book_append_sheet(wb, ws, 'Exercises');
            window.XLSX.writeFile(wb, `jiedeedu-${target}-exercises-template.xlsx`);
            toast('Downloaded exercise template (.xlsx).');
          };
        }
        if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
          window.LinguaBackend.hydrateMediaElements(container);
        }
      };

      renderEditorBody();
      setModalDirtySnapshot(() => JSON.stringify(state.editingExercisesList || []));

      const closeBtn = document.getElementById('exCloseModalBtn');
      if (closeBtn) closeBtn.onclick = requestCloseModal;
      const cancelBtn = document.getElementById('exCancelBtn');
      if (cancelBtn) cancelBtn.onclick = requestCloseModal;

      const commitBtn = document.getElementById('exCommitBtn');
      if (commitBtn) {
        commitBtn.onclick = async () => {
          commitBtn.disabled = true;
          commitBtn.textContent = 'Saving…';
          try {
            if (isStories) {
              (state.editingExercisesList || []).forEach((row) => {
                reconcileRowAudioOnTextOrVoiceChange(row, {
                  getText: computeExerciseSpokenTrackerText,
                  audioKey: 'audioUrl'
                });
              });
            }
            const cleaned = prepareCleanedExercises(state.editingExercisesList, { strictValidate: true });

            let exGen = { generatedCount: 0, reusedCount: 0, failedCount: 0 };
            if (isStories) {
              setSyncStatus('Generating natural audio…');
              exGen = await autoGeneratePendingRowsForSave({
                rows: cleaned,
                prefix: 'story-ex',
                lessonId: state.editingExercisesLessonId || 'story-01',
                audioKey: 'audioUrl',
                getText: computeExerciseSpokenTrackerText,
                getOrder: (r, i) => Number(r.order) || i + 1,
                onProgress: ({ done, total }) => {
                  commitBtn.textContent = `Generating audio ${Math.min(done + 1, total)}/${total}…`;
                }
              });
              commitBtn.textContent = 'Saving…';
            }

            const res = await getContentStore().importExercisesLocal({
              target: target,
              mode: 'replace_all',
              rows: cleaned
            });

            if (target === 'stories') {
              state.storiesData.Exercises = res.exercises || cleaned;
            } else {
              state.lessonsData.Exercises = res.exercises || cleaned;
              if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
                window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
                  allowEmpty: true,
                  exercises: state.lessonsData.Exercises || []
                });
              }
              if (window.LinguaAuth && typeof window.LinguaAuth.saveLessonCatalogItems === 'function') {
                const catalogSyncItems = (state.lessonsData.Lessons || []).map((l) => {
                  const pr = window.LinguaAuth.getLessonPricing(l);
                  const exCnt = getLessonExerciseCountAdmin(l.id);
                  return {
                    lessonId: l.id,
                    title: l.title || l.id,
                    course: getLessonCourse(l),
                    accessType: pr.accessType,
                    price: pr.price,
                    practicePrice: Number(l.practicePrice) > 0 ? Number(l.practicePrice) : 0,
                    hasExercises: exCnt > 0
                  };
                });
                if (catalogSyncItems.length) {
                  await window.LinguaAuth.saveLessonCatalogItems(catalogSyncItems).catch(() => {});
                }
              }
            }

            closeModal();
            const genAudioTotal = (exGen.generatedCount || 0) + (exGen.reusedCount || 0);
            const audioNote = genAudioTotal > 0 ? ` Selected natural audio for ${genAudioTotal} exercise(s).` : '';
            applySyncFeedback(
              res,
              `Saved ${cleaned.length} exercise(s) to Excel & DB!${audioNote}`,
              `Saved ${cleaned.length} exercise(s) locally.${audioNote}`
            );
            if (exGen.failedCount > 0) {
              toast(`Exercises saved, but ${exGen.failedCount} audio file(s) could not be synthesized right now (${exGen.lastError || 'retry Generate'}).`, 'info');
            }
            renderActiveTab();
          } catch (err) {
            commitBtn.disabled = false;
            commitBtn.textContent = '💾 Save All Exercises';
            toast(err instanceof Error ? err.message : 'Failed to save exercises.', 'error');
          }
        };
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not open exercise editor modal.', 'error');
    }
  }

  // --- Tab 2: Stories & Exercises ---
  function renderStoriesTab(viewport) {
    const stories = state.storiesData.Lessons || [];
    const scenes = state.storiesData.Story || [];
    const exercises = state.storiesData.Exercises || [];
    const featSet = new Set(((state.siteConfig && state.siteConfig.featuredStoryIds) || []).map((x) => x.toLowerCase()));
    const q = state.filters.storySearch.toLowerCase();
    const filtered = stories.filter(
      (s) =>
        !q ||
        String(s.title || '').toLowerCase().includes(q) ||
        String(s.chineseTitle || '').toLowerCase().includes(q) ||
        String(s.id || '').toLowerCase().includes(q)
    );

    viewport.innerHTML = `
      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>
              Stories &amp; Reading Lessons (${stories.length})
              <span class="admin-feat-count-pill" data-featured-count-badge="featuredStoryIds">${featSet.size} Featured on Home</span>
            </h2>
            <p>Create, edit, or delete Mandarin stories, reading scenes, vocabulary, featured status, and exercises.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="admin-btn admin-btn-secondary" id="btnUploadStoryExercises">Upload Exercises (.xlsx)</button>
            <button type="button" class="admin-btn admin-btn-primary" id="btnAddStory">+ New Story</button>
          </div>
        </div>
        ${renderWorkbookSyncToolbar('stories', 'stories.xlsx')}

        <div style="margin-bottom:14px; max-width:340px;">
          <input type="search" class="admin-input" id="storySearchInput" value="${escapeHTML(
            state.filters.storySearch
          )}" placeholder="Search story title or ID…" />
        </div>

        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Featured</th>
                <th>ID</th>
                <th>Story Title</th>
                <th>Level</th>
                <th class="num">Scenes</th>
                <th class="num">Exercises</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                filtered.length
                  ? filtered
                      .map((s) => {
                        const sScenes = scenes.filter((r) => isSameId(r.lessonId, s.id)).length;
                        const sEx = exercises.filter((r) => isSameId(r.lessonId, s.id)).length;
                        const isFeat = featSet.has(String(s.id || '').toLowerCase());
                        const storyShown = parseShowInStoryPageAdmin(s, true);
                        return `
                        <tr>
                          <td>
                            <input type="checkbox" data-feat-story="${escapeHTML(s.id)}" ${isFeat ? 'checked' : ''} aria-label="Feature ${escapeHTML(
                          s.title
                        )} on home" />
                          </td>
                          <td><code>${escapeHTML(s.id)}</code></td>
                          <td>
                            <strong>${escapeHTML(s.title || '')}</strong>
                            ${
                              !storyShown
                                ? `<span style="display:inline-block; margin-left:6px; padding:2px 7px; border-radius:4px; font-size:0.72rem; font-weight:700; background:#fef3c7; color:#b45309; border:1px solid #fde68a;">Hidden Draft</span>`
                                : ''
                            }
                            <div style="font-size:0.78rem; color:#64748b;">${escapeHTML(s.chineseTitle || '')} · ${escapeHTML(
                          s.pinyin || ''
                        )}</div>
                          </td>
                          <td>${escapeHTML(s.level || 'Beginner')}</td>
                          <td class="num">${sScenes}</td>
                          <td class="num">${sEx}</td>
                          <td>
                            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                              <a class="admin-btn admin-btn-secondary admin-btn-sm" href="story.html?id=${encodeURIComponent(
                                s.id
                              )}" target="_blank" rel="noopener">View ↗</a>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-edit-story="${escapeHTML(
                                s.id
                              )}">Edit</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-dup-story="${escapeHTML(
                                s.id
                              )}">Duplicate</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-ex-story="${escapeHTML(
                                s.id
                              )}">Exercises</button>
                              <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-del-story="${escapeHTML(
                                s.id
                              )}">Delete</button>
                            </div>
                          </td>
                        </tr>
                      `;
                      })
                      .join('')
                  : `<tr><td colspan="7" style="text-align:center; color:#64748b; padding:24px;">No matching stories found.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    wireWorkbookSyncToolbar(viewport);
    document.getElementById('storySearchInput').oninput = (e) => {
      state.filters.storySearch = e.target.value;
      renderStoriesTab(viewport);
    };
    document.getElementById('btnAddStory').onclick = () => openStoryEditorModal(null);
    document.getElementById('btnUploadStoryExercises').onclick = () => openExerciseSpreadsheetModal('stories', '');

    viewport.querySelectorAll('[data-feat-story]').forEach((cb) => {
      cb.onchange = () => toggleFeaturedId('featuredStoryIds', cb.getAttribute('data-feat-story'), cb.checked, cb);
    });
    viewport.querySelectorAll('[data-edit-story]').forEach((btn) => {
      btn.onclick = () => {
        const s = stories.find((x) => isSameId(x.id, btn.getAttribute('data-edit-story')));
        openStoryEditorModal(s || null);
      };
    });
    viewport.querySelectorAll('[data-dup-story]').forEach((btn) => {
      btn.onclick = () => {
        const src = stories.find((x) => isSameId(x.id, btn.getAttribute('data-dup-story')));
        if (!src) return;
        openDuplicateModal({
          entityLabel: 'Story',
          sourceTitle: src.title || src.id,
          sourceId: src.id,
          existingIds: stories.map((x) => x.id),
          helpText: 'Copies story metadata, video & poster, all reading scenes, vocabulary rows, and exercises into a new editable story.',
          onConfirm: async ({ newTitle, newId }) => {
            const copiedStory = { ...src, id: newId, title: newTitle, showInStoryPage: false };
            const copiedScenes = (state.storiesData.Story || [])
              .filter((r) => isSameId(r.lessonId, src.id))
              .map((r) => ({ ...r, lessonId: newId }));
            const copiedVocab = (state.storiesData.Vocabulary || [])
              .filter((r) => isSameId(r.lessonId, src.id))
              .map((r) => ({ ...r, lessonId: newId }));
            const copiedExercises = (state.storiesData.Exercises || [])
              .filter((r) => isSameId(r.lessonId, src.id))
              .map((r) => ({ ...r, lessonId: newId }));

            const res = await getContentStore().saveStoriesSheets({
              Lessons: [...stories, copiedStory],
              Story: [...(state.storiesData.Story || []), ...copiedScenes],
              Vocabulary: [...(state.storiesData.Vocabulary || []), ...copiedVocab],
              Exercises: [...(state.storiesData.Exercises || []), ...copiedExercises]
            });
            state.storiesData = { ...state.storiesData, ...res.sheets };
            updateNavCounts();
            applySyncFeedback(
              res,
              `Duplicated story "${newTitle}" (${newId}) & synced to Excel & DB.`,
              `Duplicated story "${newTitle}" (${newId}) locally.`
            );
            renderActiveTab();
          }
        });
      };
    });
    viewport.querySelectorAll('[data-ex-story]').forEach((btn) => {
      btn.onclick = () => openExerciseSpreadsheetModal('stories', btn.getAttribute('data-ex-story'));
    });
    viewport.querySelectorAll('[data-del-story]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute('data-del-story');
        openConfirmDialog({
          title: `Delete story "${id}"?`,
          message: 'This permanently deletes the story, its reading scenes, vocabulary, and exercises from Excel and the database.',
          confirmLabel: 'Delete Story',
          onConfirm: async () => {
            const nextLessons = stories.filter((x) => !isSameId(x.id, id));
            const nextScenes = state.storiesData.Story.filter((x) => !isSameId(x.lessonId, id));
            const nextVocab = state.storiesData.Vocabulary.filter((x) => !isSameId(x.lessonId, id));
            const nextExercises = (state.storiesData.Exercises || []).filter((x) => !isSameId(x.lessonId, id));
            try {
              const res = await getContentStore().saveStoriesSheets({
                Lessons: nextLessons,
                Story: nextScenes,
                Vocabulary: nextVocab,
                Exercises: nextExercises
              });
              state.storiesData = { ...state.storiesData, ...res.sheets };
              if (featSet.has(String(id || '').trim().toLowerCase())) {
                await toggleFeaturedId('featuredStoryIds', id, false);
              }
              updateNavCounts();
              applySyncFeedback(
                res,
                `Deleted story ${id} and synced to Excel & DB.`,
                `Deleted story ${id} locally.`
              );
              renderActiveTab();
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to delete story.', 'error');
            }
          }
        });
      };
    });
  }

  function openStoryEditorModal(story) {
    const isNew = !story;
    const base = story
      ? {
          ...story,
          video: story.video || story.videoUrl || story.video_url || '',
          poster: story.poster || story.posterUrl || story.poster_url || ''
        }
      : {
          id: `lesson-${String(state.storiesData.Lessons.length + 1).padStart(2, '0')}`,
          title: '',
          chineseTitle: '',
          pinyin: '',
          meaning: '',
          level: 'Beginner',
          description: '',
          video: '',
          poster: 'assets/images/story-01-cover-mx1lzo87-kjr0.jpg',
          showInStoryPage: false
        };

    const initialShowInStoryPage = isNew ? false : parseShowInStoryPageAdmin(base, true);

    state.editingStoryScenes = story
      ? state.storiesData.Story.filter((r) => isSameId(r.lessonId, story.id)).map((r) => ({ ...r }))
      : [{ lessonId: base.id, order: 1, chinese: '', pinyin: '', english: '', image: 'assets/images/s01-01-mx1lzwyi-d8nu.jpg', audio: '', audioVoice: '' }];

    state.editingStoryVocab = story
      ? state.storiesData.Vocabulary.filter((r) => isSameId(r.lessonId, story.id)).map((r) => ({ ...r }))
      : [{ lessonId: base.id, order: 1, character: '', pinyin: '', meaning: '', audio: '' }];

    initAudioBaseline(state.editingStoryScenes, {
      getText: (r) => r.chinese,
      audioKey: 'audio'
    });
    initAudioBaseline(state.editingStoryVocab, {
      getText: (r) => r.character,
      audioKey: 'audio'
    });

    const featSet = new Set(((state.siteConfig && state.siteConfig.featuredStoryIds) || []).map((x) => x.toLowerCase()));
    const isFeatured = featSet.has(String(base.id).toLowerCase());

    const renderSubLists = () => {
      const scenesBox = document.getElementById('storyScenesList');
      if (scenesBox) {
        scenesBox.innerHTML = state.editingStoryScenes
          .map(
            (sc, i) => `
          <div class="admin-subrow">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong>Scene #${i + 1}</strong>
              <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-rm-scene="${i}">Remove</button>
            </div>
            <div class="admin-grid-3">
              <div class="admin-field">
                <label>Chinese Sentence</label>
                <input type="text" class="admin-input" data-sc="${i}:chinese" value="${escapeHTML(sc.chinese || '')}" />
              </div>
              <div class="admin-field">
                <label>Pinyin</label>
                <input type="text" class="admin-input" data-sc="${i}:pinyin" value="${escapeHTML(sc.pinyin || '')}" />
              </div>
              <div class="admin-field">
                <label>English Meaning</label>
                <input type="text" class="admin-input" data-sc="${i}:english" value="${escapeHTML(sc.english || '')}" />
              </div>
            </div>
            <div class="admin-grid-2">
              ${renderMediaPickerField({
                id: `scImg_${i}`,
                label: 'Scene Image (Upload or URL)',
                value: sc.image || '',
                accept: 'image/*',
                kind: 'image'
              })}
              ${renderMediaPickerField({
                id: `scAud_${i}`,
                label: 'Scene Audio (Upload or /audio/... URL)',
                value: sc.audio || '',
                accept: 'audio/*',
                kind: 'audio'
              })}
            </div>
            <div class="admin-field" style="margin-top:6px;">
              <label style="font-size:0.74rem; font-weight:700; color:#475569;">Natural Mandarin Voice</label>
              <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                <select class="admin-select" style="font-size:0.8rem; max-width:260px;" data-sc="${i}:audioVoice">
                  <option value="" ${String(sc.audioVoice || sc.audio_voice || '').trim().toLowerCase() !== 'male' ? 'selected' : ''}>Female — Xiaoxiao (-8%, Default)</option>
                  <option value="male" ${String(sc.audioVoice || sc.audio_voice || '').trim().toLowerCase() === 'male' ? 'selected' : ''}>Male — Yunxi (-8%)</option>
                </select>
                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-gen-sc="${i}" title="Generate and select natural Mandarin audio MP3 for this scene">🔊 Generate Natural MP3</button>
              </div>
            </div>
          </div>
        `
          )
          .join('');
        wireMediaPickers(scenesBox);
        scenesBox.querySelectorAll('[data-sc]').forEach((inp) => {
          inp.oninput = () => {
            const [idxStr, key] = inp.getAttribute('data-sc').split(':');
            const idx = Number(idxStr);
            const row = state.editingStoryScenes[idx];
            if (!row) return;
            row[key] = inp.value;
            if (key === 'chinese' || key === 'audioVoice') {
              const rec = reconcileRowAudioOnTextOrVoiceChange(row, {
                getText: (r) => r.chinese,
                audioKey: 'audio'
              });
              if (rec.changed) {
                syncPickerAudioInputUi(document.getElementById(`scAud_${idx}`), rec.nextAudio, rec.autoCleared);
              }
            }
          };
          if (inp.tagName === 'SELECT') {
            inp.onchange = inp.oninput;
          }
        });
        scenesBox.querySelectorAll('[id^="scImg_"], [id^="scAud_"]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const [prefix, idx] = inp.id.split('_');
            const key = prefix === 'scImg' ? 'image' : 'audio';
            const row = state.editingStoryScenes[Number(idx)];
            if (!row) return;
            if (key === 'audio') {
              if (inp.dataset.programmaticAudioSync === '1') {
                delete inp.dataset.programmaticAudioSync;
                return;
              }
              markManualAudioEdit(row, getMediaInputValue(inp), 'audio');
              if (inp.dataset.origPlaceholder) inp.placeholder = inp.dataset.origPlaceholder;
            } else {
              row[key] = getMediaInputValue(inp);
            }
          });
        });
        scenesBox.querySelectorAll('[data-gen-sc]').forEach((btn) => {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-gen-sc'));
            const row = state.editingStoryScenes[idx];
            if (!row) return;
            const storyId = String(document.getElementById('stId')?.value || row.lessonId || 'story').trim();
            const chineseText = String(row.chinese || '').trim();
            if (!chineseText) {
              toast('Enter the Chinese sentence for this scene first.', 'info');
              return;
            }
            const origLabel = btn.textContent;
            btn.disabled = true;
            btn.textContent = 'Generating…';
            try {
              const gen = await generateAndSelectAudioForRow({
                row,
                prefix: 'story-line',
                lessonId: storyId,
                order: Number(row.order) || idx + 1,
                text: chineseText,
                voice: row.audioVoice || row.audio_voice || '',
                audioKey: 'audio'
              });
              syncPickerAudioInputUi(document.getElementById(`scAud_${idx}`), gen.url, false);
              toast(`Generated & selected natural ${gen.voice === 'male' ? 'Yunxi' : 'Xiaoxiao (-8%)'} audio for Scene #${idx + 1}. Click Save Story to persist.`);
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to generate scene audio.', 'error');
            } finally {
              if (btn.isConnected) {
                btn.disabled = false;
                btn.textContent = origLabel;
              }
            }
          };
        });
        scenesBox.querySelectorAll('[data-rm-scene]').forEach((b) => {
          b.onclick = () => {
            state.editingStoryScenes.splice(Number(b.getAttribute('data-rm-scene')), 1);
            renderSubLists();
          };
        });
      }

      const vocabBox = document.getElementById('storyVocabList');
      if (vocabBox) {
        vocabBox.innerHTML = state.editingStoryVocab
          .map(
            (v, i) => `
          <div class="admin-subrow">
            <div class="admin-grid-3">
              <div class="admin-field">
                <label>Character</label>
                <input type="text" class="admin-input" data-sv="${i}:character" value="${escapeHTML(v.character || '')}" />
              </div>
              <div class="admin-field">
                <label>Pinyin</label>
                <input type="text" class="admin-input" data-sv="${i}:pinyin" value="${escapeHTML(v.pinyin || '')}" />
              </div>
              <div class="admin-field">
                <label>Meaning</label>
                <input type="text" class="admin-input" data-sv="${i}:meaning" value="${escapeHTML(v.meaning || '')}" />
              </div>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:end; gap:10px; flex-wrap:wrap;">
              <div style="flex:1; min-width:220px;">
                ${renderMediaPickerField({
                  id: `svAud_${i}`,
                  label: 'Audio Path / Upload (Optional)',
                  value: v.audio || '',
                  accept: 'audio/*',
                  kind: 'audio',
                  placeholder: '/audio/vocab.mp3 or assets/audio/... (auto-generates on save if empty)'
                })}
              </div>
              <div class="admin-field" style="min-width:170px;">
                <label>Natural Mandarin Voice</label>
                <select class="admin-select" data-sv="${i}:audioVoice">
                  <option value="" ${String(v.audioVoice || '').toLowerCase() !== 'male' ? 'selected' : ''}>Female — Xiaoxiao (-8%, Default)</option>
                  <option value="male" ${String(v.audioVoice || '').toLowerCase() === 'male' ? 'selected' : ''}>Male — Yunxi (-8%)</option>
                </select>
              </div>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-gen-sv="${i}" title="Generate and select natural Mandarin audio MP3 for this word">🔊 Generate Natural MP3</button>
              <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-rm-sv="${i}">Remove</button>
            </div>
          </div>
        `
          )
          .join('');
        wireMediaPickers(vocabBox);
        vocabBox.querySelectorAll('[data-sv]').forEach((inp) => {
          inp.oninput = () => {
            const [idxStr, key] = inp.getAttribute('data-sv').split(':');
            const idx = Number(idxStr);
            const row = state.editingStoryVocab[idx];
            if (!row) return;
            row[key] = inp.value;
            if (key === 'character' || key === 'audioVoice') {
              const rec = reconcileRowAudioOnTextOrVoiceChange(row, {
                getText: (r) => r.character,
                audioKey: 'audio'
              });
              if (rec.changed) {
                syncPickerAudioInputUi(document.getElementById(`svAud_${idx}`), rec.nextAudio, rec.autoCleared);
              }
            }
          };
          if (inp.tagName === 'SELECT') inp.onchange = inp.oninput;
        });
        vocabBox.querySelectorAll('[id^="svAud_"]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.id.split('_')[1]);
            const row = state.editingStoryVocab[idx];
            if (!row) return;
            if (inp.dataset.programmaticAudioSync === '1') {
              delete inp.dataset.programmaticAudioSync;
              return;
            }
            markManualAudioEdit(row, getMediaInputValue(inp), 'audio');
            if (inp.dataset.origPlaceholder) inp.placeholder = inp.dataset.origPlaceholder;
          });
        });
        vocabBox.querySelectorAll('[data-gen-sv]').forEach((btn) => {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-gen-sv'));
            const row = state.editingStoryVocab[idx];
            if (!row) return;
            const storyId = String(document.getElementById('stId')?.value || row.lessonId || 'story').trim();
            const wordText = String(row.character || '').trim();
            if (!wordText) {
              toast('Enter the Mandarin character or word first.', 'info');
              return;
            }
            const origLabel = btn.textContent;
            btn.disabled = true;
            btn.textContent = 'Generating…';
            try {
              const gen = await generateAndSelectAudioForRow({
                row,
                prefix: 'story-vocab',
                lessonId: storyId,
                order: Number(row.order) || idx + 1,
                text: wordText,
                voice: row.audioVoice || row.audio_voice || '',
                audioKey: 'audio'
              });
              syncPickerAudioInputUi(document.getElementById(`svAud_${idx}`), gen.url, false);
              toast(`Generated & selected natural ${gen.voice === 'male' ? 'Yunxi' : 'Xiaoxiao (-8%)'} audio for "${wordText}".`);
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to generate vocabulary audio.', 'error');
            } finally {
              if (btn.isConnected) {
                btn.disabled = false;
                btn.textContent = origLabel;
              }
            }
          };
        });
        vocabBox.querySelectorAll('[data-rm-sv]').forEach((b) => {
          b.onclick = () => {
            state.editingStoryVocab.splice(Number(b.getAttribute('data-rm-sv')), 1);
            renderSubLists();
          };
        });
      }
    };

    openModal(`
      <div class="admin-panel-head" style="margin-bottom:14px;">
        <div>
          <h2>${isNew ? 'Create New Story' : `Edit Story: ${escapeHTML(base.title)}`}</h2>
          <p>Edit story metadata, upload video/poster files or URLs, and manage reading scenes &amp; vocabulary.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="stCloseModalBtn">✕</button>
      </div>

      <form id="storyEditForm">
        ${renderShowInLessonPageBanner({
          checkboxId: 'stShowInStoryPage',
          badgeId: 'stShowInStoryPageBadge',
          label: 'Show in Story page for students',
          checked: initialShowInStoryPage,
          noteHtml: isNew
            ? 'Unchecked by default for new stories. Leave unchecked while preparing scenes, vocabulary, and exercises, then check this box when ready for students.'
            : 'When checked, students can view this story on the Story page and Homepage (if featured). Uncheck to hide it from students everywhere as a draft.'
        })}
        <div class="admin-grid-3">
          <div class="admin-field">
            <label for="stId">Story ID *</label>
            <input type="text" class="admin-input" id="stId" value="${escapeHTML(base.id)}" ${isNew ? '' : 'readonly'} required />
          </div>
          <div class="admin-field">
            <label for="stTitle">English Title *</label>
            <input type="text" class="admin-input" id="stTitle" value="${escapeHTML(base.title || '')}" required />
          </div>
          <div class="admin-field">
            <label for="stLevel">Level</label>
            <input type="text" class="admin-input" id="stLevel" value="${escapeHTML(base.level || 'Beginner')}" />
          </div>
          <div class="admin-field">
            <label for="stChinese">Chinese Title</label>
            <input type="text" class="admin-input" id="stChinese" value="${escapeHTML(base.chineseTitle || '')}" />
          </div>
          <div class="admin-field">
            <label for="stPinyin">Pinyin</label>
            <input type="text" class="admin-input" id="stPinyin" value="${escapeHTML(base.pinyin || '')}" />
          </div>
          <div class="admin-field">
            <label for="stMeaning">Meaning</label>
            <input type="text" class="admin-input" id="stMeaning" value="${escapeHTML(base.meaning || '')}" />
          </div>
        </div>

        <div class="admin-field" style="margin-top:10px;">
          <label for="stDesc">Description</label>
          <textarea class="admin-textarea" id="stDesc">${escapeHTML(base.description || '')}</textarea>
        </div>

        <div class="admin-grid-2" style="margin-top:10px;">
          ${renderMediaPickerField({
            id: 'stVideo',
            label: 'Story Video (Upload or Link)',
            value: base.video || '',
            accept: 'video/*',
            kind: 'video',
            videoModeToggle: true
          })}
          ${renderMediaPickerField({
            id: 'stPoster',
            label: 'Story Poster Image (Upload or URL)',
            value: base.poster || '',
            accept: 'image/*',
            kind: 'image'
          })}
        </div>

        <label class="admin-check-row" style="margin:12px 0;">
          <input type="checkbox" id="stFeatured" ${isFeatured ? 'checked' : ''} />
          <span>Feature this Story on Homepage</span>
        </label>

        <div style="margin:14px 0;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <strong>Reading Scenes (${state.editingStoryScenes.length})</strong>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnAddScene">+ Add Scene</button>
          </div>
          <div id="storyScenesList" class="admin-sublist-box"></div>
        </div>

        <div style="margin:14px 0;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <strong>Vocabulary (${state.editingStoryVocab.length})</strong>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnAddStoryVocab">+ Add Word</button>
          </div>
          <div id="storyVocabList" class="admin-sublist-box"></div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:18px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="stCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="stSaveBtn">Save Story</button>
        </div>
      </form>
    `);

    renderSubLists();
    bindShowInLessonPageToggle('stShowInStoryPage', 'stShowInStoryPageBadge');
    setModalDirtySnapshot(() =>
      JSON.stringify({
        form: serializeModalFormSnapshot(document.getElementById('adminModalDialog')),
        scenes: state.editingStoryScenes || [],
        vocab: state.editingStoryVocab || []
      })
    );
    document.getElementById('stCloseModalBtn').onclick = requestCloseModal;
    document.getElementById('stCancelBtn').onclick = requestCloseModal;
    document.getElementById('btnAddScene').onclick = () => {
      const newScene = {
        lessonId: document.getElementById('stId').value.trim(),
        order: state.editingStoryScenes.length + 1,
        chinese: '',
        pinyin: '',
        english: '',
        image: '',
        audio: '',
        audioVoice: ''
      };
      initAudioBaseline([newScene], { getText: (r) => r.chinese, audioKey: 'audio' });
      state.editingStoryScenes.push(newScene);
      renderSubLists();
    };
    document.getElementById('btnAddStoryVocab').onclick = () => {
      const newVocab = {
        lessonId: document.getElementById('stId').value.trim(),
        order: state.editingStoryVocab.length + 1,
        character: '',
        pinyin: '',
        meaning: '',
        audio: '',
        audioVoice: ''
      };
      initAudioBaseline([newVocab], { getText: (r) => r.character, audioKey: 'audio' });
      state.editingStoryVocab.push(newVocab);
      renderSubLists();
    };

    let isStorySaving = false;
    const storyForm = document.getElementById('storyEditForm');
    storyForm.onsubmit = async (e) => {
      e.preventDefault();
      if (isStorySaving) return;
      isStorySaving = true;
      const saveBtn = document.getElementById('stSaveBtn');
      const origSaveLabel = saveBtn ? saveBtn.textContent : 'Save Story';
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
      }

      const id = document.getElementById('stId').value.trim();
      const isFeaturedChecked = Boolean(document.getElementById('stFeatured')?.checked);
      const showInStoryPage = Boolean(document.getElementById('stShowInStoryPage')?.checked);
      const record = {
        id,
        title: document.getElementById('stTitle').value.trim(),
        chineseTitle: document.getElementById('stChinese').value.trim(),
        pinyin: document.getElementById('stPinyin').value.trim(),
        meaning: document.getElementById('stMeaning').value.trim(),
        level: document.getElementById('stLevel').value.trim() || 'Beginner',
        description: document.getElementById('stDesc').value.trim(),
        video: getMediaInputValue(document.getElementById('stVideo')),
        poster: getMediaInputValue(document.getElementById('stPoster')),
        showInStoryPage
      };

      const existingLessons = Array.isArray(state.storiesData?.Lessons) ? [...state.storiesData.Lessons] : [];
      const idx = existingLessons.findIndex((x) => isSameId(x.id, id));
      if (idx >= 0) existingLessons[idx] = record;
      else existingLessons.push(record);

      // Sync any directly edited media inputs from DOM before saving so no uploaded scene image/audio is ever lost
      state.editingStoryScenes.forEach((sc, i) => {
        const imgInp = document.getElementById(`scImg_${i}`);
        const audInp = document.getElementById(`scAud_${i}`);
        if (imgInp) sc.image = getMediaInputValue(imgInp);
        if (audInp) sc.audio = getMediaInputValue(audInp);
        reconcileRowAudioOnTextOrVoiceChange(sc, { getText: (r) => r.chinese, audioKey: 'audio' });
      });
      state.editingStoryVocab.forEach((v, i) => {
        const audInp = document.getElementById(`svAud_${i}`);
        if (audInp) v.audio = getMediaInputValue(audInp);
        reconcileRowAudioOnTextOrVoiceChange(v, { getText: (r) => r.character, audioKey: 'audio' });
      });

      const keptScenes = (Array.isArray(state.storiesData?.Story) ? state.storiesData.Story : []).filter((x) => !isSameId(x.lessonId, id));
      const cleanScenes = state.editingStoryScenes
        .filter((sc) => sc.chinese || sc.english || sc.pinyin || sc.image || sc.audio)
        .map((sc, i) => {
          const rawV = String(sc.audioVoice || sc.audio_voice || '').trim().toLowerCase();
          return {
            ...sc,
            lessonId: id,
            order: i + 1,
            audioVoice: rawV === 'male' ? 'male' : rawV === 'female' ? 'female' : ''
          };
        });

      const keptVocab = (Array.isArray(state.storiesData?.Vocabulary) ? state.storiesData.Vocabulary : []).filter((x) => !isSameId(x.lessonId, id));
      const cleanVocab = state.editingStoryVocab
        .filter((v) => v.character || v.meaning || v.pinyin || v.audio)
        .map((v, i) => {
          const rawV = String(v.audioVoice || v.audio_voice || '').trim().toLowerCase();
          return {
            ...v,
            lessonId: id,
            order: i + 1,
            audioVoice: rawV === 'male' ? 'male' : rawV === 'female' ? 'female' : ''
          };
        });

      try {
        setSyncStatus('Generating natural audio…');
        const sceneGen = await autoGeneratePendingRowsForSave({
          rows: cleanScenes,
          prefix: 'story-line',
          lessonId: id,
          audioKey: 'audio',
          getText: (r) => r.chinese,
          getOrder: (r, i) => Number(r.order) || i + 1,
          onProgress: ({ done, total }) => {
            if (saveBtn) saveBtn.textContent = `Generating scene audio ${Math.min(done + 1, total)}/${total}…`;
          }
        });
        const vocabGen = await autoGeneratePendingRowsForSave({
          rows: cleanVocab,
          prefix: 'story-vocab',
          lessonId: id,
          audioKey: 'audio',
          getText: (r) => r.character,
          getOrder: (r, i) => Number(r.order) || i + 1,
          onProgress: ({ done, total }) => {
            if (saveBtn) saveBtn.textContent = `Generating vocab audio ${Math.min(done + 1, total)}/${total}…`;
          }
        });
        if (saveBtn) saveBtn.textContent = 'Saving…';
        setSyncStatus('Saving story…');
        const res = await getContentStore().saveStoriesSheets({
          Lessons: existingLessons,
          Story: [...keptScenes, ...cleanScenes],
          Vocabulary: [...keptVocab, ...cleanVocab]
        });
        state.storiesData = { ...state.storiesData, ...res.sheets };
        await toggleFeaturedId('featuredStoryIds', id, isFeaturedChecked);
        if (storyForm && storyForm.isConnected) {
          closeModal();
        }
        updateNavCounts();
        const totalGenAudio = (sceneGen.generatedCount || 0) + (vocabGen.generatedCount || 0);
        const totalFailedAudio = (sceneGen.failedCount || 0) + (vocabGen.failedCount || 0);
        const audioNote = totalGenAudio > 0 ? ` Generated & selected ${totalGenAudio} natural audio file(s).` : '';
        applySyncFeedback(
          res,
          `Saved story "${record.title}" to Excel & DB.${audioNote}`,
          `Saved story "${record.title}" locally.${audioNote}`
        );
        if (totalFailedAudio > 0) {
          toast(`Story saved, but ${totalFailedAudio} audio line(s) could not be synthesized right now (${sceneGen.lastError || vocabGen.lastError || 'retry Generate'}).`, 'info');
        }
        renderActiveTab();
      } catch (err) {
        isStorySaving = false;
        if (saveBtn && saveBtn.isConnected) {
          saveBtn.disabled = false;
          saveBtn.textContent = origSaveLabel;
        }
        setSyncStatus('Save failed');
        toast(err instanceof Error ? err.message : 'Failed to save story.', 'error');
      }
    };
  }

  // --- Tab 3: Short Reels & Reel Categories ---
  const LEGACY_REEL_CATEGORY_LABELS = {
    daily: 'Daily Conversation',
    cny: 'Spring Festival',
    lantern: 'Lantern Festival',
    dragonboat: 'Dragon Boat Festival',
    midautumn: 'Mid-Autumn Festival',
    qixi: 'Qixi Festival',
    qingming: 'Qingming Festival',
    kids: 'Kids & Fun',
    grammar: 'Grammar & Tones',
    culture: 'Culture & Customs',
    holidays: 'Holidays & Festivals'
  };

  function formatLegacyReelCategoryName(rawId) {
    const norm = String(rawId || '').trim().toLowerCase();
    if (!norm) return 'Uncategorized';
    if (LEGACY_REEL_CATEGORY_LABELS[norm]) return LEGACY_REEL_CATEGORY_LABELS[norm];
    return norm
      .replace(/[-_]+/g, ' ')
      .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  }

  function makeReelCategorySlug(name, existingIds) {
    const used = new Set((existingIds || []).map((x) => String(x || '').trim().toLowerCase()));
    let base = String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50);
    if (!base) base = 'cat';
    if (!used.has(base)) return base;
    let suffix = 2;
    while (used.has(`${base}-${suffix}`)) suffix += 1;
    return `${base}-${suffix}`.slice(0, 60);
  }

  function getAdminReelCategories() {
    const cfgCats = state.siteConfig && state.siteConfig.reelCategories;
    if (Array.isArray(cfgCats)) {
      const out = [];
      const seenIds = new Set();
      cfgCats.forEach((item) => {
        if (!item) return;
        const id = String(typeof item === 'string' ? item : item.id || '').trim();
        const name = String(typeof item === 'string' ? item : item.name || item.label || id).trim();
        if (!id || !name) return;
        const key = id.toLowerCase();
        if (seenIds.has(key)) return;
        seenIds.add(key);
        out.push({ id, name });
      });
      return out;
    }

    // Auto-import categories from existing reels until admin explicitly saves a list
    const videos = (state.reelsData && state.reelsData.Videos) || [];
    const imported = [];
    const seen = new Set();
    videos.forEach((v) => {
      const rawId = String(v && v.holiday_id ? v.holiday_id : '').trim().toLowerCase();
      if (!rawId || seen.has(rawId)) return;
      seen.add(rawId);
      imported.push({ id: rawId, name: formatLegacyReelCategoryName(rawId) });
    });
    return imported;
  }

  function getReelCategoryNameAdmin(categoryId, categories) {
    const norm = String(categoryId || '').trim().toLowerCase();
    if (!norm) return 'Uncategorized';
    const list = Array.isArray(categories) ? categories : getAdminReelCategories();
    const found = list.find((c) => String(c.id || '').trim().toLowerCase() === norm);
    return found ? found.name : formatLegacyReelCategoryName(norm);
  }

  function countReelsInCategoryAdmin(categoryId, videos) {
    const norm = String(categoryId || '').trim().toLowerCase();
    const list = Array.isArray(videos) ? videos : [];
    let total = 0;
    let active = 0;
    list.forEach((v) => {
      const vCat = String(v && v.holiday_id ? v.holiday_id : '').trim().toLowerCase();
      if (vCat !== norm) return;
      total += 1;
      const isReelType = String(v.type || 'reel').trim().toLowerCase() === 'reel';
      const isActiveStatus = String(v.status || 'active').trim().toLowerCase() === 'active';
      if (isReelType && isActiveStatus) active += 1;
    });
    return { total, active };
  }

  async function saveAdminReelCategories(nextCategories) {
    if (!window.LinguaAuth || typeof window.LinguaAuth.saveSiteConfig !== 'function') {
      throw new Error('Site configuration storage is unavailable.');
    }
    const clean = (Array.isArray(nextCategories) ? nextCategories : []).map((c) => ({
      id: String(c.id || '').trim().slice(0, 60),
      name: String(c.name || '').trim().slice(0, 80)
    })).filter((c) => c.id && c.name);

    const saved = await window.LinguaAuth.saveSiteConfig({ reelCategories: clean });
    state.siteConfig = { ...(state.siteConfig || {}), ...(saved || {}), reelCategories: clean };
    return state.siteConfig;
  }

  function focusReelCategoryInput() {
    const input = document.getElementById('newReelCategoryName');
    if (!input) return;
    input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input.focus();
    const origShadow = input.style.boxShadow;
    const origBorder = input.style.borderColor;
    input.style.borderColor = '#0f766e';
    input.style.boxShadow = '0 0 0 3px rgba(15, 118, 110, 0.22)';
    setTimeout(() => {
      if (input.isConnected) {
        input.style.boxShadow = origShadow;
        input.style.borderColor = origBorder;
      }
    }, 1800);
  }

  function openRequireReelCategoryModal() {
    openModal(`
      <div class="admin-panel-head" style="margin-bottom:12px;">
        <div>
          <h2>Create a Reel Category First</h2>
          <p>Short Video Reels must be assigned to a category so students can browse and filter them cleanly.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="rcReqCloseBtn">✕</button>
      </div>
      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:14px 16px; color:#334155; font-size:0.9rem; line-height:1.5;">
        There are currently <strong>0 reel categories</strong>. Create your first category below (for example: <em>Daily Conversation</em>, <em>Festivals</em>, or <em>Grammar &amp; Tones</em>), then add your Short Video Reel.
      </div>
      <form id="rcQuickCreateForm" style="margin-top:14px;">
        <div class="admin-field">
          <label for="rcQuickCategoryName">New Category Name *</label>
          <input type="text" class="admin-input" id="rcQuickCategoryName" placeholder="e.g. Daily Conversation" maxlength="80" required />
        </div>
        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:14px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="rcReqCancelBtn">Go to Categories</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="rcQuickCreateBtn">Create Category &amp; Continue</button>
        </div>
      </form>
    `);

    const closeAndFocus = () => {
      closeModal();
      setTimeout(focusReelCategoryInput, 80);
    };
    document.getElementById('rcReqCloseBtn').onclick = closeModal;
    document.getElementById('rcReqCancelBtn').onclick = closeAndFocus;

    const quickInput = document.getElementById('rcQuickCategoryName');
    if (quickInput) quickInput.focus();

    let creating = false;
    document.getElementById('rcQuickCreateForm').onsubmit = async (e) => {
      e.preventDefault();
      if (creating) return;
      const name = String(quickInput ? quickInput.value : '').trim();
      if (!name) {
        toast('Please enter a category name.', 'error');
        return;
      }
      creating = true;
      const submitBtn = document.getElementById('rcQuickCreateBtn');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating…';
      }
      try {
        const current = getAdminReelCategories();
        const newCat = {
          id: makeReelCategorySlug(name, current.map((c) => c.id)),
          name
        };
        await saveAdminReelCategories([...current, newCat]);
        closeModal();
        toast(`Created reel category "${name}".`);
        renderActiveTab();
        setTimeout(() => openReelEditorModal(null, newCat.id), 60);
      } catch (err) {
        creating = false;
        if (submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Create Category & Continue';
        }
        toast(err instanceof Error ? err.message : 'Failed to create category.', 'error');
      }
    };
  }

  function openRenameReelCategoryModal(cat) {
    if (!cat) return;
    openModal(`
      <div class="admin-panel-head" style="margin-bottom:14px;">
        <div>
          <h2>Rename Reel Category</h2>
          <p>All reels in this category will immediately display the updated name on both Admin and Student pages.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="rcRenCloseBtn">✕</button>
      </div>
      <form id="rcRenameForm">
        <div class="admin-field">
          <label for="rcRenameInput">Category Name *</label>
          <input type="text" class="admin-input" id="rcRenameInput" value="${escapeHTML(cat.name)}" maxlength="80" required />
          <div style="font-size:0.78rem; color:#64748b; margin-top:4px;">Category ID: <code>${escapeHTML(cat.id)}</code> (preserved automatically so existing reels &amp; links stay intact)</div>
        </div>
        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="rcRenCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="rcRenSaveBtn">Save Name</button>
        </div>
      </form>
    `);

    document.getElementById('rcRenCloseBtn').onclick = requestCloseModal;
    document.getElementById('rcRenCancelBtn').onclick = requestCloseModal;

    const inputEl = document.getElementById('rcRenameInput');
    if (inputEl) {
      inputEl.focus();
      inputEl.select();
    }

    let saving = false;
    document.getElementById('rcRenameForm').onsubmit = async (e) => {
      e.preventDefault();
      if (saving) return;
      const nextName = String(inputEl ? inputEl.value : '').trim();
      if (!nextName) {
        toast('Category name cannot be empty.', 'error');
        return;
      }
      const current = getAdminReelCategories();
      const duplicate = current.find(
        (c) =>
          c.id.toLowerCase() !== cat.id.toLowerCase() &&
          c.name.trim().toLowerCase() === nextName.toLowerCase()
      );
      if (duplicate) {
        toast(`A category named "${duplicate.name}" already exists.`, 'error');
        return;
      }
      saving = true;
      const saveBtn = document.getElementById('rcRenSaveBtn');
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
      }
      try {
        const nextCats = current.map((c) =>
          c.id.toLowerCase() === cat.id.toLowerCase() ? { id: c.id, name: nextName } : c
        );
        await saveAdminReelCategories(nextCats);
        closeModal();
        toast(`Renamed category to "${nextName}".`);
        renderActiveTab();
      } catch (err) {
        saving = false;
        if (saveBtn && saveBtn.isConnected) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Name';
        }
        toast(err instanceof Error ? err.message : 'Failed to rename category.', 'error');
      }
    };
  }

  function renderReelsTab(viewport) {
    const videos = state.reelsData.Videos || [];
    const categories = getAdminReelCategories();
    const isAutoImported = !(state.siteConfig && Array.isArray(state.siteConfig.reelCategories));
    const featSet = new Set(((state.siteConfig && state.siteConfig.featuredReelIds) || []).map((x) => x.toLowerCase()));
    const q = state.filters.reelSearch.toLowerCase();
    const stFilter = state.filters.reelStatus;
    const catFilter = state.filters.reelCategory || 'all';

    const catIdsSet = new Set(categories.map((c) => c.id.toLowerCase()));
    const uncategorizedCount = videos.filter((v) => {
      const cid = String(v.holiday_id || '').trim().toLowerCase();
      return !cid || !catIdsSet.has(cid);
    }).length;

    const filtered = videos.filter((v) => {
      const vCatId = String(v.holiday_id || '').trim().toLowerCase();
      const vCatName = getReelCategoryNameAdmin(vCatId, categories).toLowerCase();
      const matchQ =
        !q ||
        String(v.title || '').toLowerCase().includes(q) ||
        String(v.id || '').toLowerCase().includes(q) ||
        vCatId.includes(q) ||
        vCatName.includes(q);
      const matchStatus = stFilter === 'all' || String(v.status || 'active').toLowerCase() === stFilter;
      const matchCat =
        catFilter === 'all' ||
        (catFilter === '__uncategorized__'
          ? !vCatId || !catIdsSet.has(vCatId)
          : vCatId === catFilter.toLowerCase());
      return matchQ && matchStatus && matchCat;
    });

    viewport.innerHTML = `
      <div class="admin-panel-card" style="margin-bottom:16px;">
        <div class="admin-panel-head" style="margin-bottom:12px;">
          <div>
            <h2>
              Reel Categories (${categories.length})
              ${isAutoImported && categories.length > 0 ? '<span class="admin-feat-count-pill">Auto-imported from existing reels</span>' : ''}
            </h2>
            <p>Create categories first before adding or editing Short Reels. Only categories with at least one active reel appear in the student Reels filter bar.</p>
          </div>
        </div>

        <form id="reelCategoryCreateForm" style="display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:14px;">
          <input
            type="text"
            class="admin-input"
            id="newReelCategoryName"
            placeholder="New category name (e.g. Daily Conversation, Travel Phrases…)"
            maxlength="80"
            style="flex:1 1 260px; max-width:420px;"
          />
          <button type="submit" class="admin-btn admin-btn-primary admin-btn-sm" id="btnAddReelCategory">+ Add Category</button>
        </form>

        ${
          categories.length
            ? `
          <div class="admin-table-wrap">
            <table class="admin-table">
              <thead>
                <tr>
                  <th>Category Name</th>
                  <th>Assigned Reels</th>
                  <th>Student Filter Visibility</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${categories
                  .map((cat) => {
                    const counts = countReelsInCategoryAdmin(cat.id, videos);
                    const inUse = counts.total > 0;
                    const visibleToStudents = counts.active > 0;
                    return `
                      <tr>
                        <td>
                          <strong>${escapeHTML(cat.name)}</strong>
                          <div style="font-size:0.75rem; color:#64748b;">ID: <code>${escapeHTML(cat.id)}</code></div>
                        </td>
                        <td>
                          <strong>${counts.total}</strong> ${counts.total === 1 ? 'reel' : 'reels'}
                          <span style="font-size:0.78rem; color:#64748b;">(${counts.active} active)</span>
                        </td>
                        <td>
                          <span class="${visibleToStudents ? 'admin-status-active' : 'admin-status-free'}">
                            ${visibleToStudents ? 'Visible to Students' : 'Hidden (0 active reels)'}
                          </span>
                        </td>
                        <td>
                          <div style="display:flex; gap:6px; flex-wrap:wrap;">
                            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-rename-reel-cat="${escapeHTML(
                              cat.id
                            )}">Rename</button>
                            <button
                              type="button"
                              class="admin-btn ${inUse ? 'admin-btn-secondary' : 'admin-btn-danger'} admin-btn-sm"
                              data-del-reel-cat="${escapeHTML(cat.id)}"
                              style="${inUse ? 'opacity:0.6; cursor:not-allowed;' : ''}"
                              title="${
                                inUse
                                  ? `Cannot delete while ${counts.total} reel(s) use this category`
                                  : `Delete category ${escapeHTML(cat.name)}`
                              }"
                            >Delete</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        `
            : `
          <div style="background:#f8fafc; border:1px dashed #cbd5e1; border-radius:10px; padding:16px 18px; color:#475569; font-size:0.88rem;">
            <strong>No reel categories yet.</strong> Add at least one category above before creating a Short Video Reel.
          </div>
        `
        }
      </div>

      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>
              Short Video Reels (${videos.length})
              <span class="admin-feat-count-pill" data-featured-count-badge="featuredReelIds">${featSet.size} Featured on Home</span>
            </h2>
            <p>Add, edit, or delete vertical Mandarin reels, subtitles (CN / Pinyin / EN / Myanmar), and homepage featured reels.</p>
          </div>
          <button type="button" class="admin-btn admin-btn-primary" id="btnAddReel">+ New Short Reel</button>
        </div>
        ${renderWorkbookSyncToolbar('reels', 'reels_stories.xlsx')}

        <div class="admin-grid-3" style="margin-bottom:14px; max-width:760px;">
          <input type="search" class="admin-input" id="reelSearchInput" value="${escapeHTML(
            state.filters.reelSearch
          )}" placeholder="Search title, ID, category…" />
          <select class="admin-select" id="reelCategoryFilter">
            <option value="all" ${catFilter === 'all' ? 'selected' : ''}>All Categories (${videos.length})</option>
            ${categories
              .map((cat) => {
                const cCount = countReelsInCategoryAdmin(cat.id, videos).total;
                const sel = catFilter.toLowerCase() === cat.id.toLowerCase() ? 'selected' : '';
                return `<option value="${escapeHTML(cat.id)}" ${sel}>${escapeHTML(cat.name)} (${cCount})</option>`;
              })
              .join('')}
            ${
              uncategorizedCount > 0
                ? `<option value="__uncategorized__" ${catFilter === '__uncategorized__' ? 'selected' : ''}>Uncategorized (${uncategorizedCount})</option>`
                : ''
            }
          </select>
          <select class="admin-select" id="reelStatusFilter">
            <option value="all" ${stFilter === 'all' ? 'selected' : ''}>All Statuses</option>
            <option value="active" ${stFilter === 'active' ? 'selected' : ''}>Active Only</option>
            <option value="inactive" ${stFilter === 'inactive' ? 'selected' : ''}>Inactive Only</option>
          </select>
        </div>

        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Featured</th>
                <th>ID</th>
                <th>Title &amp; Category</th>
                <th>Duration</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                filtered.length
                  ? filtered
                      .map((v) => {
                        const isFeat = featSet.has(String(v.id || '').toLowerCase());
                        const isActive = String(v.status || 'active').toLowerCase() === 'active';
                        const catLabel = getReelCategoryNameAdmin(v.holiday_id, categories);
                        return `
                        <tr>
                          <td>
                            <input type="checkbox" data-feat-reel="${escapeHTML(v.id)}" ${isFeat ? 'checked' : ''} />
                          </td>
                          <td><code>${escapeHTML(v.id)}</code></td>
                          <td>
                            <strong>${escapeHTML(v.title || '')}</strong>
                            <div style="font-size:0.78rem; color:#64748b;">${escapeHTML(v.type || 'reel')} · ${escapeHTML(
                          catLabel
                        )}</div>
                          </td>
                          <td>${escapeHTML(v.duration_sec || 15)}s</td>
                          <td><span class="${isActive ? 'admin-status-active' : 'admin-status-free'}">${
                          isActive ? 'Active' : 'Inactive'
                        }</span></td>
                          <td>
                            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-edit-reel="${escapeHTML(
                                v.id
                              )}">Edit</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-dup-reel="${escapeHTML(
                                v.id
                              )}">Duplicate</button>
                              <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-del-reel="${escapeHTML(
                                v.id
                              )}">Delete</button>
                            </div>
                          </td>
                        </tr>
                      `;
                      })
                      .join('')
                  : `<tr><td colspan="6" style="text-align:center; color:#64748b; padding:24px;">No reels match your filter.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    wireWorkbookSyncToolbar(viewport);

    // Wire Category Create Form
    const catForm = document.getElementById('reelCategoryCreateForm');
    if (catForm) {
      let addingCat = false;
      catForm.onsubmit = async (e) => {
        e.preventDefault();
        if (addingCat) return;
        const inputEl = document.getElementById('newReelCategoryName');
        const btnEl = document.getElementById('btnAddReelCategory');
        const name = String(inputEl ? inputEl.value : '').trim();
        if (!name) {
          toast('Please enter a category name.', 'error');
          if (inputEl) inputEl.focus();
          return;
        }
        const current = getAdminReelCategories();
        if (current.length >= 60) {
          toast('Maximum of 60 reel categories reached.', 'error');
          return;
        }
        const duplicate = current.find((c) => c.name.trim().toLowerCase() === name.toLowerCase());
        if (duplicate) {
          toast(`Category "${duplicate.name}" already exists.`, 'error');
          if (inputEl) inputEl.focus();
          return;
        }
        addingCat = true;
        if (btnEl) {
          btnEl.disabled = true;
          btnEl.textContent = 'Adding…';
        }
        try {
          const newCat = {
            id: makeReelCategorySlug(name, current.map((c) => c.id)),
            name
          };
          await saveAdminReelCategories([...current, newCat]);
          toast(`Added reel category "${name}".`);
          renderReelsTab(viewport);
        } catch (err) {
          addingCat = false;
          if (btnEl && btnEl.isConnected) {
            btnEl.disabled = false;
            btnEl.textContent = '+ Add Category';
          }
          toast(err instanceof Error ? err.message : 'Failed to add category.', 'error');
        }
      };
    }

    // Wire Category Rename
    viewport.querySelectorAll('[data-rename-reel-cat]').forEach((btn) => {
      btn.onclick = () => {
        const cid = btn.getAttribute('data-rename-reel-cat');
        const found = categories.find((c) => c.id.toLowerCase() === String(cid || '').toLowerCase());
        if (found) openRenameReelCategoryModal(found);
      };
    });

    // Wire Category Delete (blocked if any reels use it)
    viewport.querySelectorAll('[data-del-reel-cat]').forEach((btn) => {
      btn.onclick = () => {
        const cid = btn.getAttribute('data-del-reel-cat');
        const found = categories.find((c) => c.id.toLowerCase() === String(cid || '').toLowerCase());
        if (!found) return;
        const counts = countReelsInCategoryAdmin(found.id, videos);
        if (counts.total > 0) {
          toast(
            `Cannot delete "${found.name}" because ${counts.total} ${counts.total === 1 ? 'reel is' : 'reels are'} assigned to it. Reassign or delete those reels first.`,
            'error'
          );
          return;
        }
        openConfirmDialog({
          title: `Delete category "${found.name}"?`,
          message: 'This category has 0 assigned reels and will be removed from the reel category list.',
          confirmLabel: 'Delete Category',
          onConfirm: async () => {
            try {
              const current = getAdminReelCategories();
              const nextCats = current.filter((c) => c.id.toLowerCase() !== found.id.toLowerCase());
              await saveAdminReelCategories(nextCats);
              if (String(state.filters.reelCategory || '').toLowerCase() === found.id.toLowerCase()) {
                state.filters.reelCategory = 'all';
              }
              toast(`Deleted category "${found.name}".`);
              renderReelsTab(viewport);
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to delete category.', 'error');
            }
          }
        });
      };
    });

    document.getElementById('reelSearchInput').oninput = (e) => {
      state.filters.reelSearch = e.target.value;
      renderReelsTab(viewport);
    };
    const catFilterEl = document.getElementById('reelCategoryFilter');
    if (catFilterEl) {
      catFilterEl.onchange = (e) => {
        state.filters.reelCategory = e.target.value;
        renderReelsTab(viewport);
      };
    }
    document.getElementById('reelStatusFilter').onchange = (e) => {
      state.filters.reelStatus = e.target.value;
      renderReelsTab(viewport);
    };
    document.getElementById('btnAddReel').onclick = () => {
      const currentCats = getAdminReelCategories();
      if (!currentCats.length) {
        openRequireReelCategoryModal();
        return;
      }
      openReelEditorModal(null);
    };

    viewport.querySelectorAll('[data-feat-reel]').forEach((cb) => {
      cb.onchange = () => toggleFeaturedId('featuredReelIds', cb.getAttribute('data-feat-reel'), cb.checked, cb);
    });
    viewport.querySelectorAll('[data-edit-reel]').forEach((btn) => {
      btn.onclick = () => {
        const r = videos.find((x) => isSameId(x.id, btn.getAttribute('data-edit-reel')));
        openReelEditorModal(r || null);
      };
    });
    viewport.querySelectorAll('[data-dup-reel]').forEach((btn) => {
      btn.onclick = () => {
        const src = videos.find((x) => isSameId(x.id, btn.getAttribute('data-dup-reel')));
        if (!src) return;
        openDuplicateModal({
          entityLabel: 'Short Reel',
          sourceTitle: src.title || src.id,
          sourceId: src.id,
          existingIds: videos.map((x) => x.id),
          helpText: 'Copies video path, thumbnail, duration, status, and all subtitle tracks (CN / Pinyin / EN / Myanmar).',
          onConfirm: async ({ newTitle, newId }) => {
            const copiedReel = { ...src, id: newId, title: newTitle };
            const res = await getContentStore().saveReelsSheets({ Videos: [...videos, copiedReel] });
            state.reelsData = { ...state.reelsData, ...res.sheets };
            updateNavCounts();
            applySyncFeedback(
              res,
              `Duplicated reel "${newTitle}" (${newId}) & synced to Excel & DB.`,
              `Duplicated reel "${newTitle}" (${newId}) locally.`
            );
            renderActiveTab();
          }
        });
      };
    });
    viewport.querySelectorAll('[data-del-reel]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute('data-del-reel');
        openConfirmDialog({
          title: `Delete reel "${id}"?`,
          message: 'This permanently deletes the video reel from Excel and the database.',
          confirmLabel: 'Delete Reel',
          onConfirm: async () => {
            const nextVideos = videos.filter((x) => !isSameId(x.id, id));
            try {
              const res = await getContentStore().saveReelsSheets({ Videos: nextVideos });
              state.reelsData = { ...state.reelsData, ...res.sheets };
              if (featSet.has(String(id || '').trim().toLowerCase())) {
                await toggleFeaturedId('featuredReelIds', id, false);
              }
              updateNavCounts();
              applySyncFeedback(
                res,
                `Deleted reel ${id} and synced to Excel & DB.`,
                `Deleted reel ${id} locally.`
              );
              renderActiveTab();
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to delete reel.', 'error');
            }
          }
        });
      };
    });
  }

  function openReelEditorModal(reel, defaultCategoryId) {
    const isNew = !reel;
    const categories = getAdminReelCategories();
    if (categories.length === 0) {
      openRequireReelCategoryModal();
      return;
    }

    const base = reel || {
      id: `reel_${Date.now().toString().slice(-4)}`,
      type: 'reel',
      holiday_id: defaultCategoryId || (categories[0] ? categories[0].id : ''),
      title: '',
      video_path: '',
      thumbnail_path: 'assets/images/reel-01-cover-mx1bhupi-8mg4.jpg',
      duration_sec: 15,
      status: 'active',
      text_cn: '',
      text_pinyin: '',
      text_en: '',
      text_my: ''
    };
    const currentCatNorm = String(base.holiday_id || '').trim().toLowerCase();
    const matchedCat = categories.find((c) => c.id.toLowerCase() === currentCatNorm);
    const featSet = new Set(((state.siteConfig && state.siteConfig.featuredReelIds) || []).map((x) => x.toLowerCase()));
    const isFeatured = featSet.has(String(base.id).toLowerCase());

    openModal(`
      <div class="admin-panel-head" style="margin-bottom:14px;">
        <div>
          <h2>${isNew ? 'Add Short Reel' : `Edit Reel: ${escapeHTML(base.title)}`}</h2>
          <p>Upload video/thumbnail files, browse Media Library, or paste a YouTube, Google Drive, or direct video link.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="rlCloseModalBtn">✕</button>
      </div>

      <form id="reelEditForm">
        <div class="admin-grid-3">
          <div class="admin-field">
            <label for="rlId">Reel ID *</label>
            <input type="text" class="admin-input" id="rlId" value="${escapeHTML(base.id)}" ${isNew ? '' : 'readonly'} required />
          </div>
          <div class="admin-field">
            <label for="rlType">Type</label>
            <select class="admin-select" id="rlType">
              <option value="reel" ${base.type === 'reel' ? 'selected' : ''}>reel</option>
              <option value="story" ${base.type === 'story' ? 'selected' : ''}>story</option>
            </select>
          </div>
          <div class="admin-field">
            <label for="rlHoliday">Category *</label>
            <select class="admin-select" id="rlHoliday" required>
              <option value="" ${!matchedCat ? 'selected' : ''}>-- Select a category --</option>
              ${categories
                .map((cat) => {
                  const isSelected = matchedCat && matchedCat.id.toLowerCase() === cat.id.toLowerCase();
                  return `<option value="${escapeHTML(cat.id)}" ${isSelected ? 'selected' : ''}>${escapeHTML(cat.name)}</option>`;
                })
                .join('')}
            </select>
            ${
              !isNew && currentCatNorm && !matchedCat
                ? `<div style="font-size:0.74rem; color:#b45309; margin-top:4px;">Previous category "${escapeHTML(
                    base.holiday_id
                  )}" is not in your category list. Please choose a created category.</div>`
                : ''
            }
          </div>
        </div>

        <div class="admin-grid-3" style="margin-top:10px;">
          <div class="admin-field" style="grid-column: span 2;">
            <label for="rlTitle">Title *</label>
            <input type="text" class="admin-input" id="rlTitle" value="${escapeHTML(base.title || '')}" required />
          </div>
          <div class="admin-grid-2">
            <div class="admin-field">
              <label for="rlDuration">Duration (s)</label>
              <input type="number" class="admin-input" id="rlDuration" min="1" max="600" value="${escapeHTML(
                base.duration_sec || 15
              )}" />
            </div>
            <div class="admin-field">
              <label for="rlStatus">Status</label>
              <select class="admin-select" id="rlStatus">
                <option value="active" ${base.status !== 'inactive' ? 'selected' : ''}>active</option>
                <option value="inactive" ${base.status === 'inactive' ? 'selected' : ''}>inactive</option>
              </select>
            </div>
          </div>
        </div>

        <div class="admin-grid-2" style="margin-top:10px;">
          ${renderMediaPickerField({
            id: 'rlVideo',
            label: 'Reel Video (Upload or Link) *',
            value: base.video_path || '',
            accept: 'video/*',
            kind: 'video',
            videoModeToggle: true
          })}
          ${renderMediaPickerField({
            id: 'rlThumb',
            label: 'Thumbnail Image (Optional — auto-detected for YouTube/Drive)',
            value: base.thumbnail_path || '',
            accept: 'image/*',
            kind: 'image'
          })}
        </div>

        <div class="admin-grid-2" style="margin-top:10px;">
          <div class="admin-field">
            <label for="rlCn">Chinese Script (text_cn)</label>
            <textarea class="admin-textarea" id="rlCn">${escapeHTML(base.text_cn || '')}</textarea>
          </div>
          <div class="admin-field">
            <label for="rlPy">Pinyin (text_pinyin)</label>
            <textarea class="admin-textarea" id="rlPy">${escapeHTML(base.text_pinyin || '')}</textarea>
          </div>
          <div class="admin-field">
            <label for="rlEn">English Translation (text_en)</label>
            <textarea class="admin-textarea" id="rlEn">${escapeHTML(base.text_en || '')}</textarea>
          </div>
          <div class="admin-field">
            <label for="rlMy">Myanmar Translation (text_my)</label>
            <textarea class="admin-textarea" id="rlMy">${escapeHTML(base.text_my || '')}</textarea>
          </div>
        </div>

        <label class="admin-check-row" style="margin:12px 0;">
          <input type="checkbox" id="rlFeatured" ${isFeatured ? 'checked' : ''} />
          <span>Feature this Reel on Homepage</span>
        </label>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:14px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="rlCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="rlSaveBtn">Save Reel</button>
        </div>
      </form>
    `);

    document.getElementById('rlCloseModalBtn').onclick = requestCloseModal;
    document.getElementById('rlCancelBtn').onclick = requestCloseModal;

    let isReelSaving = false;
    const reelForm = document.getElementById('reelEditForm');
    reelForm.onsubmit = async (e) => {
      e.preventDefault();
      if (isReelSaving) return;

      const selectedCategoryId = String(document.getElementById('rlHoliday')?.value || '').trim();
      const validCat = categories.find((c) => c.id.toLowerCase() === selectedCategoryId.toLowerCase());
      if (!selectedCategoryId || !validCat) {
        toast('Please select a created category before saving.', 'error');
        const selEl = document.getElementById('rlHoliday');
        if (selEl) selEl.focus();
        return;
      }

      isReelSaving = true;
      const saveBtn = document.getElementById('rlSaveBtn');
      const origSaveLabel = saveBtn ? saveBtn.textContent : 'Save Reel';
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
      }

      const id = document.getElementById('rlId').value.trim();
      const isFeaturedChecked = Boolean(document.getElementById('rlFeatured')?.checked);
      const rec = {
        id,
        type: document.getElementById('rlType').value,
        holiday_id: validCat.id,
        title: document.getElementById('rlTitle').value.trim(),
        video_path: getMediaInputValue(document.getElementById('rlVideo')),
        thumbnail_path: getMediaInputValue(document.getElementById('rlThumb')),
        duration_sec: Number(document.getElementById('rlDuration').value) || 15,
        status: document.getElementById('rlStatus').value,
        text_cn: document.getElementById('rlCn').value.trim(),
        text_pinyin: document.getElementById('rlPy').value.trim(),
        text_en: document.getElementById('rlEn').value.trim(),
        text_my: document.getElementById('rlMy').value.trim()
      };

      const nextVideos = Array.isArray(state.reelsData?.Videos) ? [...state.reelsData.Videos] : [];
      const idx = nextVideos.findIndex((x) => isSameId(x.id, id));
      if (idx >= 0) nextVideos[idx] = rec;
      else nextVideos.push(rec);

      try {
        setSyncStatus('Saving reel…');
        const res = await getContentStore().saveReelsSheets({ Videos: nextVideos });
        state.reelsData = { ...state.reelsData, ...res.sheets };
        await toggleFeaturedId('featuredReelIds', id, isFeaturedChecked);
        if (reelForm && reelForm.isConnected) {
          closeModal();
        }
        updateNavCounts();
        applySyncFeedback(
          res,
          `Saved reel "${rec.title}" to Excel & DB.`,
          `Saved reel "${rec.title}" locally.`
        );
        renderActiveTab();
      } catch (err) {
        isReelSaving = false;
        if (saveBtn && saveBtn.isConnected) {
          saveBtn.disabled = false;
          saveBtn.textContent = origSaveLabel;
        }
        setSyncStatus('Save failed');
        toast(err instanceof Error ? err.message : 'Failed to save reel.', 'error');
      }
    };
  }

  // --- Tab 4: Lessons & Exercises ---
  function renderLessonsTab(viewport) {
    const lessons = state.lessonsData.Lessons || [];
    const exercises = state.lessonsData.Exercises || [];
    const writings = state.lessonsData.Writing || [];
    const pronunciations = state.lessonsData.Pronunciation || [];
    const bonusItems = state.lessonsData.Bonus || [];
    const coursesList = getAdminCoursesList();
    const courseFilter = state.filters.lessonCourse || 'all';
    const q = state.filters.lessonSearch.toLowerCase();
    const cfgCoursePrices = (state.siteConfig && state.siteConfig.coursePrices) || {};
    const cfgCoursePracticePrices = (state.siteConfig && state.siteConfig.coursePracticePrices) || {};

    const filtered = lessons.filter((l) => {
      const cName = getLessonCourse(l);
      const matchCourse = courseFilter === 'all' || courseSlug(cName) === courseSlug(courseFilter);
      const matchQ =
        !q ||
        String(l.title || '').toLowerCase().includes(q) ||
        String(l.id || '').toLowerCase().includes(q) ||
        cName.toLowerCase().includes(q);
      return matchCourse && matchQ;
    });

    viewport.innerHTML = `
      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>Courses &amp; 4-Tier Pass Pricing (${coursesList.length})</h2>
            <p>Configure Single Lesson Full Access, Single Lesson Practice Only, Course Full Access, and Course Practice Only pricing in Kyat. Saving auto-syncs to Cloudflare D1, GitHub JSON &amp; Excel, and Firestore.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnSaveCoursePricesInline">Save All Prices</button>
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnAddCourse">+ New Course</button>
          </div>
        </div>

        <div class="admin-subrow" style="margin-bottom:14px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:12px 14px;">
          <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px;">
            <div>
              <strong style="font-size:0.9rem; color:#0f172a;">Single-Lesson Default Pricing (Kyat)</strong>
              <div style="font-size:0.78rem; color:#64748b; margin-top:2px;">Applies as the global default for Single Lesson Full Access &amp; Single Lesson Practice Only (and can be overridden per lesson in the Lesson Editor).</div>
            </div>
            <div style="display:flex; align-items:center; gap:16px; flex-wrap:wrap;">
              <div style="display:flex; align-items:center; gap:6px;">
                <label for="lsDefaultLessonPrice" style="margin:0; font-size:0.8rem; font-weight:600; color:#334155;">Single Lesson · Full Access</label>
                <input type="text" inputmode="numeric" class="admin-input" id="lsDefaultLessonPrice" style="width:115px; text-align:right; padding:4px 8px;" value="${escapeHTML(
                  Number(getDefaultLessonPriceAdmin()).toLocaleString()
                )}" placeholder="75,000" />
                <span style="color:#64748b; font-size:0.8rem;">Kyat</span>
              </div>
              <div style="display:flex; align-items:center; gap:6px;">
                <label for="lsDefaultPracticePrice" style="margin:0; font-size:0.8rem; font-weight:600; color:#334155;">Single Lesson · Practice Only</label>
                <input type="text" inputmode="numeric" class="admin-input" id="lsDefaultPracticePrice" style="width:115px; text-align:right; padding:4px 8px;" value="${escapeHTML(
                  Number(getDefaultPracticePriceAdmin()).toLocaleString()
                )}" placeholder="55,000" />
                <span style="color:#64748b; font-size:0.8rem;">Kyat</span>
              </div>
            </div>
          </div>
        </div>

        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Course Name</th>
                <th class="num">Lessons</th>
                <th class="num">Course · Full Access (Kyat)</th>
                <th class="num">Course · Practice Only (Kyat)</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                coursesList.length
                  ? coursesList
                      .map((cName) => {
                        const countInCourse = lessons.filter((l) => courseSlug(getLessonCourse(l)) === courseSlug(cName)).length;
                        const courseExCount = getCourseExerciseCountAdmin(cName);
                        const fallbackPrice = courseSlug(cName) === 'hsk2' ? 280000 : 100;
                        const fallbackPracPrice = courseSlug(cName) === 'hsk2' ? 200000 : getDefaultPracticePriceAdmin();
                        const priceVal = getCoursePriceFromMap(cfgCoursePrices, cName, fallbackPrice);
                        const pracPriceVal = getCoursePriceFromMap(
                          cfgCoursePracticePrices,
                          cName,
                          fallbackPracPrice
                        );
                        const introVidUrl = getCourseIntroVideoAdmin(cName);
                        const isCourseHidden = isCourseHiddenAdmin(cName);
                        const delDisabledAttr =
                          countInCourse > 0
                            ? `disabled title="Cannot delete '${escapeHTML(cName)}' while ${countInCourse} lesson(s) belong to it. Move or delete those lessons first."`
                            : '';
                        return `
                          <tr>
                            <td>
                              <strong>${escapeHTML(cName)}</strong>
                              ${
                                isCourseHidden
                                  ? `<span style="display:inline-block; margin-left:6px; padding:2px 7px; border-radius:4px; font-size:0.72rem; font-weight:700; background:#fef3c7; color:#b45309; border:1px solid #fde68a;">Hidden from students</span>`
                                  : ''
                              }
                              ${
                                introVidUrl
                                  ? `<div style="font-size:0.74rem; color:#0f766e; margin-top:2px; font-weight:600;">🎬 Intro video attached</div>`
                                  : ''
                              }
                            </td>
                            <td class="num">${countInCourse}</td>
                            <td class="num">
                              <div style="display:inline-flex; align-items:center; justify-content:flex-end; gap:6px;">
                                <input type="text" inputmode="numeric" class="admin-input" style="width:110px; text-align:right; padding:4px 8px;" data-ls-course-price="${escapeHTML(
                                  cName
                                )}" value="${escapeHTML(Number(priceVal).toLocaleString())}" placeholder="0" />
                                <span style="color:#64748b; font-size:0.8rem;">Kyat</span>
                              </div>
                            </td>
                            <td class="num">
                              ${
                                courseExCount > 0
                                  ? `<div style="display:inline-flex; align-items:center; justify-content:flex-end; gap:6px;">
                                      <input type="text" inputmode="numeric" class="admin-input" style="width:110px; text-align:right; padding:4px 8px;" data-ls-course-practice-price="${escapeHTML(
                                        cName
                                      )}" value="${escapeHTML(Number(pracPriceVal).toLocaleString())}" placeholder="${escapeHTML(
                                      fallbackPracPrice.toLocaleString()
                                    )}" />
                                      <span style="color:#64748b; font-size:0.8rem;">Kyat</span>
                                    </div>`
                                  : `<span style="color:#94a3b8; font-size:0.8rem;" title="Add exercises to at least one lesson in this course to enable Practice Pass pricing">No exercises</span>`
                              }
                            </td>
                            <td>
                              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-edit-course="${escapeHTML(
                                  cName
                                )}">Edit</button>
                                <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-del-course="${escapeHTML(
                                  cName
                                )}" ${delDisabledAttr}>Delete</button>
                              </div>
                            </td>
                          </tr>
                        `;
                      })
                      .join('')
                  : `<tr><td colspan="5" style="text-align:center; color:#64748b; padding:20px;">No courses configured yet. Click <strong>+ New Course</strong> above to add one.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>Curriculum Lessons (${lessons.length})</h2>
            <p>Assign lessons to courses, duplicate existing lessons with full child content, configure Free/Paid &amp; Practice-Only pricing (when exercises exist), media, Vocabulary/Writing, Pronunciation, Bonus materials, and Exercises.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="admin-btn admin-btn-secondary" id="btnUploadLessonExercises">Upload Exercises (.xlsx)</button>
            <button type="button" class="admin-btn admin-btn-primary" id="btnAddLesson">+ New Lesson</button>
          </div>
        </div>
        ${renderWorkbookSyncToolbar('lessons', 'lessons.xlsx')}
        ${(() => {
          const pendingCloudPdfs = collectPendingCloudPdfsInLessons(lessons);
          if (!pendingCloudPdfs.length) return '';
          const uniqueCount = new Set(pendingCloudPdfs.map((x) => x.mediaId)).size;
          return `
            <div id="pendingCloudPdfBanner" style="margin-bottom:14px; padding:12px 14px; border-radius:10px; background:#fffbeb; border:1px solid #fcd34d; display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;">
              <div>
                <strong style="font-size:0.88rem; color:#92400e;">${uniqueCount} Lesson PDF${uniqueCount === 1 ? '' : 's'} saved in Firebase Cloud (pending Cloudflare + GitHub mirror)</strong>
                <div id="pendingCloudPdfStatus" style="font-size:0.78rem; color:#78350f; margin-top:2px;">Students can already download these PDFs without VPN. Click Sync when connected to copy them to both Cloudflare and GitHub.</div>
              </div>
              <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnSyncPendingCloudPdfs">Sync to Cloudflare + GitHub</button>
            </div>
          `;
        })()}

        <div class="admin-grid-2" style="margin-bottom:14px; max-width:560px;">
          <input type="search" class="admin-input" id="lessonSearchInput" value="${escapeHTML(
            state.filters.lessonSearch
          )}" placeholder="Search title, course, or ID…" />
          <select class="admin-select" id="lessonCourseFilter">
            <option value="all" ${courseFilter === 'all' ? 'selected' : ''}>All Courses</option>
            ${coursesList
              .map(
                (cName) =>
                  `<option value="${escapeHTML(cName)}" ${courseSlug(courseFilter) === courseSlug(cName) ? 'selected' : ''}>${escapeHTML(
                    cName
                  )}</option>`
              )
              .join('')}
          </select>
        </div>

        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Course</th>
                <th>Lesson Title</th>
                <th>Access / Price</th>
                <th class="num">Listening</th>
                <th class="num">Reading</th>
                <th class="num">Writing</th>
                <th class="num">Speaking</th>
                <th class="num">Bonus</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                filtered.length
                  ? filtered
                      .map((l) => {
                        const cName = getLessonCourse(l);
                        const lessonEx = exercises.filter((x) => isSameId(x.lessonId, l.id));
                        const exCount = lessonEx.length;
                        const listeningCount = lessonEx.filter((x) => {
                          const t = String(x.type || '').trim().toLowerCase();
                          return t === 'listening' || t === 'listening-shared-image' || t === 'listening-image-choice';
                        }).length;
                        const readingCount = exCount - listeningCount;
                        const pricing = window.LinguaAuth
                          ? window.LinguaAuth.getLessonPricing({ ...l, course: cName, exerciseCount: exCount })
                          : { accessType: 'free', price: 0, practicePrice: getDefaultPracticePriceAdmin(), hasExercises: exCount > 0 };
                        const writingCount = writings.filter((x) => isSameId(x.lessonId, l.id)).length;
                        const pronCount = pronunciations.filter((x) => isSameId(x.lessonId, l.id)).length;
                        const bonusCount = bonusItems.filter((x) => isSameId(x.lessonId, l.id)).length;
                        const pracLine =
                          pricing.accessType === 'paid'
                            ? exCount > 0
                              ? `<div style="font-size:0.74rem; color:#64748b; margin-top:2px;">Practice Only: ${Number(pricing.practicePrice ?? 0).toLocaleString()} Kyat</div>`
                              : `<div style="font-size:0.74rem; color:#94a3b8; margin-top:2px;">Practice hidden (0 exercises)</div>`
                            : '';
                        const lessonVideos =
                          window.LinguaBackend && typeof window.LinguaBackend.parseLessonVideoItems === 'function'
                            ? window.LinguaBackend.parseLessonVideoItems(l)
                            : l.videoUrl
                            ? [{ order: 1, title: l.title || 'Lesson Video', url: l.videoUrl }]
                            : [];
                        const lessonPdfs =
                          window.LinguaBackend && typeof window.LinguaBackend.parseLessonPdfItems === 'function'
                            ? window.LinguaBackend.parseLessonPdfItems(l)
                            : l.pdfUrl
                            ? [{ order: 1, title: l.title || 'Lesson PDF', url: l.pdfUrl }]
                            : [];
                        const lessonShown = parseShowInLessonPageAdmin(l, true);
                        const parentCourseHidden = isCourseHiddenAdmin(cName);
                        return `
                        <tr>
                          <td><code>${escapeHTML(l.id)}</code></td>
                          <td><strong>${escapeHTML(cName)}</strong></td>
                          <td>
                            <strong>${escapeHTML(l.title || '')}</strong>
                            ${
                              !lessonShown
                                ? `<span style="display:inline-block; margin-left:6px; padding:2px 7px; border-radius:4px; font-size:0.72rem; font-weight:700; background:#fef3c7; color:#b45309; border:1px solid #fde68a;">Hidden Draft</span>`
                                : parentCourseHidden
                                ? `<span style="display:inline-block; margin-left:6px; padding:2px 7px; border-radius:4px; font-size:0.72rem; font-weight:700; background:#f1f5f9; color:#475569; border:1px solid #cbd5e1;">Course Hidden</span>`
                                : ''
                            }
                            <div style="font-size:0.78rem; color:#64748b;">${escapeHTML(l.chineseTitle || '')} · ${escapeHTML(
                          l.level || cName
                        )}${lessonVideos.length > 1 ? ` · ${lessonVideos.length} videos` : ''}${lessonPdfs.length > 0 ? ` · 📄 ${lessonPdfs.length} PDF${lessonPdfs.length === 1 ? '' : 's'}` : ''}</div>
                          </td>
                          <td>
                            <span class="${pricing.accessType === 'paid' ? 'admin-status-pending' : 'admin-status-active'}">
                              ${pricing.accessType === 'paid' ? `Paid (${Number(pricing.price || 0).toLocaleString()} Kyat)` : 'Free'}
                            </span>
                            ${pracLine}
                          </td>
                          <td class="num">${listeningCount}</td>
                          <td class="num">${readingCount}</td>
                          <td class="num">${writingCount}</td>
                          <td class="num">${pronCount}</td>
                          <td class="num">${bonusCount}</td>
                          <td>
                            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-edit-lesson="${escapeHTML(
                                l.id
                              )}">Edit</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-dup-lesson="${escapeHTML(
                                l.id
                              )}">Duplicate</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-listen-lesson="${escapeHTML(
                                l.id
                              )}">Listening</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-reading-lesson="${escapeHTML(
                                l.id
                              )}">Reading</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-writing-lesson="${escapeHTML(
                                l.id
                              )}">Writing</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-speaking-lesson="${escapeHTML(
                                l.id
                              )}">Speaking</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bonus-lesson="${escapeHTML(
                                l.id
                              )}">Bonus${bonusCount > 0 ? ` (${bonusCount})` : ''}</button>
                              <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-del-lesson="${escapeHTML(
                                l.id
                              )}">Delete</button>
                            </div>
                          </td>
                        </tr>
                      `;
                      })
                      .join('')
                  : `<tr><td colspan="10" style="text-align:center; color:#64748b; padding:24px;">No matching lessons found.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    wireWorkbookSyncToolbar(viewport);

    const syncPendingPdfsBtn = document.getElementById('btnSyncPendingCloudPdfs');
    if (syncPendingPdfsBtn) {
      const pendingStatusEl = document.getElementById('pendingCloudPdfStatus');
      syncPendingPdfsBtn.onclick = async () => {
        const origLabel = syncPendingPdfsBtn.textContent;
        syncPendingPdfsBtn.disabled = true;
        syncPendingPdfsBtn.textContent = 'Syncing…';
        try {
          const out = await syncPendingCloudPdfsToCloudflareAndGithub({
            onProgress: (msg) => {
              if (pendingStatusEl) pendingStatusEl.textContent = msg;
            }
          });
          if (out.synced > 0) {
            toast(`Mirrored ${out.synced}/${out.total} PDF${out.synced === 1 ? '' : 's'} to both Cloudflare and GitHub.`);
            renderActiveTab();
          } else {
            const errMsg = out.error || 'Cloudflare server is currently unreachable. Connect VPN and try again.';
            if (pendingStatusEl) pendingStatusEl.textContent = errMsg;
            toast(errMsg, 'error');
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'PDF mirror sync failed.';
          if (pendingStatusEl) pendingStatusEl.textContent = errMsg;
          toast(errMsg, 'error');
        } finally {
          if (document.body.contains(syncPendingPdfsBtn)) {
            syncPendingPdfsBtn.disabled = false;
            syncPendingPdfsBtn.textContent = origLabel;
          }
        }
      };
      if (!pendingPdfAutoMirrorAttempted && hasBackend()) {
        pendingPdfAutoMirrorAttempted = true;
        void (async () => {
          try {
            const probe =
              window.LinguaBackend && typeof window.LinguaBackend.testConnection === 'function'
                ? await window.LinguaBackend.testConnection()
                : null;
            if (probe && probe.ok) {
              const out = await syncPendingCloudPdfsToCloudflareAndGithub({
                onProgress: (msg) => {
                  const st = document.getElementById('pendingCloudPdfStatus');
                  if (st) st.textContent = msg;
                }
              });
              if (out.synced > 0) {
                toast(`Auto-mirrored ${out.synced} cloud PDF${out.synced === 1 ? '' : 's'} to Cloudflare + GitHub.`);
                if (state.activeTab === 'lessons') renderActiveTab();
              }
            }
          } catch (_) {}
        })();
      }
    }

    viewport.querySelectorAll('[data-ls-course-price], [data-ls-course-practice-price], #lsDefaultLessonPrice, #lsDefaultPracticePrice').forEach((inp) => {
      inp.addEventListener('blur', () => {
        inp.value = formatPriceInput(inp.value);
      });
    });

    const saveCoursePricesBtn = document.getElementById('btnSaveCoursePricesInline');
    if (saveCoursePricesBtn) {
      saveCoursePricesBtn.onclick = async () => {
        const prevLessonPrice = getDefaultLessonPriceAdmin();
        const prevPracticePrice = getDefaultPracticePriceAdmin();
        const nextLessonPrice = parsePriceInput(
          document.getElementById('lsDefaultLessonPrice')?.value,
          prevLessonPrice
        );
        const nextPracticePrice = parsePriceInput(
          document.getElementById('lsDefaultPracticePrice')?.value,
          prevPracticePrice
        );

        const nextPrices = {};
        Object.entries(cfgCoursePrices).forEach(([k, v]) => {
          const kSlug = courseSlug(k);
          if (!coursesList.some((c) => courseSlug(c) === kSlug)) {
            nextPrices[k] = parsePriceInput(v);
          }
        });
        viewport.querySelectorAll('[data-ls-course-price]').forEach((inp) => {
          const cname = inp.getAttribute('data-ls-course-price');
          if (cname) nextPrices[cname] = parsePriceInput(inp.value);
        });

        const nextPracticePrices = {};
        Object.entries(cfgCoursePracticePrices).forEach(([k, v]) => {
          nextPracticePrices[k] = parsePriceInput(v);
        });
        viewport.querySelectorAll('[data-ls-course-practice-price]').forEach((inp) => {
          const cname = inp.getAttribute('data-ls-course-practice-price');
          if (cname) {
            const fallbackCoursePrac = courseSlug(cname) === 'hsk2' ? 200000 : nextPracticePrice;
            const pVal = parsePriceInput(inp.value, fallbackCoursePrac);
            nextPracticePrices[cname] = pVal >= 0 ? pVal : fallbackCoursePrac;
          }
        });

        saveCoursePricesBtn.disabled = true;
        saveCoursePricesBtn.textContent = 'Saving…';
        try {
          setSyncStatus('Saving all pricing tiers…');
          const saved = await window.LinguaAuth.saveSiteConfig({
            courses: coursesList,
            lessonPrice: nextLessonPrice,
            practicePrice: nextPracticePrice,
            coursePrices: nextPrices,
            coursePracticePrices: nextPracticePrices,
            courseIntroVideos: state.siteConfig?.courseIntroVideos || {},
            hiddenCourses: Array.isArray(state.siteConfig?.hiddenCourses) ? state.siteConfig.hiddenCourses : []
          });
          state.siteConfig = saved;
          await syncPaidLessonsWithDefaultPrices(
            prevLessonPrice,
            prevPracticePrice,
            nextLessonPrice,
            nextPracticePrice,
            prevLessonPrice !== nextLessonPrice || prevPracticePrice !== nextPracticePrice
          );
          if (saved && saved._savedLocallyOnly) {
            setSyncStatus('Saved locally (Static Host)');
            toast('Saved in browser storage only — connect Worker URL or Export site-config.json to update visitors.', 'info');
          } else {
            setSyncStatus('Saved & Synced');
            toast('Saved Single Lesson & Course pricing across Cloudflare D1, GitHub & Firestore.');
          }
          renderActiveTab();
        } catch (err) {
          setSyncStatus('Save failed');
          toast(err instanceof Error ? err.message : 'Failed to save course prices.', 'error');
        } finally {
          saveCoursePricesBtn.disabled = false;
          saveCoursePricesBtn.textContent = 'Save All Prices';
        }
      };
    }

    const addCourseBtn = document.getElementById('btnAddCourse');
    if (addCourseBtn) {
      addCourseBtn.onclick = () => openCreateCourseModal();
    }

    viewport.querySelectorAll('[data-edit-course]').forEach((btn) => {
      btn.onclick = () => {
        const cname = btn.getAttribute('data-edit-course');
        const countInCourse = lessons.filter((l) => courseSlug(getLessonCourse(l)) === courseSlug(cname)).length;
        const fallbackPrice = courseSlug(cname) === 'hsk2' ? 280000 : 100;
        const curPrice = getCoursePriceFromMap(cfgCoursePrices, cname, fallbackPrice);
        const curPracPrice = getCoursePriceFromMap(
          cfgCoursePracticePrices,
          cname,
          getDefaultPracticePriceAdmin()
        );
        const courseExCount = getCourseExerciseCountAdmin(cname);
        const curIntroVideo = getCourseIntroVideoAdmin(cname);
        const curShowInLessonPage = !isCourseHiddenAdmin(cname);
        openEditCourseModal(cname, curPrice, countInCourse, curPracPrice, courseExCount, curIntroVideo, curShowInLessonPage);
      };
    });

    viewport.querySelectorAll('[data-del-course]').forEach((btn) => {
      btn.onclick = () => {
        const cname = btn.getAttribute('data-del-course');
        const countInCourse = lessons.filter((l) => courseSlug(getLessonCourse(l)) === courseSlug(cname)).length;
        if (countInCourse > 0) {
          toast(`Cannot delete "${cname}" because ${countInCourse} lesson(s) are under this course. Move or delete those lessons first.`, 'error');
          return;
        }
        openConfirmDialog({
          title: `Delete course "${cname}"?`,
          message: `This course has 0 lessons and will be removed from Courses and Course Pass Pricing.`,
          confirmLabel: 'Delete Course',
          onConfirm: async () => {
            try {
              const out = await doDeleteCourse(cname, state.lessonsData.Lessons || []);
              state.siteConfig = out.config;
              if (courseSlug(state.filters.lessonCourse) === courseSlug(cname)) {
                state.filters.lessonCourse = 'all';
              }
              toast(`Deleted empty course "${cname}".`);
              renderActiveTab();
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to delete course.', 'error');
            }
          }
        });
      };
    });

    document.getElementById('lessonSearchInput').oninput = (e) => {
      state.filters.lessonSearch = e.target.value;
      renderLessonsTab(viewport);
    };
    document.getElementById('lessonCourseFilter').onchange = (e) => {
      state.filters.lessonCourse = e.target.value;
      renderLessonsTab(viewport);
    };
    document.getElementById('btnAddLesson').onclick = () => {
      const currentCourses = getAdminCoursesList();
      if (!currentCourses.length) {
        openRequireCourseModal();
        return;
      }
      openLessonEditorModal(null);
    };
    document.getElementById('btnUploadLessonExercises').onclick = () => openExerciseSpreadsheetModal('lessons', '');

    viewport.querySelectorAll('[data-edit-lesson]').forEach((btn) => {
      btn.onclick = () => {
        const l = lessons.find((x) => isSameId(x.id, btn.getAttribute('data-edit-lesson')));
        openLessonEditorModal(l || null);
      };
    });
    viewport.querySelectorAll('[data-dup-lesson]').forEach((btn) => {
      btn.onclick = () => {
        const src = lessons.find((x) => isSameId(x.id, btn.getAttribute('data-dup-lesson')));
        if (!src) return;
        const pricing = window.LinguaAuth ? window.LinguaAuth.getLessonPricing(src) : { accessType: 'free', price: 0 };
        openDuplicateModal({
          entityLabel: 'Lesson',
          sourceTitle: src.title || src.id,
          sourceId: src.id,
          existingIds: lessons.map((x) => x.id),
          helpText: 'Copies lesson metadata, pricing, video/audio/poster, vocabulary, writing characters, exercises, and pronunciation practice lines.',
          onConfirm: async ({ newTitle, newId }) => {
            const copiedLesson = { ...src, id: newId, title: newTitle, showInLessonPage: false };
            const copiedVocab = (state.lessonsData.Vocabulary || [])
              .filter((r) => isSameId(r.lessonId, src.id))
              .map((r) => ({ ...r, lessonId: newId }));
            const copiedWriting = (state.lessonsData.Writing || [])
              .filter((r) => isSameId(r.lessonId, src.id))
              .map((r) => ({ ...r, lessonId: newId }));
            const copiedExercises = (state.lessonsData.Exercises || [])
              .filter((r) => isSameId(r.lessonId, src.id))
              .map((r) => ({ ...r, lessonId: newId }));
            const copiedPron = (state.lessonsData.Pronunciation || [])
              .filter((r) => isSameId(r.lessonId, src.id))
              .map((r) => ({ ...r, lessonId: newId }));
            const copiedBonus = (state.lessonsData.Bonus || [])
              .filter((r) => isSameId(r.lessonId, src.id))
              .map((r) => ({ ...r, lessonId: newId }));

            const res = await getContentStore().saveLessonsSheets({
              Lessons: [...lessons, copiedLesson],
              Vocabulary: [...(state.lessonsData.Vocabulary || []), ...copiedVocab],
              Writing: [...(state.lessonsData.Writing || []), ...copiedWriting],
              Exercises: [...(state.lessonsData.Exercises || []), ...copiedExercises],
              Pronunciation: [...(state.lessonsData.Pronunciation || []), ...copiedPron],
              Bonus: [...(state.lessonsData.Bonus || []), ...copiedBonus]
            });
            state.lessonsData = { ...state.lessonsData, ...res.sheets };
            if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
              window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
                allowEmpty: true,
                exercises: state.lessonsData.Exercises || []
              });
            }
            const cName = getLessonCourse(copiedLesson);
            if (window.LinguaAuth && typeof window.LinguaAuth.saveLessonCatalogItems === 'function') {
              await window.LinguaAuth.saveLessonCatalogItems([
                {
                  lessonId: newId,
                  title: newTitle,
                  course: cName,
                  accessType: pricing.accessType,
                  price: pricing.price,
                  practicePrice: Number(src.practicePrice) > 0 ? Number(src.practicePrice) : 0,
                  hasExercises: copiedExercises.length > 0,
                  showInLessonPage: false
                }
              ]);
            }
            updateNavCounts();
            applySyncFeedback(
              res,
              `Duplicated lesson "${newTitle}" (${newId}) with full content & synced to Excel & DB.`,
              `Duplicated lesson "${newTitle}" (${newId}) locally.`
            );
            renderActiveTab();
          }
        });
      };
    });
    viewport.querySelectorAll('[data-listen-lesson]').forEach((btn) => {
      btn.onclick = () => openExerciseSpreadsheetModal('lessons', btn.getAttribute('data-listen-lesson'), 'listening');
    });
    viewport.querySelectorAll('[data-reading-lesson]').forEach((btn) => {
      btn.onclick = () => openExerciseSpreadsheetModal('lessons', btn.getAttribute('data-reading-lesson'), 'reading');
    });
    viewport.querySelectorAll('[data-writing-lesson]').forEach((btn) => {
      btn.onclick = () => openWritingEditorModal(btn.getAttribute('data-writing-lesson'));
    });
    viewport.querySelectorAll('[data-speaking-lesson]').forEach((btn) => {
      btn.onclick = () => openPronunciationEditorModal(btn.getAttribute('data-speaking-lesson'));
    });
    viewport.querySelectorAll('[data-bonus-lesson]').forEach((btn) => {
      btn.onclick = () => openLessonBonusModal(btn.getAttribute('data-bonus-lesson'));
    });
    viewport.querySelectorAll('[data-del-lesson]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute('data-del-lesson');
        openConfirmDialog({
          title: `Delete lesson "${id}"?`,
          message: 'This permanently deletes the lesson, its exercises, vocabulary, writing, pronunciation, and bonus entries from Excel, the database, and any user lesson passes.',
          confirmLabel: 'Delete Lesson',
          onConfirm: async () => {
            const nextLessons = lessons.filter((x) => !isSameId(x.id, id));
            const nextVocab = (state.lessonsData.Vocabulary || []).filter((x) => !isSameId(x.lessonId, id));
            const nextWriting = (state.lessonsData.Writing || []).filter((x) => !isSameId(x.lessonId, id));
            const nextExercises = (state.lessonsData.Exercises || []).filter((x) => !isSameId(x.lessonId, id));
            const nextPron = (state.lessonsData.Pronunciation || []).filter((x) => !isSameId(x.lessonId, id));
            const nextBonus = (state.lessonsData.Bonus || []).filter((x) => !isSameId(x.lessonId, id));
            try {
              const res = await getContentStore().saveLessonsSheets({
                Lessons: nextLessons,
                Vocabulary: nextVocab,
                Writing: nextWriting,
                Exercises: nextExercises,
                Pronunciation: nextPron,
                Bonus: nextBonus
              });
              state.lessonsData = { ...state.lessonsData, ...res.sheets };
              if (window.LinguaAuth && typeof window.LinguaAuth.removeLessonCatalogItems === 'function') {
                await window.LinguaAuth.removeLessonCatalogItems([id]);
              }
              if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
                window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
                  allowEmpty: true,
                  explicitDeletedIds: [id],
                  exercises: state.lessonsData.Exercises || []
                });
              }
              try {
                const pricingRaw = localStorage.getItem('linguapath_local_lesson_pricing');
                if (pricingRaw) {
                  const pricingMap = JSON.parse(pricingRaw);
                  delete pricingMap[id];
                  localStorage.setItem('linguapath_local_lesson_pricing', JSON.stringify(pricingMap));
                }
                const activeRaw = localStorage.getItem('linguapath_active_lesson');
                if (activeRaw) {
                  const activeParsed = JSON.parse(activeRaw);
                  if (activeParsed && isSameId(activeParsed.id, id)) {
                    localStorage.removeItem('linguapath_active_lesson');
                  }
                }
                localStorage.removeItem('linguapath_custom_lessons');
              } catch (_) {}
              updateNavCounts();
              applySyncFeedback(
                res,
                `Deleted lesson ${id}, pruned user passes & synced to Excel & DB.`,
                `Deleted lesson ${id} and cleaned user passes locally.`
              );
              renderActiveTab();
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to delete lesson.', 'error');
            }
          }
        });
      };
    });
  }

  function openCreateCourseModal() {
    openModal(`
      <div class="admin-panel-head" style="margin-bottom:12px;">
        <div>
          <h2>Create New Course</h2>
          <p>Add a new course name, set its full Course Pass price in Kyat, and optionally attach a Course Intro Video shown on the Lessons page.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="ccCloseBtn">✕</button>
      </div>
      <form id="createCourseForm">
        ${renderShowInLessonPageBanner({
          checkboxId: 'ccShowInLessonPage',
          badgeId: 'ccShowInLessonPageBadge',
          checked: false,
          noteHtml: 'Unchecked by default for new courses. When unchecked, this course and all of its lessons remain hidden from students until you check this box.'
        })}
        <div class="admin-grid-2">
          <div class="admin-field">
            <label for="ccName">Course Name *</label>
            <input type="text" class="admin-input" id="ccName" placeholder="e.g. HSK 3 or Business Mandarin" required />
          </div>
          <div class="admin-field">
            <label for="ccPrice">Course Pass Price (Kyat) *</label>
            <input type="text" inputmode="numeric" class="admin-input" id="ccPrice" value="120,000" placeholder="e.g. 120,000" required />
          </div>
        </div>
        <div style="margin-top:12px;">
          ${renderMediaPickerField({
            id: 'ccIntroVideo',
            label: 'Course Intro Video (Optional — Upload File or Paste Link)',
            value: '',
            accept: 'video/*',
            kind: 'video',
            videoModeToggle: true
          })}
        </div>
        <div class="admin-backend-status is-info" style="margin-top:10px;">
          Practice Pass pricing is hidden until at least one lesson under this course has exercises (defaults to ${getDefaultPracticePriceAdmin().toLocaleString()} Kyat once enabled).
        </div>
        <div id="ccErrorBox" class="admin-backend-status is-error" hidden style="margin-top:10px;"></div>
        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:18px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="ccCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="ccSubmitBtn">Create Course</button>
        </div>
      </form>
    `);
    bindShowInLessonPageToggle('ccShowInLessonPage', 'ccShowInLessonPageBadge');
    document.getElementById('ccCloseBtn').onclick = requestCloseModal;
    document.getElementById('ccCancelBtn').onclick = requestCloseModal;
    document.getElementById('ccPrice').addEventListener('blur', (e) => {
      e.target.value = formatPriceInput(e.target.value);
    });
    document.getElementById('ccName').focus();
    document.getElementById('createCourseForm').onsubmit = async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('ccErrorBox');
      const submitBtn = document.getElementById('ccSubmitBtn');
      const name = (document.getElementById('ccName').value || '').trim();
      const price = parsePriceInput(document.getElementById('ccPrice').value);
      const introVideoUrl = getMediaInputValue(document.getElementById('ccIntroVideo'));
      const showInLessonPage = Boolean(document.getElementById('ccShowInLessonPage')?.checked);
      submitBtn.disabled = true;
      submitBtn.textContent = 'Creating…';
      errBox.hidden = true;
      try {
        const out = await doCreateCourse(name, price, state.lessonsData.Lessons || [], undefined, introVideoUrl, showInLessonPage);
        state.siteConfig = out.config;
        closeModal();
        toast(`Created course "${normalizeCourseName(name)}" (${price.toLocaleString()} Kyat)${showInLessonPage ? '' : ' as Hidden Draft'}.`);
        renderActiveTab();
      } catch (err) {
        errBox.hidden = false;
        errBox.textContent = err instanceof Error ? err.message : 'Failed to create course.';
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create Course';
      }
    };
  }

  function openEditCourseModal(courseName, curPrice, lessonCount, curPracticePrice, courseExCount, curIntroVideo = '', curShowInLessonPage) {
    const hasEx = Number(courseExCount) > 0;
    const pracVal = Number(curPracticePrice) > 0 ? Number(curPracticePrice) : getDefaultPracticePriceAdmin();
    const introVal = String(curIntroVideo || getCourseIntroVideoAdmin(courseName) || '').trim();
    const initialShown = curShowInLessonPage === undefined ? !isCourseHiddenAdmin(courseName) : Boolean(curShowInLessonPage);
    openModal(`
      <div class="admin-panel-head" style="margin-bottom:12px;">
        <div>
          <h2>Edit Course: ${escapeHTML(courseName)}</h2>
          <p>${
            lessonCount > 0
              ? `Update pricing, Course Intro Video, or rename this course (automatically updates ${lessonCount} linked lesson(s), catalog items, and active learner course passes).`
              : 'Update the course name, pricing in Kyat, and optional Course Intro Video shown on the Lessons page.'
          }</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="ecCloseBtn">✕</button>
      </div>
      <form id="editCourseForm">
        ${renderShowInLessonPageBanner({
          checkboxId: 'ecShowInLessonPage',
          badgeId: 'ecShowInLessonPageBadge',
          checked: initialShown,
          noteHtml: 'When checked, this course and its visible lessons appear on the student Lesson page and Homepage. When unchecked, this course is hidden from students everywhere while remaining editable in Admin.'
        })}
        <div class="admin-grid-3">
          <div class="admin-field">
            <label for="ecName">Course Name *</label>
            <input type="text" class="admin-input" id="ecName" value="${escapeHTML(courseName)}" required />
          </div>
          <div class="admin-field">
            <label for="ecPrice">Course Pass Price (Kyat) *</label>
            <input type="text" inputmode="numeric" class="admin-input" id="ecPrice" value="${escapeHTML(Number(curPrice).toLocaleString())}" placeholder="e.g. 120,000" required />
          </div>
          <div class="admin-field">
            <label for="ecPracticePrice">Practice Pass Price (Kyat)</label>
            ${
              hasEx
                ? `<input type="text" inputmode="numeric" class="admin-input" id="ecPracticePrice" value="${escapeHTML(Number(pracVal).toLocaleString())}" placeholder="${escapeHTML(getDefaultPracticePriceAdmin().toLocaleString())}" />`
                : `<input type="text" class="admin-input" id="ecPracticePrice" value="No exercises yet" disabled />`
            }
          </div>
        </div>
        ${
          !hasEx
            ? `<div style="font-size:0.8rem; color:#64748b; margin-top:6px;">Practice Pass price is only editable when at least one lesson in this course has exercises.</div>`
            : ''
        }
        <div style="margin-top:14px;">
          ${renderMediaPickerField({
            id: 'ecIntroVideo',
            label: 'Course Intro Video (Upload File or Paste YouTube / Google Drive / MP4 Link)',
            value: introVal,
            accept: 'video/*',
            kind: 'video',
            videoModeToggle: true
          })}
        </div>
        <div id="ecErrorBox" class="admin-backend-status is-error" hidden style="margin-top:10px;"></div>
        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:18px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="ecCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="ecSubmitBtn">Save Course Changes</button>
        </div>
      </form>
    `);
    bindShowInLessonPageToggle('ecShowInLessonPage', 'ecShowInLessonPageBadge');
    document.getElementById('ecCloseBtn').onclick = requestCloseModal;
    document.getElementById('ecCancelBtn').onclick = requestCloseModal;
    document.getElementById('ecPrice').addEventListener('blur', (e) => {
      e.target.value = formatPriceInput(e.target.value);
    });
    const ecPracInput = document.getElementById('ecPracticePrice');
    if (hasEx && ecPracInput) {
      ecPracInput.addEventListener('blur', (e) => {
        if (String(e.target.value || '').trim()) {
          e.target.value = formatPriceInput(e.target.value);
        }
      });
    }
    document.getElementById('editCourseForm').onsubmit = async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('ecErrorBox');
      const submitBtn = document.getElementById('ecSubmitBtn');
      const rawNewName = (document.getElementById('ecName').value || '').trim();
      const newName = normalizeCourseName(rawNewName);
      const price = parsePriceInput(document.getElementById('ecPrice').value);
      const pracPriceInputEl = document.getElementById('ecPracticePrice');
      const practicePrice =
        hasEx && pracPriceInputEl
          ? parsePriceInput(pracPriceInputEl.value, 0) || getDefaultPracticePriceAdmin()
          : undefined;
      const introVideoUrl = getMediaInputValue(document.getElementById('ecIntroVideo'));
      const showInLessonPage = Boolean(document.getElementById('ecShowInLessonPage')?.checked);
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving…';
      errBox.hidden = true;
      try {
        const oldSlug = courseSlug(courseName);
        const newSlug = courseSlug(newName);
        const out = await doRenameCourse(
          courseName,
          newName,
          price,
          state.lessonsData.Lessons || [],
          practicePrice,
          introVideoUrl,
          showInLessonPage
        );
        state.siteConfig = out.config;
        if (out.lessonsSheets && Array.isArray(out.lessonsSheets.Lessons)) {
          state.lessonsData = { ...state.lessonsData, ...out.lessonsSheets };
        } else if (newSlug !== oldSlug || newName !== courseName) {
          // Local fallback: cascade course rename into Lessons sheet & persist
          const nextLessons = (state.lessonsData.Lessons || []).map((l) => {
            if (courseSlug(getLessonCourse(l)) !== oldSlug) return l;
            const upd = {
              ...l,
              course: newName,
              category: newName,
              categoryKey: newSlug || 'course',
              categoryNum: newName
            };
            if (!l.level || courseSlug(l.level) === oldSlug) {
              upd.level = newName;
            }
            return upd;
          });
          const res = await getContentStore().saveLessonsSheets({ Lessons: nextLessons });
          state.lessonsData = { ...state.lessonsData, ...res.sheets };
        }
        if (courseSlug(state.filters.lessonCourse) === oldSlug) {
          state.filters.lessonCourse = newName;
        }
        closeModal();
        toast(`Updated course "${newName}" (${price.toLocaleString()} Kyat, ${showInLessonPage ? 'visible to students' : 'hidden from students'})${newSlug !== oldSlug ? ' & cascaded to lessons and subscriptions' : ''}.`);
        renderActiveTab();
      } catch (err) {
        errBox.hidden = false;
        errBox.textContent = err instanceof Error ? err.message : 'Failed to update course.';
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Course Changes';
      }
    };
  }

  function openRequireCourseModal() {
    openModal(`
      <div class="admin-panel-head" style="margin-bottom:12px;">
        <div>
          <h2>Create a Course First</h2>
          <p>Lessons must be assigned to a course listed in the Courses section above.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="lcReqCloseBtn">✕</button>
      </div>
      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:14px 16px; color:#334155; font-size:0.9rem; line-height:1.5;">
        There are currently <strong>0 courses</strong>. Create your first course below (for example: <em>HSK 1</em>, <em>HSK 2</em>, or <em>Business Mandarin</em>), then continue creating your lesson.
      </div>
      <form id="lcQuickCreateForm" style="margin-top:14px;">
        <div class="admin-grid-2">
          <div class="admin-field">
            <label for="lcQuickCourseName">New Course Name *</label>
            <input type="text" class="admin-input" id="lcQuickCourseName" placeholder="e.g. HSK 2" maxlength="80" required />
          </div>
          <div class="admin-field">
            <label for="lcQuickCoursePrice">Course Pass Price (Kyat) *</label>
            <input type="text" inputmode="numeric" class="admin-input" id="lcQuickCoursePrice" value="120,000" placeholder="e.g. 120,000" required />
          </div>
        </div>
        <div id="lcQuickErrorBox" class="admin-backend-status is-error" hidden style="margin-top:10px;"></div>
        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:14px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="lcReqCancelBtn">Go to Courses</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="lcQuickCreateBtn">Create Course &amp; Continue</button>
        </div>
      </form>
    `);

    const closeAndFocusCourses = () => {
      closeModal();
      setTimeout(() => {
        const addCourseBtn = document.getElementById('btnAddCourse');
        if (addCourseBtn) {
          addCourseBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
          try {
            addCourseBtn.focus();
          } catch (_) {}
        }
      }, 80);
    };
    document.getElementById('lcReqCloseBtn').onclick = closeModal;
    document.getElementById('lcReqCancelBtn').onclick = closeAndFocusCourses;

    const quickNameInput = document.getElementById('lcQuickCourseName');
    const quickPriceInput = document.getElementById('lcQuickCoursePrice');
    if (quickPriceInput) {
      quickPriceInput.addEventListener('blur', (e) => {
        e.target.value = formatPriceInput(e.target.value);
      });
    }
    if (quickNameInput) quickNameInput.focus();

    let creating = false;
    document.getElementById('lcQuickCreateForm').onsubmit = async (e) => {
      e.preventDefault();
      if (creating) return;
      const errBox = document.getElementById('lcQuickErrorBox');
      const submitBtn = document.getElementById('lcQuickCreateBtn');
      const rawName = String(quickNameInput ? quickNameInput.value : '').trim();
      const name = normalizeCourseName(rawName);
      const price = parsePriceInput(quickPriceInput ? quickPriceInput.value : '0');
      if (!name) {
        if (errBox) {
          errBox.hidden = false;
          errBox.textContent = 'Please enter a course name.';
        }
        return;
      }
      creating = true;
      if (errBox) errBox.hidden = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating…';
      }
      try {
        const out = await doCreateCourse(name, price, state.lessonsData.Lessons || [], undefined, '', false);
        state.siteConfig = out.config;
        closeModal();
        toast(`Created course "${name}" (${price.toLocaleString()} Kyat) as Hidden Draft.`);
        renderActiveTab();
        setTimeout(() => openLessonEditorModal(null, name), 60);
      } catch (err) {
        creating = false;
        if (errBox) {
          errBox.hidden = false;
          errBox.textContent = err instanceof Error ? err.message : 'Failed to create course.';
        }
        if (submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Create Course & Continue';
        }
      }
    };
  }

  function openLessonEditorModal(lesson, preferredCourseName) {
    const isNew = !lesson;
    const coursesList = getAdminCoursesList();
    if (isNew && !coursesList.length) {
      openRequireCourseModal();
      return;
    }
    const preferredMatch = preferredCourseName
      ? coursesList.find((c) => courseSlug(c) === courseSlug(preferredCourseName))
      : '';
    const filterMatch =
      state.filters.lessonCourse !== 'all'
        ? coursesList.find((c) => courseSlug(c) === courseSlug(state.filters.lessonCourse))
        : '';
    const defaultCourse = preferredMatch || filterMatch || coursesList[0] || '';
    const base = lesson || {
      id: `hsk-${Date.now().toString().slice(-4)}`,
      course: defaultCourse,
      category: defaultCourse,
      categoryKey: courseSlug(defaultCourse),
      categoryNum: 'Course 1',
      title: '',
      chineseTitle: '',
      pinyin: '',
      meaning: '',
      level: defaultCourse,
      description: '',
      videoUrl: 'assets/video/hsk01-ppt-01_04-mx4by40v-g1fo.mp4',
      posterUrl: 'assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg',
      fullAudio: '',
      keywords: '',
      showInLessonPage: false
    };
    const rawBaseCourse = isNew
      ? defaultCourse
      : String(base.course || base.courseName || base.category || '').trim();
    const baseCourse = rawBaseCourse ? normalizeCourseName(rawBaseCourse) : '';
    const matchedCourse = baseCourse
      ? coursesList.find((c) => courseSlug(c) === courseSlug(baseCourse)) || ''
      : '';
    const selectedCourseValue = matchedCourse || (isNew ? defaultCourse : '');
    const catMap = window.LinguaAuth?.getState?.()?.lessonCatalog || null;
    const catKey = String(base.id || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-');
    const catEntry = !isNew && catMap ? (catMap[base.id] || catMap[catKey] || null) : null;
    const initialShowInLessonPage = isNew
      ? false
      : base.showInLessonPage !== undefined && String(base.showInLessonPage).trim() !== ''
      ? parseShowInLessonPageAdmin(base, true)
      : catEntry && typeof catEntry.showInLessonPage === 'boolean'
      ? catEntry.showInLessonPage
      : true;
    const lessonExCount = lesson ? getLessonExerciseCountAdmin(lesson.id) : 0;
    const defLessonFull = getDefaultLessonPriceAdmin();
    const defLessonPrac = getDefaultPracticePriceAdmin();
    const pricing = isNew
      ? { accessType: 'paid', price: defLessonFull, practicePrice: defLessonPrac, hasExercises: false }
      : window.LinguaAuth
      ? window.LinguaAuth.getLessonPricing({ ...base, exerciseCount: lessonExCount })
      : {
          accessType: String(base.accessType || 'paid').toLowerCase() === 'free' ? 'free' : 'paid',
          price: Number(base.price) || defLessonFull,
          practicePrice: Number.isFinite(Number(base.practicePrice)) && Number(base.practicePrice) >= 0 ? Math.round(Number(base.practicePrice)) : 0,
          hasExercises: lessonExCount > 0
        };
    const explicitPracticeVal =
      Number.isFinite(Number(pricing.practicePrice)) && Number(pricing.practicePrice) > 0
        ? Math.round(Number(pricing.practicePrice))
        : 0;

    const MAX_LESSON_VIDEOS = 5;
    const parseInitialLessonVideos = () => {
      if (isNew) {
        return [{ order: 1, title: '', url: '' }];
      }
      if (window.LinguaBackend && typeof window.LinguaBackend.parseLessonVideoItems === 'function') {
        const parsed = window.LinguaBackend.parseLessonVideoItems(
          base,
          base.videoUrl || '',
          base.title || base.chineseTitle || 'Lesson Video',
          base.id
        );
        if (parsed.length > 0) {
          return parsed.slice(0, MAX_LESSON_VIDEOS).map((item, idx) => ({
            order: idx + 1,
            title: item.title || base.title || '',
            url: item.url || ''
          }));
        }
      }
      if (base.videoUrl) {
        return [
          {
            order: 1,
            title: String(base.title || base.chineseTitle || 'Lesson Video').trim(),
            url: String(base.videoUrl || '').trim()
          }
        ];
      }
      return [];
    };

    state.editingLessonVideos = parseInitialLessonVideos();

    const MAX_LESSON_PDFS = 20;
    const derivePdfTitleFromUrl = (rawUrl, fallbackIdx = 0) => {
      const clean = String(rawUrl || '').trim();
      if (clean && !/^data:/i.test(clean)) {
        const last = clean.split('#')[0].split('?')[0].split('/').pop() || '';
        let decoded = last;
        try {
          decoded = decodeURIComponent(last);
        } catch (_) {}
        const stripped = decoded
          .replace(/-[a-z0-9]{6,10}-[a-z0-9]{4}(?=\.pdf$)/i, '')
          .replace(/\.pdf$/i, '')
          .replace(/[-_]+/g, ' ')
          .trim();
        if (stripped) return stripped.slice(0, 140);
      }
      return `Lesson PDF ${fallbackIdx + 1}`;
    };
    const derivePdfFilenameAdmin = (rawUrl, titleHint, fallbackIdx = 0) => {
      const clean = String(rawUrl || '').trim();
      if (clean && !/^data:/i.test(clean)) {
        const last = clean.split('#')[0].split('?')[0].split('/').pop() || '';
        let decoded = last;
        try {
          decoded = decodeURIComponent(last);
        } catch (_) {}
        if (decoded) {
          const cleaned = decoded.replace(/-[a-z0-9]{6,10}-[a-z0-9]{4}(?=\.pdf$)/i, '');
          return /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned}.pdf`;
        }
      }
      const slug =
        String(titleHint || `lesson-pdf-${fallbackIdx + 1}`)
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fff]+/gi, '-')
          .replace(/^-+|-+$/g, '') || `lesson-pdf-${fallbackIdx + 1}`;
      return /\.pdf$/i.test(slug) ? slug : `${slug}.pdf`;
    };
    const parseInitialLessonPdfs = () => {
      if (isNew) return [];
      if (window.LinguaBackend && typeof window.LinguaBackend.parseLessonPdfItems === 'function') {
        const parsed = window.LinguaBackend.parseLessonPdfItems(
          base,
          base.pdfUrl || '',
          base.title || base.chineseTitle || 'Lesson PDF',
          base.id
        );
        if (parsed.length > 0) {
          return parsed.slice(0, MAX_LESSON_PDFS).map((item, idx) => ({
            order: idx + 1,
            title: String(item.title || '').trim(),
            url: String(item.url || '').trim(),
            filename: String(item.filename || '').trim()
          }));
        }
      }
      if (base.pdfUrl) {
        const u = String(base.pdfUrl).trim();
        return [
          {
            order: 1,
            title: derivePdfTitleFromUrl(u, 0),
            url: u,
            filename: derivePdfFilenameAdmin(u, base.title || '', 0)
          }
        ];
      }
      return [];
    };
    state.editingLessonPdfs = parseInitialLessonPdfs();
    state.editingLessonVocab = lesson
      ? state.lessonsData.Vocabulary.filter((r) => isSameId(r.lessonId, lesson.id)).map((r) => ({ ...r }))
      : [];
    initAudioBaseline(state.editingLessonVocab, {
      getText: (r) => r.character,
      audioKey: 'audio'
    });
    state.editingLessonWriting = lesson
      ? state.lessonsData.Writing.filter((r) => isSameId(r.lessonId, lesson.id)).map((r) => ({ ...r }))
      : [];

    const renderSubLists = () => {
      const vocabBox = document.getElementById('lsVocabList');
      if (vocabBox) {
        vocabBox.innerHTML = state.editingLessonVocab.length
          ? state.editingLessonVocab
              .map(
                (v, i) => `
            <div class="admin-subrow">
              <div class="admin-grid-3">
                <div class="admin-field">
                  <label>Character</label>
                  <input type="text" class="admin-input" data-lv="${i}:character" value="${escapeHTML(v.character || '')}" />
                </div>
                <div class="admin-field">
                  <label>Pinyin</label>
                  <input type="text" class="admin-input" data-lv="${i}:pinyin" value="${escapeHTML(v.pinyin || '')}" />
                </div>
                <div class="admin-field">
                  <label>Meaning</label>
                  <input type="text" class="admin-input" data-lv="${i}:meaning" value="${escapeHTML(v.meaning || '')}" />
                </div>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:end; gap:10px; flex-wrap:wrap;">
                <div style="flex:1; min-width:220px;">
                  ${renderMediaPickerField({
                    id: `lvAud_${i}`,
                    label: 'Audio Path / Upload (Optional)',
                    value: v.audio || '',
                    accept: 'audio/*',
                    kind: 'audio',
                    placeholder: '/audio/vocab.mp3 or assets/audio/... (auto-generates on save if empty)'
                  })}
                </div>
                <div class="admin-field" style="min-width:170px;">
                  <label>Natural Mandarin Voice</label>
                  <select class="admin-select" data-lv="${i}:audioVoice">
                    <option value="" ${String(v.audioVoice || '').toLowerCase() !== 'male' ? 'selected' : ''}>Female — Xiaoxiao (-8%, Default)</option>
                    <option value="male" ${String(v.audioVoice || '').toLowerCase() === 'male' ? 'selected' : ''}>Male — Yunxi (-8%)</option>
                  </select>
                </div>
                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-gen-lv="${i}" title="Generate and select natural Mandarin audio MP3 for this word">🔊 Generate Natural MP3</button>
                <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-rm-lv="${i}">Remove</button>
              </div>
            </div>
          `
              )
              .join('')
          : `<span style="font-size:0.82rem; color:#64748b;">No vocabulary rows added yet.</span>`;
        wireMediaPickers(vocabBox);
        vocabBox.querySelectorAll('[data-lv]').forEach((inp) => {
          inp.oninput = () => {
            const [idxStr, key] = inp.getAttribute('data-lv').split(':');
            const idx = Number(idxStr);
            const row = state.editingLessonVocab[idx];
            if (!row) return;
            row[key] = inp.value;
            if (key === 'character' || key === 'audioVoice') {
              const rec = reconcileRowAudioOnTextOrVoiceChange(row, {
                getText: (r) => r.character,
                audioKey: 'audio'
              });
              if (rec.changed) {
                syncPickerAudioInputUi(document.getElementById(`lvAud_${idx}`), rec.nextAudio, rec.autoCleared);
              }
            }
          };
          if (inp.tagName === 'SELECT') inp.onchange = inp.oninput;
        });
        vocabBox.querySelectorAll('[id^="lvAud_"]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.id.split('_')[1]);
            const row = state.editingLessonVocab[idx];
            if (!row) return;
            if (inp.dataset.programmaticAudioSync === '1') {
              delete inp.dataset.programmaticAudioSync;
              return;
            }
            markManualAudioEdit(row, getMediaInputValue(inp), 'audio');
            if (inp.dataset.origPlaceholder) inp.placeholder = inp.dataset.origPlaceholder;
          });
        });
        vocabBox.querySelectorAll('[data-gen-lv]').forEach((btn) => {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-gen-lv'));
            const row = state.editingLessonVocab[idx];
            if (!row) return;
            const lessonIdVal = String(document.getElementById('lsId')?.value || row.lessonId || 'lesson-01').trim();
            const wordText = String(row.character || '').trim();
            if (!wordText) {
              toast('Enter the Mandarin character or word first.', 'info');
              return;
            }
            const origLabel = btn.textContent;
            btn.disabled = true;
            btn.textContent = 'Generating…';
            try {
              const gen = await generateAndSelectAudioForRow({
                row,
                prefix: 'lesson-vocab',
                lessonId: lessonIdVal,
                order: Number(row.order) || idx + 1,
                text: wordText,
                voice: row.audioVoice || row.audio_voice || '',
                audioKey: 'audio'
              });
              syncPickerAudioInputUi(document.getElementById(`lvAud_${idx}`), gen.url, false);
              toast(`Generated & selected natural ${gen.voice === 'male' ? 'Yunxi' : 'Xiaoxiao (-8%)'} audio for "${wordText}".`);
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to generate vocabulary audio.', 'error');
            } finally {
              if (btn.isConnected) {
                btn.disabled = false;
                btn.textContent = origLabel;
              }
            }
          };
        });
        vocabBox.querySelectorAll('[data-rm-lv]').forEach((b) => {
          b.onclick = () => {
            state.editingLessonVocab.splice(Number(b.getAttribute('data-rm-lv')), 1);
            renderSubLists();
          };
        });
      }

      const writingBox = document.getElementById('lsWritingList');
      if (writingBox) {
        writingBox.innerHTML = state.editingLessonWriting.length
          ? state.editingLessonWriting
              .map(
                (w, i) => `
            <div class="admin-subrow">
              <div class="admin-grid-3">
                <div class="admin-field">
                  <label>Hanzi (Character or Word)</label>
                  <input type="text" class="admin-input" data-lw="${i}:character" value="${escapeHTML(w.character || '')}" placeholder="e.g. 打 or 打电话" />
                </div>
                <div class="admin-field">
                  <label>Pinyin</label>
                  <input type="text" class="admin-input" data-lw="${i}:pinyin" value="${escapeHTML(w.pinyin || '')}" placeholder="e.g. dǎ diànhuà" />
                </div>
                <div class="admin-field">
                  <label>Meaning</label>
                  <input type="text" class="admin-input" data-lw="${i}:meaning" value="${escapeHTML(w.meaning || '')}" />
                </div>
              </div>
              <div class="admin-grid-3">
                <div class="admin-field">
                  <label>Strokes (single char)</label>
                  <input type="number" class="admin-input" data-lw="${i}:strokeCount" value="${escapeHTML(
                  w.strokeCount || ''
                )}" placeholder="Auto for words" />
                </div>
                <div class="admin-field">
                  <label>Radical</label>
                  <input type="text" class="admin-input" data-lw="${i}:radical" value="${escapeHTML(w.radical || '')}" />
                </div>
                <div style="display:flex; align-items:end; justify-content:flex-end;">
                  <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-rm-lw="${i}">Remove</button>
                </div>
              </div>
            </div>
          `
              )
              .join('')
          : `<span style="font-size:0.82rem; color:#64748b;">No writing characters added yet.</span>`;
        writingBox.querySelectorAll('[data-lw]').forEach((inp) => {
          inp.oninput = () => {
            const [idx, key] = inp.getAttribute('data-lw').split(':');
            state.editingLessonWriting[Number(idx)][key] = inp.value;
          };
        });
        writingBox.querySelectorAll('[data-rm-lw]').forEach((b) => {
          b.onclick = () => {
            state.editingLessonWriting.splice(Number(b.getAttribute('data-rm-lw')), 1);
            renderSubLists();
          };
        });
      }
    };

    const syncVideosFromDom = () => {
      const videosBox = document.getElementById('lsVideosList');
      if (!videosBox) return;
      (state.editingLessonVideos || []).forEach((item, i) => {
        const titleEl = videosBox.querySelector(`[data-lvid-title="${i}"]`);
        const seqEl = videosBox.querySelector(`[data-lvid-seq="${i}"]`);
        const urlEl = videosBox.querySelector(`#lsVid_${i}`);
        if (titleEl) item.title = titleEl.value;
        if (seqEl) {
          const parsedOrd = Number(seqEl.value);
          if (Number.isFinite(parsedOrd) && parsedOrd >= 1) {
            item.order = Math.min(MAX_LESSON_VIDEOS, Math.round(parsedOrd));
          }
        }
        if (urlEl) item.url = getMediaInputValue(urlEl);
      });
    };

    const sortAndNormalizeEditingVideos = () => {
      const list = (state.editingLessonVideos || []).slice(0, MAX_LESSON_VIDEOS).map((it, idx) => ({
        ...it,
        _origIdx: idx,
        order: Number.isFinite(Number(it.order)) && Number(it.order) >= 1 ? Math.min(MAX_LESSON_VIDEOS, Math.round(Number(it.order))) : idx + 1
      }));
      list.sort((a, b) => (a.order !== b.order ? a.order - b.order : a._origIdx - b._origIdx));
      state.editingLessonVideos = list.map((it, idx) => ({
        order: idx + 1,
        title: String(it.title || ''),
        url: String(it.url || '')
      }));
    };

    const renderVideoSlots = () => {
      const videosBox = document.getElementById('lsVideosList');
      const countEl = document.getElementById('lsVideosCountLabel');
      const addBtn = document.getElementById('btnAddLessonVideo');
      const list = state.editingLessonVideos || [];
      if (countEl) {
        countEl.textContent = `Lesson Videos (${list.length} / ${MAX_LESSON_VIDEOS})`;
      }
      if (addBtn) {
        addBtn.disabled = list.length >= MAX_LESSON_VIDEOS;
        addBtn.title = list.length >= MAX_LESSON_VIDEOS ? 'Maximum 5 videos per lesson' : 'Add another video (up to 5)';
      }
      if (!videosBox) return;
      videosBox.innerHTML = list.length
        ? list
            .map(
              (v, i) => `
          <div class="admin-subrow admin-lesson-video-row" data-lvid-row="${i}">
            <div class="admin-lesson-video-row-head">
              <div class="admin-field admin-lv-seq-field">
                <label for="lsVidSeq_${i}">Sequence *</label>
                <div class="admin-lv-seq-controls">
                  <input type="number" min="1" max="${MAX_LESSON_VIDEOS}" step="1" class="admin-input admin-lv-seq-input" id="lsVidSeq_${i}" data-lvid-seq="${i}" value="${Number(v.order) || i + 1}" />
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-lvid-up="${i}" ${i === 0 ? 'disabled' : ''} title="Move earlier">↑</button>
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-lvid-down="${i}" ${i === list.length - 1 ? 'disabled' : ''} title="Move later">↓</button>
                </div>
              </div>
              <div class="admin-field" style="flex:1; min-width:200px;">
                <label for="lsVidTitle_${i}">Video Title * (Shown in Lesson Video menu)</label>
                <input type="text" class="admin-input" id="lsVidTitle_${i}" data-lvid-title="${i}" value="${escapeHTML(
                  v.title || ''
                )}" placeholder="e.g. Part ${i + 1}: Dialogue & Explanation" maxlength="120" />
              </div>
              <div class="admin-lv-remove-wrap">
                <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-lvid-rm="${i}">Remove</button>
              </div>
            </div>
            <div>
              ${renderMediaPickerField({
                id: `lsVid_${i}`,
                label: `Video #${i + 1} Source (Upload File or Paste Link)`,
                value: v.url || '',
                accept: 'video/*',
                kind: 'video',
                videoModeToggle: true
              })}
            </div>
          </div>
        `
            )
            .join('')
        : `<span style="font-size:0.82rem; color:#64748b;">No lesson videos added yet. Click <strong>+ Add Video</strong> to upload or paste up to ${MAX_LESSON_VIDEOS} videos.</span>`;

      wireMediaPickers(videosBox);
      videosBox.querySelectorAll('[data-lvid-title]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const idx = Number(inp.getAttribute('data-lvid-title'));
          if (state.editingLessonVideos[idx]) {
            state.editingLessonVideos[idx].title = inp.value;
          }
        });
      });
      videosBox.querySelectorAll('[data-lvid-seq]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const idx = Number(inp.getAttribute('data-lvid-seq'));
          const valNum = Number(inp.value);
          if (state.editingLessonVideos[idx] && Number.isFinite(valNum) && valNum >= 1) {
            state.editingLessonVideos[idx].order = Math.min(MAX_LESSON_VIDEOS, Math.round(valNum));
          }
        });
        inp.addEventListener('change', () => {
          syncVideosFromDom();
          sortAndNormalizeEditingVideos();
          renderVideoSlots();
        });
      });
      videosBox.querySelectorAll('[id^="lsVid_"]').forEach((inp) => {
        if (!/^lsVid_\d+$/.test(inp.id)) return;
        inp.addEventListener('input', () => {
          const idx = Number(inp.id.split('_')[1]);
          if (state.editingLessonVideos[idx]) {
            state.editingLessonVideos[idx].url = getMediaInputValue(inp);
          }
        });
      });
      videosBox.querySelectorAll('[data-lvid-up]').forEach((btn) => {
        btn.onclick = () => {
          syncVideosFromDom();
          const idx = Number(btn.getAttribute('data-lvid-up'));
          if (idx <= 0 || idx >= state.editingLessonVideos.length) return;
          const tmp = state.editingLessonVideos[idx - 1];
          state.editingLessonVideos[idx - 1] = state.editingLessonVideos[idx];
          state.editingLessonVideos[idx] = tmp;
          state.editingLessonVideos.forEach((it, pos) => {
            it.order = pos + 1;
          });
          renderVideoSlots();
        };
      });
      videosBox.querySelectorAll('[data-lvid-down]').forEach((btn) => {
        btn.onclick = () => {
          syncVideosFromDom();
          const idx = Number(btn.getAttribute('data-lvid-down'));
          if (idx < 0 || idx >= state.editingLessonVideos.length - 1) return;
          const tmp = state.editingLessonVideos[idx + 1];
          state.editingLessonVideos[idx + 1] = state.editingLessonVideos[idx];
          state.editingLessonVideos[idx] = tmp;
          state.editingLessonVideos.forEach((it, pos) => {
            it.order = pos + 1;
          });
          renderVideoSlots();
        };
      });
      videosBox.querySelectorAll('[data-lvid-rm]').forEach((btn) => {
        btn.onclick = () => {
          syncVideosFromDom();
          const idx = Number(btn.getAttribute('data-lvid-rm'));
          state.editingLessonVideos.splice(idx, 1);
          state.editingLessonVideos.forEach((it, pos) => {
            it.order = pos + 1;
          });
          renderVideoSlots();
        };
      });
    };

    const syncPdfsFromDom = () => {
      const pdfsBox = document.getElementById('lsPdfsList');
      if (!pdfsBox) return;
      (state.editingLessonPdfs || []).forEach((item, i) => {
        const titleEl = pdfsBox.querySelector(`[data-lpdf-title="${i}"]`);
        const seqEl = pdfsBox.querySelector(`[data-lpdf-seq="${i}"]`);
        const urlEl = pdfsBox.querySelector(`#lsPdf_${i}`);
        if (titleEl) item.title = titleEl.value;
        if (seqEl) {
          const parsedOrd = Number(seqEl.value);
          if (Number.isFinite(parsedOrd) && parsedOrd >= 1) {
            item.order = Math.min(MAX_LESSON_PDFS, Math.round(parsedOrd));
          }
        }
        if (urlEl) {
          item.url = getMediaInputValue(urlEl);
          if (item.url && !item.filename) {
            item.filename = derivePdfFilenameAdmin(item.url, item.title, i);
          }
        }
      });
    };

    const sortAndNormalizeEditingPdfs = () => {
      const list = (state.editingLessonPdfs || []).slice(0, MAX_LESSON_PDFS).map((it, idx) => ({
        ...it,
        _origIdx: idx,
        order: Number.isFinite(Number(it.order)) && Number(it.order) >= 1 ? Math.min(MAX_LESSON_PDFS, Math.round(Number(it.order))) : idx + 1
      }));
      list.sort((a, b) => (a.order !== b.order ? a.order - b.order : a._origIdx - b._origIdx));
      state.editingLessonPdfs = list.map((it, idx) => ({
        order: idx + 1,
        title: String(it.title || ''),
        url: String(it.url || ''),
        filename: String(it.filename || '')
      }));
    };

    const renderPdfSlots = () => {
      const pdfsBox = document.getElementById('lsPdfsList');
      const countEl = document.getElementById('lsPdfsCountLabel');
      const addBtn = document.getElementById('btnAddLessonPdf');
      const batchBtn = document.getElementById('btnBatchUploadLessonPdfs');
      const list = state.editingLessonPdfs || [];
      if (countEl) {
        countEl.textContent = `Lesson PDFs (${list.length} / ${MAX_LESSON_PDFS})`;
      }
      if (addBtn) {
        addBtn.disabled = list.length >= MAX_LESSON_PDFS;
        addBtn.title = list.length >= MAX_LESSON_PDFS ? `Maximum ${MAX_LESSON_PDFS} PDFs per lesson` : 'Add another PDF slot';
      }
      if (batchBtn) {
        batchBtn.disabled = list.length >= MAX_LESSON_PDFS;
      }
      if (!pdfsBox) return;
      pdfsBox.innerHTML = list.length
        ? list
            .map(
              (p, i) => `
          <div class="admin-subrow admin-lesson-pdf-row" data-lpdf-row="${i}">
            <div class="admin-lesson-video-row-head">
              <div class="admin-field admin-lv-seq-field">
                <label for="lsPdfSeq_${i}">Order</label>
                <div class="admin-lv-seq-controls">
                  <input type="number" min="1" max="${MAX_LESSON_PDFS}" step="1" class="admin-input admin-lv-seq-input" id="lsPdfSeq_${i}" data-lpdf-seq="${i}" value="${Number(p.order) || i + 1}" />
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-lpdf-up="${i}" ${i === 0 ? 'disabled' : ''} title="Move earlier">↑</button>
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-lpdf-down="${i}" ${i === list.length - 1 ? 'disabled' : ''} title="Move later">↓</button>
                </div>
              </div>
              <div class="admin-field" style="flex:1; min-width:200px;">
                <label for="lsPdfTitle_${i}">Display Title * (Shown to Students)</label>
                <input type="text" class="admin-input" id="lsPdfTitle_${i}" data-lpdf-title="${i}" value="${escapeHTML(
                  p.title || ''
                )}" placeholder="e.g. Lesson Workbook PDF" maxlength="140" />
              </div>
              <div class="admin-lv-remove-wrap">
                <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-lpdf-rm="${i}">Remove</button>
              </div>
            </div>
            <div>
              ${renderMediaPickerField({
                id: `lsPdf_${i}`,
                label: `PDF #${i + 1} File or Link`,
                value: p.url || '',
                accept: 'application/pdf,.pdf',
                kind: 'document'
              })}
            </div>
          </div>
        `
            )
            .join('')
        : `<span style="font-size:0.82rem; color:#64748b;">No lesson PDFs uploaded yet. Click <strong>+ Upload Multiple PDFs</strong> to select several files at once, or <strong>+ Add PDF Slot</strong> to upload or paste a URL.</span>`;

      wireMediaPickers(pdfsBox);
      pdfsBox.querySelectorAll('[data-lpdf-title]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const idx = Number(inp.getAttribute('data-lpdf-title'));
          if (state.editingLessonPdfs[idx]) {
            state.editingLessonPdfs[idx].title = inp.value;
          }
        });
      });
      pdfsBox.querySelectorAll('[data-lpdf-seq]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const idx = Number(inp.getAttribute('data-lpdf-seq'));
          const valNum = Number(inp.value);
          if (state.editingLessonPdfs[idx] && Number.isFinite(valNum) && valNum >= 1) {
            state.editingLessonPdfs[idx].order = Math.min(MAX_LESSON_PDFS, Math.round(valNum));
          }
        });
        inp.addEventListener('change', () => {
          syncPdfsFromDom();
          sortAndNormalizeEditingPdfs();
          renderPdfSlots();
        });
      });
      pdfsBox.querySelectorAll('[id^="lsPdf_"]').forEach((inp) => {
        if (!/^lsPdf_\d+$/.test(inp.id)) return;
        inp.addEventListener('input', () => {
          const idx = Number(inp.id.split('_')[1]);
          const item = state.editingLessonPdfs[idx];
          if (!item) return;
          const nextUrl = getMediaInputValue(inp);
          item.url = nextUrl;
          const titleEl = pdfsBox.querySelector(`[data-lpdf-title="${idx}"]`);
          const currentCustomTitle = titleEl ? String(titleEl.value || '').trim() : String(item.title || '').trim();
          if (currentCustomTitle) {
            item.title = currentCustomTitle;
          }
          if (nextUrl) {
            item.filename = derivePdfFilenameAdmin(nextUrl, item.title, idx);
            if (titleEl && !currentCustomTitle) {
              const autoTitle = derivePdfTitleFromUrl(nextUrl, idx);
              titleEl.value = autoTitle;
              item.title = autoTitle;
            }
          }
        });
      });
      pdfsBox.querySelectorAll('[data-lpdf-up]').forEach((btn) => {
        btn.onclick = () => {
          syncPdfsFromDom();
          const idx = Number(btn.getAttribute('data-lpdf-up'));
          if (idx <= 0 || idx >= state.editingLessonPdfs.length) return;
          const tmp = state.editingLessonPdfs[idx - 1];
          state.editingLessonPdfs[idx - 1] = state.editingLessonPdfs[idx];
          state.editingLessonPdfs[idx] = tmp;
          state.editingLessonPdfs.forEach((it, pos) => {
            it.order = pos + 1;
          });
          renderPdfSlots();
        };
      });
      pdfsBox.querySelectorAll('[data-lpdf-down]').forEach((btn) => {
        btn.onclick = () => {
          syncPdfsFromDom();
          const idx = Number(btn.getAttribute('data-lpdf-down'));
          if (idx < 0 || idx >= state.editingLessonPdfs.length - 1) return;
          const tmp = state.editingLessonPdfs[idx + 1];
          state.editingLessonPdfs[idx + 1] = state.editingLessonPdfs[idx];
          state.editingLessonPdfs[idx] = tmp;
          state.editingLessonPdfs.forEach((it, pos) => {
            it.order = pos + 1;
          });
          renderPdfSlots();
        };
      });
      pdfsBox.querySelectorAll('[data-lpdf-rm]').forEach((btn) => {
        btn.onclick = () => {
          syncPdfsFromDom();
          const idx = Number(btn.getAttribute('data-lpdf-rm'));
          state.editingLessonPdfs.splice(idx, 1);
          state.editingLessonPdfs.forEach((it, pos) => {
            it.order = pos + 1;
          });
          renderPdfSlots();
        };
      });
    };

    openModal(`
      <div class="admin-panel-head" style="margin-bottom:14px;">
        <div>
          <h2>${isNew ? 'Create Lesson' : `Edit Lesson: ${escapeHTML(base.title)}`}</h2>
          <p>Configure metadata, Free/Paid access price, video/poster/audio files, Vocabulary, and Writing characters.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="lsCloseModalBtn">✕</button>
      </div>

      <form id="lessonEditForm">
        ${renderShowInLessonPageBanner({
          checkboxId: 'lsShowInLessonPage',
          badgeId: 'lsShowInLessonPageBadge',
          checked: initialShowInLessonPage,
          noteHtml: isNew
            ? 'Unchecked by default for new lessons. Leave unchecked while preparing content, then check this box when ready for students.'
            : 'When checked, students can view this lesson on the Lesson page and Homepage (unless its parent course is hidden). Uncheck to hide it as a draft.'
        })}
        <div class="admin-grid-3">
          <div class="admin-field">
            <label for="lsId">Lesson ID *</label>
            <input type="text" class="admin-input" id="lsId" value="${escapeHTML(base.id)}" ${isNew ? '' : 'readonly'} required />
          </div>
          <div class="admin-field">
            <label for="lsCourse">Course Name *</label>
            <select class="admin-select" id="lsCourse" required>
              <option value="" ${!matchedCourse ? 'selected' : ''}>-- Select a course --</option>
              ${coursesList
                .map((c) => {
                  const isSelected = matchedCourse && courseSlug(matchedCourse) === courseSlug(c);
                  return `<option value="${escapeHTML(c)}" ${isSelected ? 'selected' : ''}>${escapeHTML(c)}</option>`;
                })
                .join('')}
            </select>
            ${
              !isNew && baseCourse && !matchedCourse
                ? `<div style="font-size:0.74rem; color:#b45309; margin-top:4px;">Previous course "${escapeHTML(
                    baseCourse
                  )}" is not in your created courses list. Please select a course above.</div>`
                : ''
            }
          </div>
          <div class="admin-field">
            <label for="lsLevel">Level Label</label>
            <input type="text" class="admin-input" id="lsLevel" value="${escapeHTML(base.level || selectedCourseValue || baseCourse)}" />
          </div>
          <div class="admin-field">
            <label for="lsTitle">Title *</label>
            <input type="text" class="admin-input" id="lsTitle" value="${escapeHTML(base.title || '')}" required />
          </div>
          <div class="admin-field">
            <label for="lsCn">Chinese Title</label>
            <input type="text" class="admin-input" id="lsCn" value="${escapeHTML(base.chineseTitle || '')}" />
          </div>
          <div class="admin-field">
            <label for="lsPinyin">Pinyin</label>
            <input type="text" class="admin-input" id="lsPinyin" value="${escapeHTML(base.pinyin || '')}" />
          </div>
        </div>

        <div class="admin-grid-3" style="margin-top:10px;">
          <div class="admin-field">
            <label for="lsAccess">Access Tier *</label>
            <select class="admin-select" id="lsAccess">
              <option value="free" ${pricing.accessType === 'free' ? 'selected' : ''}>Free Lesson</option>
              <option value="paid" ${pricing.accessType === 'paid' ? 'selected' : ''}>Paid Subscription</option>
            </select>
          </div>
          <div class="admin-field">
            <label for="lsPrice">Single Lesson · Full Access (Kyat)</label>
            <input type="text" inputmode="numeric" class="admin-input" id="lsPrice" value="${escapeHTML(
              Number(pricing.accessType === 'free' ? 0 : (pricing.price ?? defLessonFull)).toLocaleString()
            )}" placeholder="0" />
          </div>
          <div class="admin-field">
            <label for="lsPracticePrice">Single Lesson · Practice Only (Kyat)</label>
            <input type="text" inputmode="numeric" class="admin-input" id="lsPracticePrice" value="${
              lessonExCount > 0 && pricing.accessType === 'paid' && explicitPracticeVal > 0
                ? escapeHTML(explicitPracticeVal.toLocaleString())
                : ''
            }" placeholder="${
              lessonExCount > 0
                ? '0 (Blank or 0 = 0 Kyat)'
                : 'No exercises yet (Hidden)'
            }" ${lessonExCount === 0 || pricing.accessType === 'free' ? 'disabled' : ''} />
            <div id="lsPracticePriceHint" style="font-size:0.74rem; color:#64748b; margin-top:3px;">
              ${
                lessonExCount === 0
                  ? 'Add at least 1 exercise to set a Practice Only price (hidden on lesson page when 0 exercises).'
                  : pricing.accessType === 'free'
                  ? 'Free lesson includes all sections.'
                  : `Leave blank or 0 for 0 Kyat (Global single-lesson default: ${escapeHTML(defLessonPrac.toLocaleString())} Kyat).`
              }
            </div>
          </div>
        </div>

        <div class="admin-field" style="margin-top:10px;">
          <label for="lsMeaning">Meaning</label>
          <input type="text" class="admin-input" id="lsMeaning" value="${escapeHTML(base.meaning || '')}" />
        </div>

        <div class="admin-grid-2" style="margin-top:10px;">
          <div class="admin-field">
            <label for="lsDesc">Description</label>
            <textarea class="admin-textarea" id="lsDesc">${escapeHTML(base.description || '')}</textarea>
          </div>
          <div class="admin-field">
            <label for="lsKeywords">Keywords (comma separated)</label>
            <textarea class="admin-textarea" id="lsKeywords">${escapeHTML(base.keywords || '')}</textarea>
          </div>
        </div>

        <div style="margin:14px 0;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
            <div>
              <strong id="lsVideosCountLabel">Lesson Videos (${state.editingLessonVideos.length} / 5)</strong>
              <div style="font-size:0.76rem; color:#64748b;">Upload or paste links for up to 5 videos and set Sequence 1–5 (1 plays first). Left menu appears on the Lesson page when 2 or more videos exist.</div>
            </div>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnAddLessonVideo">+ Add Video</button>
          </div>
          <div id="lsVideosList" class="admin-sublist-box"></div>
        </div>

        <div class="admin-grid-2" style="margin-top:10px;">
          ${renderMediaPickerField({
            id: 'lsPoster',
            label: 'Poster Image (Upload or URL)',
            value: base.posterUrl || '',
            accept: 'image/*',
            kind: 'image'
          })}
          <div>
            ${renderMediaPickerField({
              id: 'lsAudio',
              label: 'Full Audio (Upload or URL)',
              value: base.fullAudio || '',
              accept: 'audio/*',
              kind: 'audio'
            })}
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:6px;">
              <select class="admin-select" id="lsFullAudioVoice" style="width:auto; min-width:210px; font-size:0.78rem; padding:4px 8px;">
                <option value="">Female — Xiaoxiao (-8%, Default)</option>
                <option value="male">Male — Yunxi (-8%)</option>
              </select>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnGenLessonFullAudio" title="Generate natural Mandarin MP3 from the Lesson Chinese Title">🔊 Generate Full Audio</button>
            </div>
          </div>
        </div>

        <div style="margin:14px 0;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
            <div>
              <strong id="lsPdfsCountLabel">Lesson PDFs (${state.editingLessonPdfs.length} / ${MAX_LESSON_PDFS})</strong>
              <div style="font-size:0.76rem; color:#64748b;">Upload multiple PDFs at once or paste PDF URLs with custom display titles. All PDFs appear in the Start Lesson popup and Lesson Detail page.</div>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <input type="file" id="lsBatchPdfInput" accept="application/pdf,.pdf" multiple hidden />
              <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnBatchUploadLessonPdfs">+ Upload Multiple PDFs</button>
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnAddLessonPdf">+ Add PDF Slot</button>
            </div>
          </div>
          <div id="lsBatchPdfStatus" style="font-size:0.78rem; color:#0284c7; margin-bottom:6px; display:none;"></div>
          <div id="lsPdfsList" class="admin-sublist-box"></div>
        </div>

        <div style="margin:14px 0;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <strong>Vocabulary (${state.editingLessonVocab.length})</strong>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnAddLessonVocab">+ Add Word</button>
          </div>
          <div id="lsVocabList" class="admin-sublist-box"></div>
        </div>

        <div style="margin:14px 0;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <strong>Writing Practice Words & Characters (${state.editingLessonWriting.length})</strong>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnAddLessonWriting">+ Add Character / Word</button>
          </div>
          <div id="lsWritingList" class="admin-sublist-box"></div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:18px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="lsCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary">Save Lesson</button>
        </div>
      </form>
    `);

    renderVideoSlots();
    renderPdfSlots();
    renderSubLists();
    setModalDirtySnapshot(() =>
      JSON.stringify({
        form: serializeModalFormSnapshot(document.getElementById('adminModalDialog')),
        videos: state.editingLessonVideos || [],
        pdfs: state.editingLessonPdfs || [],
        vocab: state.editingLessonVocab || [],
        writing: state.editingLessonWriting || []
      })
    );
    document.getElementById('lsCloseModalBtn').onclick = requestCloseModal;
    document.getElementById('lsCancelBtn').onclick = requestCloseModal;
    const genFullAudioBtn = document.getElementById('btnGenLessonFullAudio');
    if (genFullAudioBtn) {
      genFullAudioBtn.onclick = async () => {
        const cnTitle = String(document.getElementById('lsCn')?.value || '').trim();
        if (!cnTitle) {
          toast('Enter the Lesson Chinese Title first before generating Full Audio.', 'info');
          return;
        }
        const lid = String(document.getElementById('lsId')?.value || base.id || 'lesson').trim();
        const voiceVal = String(document.getElementById('lsFullAudioVoice')?.value || '').trim() || 'female';
        const origLabel = genFullAudioBtn.textContent;
        genFullAudioBtn.disabled = true;
        genFullAudioBtn.textContent = 'Generating…';
        try {
          const gen = await generateAndSelectAudioForRow({
            row: null,
            prefix: 'lesson-pron',
            lessonId: lid,
            order: 0,
            text: cnTitle,
            voice: voiceVal,
            audioKey: 'audio'
          });
          syncPickerAudioInputUi(document.getElementById('lsAudio'), gen.url, false);
          toast(`Generated & selected natural ${voiceVal === 'male' ? 'Yunxi' : 'Xiaoxiao (-8%)'} Full Audio for "${cnTitle}".`);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Failed to generate Full Audio.', 'error');
        } finally {
          if (genFullAudioBtn.isConnected) {
            genFullAudioBtn.disabled = false;
            genFullAudioBtn.textContent = origLabel;
          }
        }
      };
    }
    const addVideoBtn = document.getElementById('btnAddLessonVideo');
    if (addVideoBtn) {
      addVideoBtn.onclick = () => {
        syncVideosFromDom();
        if ((state.editingLessonVideos || []).length >= MAX_LESSON_VIDEOS) {
          toast(`Maximum ${MAX_LESSON_VIDEOS} videos reached for one lesson.`, 'info');
          return;
        }
        const nextOrder = (state.editingLessonVideos || []).length + 1;
        state.editingLessonVideos.push({
          order: nextOrder,
          title: '',
          url: ''
        });
        renderVideoSlots();
        const newTitleEl = document.querySelector(`[data-lvid-title="${nextOrder - 1}"]`);
        if (newTitleEl && typeof newTitleEl.focus === 'function') {
          try {
            newTitleEl.focus();
          } catch (_) {}
        }
      };
    }
    const addPdfBtn = document.getElementById('btnAddLessonPdf');
    if (addPdfBtn) {
      addPdfBtn.onclick = () => {
        syncPdfsFromDom();
        if ((state.editingLessonPdfs || []).length >= MAX_LESSON_PDFS) {
          toast(`Maximum ${MAX_LESSON_PDFS} PDFs reached for one lesson.`, 'info');
          return;
        }
        const nextOrder = (state.editingLessonPdfs || []).length + 1;
        state.editingLessonPdfs.push({
          order: nextOrder,
          title: '',
          url: '',
          filename: ''
        });
        renderPdfSlots();
        const newTitleEl = document.querySelector(`[data-lpdf-title="${nextOrder - 1}"]`);
        if (newTitleEl && typeof newTitleEl.focus === 'function') {
          try {
            newTitleEl.focus();
          } catch (_) {}
        }
      };
    }
    const batchPdfBtn = document.getElementById('btnBatchUploadLessonPdfs');
    const batchPdfInput = document.getElementById('lsBatchPdfInput');
    const batchPdfStatus = document.getElementById('lsBatchPdfStatus');
    if (batchPdfBtn && batchPdfInput) {
      batchPdfBtn.onclick = () => {
        if ((state.editingLessonPdfs || []).length >= MAX_LESSON_PDFS) {
          toast(`Maximum ${MAX_LESSON_PDFS} PDFs reached for one lesson.`, 'info');
          return;
        }
        batchPdfInput.value = '';
        batchPdfInput.click();
      };
      batchPdfInput.onchange = async () => {
        const files = Array.from(batchPdfInput.files || []);
        if (!files.length) return;
        syncPdfsFromDom();
        const remaining = MAX_LESSON_PDFS - (state.editingLessonPdfs || []).length;
        if (remaining <= 0) {
          toast(`Maximum ${MAX_LESSON_PDFS} PDFs reached for one lesson.`, 'info');
          return;
        }
        const validFiles = [];
        const skippedNames = [];
        for (const f of files) {
          const isPdf = /\.pdf$/i.test(String(f.name || '')) || /pdf/i.test(String(f.type || ''));
          if (isPdf) validFiles.push(f);
          else skippedNames.push(f.name);
        }
        if (skippedNames.length) {
          toast(`Skipped non-PDF file(s): ${skippedNames.join(', ')}`, 'error');
        }
        if (!validFiles.length) return;
        const queue = validFiles.slice(0, remaining);
        if (validFiles.length > remaining) {
          toast(`Only the first ${remaining} PDF(s) fit within the ${MAX_LESSON_PDFS}-PDF limit.`, 'info');
        }
        batchPdfBtn.disabled = true;
        if (addPdfBtn) addPdfBtn.disabled = true;
        let uploadedCount = 0;
        let cloudFallbackCount = 0;
        const failedMessages = [];
        if (batchPdfStatus) {
          batchPdfStatus.style.display = 'block';
        }
        try {
          for (let qi = 0; qi < queue.length; qi++) {
            const file = queue[qi];
            if (batchPdfStatus) {
              batchPdfStatus.textContent = `Uploading PDF ${qi + 1} / ${queue.length}: ${file.name}…`;
            }
            try {
              const res = await uploadAdminMediaFile(file, 'document', ({ percent, label }) => {
                if (batchPdfStatus) {
                  batchPdfStatus.textContent =
                    `PDF ${qi + 1}/${queue.length}: ` +
                    (label || `Uploading (${Math.round(percent || 0)}%)…`);
                }
              });
              // Sync any custom display titles the admin edited while this PDF was uploading
              syncPdfsFromDom();
              const cleanName = String(file.name || `lesson-pdf-${state.editingLessonPdfs.length + 1}.pdf`).trim();
              const cleanTitle =
                cleanName.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ').trim().slice(0, 140) ||
                `Lesson PDF ${state.editingLessonPdfs.length + 1}`;
              state.editingLessonPdfs.push({
                order: state.editingLessonPdfs.length + 1,
                title: cleanTitle,
                url: String(res.url || '').trim(),
                filename: cleanName
              });
              uploadedCount += 1;
              if (res.firebasePdfPendingMirror || /^fb-pdf:\/\//i.test(String(res.url || ''))) {
                cloudFallbackCount += 1;
              }
              renderPdfSlots();
            } catch (fileErr) {
              const rawMsg = fileErr instanceof Error ? fileErr.message : 'Upload failed.';
              const friendlyMsg = /^failed to fetch$/i.test(rawMsg.trim())
                ? 'Could not connect to upload server. Sign in with Google once for non-VPN Firebase Cloud uploads, or enable VPN.'
                : rawMsg;
              failedMessages.push(`${file.name}: ${friendlyMsg}`);
            }
          }
          if (uploadedCount > 0 && failedMessages.length === 0) {
            if (cloudFallbackCount > 0) {
              toast(
                `Uploaded ${uploadedCount} PDF${uploadedCount === 1 ? '' : 's'} via Firebase Cloud (queued for Cloudflare + GitHub mirror). Click Save Lesson.`
              );
            } else {
              toast(`Uploaded ${uploadedCount} PDF${uploadedCount === 1 ? '' : 's'} to Cloudflare + GitHub. Review titles & click Save Lesson.`);
            }
          } else if (uploadedCount > 0 && failedMessages.length > 0) {
            toast(`Uploaded ${uploadedCount}/${queue.length} PDFs. Failed: ${failedMessages[0]}`, 'error');
          } else if (failedMessages.length > 0) {
            toast(failedMessages[0], 'error');
          }
        } finally {
          batchPdfBtn.disabled = (state.editingLessonPdfs || []).length >= MAX_LESSON_PDFS;
          if (addPdfBtn) addPdfBtn.disabled = (state.editingLessonPdfs || []).length >= MAX_LESSON_PDFS;
          if (batchPdfStatus) {
            batchPdfStatus.style.display = 'none';
            batchPdfStatus.textContent = '';
          }
          batchPdfInput.value = '';
        }
      };
    }
    document.getElementById('btnAddLessonVocab').onclick = () => {
      const newVocab = {
        lessonId: document.getElementById('lsId').value.trim(),
        order: state.editingLessonVocab.length + 1,
        character: '',
        pinyin: '',
        meaning: '',
        audio: '',
        audioVoice: ''
      };
      initAudioBaseline([newVocab], { getText: (r) => r.character, audioKey: 'audio' });
      state.editingLessonVocab.push(newVocab);
      renderSubLists();
    };
    document.getElementById('btnAddLessonWriting').onclick = () => {
      state.editingLessonWriting.push({
        lessonId: document.getElementById('lsId').value.trim(),
        order: state.editingLessonWriting.length + 1,
        character: '',
        pinyin: '',
        meaning: '',
        strokeCount: 6,
        radical: ''
      });
      renderSubLists();
    };

    const lsAccessEl = document.getElementById('lsAccess');
    const lsPriceEl = document.getElementById('lsPrice');
    const lsPracticePriceEl = document.getElementById('lsPracticePrice');
    const lsPracticeHintEl = document.getElementById('lsPracticePriceHint');
    const refreshPracticeInputState = () => {
      if (!lsAccessEl || !lsPracticePriceEl) return;
      const isFree = lsAccessEl.value === 'free';
      const canSetPractice = !isFree && lessonExCount > 0;
      lsPracticePriceEl.disabled = !canSetPractice;
      if (isFree) {
        lsPracticePriceEl.value = '';
        lsPracticePriceEl.placeholder = 'Free lesson';
      } else if (lessonExCount === 0) {
        lsPracticePriceEl.placeholder = 'No exercises yet (Hidden)';
      } else {
        const defPrac = getDefaultPracticePriceAdmin();
        lsPracticePriceEl.placeholder = '0 (Blank or 0 = 0 Kyat)';
        if (lsPracticeHintEl) {
          lsPracticeHintEl.textContent = `Leave blank or 0 for 0 Kyat (Global single-lesson default: ${defPrac.toLocaleString()} Kyat).`;
        }
      }
    };
    const lsCourseSelectEl = document.getElementById('lsCourse');
    const lsLevelEl = document.getElementById('lsLevel');
    let lastSyncedCourseForLevel = selectedCourseValue || baseCourse || '';
    let lsLevelManuallyEdited = (() => {
      if (isNew || !lsLevelEl) return false;
      const initialLevel = String(lsLevelEl.value || '').trim();
      if (!initialLevel) return false;
      const baseSlug = courseSlug(lastSyncedCourseForLevel);
      return !(baseSlug && courseSlug(initialLevel) === baseSlug);
    })();
    if (lsLevelEl) {
      lsLevelEl.addEventListener('input', () => {
        const typedLevel = String(lsLevelEl.value || '').trim();
        const curCourseSlug = courseSlug(lsCourseSelectEl ? lsCourseSelectEl.value : lastSyncedCourseForLevel);
        lsLevelManuallyEdited = Boolean(typedLevel) && !(curCourseSlug && courseSlug(typedLevel) === curCourseSlug);
      });
    }
    const syncLessonCourseHiddenWarning = () => {
      const warnEl = document.getElementById('lsShowInLessonPage_warn');
      if (!warnEl) return;
      const rawCourseVal = String(lsCourseSelectEl ? lsCourseSelectEl.value : selectedCourseValue || '').trim();
      const typedCourse = rawCourseVal ? normalizeCourseName(rawCourseVal) : '';
      const parentHidden = typedCourse ? isCourseHiddenAdmin(typedCourse) : false;
      if (parentHidden) {
        warnEl.hidden = false;
        warnEl.textContent = `Note: Course "${typedCourse}" is currently hidden from students. Students won't see this lesson until "${typedCourse}" is also checked in Edit Course.`;
      } else {
        warnEl.hidden = true;
        warnEl.textContent = '';
      }
    };
    bindShowInLessonPageToggle('lsShowInLessonPage', 'lsShowInLessonPageBadge', syncLessonCourseHiddenWarning);
    if (lsCourseSelectEl) {
      lsCourseSelectEl.addEventListener('change', () => {
        const nextCourseRaw = String(lsCourseSelectEl.value || '').trim();
        const nextCourseNorm = nextCourseRaw ? normalizeCourseName(nextCourseRaw) : '';
        if (lsLevelEl && nextCourseNorm) {
          const curLevel = String(lsLevelEl.value || '').trim();
          const prevCourseSlug = courseSlug(lastSyncedCourseForLevel);
          const matchesPrevCourse = !curLevel || (prevCourseSlug && courseSlug(curLevel) === prevCourseSlug);
          if (!lsLevelManuallyEdited || matchesPrevCourse) {
            lsLevelEl.value = nextCourseNorm;
            lsLevelManuallyEdited = false;
          }
        }
        lastSyncedCourseForLevel = nextCourseNorm;
        refreshPracticeInputState();
        syncLessonCourseHiddenWarning();
      });
    }
    if (lsAccessEl && lsPriceEl) {
      lsAccessEl.onchange = () => {
        if (lsAccessEl.value === 'free') {
          lsPriceEl.value = '0';
        } else if (parsePriceInput(lsPriceEl.value) === 0) {
          lsPriceEl.value = getDefaultLessonPriceAdmin().toLocaleString();
        }
        refreshPracticeInputState();
      };
      lsPriceEl.oninput = () => {
        const val = parsePriceInput(lsPriceEl.value);
        if (val > 0 && lsAccessEl.value === 'free') {
          lsAccessEl.value = 'paid';
          refreshPracticeInputState();
        }
      };
    }

    document.getElementById('lessonEditForm').onsubmit = async (e) => {
      e.preventDefault();
      const submitBtn = e.target.querySelector('button[type="submit"]');
      const origText = submitBtn ? submitBtn.textContent : 'Save Lesson';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving... ⏳';
      }
      try {
        const id = document.getElementById('lsId').value.trim();
        const selectedCourseRaw = String(document.getElementById('lsCourse')?.value || '').trim();
        const validCourse = coursesList.find((c) => courseSlug(c) === courseSlug(selectedCourseRaw));
        if (!selectedCourseRaw || !validCourse) {
          toast('Please select a created course before saving.', 'error');
          const courseSel = document.getElementById('lsCourse');
          if (courseSel && typeof courseSel.focus === 'function') courseSel.focus();
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = origText;
          }
          return;
        }
        const courseName = normalizeCourseName(validCourse);
        const accessType = document.getElementById('lsAccess').value === 'paid' ? 'paid' : 'free';
        const price = accessType === 'free' ? 0 : parsePriceInput(document.getElementById('lsPrice').value, getDefaultLessonPriceAdmin());
        const rawPracStr = String(document.getElementById('lsPracticePrice')?.value || '').trim();
        const practicePrice =
          accessType === 'free' || lessonExCount === 0 || !rawPracStr
            ? 0
            : Math.max(0, parsePriceInput(rawPracStr, 0));
        const nowIso = new Date().toISOString();

        syncVideosFromDom();
        const rawVideoEntries = (state.editingLessonVideos || []).slice(0, MAX_LESSON_VIDEOS).map((v, idx) => ({
          _idx: idx,
          order: Number.isFinite(Number(v.order)) && Number(v.order) >= 1 ? Math.min(MAX_LESSON_VIDEOS, Math.round(Number(v.order))) : idx + 1,
          title: String(v.title || '').trim(),
          url: String(v.url || '').trim()
        }));
        for (let vi = 0; vi < rawVideoEntries.length; vi++) {
          const entry = rawVideoEntries[vi];
          if (!entry.title && !entry.url) continue;
          if (entry.url && !entry.title) {
            toast(`Please enter a Video Title for Video slot #${vi + 1}.`, 'error');
            const titleInput = document.querySelector(`[data-lvid-title="${vi}"]`);
            if (titleInput && typeof titleInput.focus === 'function') titleInput.focus();
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = origText;
            }
            return;
          }
          if (entry.title && !entry.url) {
            toast(`Please upload a video or paste a link for "${entry.title}", or remove that slot.`, 'error');
            const urlInput = document.getElementById(`lsVid_${vi}`);
            if (urlInput && typeof urlInput.focus === 'function') urlInput.focus();
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = origText;
            }
            return;
          }
        }
        const populatedVideos = rawVideoEntries
          .filter((v) => v.title && v.url)
          .sort((a, b) => (a.order !== b.order ? a.order - b.order : a._idx - b._idx))
          .slice(0, MAX_LESSON_VIDEOS)
          .map((v, idx) => ({
            order: idx + 1,
            title: v.title.slice(0, 120),
            url: v.url
          }));
        const primaryVideoUrl = populatedVideos[0] ? populatedVideos[0].url : '';
        const videosJson = populatedVideos.length ? JSON.stringify(populatedVideos) : '';

        syncPdfsFromDom();
        const rawPdfEntries = (state.editingLessonPdfs || []).slice(0, MAX_LESSON_PDFS).map((p, idx) => ({
          _idx: idx,
          order: Number.isFinite(Number(p.order)) && Number(p.order) >= 1 ? Math.min(MAX_LESSON_PDFS, Math.round(Number(p.order))) : idx + 1,
          title: String(p.title || '').trim(),
          url: String(p.url || '').trim(),
          filename: String(p.filename || '').trim()
        }));
        for (let pi = 0; pi < rawPdfEntries.length; pi++) {
          const pEntry = rawPdfEntries[pi];
          if (!pEntry.title && !pEntry.url) continue;
          if (pEntry.title && !pEntry.url) {
            toast(`Please upload a PDF file or paste a PDF link for "${pEntry.title}", or remove that slot.`, 'error');
            const urlInput = document.getElementById(`lsPdf_${pi}`);
            if (urlInput && typeof urlInput.focus === 'function') urlInput.focus();
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = origText;
            }
            return;
          }
        }
        const populatedPdfs = rawPdfEntries
          .filter((p) => Boolean(p.url))
          .sort((a, b) => (a.order !== b.order ? a.order - b.order : a._idx - b._idx))
          .slice(0, MAX_LESSON_PDFS)
          .map((p, idx) => ({
            order: idx + 1,
            title: (p.title || derivePdfTitleFromUrl(p.url, idx)).slice(0, 140),
            url: p.url,
            filename: p.filename || derivePdfFilenameAdmin(p.url, p.title, idx)
          }));
        const primaryPdfUrl = populatedPdfs[0] ? populatedPdfs[0].url : '';
        const pdfsJson = populatedPdfs.length ? JSON.stringify(populatedPdfs) : '';

        const showInLessonPage = Boolean(document.getElementById('lsShowInLessonPage')?.checked);

        const rec = {
          id,
          course: courseName,
          category: courseName,
          categoryKey: courseSlug(courseName) || 'hsk2',
          categoryNum: courseName,
          title: document.getElementById('lsTitle').value.trim(),
          chineseTitle: document.getElementById('lsCn').value.trim(),
          pinyin: document.getElementById('lsPinyin').value.trim(),
          meaning: document.getElementById('lsMeaning').value.trim(),
          level: document.getElementById('lsLevel').value.trim() || courseName,
          description: document.getElementById('lsDesc').value.trim(),
          videoUrl: primaryVideoUrl,
          videosJson,
          posterUrl: getMediaInputValue(document.getElementById('lsPoster')),
          fullAudio: getMediaInputValue(document.getElementById('lsAudio')),
          pdfUrl: primaryPdfUrl,
          pdfsJson,
          keywords: document.getElementById('lsKeywords').value.trim(),
          accessType,
          price,
          practicePrice,
          showInLessonPage,
          updatedAt: nowIso
        };

        const nextLessons = [...state.lessonsData.Lessons];
        const idx = nextLessons.findIndex((x) => isSameId(x.id, id));
        if (idx >= 0) nextLessons[idx] = rec;
        else nextLessons.push(rec);

        state.editingLessonVocab.forEach((v, i) => {
          const audInp = document.getElementById(`lvAud_${i}`);
          if (audInp) v.audio = getMediaInputValue(audInp);
          reconcileRowAudioOnTextOrVoiceChange(v, { getText: (r) => r.character, audioKey: 'audio' });
        });

        const keptVocab = state.lessonsData.Vocabulary.filter((x) => !isSameId(x.lessonId, id));
        const cleanVocab = state.editingLessonVocab
          .filter((v) => v.character || v.meaning)
          .map((v, i) => {
            const rawV = String(v.audioVoice || v.audio_voice || '').trim().toLowerCase();
            return {
              ...v,
              lessonId: id,
              order: i + 1,
              audioVoice: rawV === 'male' ? 'male' : rawV === 'female' ? 'female' : ''
            };
          });

        const keptWriting = state.lessonsData.Writing.filter((x) => !isSameId(x.lessonId, id));
        const cleanWriting = state.editingLessonWriting
          .filter((w) => w.character)
          .map((w, i) => ({ ...w, lessonId: id, order: i + 1 }));

        setSyncStatus('Generating vocabulary audio…');
        const lvGen = await autoGeneratePendingRowsForSave({
          rows: cleanVocab,
          prefix: 'lesson-vocab',
          lessonId: id,
          audioKey: 'audio',
          getText: (r) => r.character,
          getOrder: (r, i) => Number(r.order) || i + 1,
          onProgress: ({ done, total }) => {
            if (submitBtn) submitBtn.textContent = `Generating audio ${Math.min(done + 1, total)}/${total}…`;
          }
        });
        if (submitBtn) submitBtn.textContent = 'Saving... ⏳';

        setSyncStatus('Saving lesson…');
        const res = await getContentStore().saveLessonsSheets({
          Lessons: nextLessons,
          Vocabulary: [...keptVocab, ...cleanVocab],
          Writing: [...keptWriting, ...cleanWriting]
        });
        state.lessonsData = { ...state.lessonsData, ...res.sheets };
        const savedLessonStampMs = Date.parse(String(res.updatedAt || nowIso || ''));
        if (Number.isFinite(savedLessonStampMs) && savedLessonStampMs > 0) {
          state.lastAppliedDomainUpdatedMs = state.lastAppliedDomainUpdatedMs || {};
          state.lastAppliedDomainUpdatedMs.lessons = Math.max(
            Number(state.lastAppliedDomainUpdatedMs.lessons || 0),
            savedLessonStampMs
          );
        }
        if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
          window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
            allowEmpty: true,
            exercises: state.lessonsData.Exercises || []
          });
        }
        if (window.LinguaAuth && typeof window.LinguaAuth.saveLessonCatalogItems === 'function') {
          try {
            await window.LinguaAuth.saveLessonCatalogItems([
              {
                lessonId: id,
                title: rec.title,
                course: courseName,
                accessType,
                price,
                practicePrice,
                hasExercises: lessonExCount > 0,
                showInLessonPage
              }
            ]);
          } catch (catErr) {
            console.warn('Secondary lesson catalog mirror deferred after primary lesson save:', catErr);
          }
        }
        try {
          if (!res.syncedToServer) {
            const pricingRaw = localStorage.getItem('linguapath_local_lesson_pricing');
            const pricingMap = pricingRaw ? JSON.parse(pricingRaw) : {};
            pricingMap[id] = { accessType, price, practicePrice };
            localStorage.setItem('linguapath_local_lesson_pricing', JSON.stringify(pricingMap));
          } else {
            localStorage.removeItem('linguapath_custom_lessons');
          }
        } catch (_) {}
        closeModal();
        updateNavCounts();
        const priceLabel = accessType === 'paid' ? `${Number(price).toLocaleString()} Kyat` : 'Free';
        const lvGenTotal = (lvGen.generatedCount || 0) + (lvGen.reusedCount || 0);
        const lvAudioNote = lvGenTotal > 0 ? ` Selected natural audio for ${lvGenTotal} vocabulary word(s).` : '';
        applySyncFeedback(
          res,
          `Saved "${rec.title}" under ${courseName} (${priceLabel}) and synced to Excel & DB.${lvAudioNote}`,
          `Saved "${rec.title}" under ${courseName} (${priceLabel}) locally.${lvAudioNote}`
        );
        if (lvGen.failedCount > 0) {
          toast(`Lesson saved, but ${lvGen.failedCount} vocabulary audio file(s) failed to generate (${lvGen.lastError || 'retry Generate'}).`, 'info');
        }
        renderActiveTab();
      } catch (err) {
        setSyncStatus('Save failed');
        toast(err instanceof Error ? err.message : 'Failed to save lesson.', 'error');
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = origText;
        }
      }
    };
  }

  // --- Writing & Character Practice Management Modal (3 Modes) ---
  function openWritingEditorModal(lessonId) {
    const lessons = state.lessonsData.Lessons || [];
    let currentLessonId = lessonId || (lessons[0] ? lessons[0].id : 'hsk2-01');
    let activeWritingEditorMode = 'stroke'; // 'stroke' | 'pinyin-write' | 'component-match'

    let lessonWriting = (state.lessonsData.Writing || [])
      .filter((w) => isSameId(w.lessonId, currentLessonId))
      .map((w) => ({ ...w }));

    let lessonPinyinWrite = (state.lessonsData.Exercises || [])
      .filter((ex) => isSameId(ex.lessonId, currentLessonId) && (String(ex.type || '').trim().toLowerCase() === 'pinyin-write' || String(ex.type || '').trim().toLowerCase() === 'write-hanzi'))
      .map((ex) => ({ ...ex }));

    let lessonComponentMatch = (state.lessonsData.Exercises || [])
      .filter((ex) => isSameId(ex.lessonId, currentLessonId) && String(ex.type || '').trim().toLowerCase() === 'component-match')
      .map((ex) => ({ ...ex }));

    const reloadLessonArrays = (lid) => {
      currentLessonId = lid;
      lessonWriting = (state.lessonsData.Writing || [])
        .filter((w) => isSameId(w.lessonId, currentLessonId))
        .map((w) => ({ ...w }));
      lessonPinyinWrite = (state.lessonsData.Exercises || [])
        .filter((ex) => isSameId(ex.lessonId, currentLessonId) && (String(ex.type || '').trim().toLowerCase() === 'pinyin-write' || String(ex.type || '').trim().toLowerCase() === 'write-hanzi'))
        .map((ex) => ({ ...ex }));
      lessonComponentMatch = (state.lessonsData.Exercises || [])
        .filter((ex) => isSameId(ex.lessonId, currentLessonId) && String(ex.type || '').trim().toLowerCase() === 'component-match')
        .map((ex) => ({ ...ex }));
    };

    const renderWritingModalContent = () => {
      const lesson = lessons.find((x) => isSameId(x.id, currentLessonId)) || { id: currentLessonId, title: currentLessonId };
      const container = document.getElementById('wmWritingTableContainer');
      if (!container) return;

      const tabsHtml = `
        <div style="display:flex; gap:8px; margin-bottom:14px; border-bottom:1px solid #e2e8f0; padding-bottom:10px; flex-wrap:wrap; align-items:center;">
          <button type="button" class="admin-btn ${activeWritingEditorMode === 'stroke' ? 'admin-btn-primary' : 'admin-btn-secondary'} admin-btn-sm" data-wm-mode="stroke">
            🖌️ Stroke Writing (${lessonWriting.length})
          </button>
          <button type="button" class="admin-btn ${activeWritingEditorMode === 'pinyin-write' ? 'admin-btn-primary' : 'admin-btn-secondary'} admin-btn-sm" data-wm-mode="pinyin-write">
            ✍️ Fill in Blank (${lessonPinyinWrite.length})
          </button>
          <button type="button" class="admin-btn ${activeWritingEditorMode === 'component-match' ? 'admin-btn-primary' : 'admin-btn-secondary'} admin-btn-sm" data-wm-mode="component-match">
            🧩 Component Assembly (${lessonComponentMatch.length})
          </button>
          <div style="margin-left:auto; display:flex; align-items:center; gap:8px;">
            <strong>Lesson:</strong>
            <select id="wmLessonSwitcher" class="admin-select" style="max-width:220px;">
              ${lessons.map((l) => `<option value="${escapeHTML(l.id)}" ${isSameId(l.id, currentLessonId) ? 'selected' : ''}>${escapeHTML(l.id)} — ${escapeHTML(l.title)}</option>`).join('')}
            </select>
          </div>
        </div>
      `;

      let bodyHtml = '';
      if (activeWritingEditorMode === 'stroke') {
        bodyHtml = `
          <div style="display:flex; justify-content:flex-end; margin-bottom:10px;">
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="wmAddCharBtn">+ Add Character</button>
          </div>
          <div class="admin-table-wrap admin-wm-table-wrap" style="max-height:400px; overflow-y:auto; overflow-x:auto;">
            <table class="admin-table admin-wm-table" style="font-size:0.85rem;">
              <thead>
                <tr>
                  <th style="width:68px;">#</th>
                  <th style="min-width:250px;">Hanzi Character</th>
                  <th style="min-width:190px;">Pinyin</th>
                  <th style="min-width:220px;">English Meaning</th>
                  <th style="width:84px;">Strokes</th>
                  <th style="width:104px;">Radical</th>
                  <th style="width:80px;">Action</th>
                </tr>
              </thead>
              <tbody>
                ${lessonWriting.length ? lessonWriting.map((w, idx) => `
                  <tr>
                    <td><input type="number" class="admin-input admin-wm-num-input" data-wm-field="${idx}:order" value="${escapeHTML(w.order || idx + 1)}" /></td>
                    <td>
                      <input type="text" class="admin-input chinese-kaiti admin-wm-hanzi-input" data-wm-field="${idx}:character" value="${escapeHTML(w.character || '')}" placeholder="字 or 词语" />
                    </td>
                    <td><input type="text" class="admin-input admin-wm-text-input" data-wm-field="${idx}:pinyin" value="${escapeHTML(w.pinyin || '')}" placeholder="e.g. zǎo" /></td>
                    <td><input type="text" class="admin-input admin-wm-text-input" data-wm-field="${idx}:meaning" value="${escapeHTML(w.meaning || '')}" placeholder="e.g. morning" /></td>
                    <td><input type="number" class="admin-input admin-wm-num-input" data-wm-field="${idx}:strokeCount" value="${escapeHTML(w.strokeCount || 6)}" min="1" max="64" /></td>
                    <td><input type="text" class="admin-input chinese-kaiti" style="min-width:80px;" data-wm-field="${idx}:radical" value="${escapeHTML(w.radical || '')}" placeholder="e.g. 日" /></td>
                    <td><button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-wm-del="${idx}">Delete</button></td>
                  </tr>
                `).join('') : `<tr><td colspan="7" style="text-align:center; color:#64748b; padding:24px;">No characters configured. Click "+ Add Character".</td></tr>`}
              </tbody>
            </table>
          </div>
        `;
      } else if (activeWritingEditorMode === 'pinyin-write') {
        bodyHtml = `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
            <span style="font-size:0.8rem; color:#64748b;">Picture upload and Pinyin are both optional. Use <code>____</code> or <code>( )</code> for 1 or multiple inline blanks.</span>
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="wmAddPinyinBtn">+ Add Fill in Blank</button>
          </div>
          <div style="max-height:430px; overflow-y:auto; display:flex; flex-direction:column; gap:12px; padding-right:4px;">
            ${lessonPinyinWrite.length ? lessonPinyinWrite.map((ex, idx) => {
              const imgVal = String(ex.imageUrl || ex.image_url || '').trim();
              return `
                <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:12px; display:flex; flex-direction:column; gap:10px;">
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                    <div style="display:flex; align-items:center; gap:8px;">
                      <strong style="font-size:0.82rem; color:#0f172a;">#${idx + 1} Fill in Blank</strong>
                      <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.76rem; color:#64748b;">
                        Order
                        <input type="number" class="admin-input" style="width:54px; padding:4px 6px;" data-wm-pw="${idx}:order" value="${escapeHTML(ex.order || idx + 1)}" />
                      </label>
                    </div>
                    <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-wm-pw-del="${idx}">Delete</button>
                  </div>

                  <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:10px; padding:10px; display:flex; flex-direction:column; gap:8px;">
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
                      <label style="font-size:0.75rem; font-weight:700; color:#9a3412;">Optional Picture (Describe the Picture / Workbook Image)</label>
                      ${
                        imgVal
                          ? `<button type="button" class="admin-btn admin-btn-danger admin-btn-sm" style="padding:2px 8px; font-size:0.72rem;" data-wm-pw-clear-img="${idx}">Remove Image</button>`
                          : ''
                      }
                    </div>
                    <div style="display:flex; gap:6px; align-items:center;">
                      <input type="text" class="admin-input" style="font-size:0.8rem;" placeholder="Optional image URL or click Upload Image..." data-wm-pw="${idx}:imageUrl" value="${escapeHTML(imgVal)}" />
                      <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; white-space:nowrap;">
                        <span>📷 Upload Image</span>
                        <input type="file" accept="image/*" data-wm-pw-upload="${idx}" hidden />
                      </label>
                    </div>
                    <div class="admin-media-progress" data-wm-pw-progress="${idx}" hidden>
                      <div class="admin-media-progress-head">
                        <span class="admin-media-progress-label">Uploading…</span>
                        <span class="admin-media-progress-pct">0%</span>
                      </div>
                      <div class="admin-media-progress-track">
                        <div class="admin-media-progress-fill" style="width:0%;"></div>
                      </div>
                    </div>
                    ${
                      imgVal
                        ? `<div><img src="${escapeHTML(assetUrl(imgVal))}" data-lp-media-raw="${escapeHTML(imgVal)}" alt="Fill in Blank picture preview" style="max-height:130px; max-width:220px; width:auto; border-radius:10px; border:1px solid #fdba74; object-fit:cover; display:block;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw'))) return;" /></div>`
                        : ''
                    }
                  </div>

                  <div>
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:4px;">
                      <label style="font-size:0.75rem; font-weight:700; color:#1e293b;">Chinese Sentence with Blank(s) *</label>
                      <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" style="padding:2px 8px; font-size:0.74rem;" data-wm-pw-insert-blank="${idx}">+ Insert Blank (____)</button>
                    </div>
                    <input type="text" class="admin-input chinese-kaiti" style="font-size:1rem;" data-wm-pw="${idx}:question" data-wm-pw-question="${idx}" value="${escapeHTML(ex.question || '')}" placeholder="e.g. 妈妈 ____ 孩子们 ____。  or  他们是开车 ____。" />
                  </div>

                  <div data-wm-pw-answers-wrap="${idx}">
                    ${renderAdminBlankAnswerInputsHTML({
                      prefixAttr: 'data-wm-pw-blank-ans',
                      itemIndex: idx,
                      questionText: ex.question || '',
                      rawAnswer: ex.answer || ''
                    })}
                  </div>

                  <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                    <div>
                      <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:3px;">Optional Sentence Pinyin <span style="font-weight:400; color:#64748b;">(optional)</span></label>
                      <input type="text" class="admin-input" style="font-size:0.82rem;" data-wm-pw="${idx}:pinyin" value="${escapeHTML(ex.pinyin || '')}" placeholder="Optional: e.g. Tā yǒu shíhou..." />
                    </div>
                    <div>
                      <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:3px;">Optional Blank Pinyin Hint <span style="font-weight:400; color:#64748b;">(optional)</span></label>
                      <input type="text" class="admin-input" style="font-size:0.82rem;" data-wm-pw="${idx}:audioText" value="${escapeHTML(ex.audioText || '')}" placeholder="Optional: e.g. shíhou  or  gěi;;zuòfàn" />
                    </div>
                  </div>

                  <div>
                    <label style="display:block; font-size:0.74rem; font-weight:700; color:#475569; margin-bottom:3px;">Explanation (Optional)</label>
                    <input type="text" class="admin-input" style="font-size:0.82rem;" data-wm-pw="${idx}:explanation" value="${escapeHTML(ex.explanation || '')}" placeholder="Optional teacher note shown after Check Answer" />
                  </div>
                </div>
              `;
            }).join('') : `<div style="text-align:center; color:#64748b; padding:28px; border:1px dashed #cbd5e1; border-radius:12px;">No Fill in Blank exercises yet. Click "+ Add Fill in Blank" above.</div>`}
          </div>
        `;
      } else if (activeWritingEditorMode === 'component-match') {
        bodyHtml = `
          <div style="display:flex; justify-content:flex-end; margin-bottom:10px;">
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="wmAddCompBtn">+ Add Component Assembly Exercise</button>
          </div>
          <div class="admin-table-wrap" style="max-height:380px; overflow-y:auto; border:1px solid #e2e8f0; border-radius:10px;">
            <table class="admin-table" style="font-size:0.85rem;">
              <thead>
                <tr>
                  <th style="width:45px;">#</th>
                  <th style="width:130px;">Question / Prompt</th>
                  <th style="width:70px;">Opt A</th>
                  <th style="width:70px;">Opt B</th>
                  <th style="width:70px;">Opt C</th>
                  <th style="width:70px;">Opt D</th>
                  <th style="width:75px;">Answer (A/B/C/D)</th>
                  <th>Explanation</th>
                  <th style="width:70px;">Action</th>
                </tr>
              </thead>
              <tbody>
                ${lessonComponentMatch.length ? lessonComponentMatch.map((ex, idx) => `
                  <tr>
                    <td><input type="number" class="admin-input" style="width:40px;" data-wm-cm="${idx}:order" value="${escapeHTML(ex.order || idx + 1)}" /></td>
                    <td><input type="text" class="admin-input" data-wm-cm="${idx}:question" value="${escapeHTML(ex.question || '')}" placeholder="e.g. 不 + 懂" /></td>
                    <td><input type="text" class="admin-input" data-wm-cm="${idx}:optionA" value="${escapeHTML(ex.optionA || '')}" placeholder="Opt A" /></td>
                    <td><input type="text" class="admin-input" data-wm-cm="${idx}:optionB" value="${escapeHTML(ex.optionB || '')}" placeholder="Opt B" /></td>
                    <td><input type="text" class="admin-input" data-wm-cm="${idx}:optionC" value="${escapeHTML(ex.optionC || '')}" placeholder="Opt C" /></td>
                    <td><input type="text" class="admin-input" data-wm-cm="${idx}:optionD" value="${escapeHTML(ex.optionD || '')}" placeholder="Opt D" /></td>
                    <td><input type="text" class="admin-input" style="text-align:center; font-weight:700;" data-wm-cm="${idx}:answer" value="${escapeHTML(ex.answer || '')}" placeholder="D" /></td>
                    <td><input type="text" class="admin-input" data-wm-cm="${idx}:explanation" value="${escapeHTML(ex.explanation || '')}" placeholder="Explanation" /></td>
                    <td><button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-wm-cm-del="${idx}">Delete</button></td>
                  </tr>
                `).join('') : `<tr><td colspan="9" style="text-align:center; color:#64748b; padding:24px;">No Component Assembly exercises. Click "+ Add Component Assembly Exercise".</td></tr>`}
              </tbody>
            </table>
          </div>
        `;
      }

      container.innerHTML = tabsHtml + bodyHtml;
      if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
        window.LinguaBackend.hydrateMediaElements(container);
      }

      const switcher = document.getElementById('wmLessonSwitcher');
      if (switcher) {
        switcher.onchange = (e) => {
          reloadLessonArrays(e.target.value);
          renderWritingModalContent();
        };
      }

      container.querySelectorAll('[data-wm-mode]').forEach((btn) => {
        btn.onclick = () => {
          activeWritingEditorMode = btn.getAttribute('data-wm-mode') || 'stroke';
          renderWritingModalContent();
        };
      });

      if (activeWritingEditorMode === 'stroke') {
        container.querySelectorAll('[data-wm-field]').forEach((inp) => {
          inp.oninput = () => {
            const [idxStr, fieldKey] = inp.getAttribute('data-wm-field').split(':');
            const idx = Number(idxStr);
            if (lessonWriting[idx]) {
              lessonWriting[idx][fieldKey] = inp.value;
            }
          };
        });
        container.querySelectorAll('[data-wm-del]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-wm-del'));
            lessonWriting.splice(idx, 1);
            renderWritingModalContent();
          };
        });
        const addBtn = document.getElementById('wmAddCharBtn');
        if (addBtn) {
          addBtn.onclick = () => {
            lessonWriting.push({
              lessonId: currentLessonId,
              order: lessonWriting.length + 1,
              character: '',
              pinyin: '',
              meaning: '',
              strokeCount: 6,
              radical: ''
            });
            renderWritingModalContent();
          };
        }
      } else if (activeWritingEditorMode === 'pinyin-write') {
        const bindWmBlankAnswerInputs = (rootEl) => {
          (rootEl || container).querySelectorAll('[data-wm-pw-blank-ans]').forEach((ansInp) => {
            ansInp.oninput = () => {
              const [idxStr] = ansInp.getAttribute('data-wm-pw-blank-ans').split(':');
              const idx = Number(idxStr);
              if (!lessonPinyinWrite[idx]) return;
              const allSlotInputs = Array.from(
                container.querySelectorAll(`[data-wm-pw-blank-ans^="${idx}:"]`)
              );
              lessonPinyinWrite[idx].answer = joinAdminAnswerSlots(allSlotInputs.map((el) => el.value));
            };
          });
        };
        bindWmBlankAnswerInputs(container);

        container.querySelectorAll('[data-wm-pw]').forEach((inp) => {
          inp.oninput = () => {
            const [idxStr, fieldKey] = inp.getAttribute('data-wm-pw').split(':');
            const idx = Number(idxStr);
            if (!lessonPinyinWrite[idx]) return;
            const prevVal = String(lessonPinyinWrite[idx][fieldKey] || '');
            lessonPinyinWrite[idx][fieldKey] = inp.value;
            if (fieldKey === 'question') {
              const prevSlots = Math.max(1, countAdminFillBlanks(prevVal));
              const nextSlots = Math.max(1, countAdminFillBlanks(inp.value));
              if (prevSlots !== nextSlots) {
                const wrap = container.querySelector(`[data-wm-pw-answers-wrap="${idx}"]`);
                if (wrap) {
                  wrap.innerHTML = renderAdminBlankAnswerInputsHTML({
                    prefixAttr: 'data-wm-pw-blank-ans',
                    itemIndex: idx,
                    questionText: inp.value,
                    rawAnswer: lessonPinyinWrite[idx].answer || ''
                  });
                  bindWmBlankAnswerInputs(wrap);
                }
              }
            }
          };
          const [, fk] = inp.getAttribute('data-wm-pw').split(':');
          if (fk === 'imageUrl') {
            inp.onchange = () => renderWritingModalContent();
          }
        });

        container.querySelectorAll('[data-wm-pw-insert-blank]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-wm-pw-insert-blank'));
            const row = lessonPinyinWrite[idx];
            const qInp = container.querySelector(`[data-wm-pw-question="${idx}"]`);
            if (!row || !qInp) return;
            const cur = String(qInp.value || '');
            const start = typeof qInp.selectionStart === 'number' ? qInp.selectionStart : cur.length;
            const end = typeof qInp.selectionEnd === 'number' ? qInp.selectionEnd : cur.length;
            const nextVal = `${cur.slice(0, start)} ____ ${cur.slice(end)}`.replace(/\s{2,}/g, ' ');
            qInp.value = nextVal;
            row.question = nextVal;
            const wrap = container.querySelector(`[data-wm-pw-answers-wrap="${idx}"]`);
            if (wrap) {
              wrap.innerHTML = renderAdminBlankAnswerInputsHTML({
                prefixAttr: 'data-wm-pw-blank-ans',
                itemIndex: idx,
                questionText: nextVal,
                rawAnswer: row.answer || ''
              });
              bindWmBlankAnswerInputs(wrap);
            }
            qInp.focus();
          };
        });

        container.querySelectorAll('[data-wm-pw-clear-img]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-wm-pw-clear-img'));
            if (!lessonPinyinWrite[idx]) return;
            lessonPinyinWrite[idx].imageUrl = '';
            lessonPinyinWrite[idx].image_url = '';
            renderWritingModalContent();
          };
        });

        container.querySelectorAll('[data-wm-pw-upload]').forEach((fileInp) => {
          fileInp.onchange = async () => {
            const file = fileInp.files && fileInp.files[0];
            if (!file) return;
            const idx = Number(fileInp.getAttribute('data-wm-pw-upload'));
            const progEl = container.querySelector(`[data-wm-pw-progress="${idx}"]`);
            const progLabelEl = progEl ? progEl.querySelector('.admin-media-progress-label') : null;
            const progPctEl = progEl ? progEl.querySelector('.admin-media-progress-pct') : null;
            const progFillEl = progEl ? progEl.querySelector('.admin-media-progress-fill') : null;
            const setWmProgress = (visible, pct, label) => {
              if (!progEl) return;
              progEl.hidden = !visible;
              if (visible) {
                const safePct = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
                if (progLabelEl && label) progLabelEl.textContent = label;
                if (progPctEl) progPctEl.textContent = `${safePct}%`;
                if (progFillEl) progFillEl.style.width = `${safePct}%`;
              }
            };
            try {
              setSyncStatus(`Uploading ${file.name}…`);
              setWmProgress(true, 10, `Uploading ${file.name}…`);
              const result = await uploadAdminMediaFile(file, 'image', ({ percent, label }) => {
                setWmProgress(true, percent, label);
                if (label) setSyncStatus(label);
              });
              setWmProgress(false);
              if (lessonPinyinWrite[idx]) {
                lessonPinyinWrite[idx].imageUrl = result.url;
                lessonPinyinWrite[idx].image_url = result.url;
              }
              renderWritingModalContent();
              if (result.firebaseMediaSynced && result.uploadedToServer) {
                setSyncStatus('Saved to Firebase Cloud + GitHub/Cloudflare');
                toast(`Uploaded ${file.name} to Firebase Cloud + GitHub/Cloudflare for Fill in Blank #${idx + 1}.`);
              } else if (result.firebaseMediaSynced) {
                setSyncStatus('Saved to Firebase Cloud');
                toast(`Saved ${file.name} to Firebase Cloud for Fill in Blank #${idx + 1} (loads across all devices without VPN).`);
              } else {
                toast(`Uploaded ${file.name} for Fill in Blank #${idx + 1}.`);
              }
            } catch (err) {
              setWmProgress(false);
              setSyncStatus('Media error');
              toast(err instanceof Error ? err.message : 'Failed to upload image.', 'error');
            } finally {
              fileInp.value = '';
            }
          };
        });

        container.querySelectorAll('[data-wm-pw-del]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-wm-pw-del'));
            lessonPinyinWrite.splice(idx, 1);
            renderWritingModalContent();
          };
        });

        const addPwBtn = document.getElementById('wmAddPinyinBtn');
        if (addPwBtn) {
          addPwBtn.onclick = () => {
            lessonPinyinWrite.push({
              lessonId: currentLessonId,
              order: lessonPinyinWrite.length + 1,
              type: 'pinyin-write',
              imageUrl: '',
              question: '他们是开车 ____。',
              pinyin: '',
              audioText: '',
              answer: '',
              explanation: ''
            });
            renderWritingModalContent();
          };
        }
      } else if (activeWritingEditorMode === 'component-match') {
        container.querySelectorAll('[data-wm-cm]').forEach((inp) => {
          inp.oninput = () => {
            const [idxStr, fieldKey] = inp.getAttribute('data-wm-cm').split(':');
            const idx = Number(idxStr);
            if (lessonComponentMatch[idx]) {
              lessonComponentMatch[idx][fieldKey] = inp.value;
            }
          };
        });
        container.querySelectorAll('[data-wm-cm-del]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-wm-cm-del'));
            lessonComponentMatch.splice(idx, 1);
            renderWritingModalContent();
          };
        });
        const addCmBtn = document.getElementById('wmAddCompBtn');
        if (addCmBtn) {
          addCmBtn.onclick = () => {
            lessonComponentMatch.push({
              lessonId: currentLessonId,
              order: lessonComponentMatch.length + 1,
              type: 'component-match',
              groupTitle: '根据部件组字。',
              question: '',
              optionA: '',
              optionB: '',
              optionC: '',
              optionD: '',
              answer: 'D',
              explanation: ''
            });
            renderWritingModalContent();
          };
        }
      }
    };

    openModal(`
      <div class="admin-panel-head" style="margin-bottom:14px;">
        <div>
          <h2>Writing &amp; Character Practice Management</h2>
          <p>Configure Stroke Writing characters, Fill in Blank questions (with optional pictures &amp; Pinyin), and Component Assembly exercises for your lessons.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="wmCloseBtn">✕</button>
      </div>

      <div id="wmWritingTableContainer"></div>

      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px; border-top:1px solid #e2e8f0; padding-top:14px;">
        <button type="button" class="admin-btn admin-btn-secondary" id="wmCancelBtn">Cancel</button>
        <button type="button" class="admin-btn admin-btn-primary" id="wmSaveBtn">💾 Save Writing Data</button>
      </div>
    `, { wide: true });

    renderWritingModalContent();
    setModalDirtySnapshot(() => JSON.stringify({ writing: lessonWriting, pinyinWrite: lessonPinyinWrite, compMatch: lessonComponentMatch }));

    document.getElementById('wmCloseBtn').onclick = requestCloseModal;
    document.getElementById('wmCancelBtn').onclick = requestCloseModal;

    document.getElementById('wmSaveBtn').onclick = async () => {
      const saveBtn = document.getElementById('wmSaveBtn');
      const origText = saveBtn.textContent;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving... ⏳';

      try {
        const cleanedWriting = lessonWriting
          .filter((w) => String(w.character || '').trim())
          .map((w, i) => ({
            lessonId: currentLessonId,
            order: Number(w.order) || i + 1,
            character: String(w.character || '').trim(),
            pinyin: String(w.pinyin || '').trim(),
            meaning: String(w.meaning || '').trim(),
            strokeCount: Number(w.strokeCount) || 6,
            radical: String(w.radical || '').trim()
          }));

        const cleanedPinyin = lessonPinyinWrite
          .filter(
            (ex) =>
              String(ex.pinyin || '').trim() ||
              String(ex.answer || '').trim() ||
              String(ex.question || '').trim() ||
              String(ex.imageUrl || ex.image_url || '').trim()
          )
          .map((ex, i) => {
            const cleanImg = String(ex.imageUrl || ex.image_url || '').trim();
            return {
              ...ex,
              lessonId: currentLessonId,
              order: Number(ex.order) || i + 1,
              type: 'pinyin-write',
              imageUrl: cleanImg,
              image_url: cleanImg,
              question: String(ex.question || '').trim(),
              pinyin: String(ex.pinyin || '').trim(),
              answer: String(ex.answer || '').trim(),
              audioText: String(ex.audioText || '').trim(),
              explanation: String(ex.explanation || '').trim()
            };
          });

        const cleanedComp = lessonComponentMatch
          .filter((ex) => String(ex.question || '').trim() || String(ex.answer || '').trim())
          .map((ex, i) => ({
            ...ex,
            lessonId: currentLessonId,
            order: Number(ex.order) || i + 1,
            type: 'component-match',
            groupTitle: String(ex.groupTitle || '根据部件组字。').trim(),
            question: String(ex.question || '').trim(),
            optionA: String(ex.optionA || '').trim(),
            optionB: String(ex.optionB || '').trim(),
            optionC: String(ex.optionC || '').trim(),
            optionD: String(ex.optionD || '').trim(),
            answer: String(ex.answer || 'D').trim(),
            explanation: String(ex.explanation || '').trim()
          }));

        const otherWriting = (state.lessonsData.Writing || []).filter((w) => !isSameId(w.lessonId, currentLessonId));
        const nextWriting = [...otherWriting, ...cleanedWriting];

        const otherExercises = (state.lessonsData.Exercises || []).filter((ex) => {
          if (!isSameId(ex.lessonId, currentLessonId)) return true;
          const t = String(ex.type || '').trim().toLowerCase();
          return t !== 'pinyin-write' && t !== 'write-hanzi' && t !== 'component-match';
        });
        const nextExercises = [...otherExercises, ...cleanedPinyin, ...cleanedComp];

        setSyncStatus('Saving writing data & exercises…');
        const res = await getContentStore().saveLessonsSheets({
          Writing: nextWriting,
          Exercises: nextExercises
        });
        state.lessonsData = { ...state.lessonsData, ...res.sheets };
        if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
          window.LinguaAuth.syncValidLessonIds(state.lessonsData.Lessons || [], {
            allowEmpty: true,
            exercises: state.lessonsData.Exercises || []
          });
        }
        closeModal();
        applySyncFeedback(
          res,
          `Saved writing data and exercises for lesson ${currentLessonId} to Excel & DB.`,
          `Saved writing data and exercises for lesson ${currentLessonId} locally.`
        );
        renderActiveTab();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to save writing data.', 'error');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = origText;
      }
    };
  }

  // --- Pronunciation Check Practice Lines Editor Modal ---
  const DEFAULT_PRONUNCIATION_TEMPLATES = {
    'adult-basics-01': [
      { order: 1, chinese: '早上好！今天天气真好。', pinyin: 'Zǎoshang hǎo! Jīntiān tiānqì zhēn hǎo.', meaning: 'Good morning! The weather is really nice today.', focus: 'Morning greetings & daily pleasantries' },
      { order: 2, chinese: '您好，请问洗手间在哪里？', pinyin: 'Nín hǎo, qǐngwèn xǐshǒujiān zài nǎlǐ?', meaning: 'Hello, excuse me, where is the restroom?', focus: 'Polite inquiries (您好 / 请问)' },
      { order: 3, chinese: '非常感谢您的热心帮助。', pinyin: 'Fēicháng gǎnxiè nín de rèxīn bāngzhù.', meaning: 'Thank you very much for your kind help.', focus: 'Gratitude & formal etiquette' },
      { order: 4, chinese: '不客气，明天见！', pinyin: 'Bú kèqi, míngtiān jiàn!', meaning: "You're welcome, see you tomorrow!", focus: 'Closing pleasantries' }
    ],
    'adult-basics-02': [
      { order: 1, chinese: '你好，我叫大卫，很高兴认识你。', pinyin: 'Nǐ hǎo, wǒ jiào Dàwèi, hěn gāoxìng rènshí nǐ.', meaning: 'Hello, my name is David, nice to meet you.', focus: 'Self-introduction & greetings' },
      { order: 2, chinese: '我是美国人，目前在北京工作。', pinyin: 'Wǒ shì Měiguó rén, mùqián zài Běijīng gōngzuò.', meaning: 'I am American, currently working in Beijing.', focus: 'Nationality & location' },
      { order: 3, chinese: '我的手机号码是一三八零零一二。', pinyin: 'Wǒ de shǒujī hàomǎ shì yīsānbā línglíng yī\'èr.', meaning: 'My cell phone number is 138-0012.', focus: 'Digits & phone number rhythm' },
      { order: 4, chinese: '请问这个一件多少钱？', pinyin: 'Qǐngwèn zhège yí jiàn duōshao qián?', meaning: 'Excuse me, how much is this one piece?', focus: 'Basic prices & measure words' }
    ],
    'adult-travel-01': [
      { order: 1, chinese: '服务员，请给我们一份菜单。', pinyin: 'Fúwùyuán, qǐng gěi wǒmen yí fèn càidān.', meaning: 'Waiter, please bring us a menu.', focus: 'Restaurant etiquette' },
      { order: 2, chinese: '我们点一份宫保鸡丁和水饺。', pinyin: 'Wǒmen diǎn yí fèn gōngbǎo jīdīng hé shuǐjiǎo.', meaning: "We'd like to order Kung Pao chicken and dumplings.", focus: 'Ordering signature dishes' },
      { order: 3, chinese: '请不要放辣椒，我们不吃辣。', pinyin: 'Qǐng búyào fàng làjiāo, wǒmen bù chī là.', meaning: "Please don't put chili, we don't eat spicy.", focus: 'Dietary preferences' },
      { order: 4, chinese: '你好买单，可以用微信支付吗？', pinyin: 'Nǐ hǎo mǎidān, kěyǐ yòng Wēixìn zhīfù ma?', meaning: 'Hello, check please, can I pay using WeChat?', focus: 'Digital payments & bill settlement' }
    ],
    'adult-travel-02': [
      { order: 1, chinese: '请问去最近的地铁站怎么走？', pinyin: 'Qǐngwèn qù zuìjìn de dìtiězhàn zěnme zǒu?', meaning: 'Excuse me, how do I walk to the nearest subway station?', focus: 'Asking directions' },
      { order: 2, chinese: '向前一直走，在十字路口向右转。', pinyin: 'Xiàng qián yìzhí zǒu, zài shízì lùkǒu xiàng yòu zhuǎn.', meaning: 'Walk straight ahead, then turn right at the crossroads.', focus: 'Navigation directions' },
      { order: 3, chinese: '我要买一张去上海的高铁二等座。', pinyin: 'Wǒ yào mǎi yì zhāng qù Shànghǎi de gāotiě èrděngzuò.', meaning: "I'd like to buy a second-class bullet train ticket to Shanghai.", focus: 'Train tickets & transit' }
    ]
  };

  function openPronunciationEditorModal(lessonId) {
    const lessons = state.lessonsData.Lessons || [];
    let currentLessonId = lessonId || (lessons[0] ? lessons[0].id : 'hsk2-01');

    const renderPronModalContent = () => {
      const lesson = lessons.find((x) => isSameId(x.id, currentLessonId)) || { id: currentLessonId, title: currentLessonId };

      let lessonPron = (state.lessonsData.Pronunciation || [])
        .filter((p) => isSameId(p.lessonId, currentLessonId))
        .map((p) => ({ ...p }));

      // If no pronunciation lines currently in state, prefill with defaults
      if (!lessonPron.length) {
        const template = DEFAULT_PRONUNCIATION_TEMPLATES[currentLessonId.toLowerCase()] || [];
        if (template.length) {
          lessonPron = template.map((t, idx) => ({ ...t, lessonId: currentLessonId, order: idx + 1 }));
        } else if (lesson.chineseTitle) {
          lessonPron = [
            {
              lessonId: currentLessonId,
              order: 1,
              chinese: lesson.chineseTitle,
              pinyin: lesson.pinyin || '',
              meaning: lesson.meaning || lesson.title,
              focus: 'Lesson Core Phrase'
            },
            {
              lessonId: currentLessonId,
              order: 2,
              chinese: '你好！很高兴学中文。',
              pinyin: 'Nǐ hǎo! Hěn gāoxìng xué Zhōngwén.',
              meaning: 'Hello! Very happy to learn Chinese.',
              focus: 'General Greeting Practice'
            }
          ];
        }
      }

      initAudioBaseline(lessonPron, {
        getText: (r) => r.chinese,
        audioKey: 'audioUrl'
      });

      const renderPronList = () => {
        const container = document.getElementById('pmPronTableContainer');
        if (!container) return;

        container.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:10px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <strong>Lesson:</strong>
              <select id="pmLessonSwitcher" class="admin-select" style="max-width:280px;">
                ${lessons
                  .map(
                    (l) =>
                      `<option value="${escapeHTML(l.id)}" ${isSameId(l.id, currentLessonId) ? 'selected' : ''}>${escapeHTML(
                        l.id
                      )} — ${escapeHTML(l.title)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="pmGenMissingBtn" title="Generate natural Mandarin MP3s for all lines missing audio">✨ Generate Missing Audio</button>
              <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="pmAddLineBtn">+ Add Practice Line</button>
            </div>
          </div>

          <div class="admin-table-wrap" style="max-height:420px; overflow-y:auto; border:1px solid #e2e8f0; border-radius:10px;">
            <table class="admin-table" style="font-size:0.85rem;">
              <thead>
                <tr>
                  <th style="width:55px;">#</th>
                  <th style="width:230px;">Chinese Speech Target</th>
                  <th style="width:190px;">Pinyin &amp; Tones</th>
                  <th>English Translation</th>
                  <th style="width:140px;">Focus Tag</th>
                  <th style="width:255px;">Audio &amp; Natural Voice</th>
                  <th style="width:70px;">Action</th>
                </tr>
              </thead>
              <tbody>
                ${
                  lessonPron.length
                    ? lessonPron
                        .map(
                          (p, idx) => {
                            const pmAudioVal = String(p.audioUrl || p.audio_url || p.audio || '').trim();
                            return `
                        <tr>
                          <td>
                            <input type="number" class="admin-input" style="width:48px;" data-pm-field="${idx}:order" value="${escapeHTML(
                            p.order || idx + 1
                          )}" />
                          </td>
                          <td>
                            <textarea class="admin-textarea" style="height:58px; font-size:0.95rem; font-weight:600;" data-pm-field="${idx}:chinese" placeholder="e.g. 早上好！今天天气真好。">${escapeHTML(
                            p.chinese || ''
                          )}</textarea>
                          </td>
                          <td>
                            <textarea class="admin-textarea" style="height:58px;" data-pm-field="${idx}:pinyin" placeholder="e.g. Zǎoshang hǎo! Jīntiān tiānqì zhēn hǎo.">${escapeHTML(
                            p.pinyin || ''
                          )}</textarea>
                          </td>
                          <td>
                            <textarea class="admin-textarea" style="height:58px;" data-pm-field="${idx}:meaning" placeholder="e.g. Good morning! The weather is really nice today.">${escapeHTML(
                            p.meaning || ''
                          )}</textarea>
                          </td>
                          <td>
                            <input type="text" class="admin-input" data-pm-field="${idx}:focus" value="${escapeHTML(
                            p.focus || ''
                          )}" placeholder="e.g. Greetings" />
                          </td>
                          <td>
                            <div style="display:flex; gap:4px; align-items:center; margin-bottom:4px;">
                              <input type="text" class="admin-input" style="font-size:0.78rem; min-width:0;" data-pm-field="${idx}:audioUrl" value="${escapeHTML(
                            pmAudioVal
                          )}" placeholder="Auto-generated if empty" />
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-pm-clear-audio="${idx}" title="Clear audio" style="padding:4px 7px; color:#b91c1c;" ${
                            pmAudioVal ? '' : 'hidden'
                          }>✕</button>
                            </div>
                            <div style="display:flex; gap:4px; align-items:center; margin-bottom:4px;">
                              <select class="admin-select" style="font-size:0.76rem; padding:4px 6px; min-width:0; flex:1;" data-pm-field="${idx}:audioVoice">
                                <option value="" ${String(p.audioVoice || '').toLowerCase() !== 'male' ? 'selected' : ''}>Female — Xiaoxiao (-8%)</option>
                                <option value="male" ${String(p.audioVoice || '').toLowerCase() === 'male' ? 'selected' : ''}>Male — Yunxi (-8%)</option>
                              </select>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-pm-gen="${idx}" title="Generate and select natural Mandarin audio MP3">🔊 Generate</button>
                            </div>
                            <audio data-pm-preview="${idx}" ${
                            pmAudioVal ? `src="${escapeHTML(assetUrl(pmAudioVal))}" data-lp-media-raw="${escapeHTML(pmAudioVal)}"` : 'hidden'
                          } controls preload="none" style="height:28px; width:100%;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this)) return;"></audio>
                          </td>
                          <td>
                            <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-pm-del="${idx}">Delete</button>
                          </td>
                        </tr>
                      `;
                          }
                        )
                        .join('')
                    : `<tr><td colspan="7" style="text-align:center; color:#64748b; padding:24px;">No pronunciation practice lines configured yet. Click "+ Add Practice Line" above.</td></tr>`
                }
              </tbody>
            </table>
          </div>
        `;

        const syncPronRowAudioPreviewUi = (idx, nextAudio, autoCleared) => {
          const audInp = container.querySelector(`[data-pm-field="${idx}:audioUrl"]`);
          const clearBtn = container.querySelector(`[data-pm-clear-audio="${idx}"]`);
          const previewAudio = container.querySelector(`[data-pm-preview="${idx}"]`);
          if (audInp) {
            audInp.value = nextAudio || '';
            audInp.placeholder = autoCleared
              ? 'Audio cleared — will auto-regenerate on save'
              : 'Auto-generated if empty';
          }
          if (clearBtn) clearBtn.hidden = !nextAudio;
          if (previewAudio) {
            if (!nextAudio) {
              try {
                previewAudio.pause();
              } catch (_) {}
              previewAudio.hidden = true;
              previewAudio.removeAttribute('src');
            } else {
              previewAudio.setAttribute('src', assetUrl(nextAudio));
              previewAudio.setAttribute('data-lp-media-raw', nextAudio);
              previewAudio.hidden = false;
              try {
                previewAudio.load();
              } catch (_) {}
            }
          }
        };

        const switcher = document.getElementById('pmLessonSwitcher');
        if (switcher) {
          switcher.onchange = (e) => {
            currentLessonId = e.target.value;
            renderPronModalContent();
          };
        }

        container.querySelectorAll('[data-pm-field]').forEach((inp) => {
          inp.oninput = () => {
            const [idxStr, fieldKey] = inp.getAttribute('data-pm-field').split(':');
            const idx = Number(idxStr);
            const row = lessonPron[idx];
            if (!row) return;
            row[fieldKey] = inp.value;
            if (fieldKey === 'audioUrl') {
              markManualAudioEdit(row, inp.value, 'audioUrl');
              syncPronRowAudioPreviewUi(idx, inp.value, false);
            } else if (fieldKey === 'chinese' || fieldKey === 'audioVoice') {
              const rec = reconcileRowAudioOnTextOrVoiceChange(row, {
                getText: (r) => r.chinese,
                audioKey: 'audioUrl'
              });
              if (rec.changed) {
                syncPronRowAudioPreviewUi(idx, rec.nextAudio, rec.autoCleared);
              }
            }
          };
          if (inp.tagName === 'SELECT') inp.onchange = inp.oninput;
        });

        container.querySelectorAll('[data-pm-clear-audio]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-pm-clear-audio'));
            const row = lessonPron[idx];
            if (!row) return;
            markManualAudioEdit(row, '', 'audioUrl');
            syncPronRowAudioPreviewUi(idx, '', false);
          };
        });

        container.querySelectorAll('[data-pm-gen]').forEach((btn) => {
          btn.onclick = async () => {
            const idx = Number(btn.getAttribute('data-pm-gen'));
            const row = lessonPron[idx];
            if (!row) return;
            const chineseText = String(row.chinese || '').trim();
            if (!chineseText) {
              toast('Enter the Chinese sentence first before generating audio.', 'info');
              return;
            }
            const origLabel = btn.textContent;
            btn.disabled = true;
            btn.textContent = 'Generating…';
            try {
              const gen = await generateAndSelectAudioForRow({
                row,
                prefix: 'lesson-pron',
                lessonId: currentLessonId,
                order: Number(row.order) || idx + 1,
                text: chineseText,
                voice: row.audioVoice || row.audio_voice || '',
                audioKey: 'audioUrl'
              });
              syncPronRowAudioPreviewUi(idx, gen.url, false);
              toast(`Generated & selected natural ${gen.voice === 'male' ? 'Yunxi' : 'Xiaoxiao (-8%)'} audio for line #${idx + 1}. Click Save to persist.`);
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to generate pronunciation audio.', 'error');
            } finally {
              if (btn.isConnected) {
                btn.disabled = false;
                btn.textContent = origLabel;
              }
            }
          };
        });

        const genMissingBtn = document.getElementById('pmGenMissingBtn');
        if (genMissingBtn) {
          genMissingBtn.onclick = async () => {
            lessonPron.forEach((p) => {
              reconcileRowAudioOnTextOrVoiceChange(p, {
                getText: (r) => r.chinese,
                audioKey: 'audioUrl'
              });
            });
            const origLabel = genMissingBtn.textContent;
            genMissingBtn.disabled = true;
            try {
              const batchRes = await autoGeneratePendingRowsForSave({
                rows: lessonPron,
                prefix: 'lesson-pron',
                lessonId: currentLessonId,
                audioKey: 'audioUrl',
                getText: (r) => r.chinese,
                getOrder: (r, idx) => Number(r.order) || idx + 1,
                onProgress: ({ done, total }) => {
                  genMissingBtn.textContent = `Generating ${Math.min(done + 1, total)}/${total}…`;
                }
              });
              (batchRes.updatedIndices || []).forEach((idx) => {
                const row = lessonPron[idx];
                if (row) syncPronRowAudioPreviewUi(idx, row.audioUrl || '', false);
              });
              if (batchRes.total === 0) {
                toast('All speaking lines with Chinese text already have audio selected.');
              } else if (batchRes.failedCount > 0) {
                toast(`Generated ${batchRes.generatedCount + batchRes.reusedCount} audio file(s); ${batchRes.failedCount} failed (${batchRes.lastError || 'retry'}).`, 'info');
              } else {
                toast(`Generated & selected natural audio for ${batchRes.generatedCount + batchRes.reusedCount} speaking line(s). Click Save to persist.`);
              }
            } finally {
              if (genMissingBtn.isConnected) {
                genMissingBtn.disabled = false;
                genMissingBtn.textContent = origLabel;
              }
            }
          };
        }

        container.querySelectorAll('[data-pm-del]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-pm-del'));
            lessonPron.splice(idx, 1);
            renderPronList();
          };
        });

        const addBtn = document.getElementById('pmAddLineBtn');
        if (addBtn) {
          addBtn.onclick = () => {
            const newPron = {
              lessonId: currentLessonId,
              order: lessonPron.length + 1,
              chinese: '',
              pinyin: '',
              meaning: '',
              focus: lesson.title || 'Mandarin Speech',
              audioUrl: '',
              audioVoice: ''
            };
            initAudioBaseline([newPron], { getText: (r) => r.chinese, audioKey: 'audioUrl' });
            lessonPron.push(newPron);
            renderPronList();
          };
        }
      };

      openModal(`
        <div class="admin-panel-head" style="margin-bottom:14px;">
          <div>
            <h2>Pronunciation Check Lines: ${escapeHTML(lesson.title || currentLessonId)}</h2>
            <p>Configure speech practice lines for lesson <code>${escapeHTML(
              currentLessonId
            )}</code>. Click <strong>Generate</strong> for instant natural Mandarin voice MP3s, or Save to auto-generate any missing lines.</p>
          </div>
          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="pmCloseBtn">✕</button>
        </div>

        <div id="pmPronTableContainer"></div>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px; border-top:1px solid #e2e8f0; padding-top:14px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="pmCancelBtn">Cancel</button>
          <button type="button" class="admin-btn admin-btn-primary" id="pmSaveBtn">💾 Save Pronunciation Lines</button>
        </div>
      `);

      renderPronList();
      setModalDirtySnapshot(() => JSON.stringify(lessonPron || []));

      document.getElementById('pmCloseBtn').onclick = requestCloseModal;
      document.getElementById('pmCancelBtn').onclick = requestCloseModal;

      document.getElementById('pmSaveBtn').onclick = async () => {
        const saveBtn = document.getElementById('pmSaveBtn');
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';

        try {
          lessonPron.forEach((p) => {
            reconcileRowAudioOnTextOrVoiceChange(p, {
              getText: (r) => r.chinese,
              audioKey: 'audioUrl'
            });
          });
          const cleaned = lessonPron
            .filter((p) => String(p.chinese || '').trim())
            .map((p, i) => {
              const rawV = String(p.audioVoice || p.audio_voice || '').trim().toLowerCase();
              return {
                lessonId: currentLessonId,
                order: Number(p.order) || i + 1,
                chinese: String(p.chinese || '').trim(),
                pinyin: String(p.pinyin || '').trim(),
                meaning: String(p.meaning || '').trim(),
                focus: String(p.focus || '').trim() || lesson.title,
                audioUrl: String(p.audioUrl || p.audio_url || p.audio || '').trim(),
                audioVoice: rawV === 'male' ? 'male' : rawV === 'female' ? 'female' : ''
              };
            });

          setSyncStatus('Generating speaking audio…');
          const pronGen = await autoGeneratePendingRowsForSave({
            rows: cleaned,
            prefix: 'lesson-pron',
            lessonId: currentLessonId,
            audioKey: 'audioUrl',
            getText: (r) => r.chinese,
            getOrder: (r, i) => Number(r.order) || i + 1,
            onProgress: ({ done, total }) => {
              saveBtn.textContent = `Generating audio ${Math.min(done + 1, total)}/${total}…`;
            }
          });
          saveBtn.textContent = 'Saving…';

          const otherPron = (state.lessonsData.Pronunciation || []).filter((p) => !isSameId(p.lessonId, currentLessonId));
          const nextPron = [...otherPron, ...cleaned];

          setSyncStatus('Saving pronunciation lines…');
          const res = await getContentStore().saveLessonsSheets({
            Pronunciation: nextPron
          });
          state.lessonsData = { ...state.lessonsData, ...res.sheets };
          closeModal();
          const genAudioTotal = (pronGen.generatedCount || 0) + (pronGen.reusedCount || 0);
          const audioNote = genAudioTotal > 0 ? ` Selected natural audio for ${genAudioTotal} line(s).` : '';
          applySyncFeedback(
            res,
            `Saved ${cleaned.length} pronunciation practice line(s) for "${lesson.title}" to Excel & DB.${audioNote}`,
            `Saved ${cleaned.length} pronunciation practice line(s) for "${lesson.title}" locally.${audioNote}`
          );
          if (pronGen.failedCount > 0) {
            toast(`Saved speaking lines, but ${pronGen.failedCount} audio file(s) failed to generate (${pronGen.lastError || 'retry Generate'}).`, 'info');
          }
          renderActiveTab();
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = '💾 Save Pronunciation Lines';
          toast(err instanceof Error ? err.message : 'Failed to save pronunciation lines.', 'error');
        }
      };
    };

    renderPronModalContent();
  }

  // --- Lesson Bonus Content Editor Modal (Multiple Videos, Images, PDF/Docs/ZIP Files, and Notes) ---
  const ADMIN_BONUS_ALLOWED_FILE_RE = /\.(pdf|docx?|txt|rtf|odt|zip)$/i;

  function normalizeAdminBonusRow(row, lessonId, idx) {
    const rawCat = String(row?.category || row?.type || 'note').trim().toLowerCase();
    const category =
      rawCat === 'video' || rawCat === 'videos'
        ? 'video'
        : rawCat === 'image' || rawCat === 'images'
        ? 'image'
        : rawCat === 'file' || rawCat === 'files' || rawCat === 'document'
        ? 'file'
        : 'note';
    return {
      lessonId: String(row?.lessonId || row?.lesson_id || lessonId || '').trim(),
      order: Number(row?.order) || idx + 1,
      category,
      title: String(row?.title || '').trim(),
      description: String(row?.description || '').trim(),
      url: String(row?.url || '').trim(),
      filename: String(row?.filename || '').trim(),
      mimeType: String(row?.mimeType || '').trim(),
      content: String(row?.content || '').trim()
    };
  }

  function isValidAdminBonusFileExt(nameOrUrl) {
    const clean = String(nameOrUrl || '').split('#')[0].split('?')[0].trim();
    return Boolean(clean && ADMIN_BONUS_ALLOWED_FILE_RE.test(clean));
  }

  function openLessonBonusModal(lessonId) {
    const lessons = state.lessonsData.Lessons || [];
    let currentLessonId = lessonId || (lessons[0] ? lessons[0].id : 'hsk2-01');
    let activeBonusTab = 'video'; // 'video' | 'image' | 'file' | 'note'
    let uploadInProgress = false;

    const renderBonusModalContent = () => {
      const lesson = lessons.find((x) => isSameId(x.id, currentLessonId)) || { id: currentLessonId, title: currentLessonId };

      let lessonBonus = (state.lessonsData.Bonus || [])
        .filter((b) => isSameId(b.lessonId, currentLessonId))
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
        .map((b, idx) => normalizeAdminBonusRow(b, currentLessonId, idx));

      // Auto-select the first populated category tab if the currently active tab has 0 items
      const initialCounts = {
        video: lessonBonus.filter((x) => x.category === 'video').length,
        image: lessonBonus.filter((x) => x.category === 'image').length,
        file: lessonBonus.filter((x) => x.category === 'file').length,
        note: lessonBonus.filter((x) => x.category === 'note').length
      };
      if (!initialCounts[activeBonusTab]) {
        const firstPopulated = ['video', 'image', 'file', 'note'].find((t) => initialCounts[t] > 0);
        if (firstPopulated) {
          activeBonusTab = firstPopulated;
        }
      }

      const setUploadStatus = (msg, isError) => {
        const el = document.getElementById('bmUploadStatus');
        if (!el) return;
        if (!msg) {
          el.style.display = 'none';
          el.textContent = '';
          return;
        }
        el.style.display = 'block';
        el.style.background = isError ? '#fef2f2' : '#eff6ff';
        el.style.borderColor = isError ? '#fecaca' : '#bfdbfe';
        el.style.color = isError ? '#b91c1c' : '#1d4ed8';
        el.textContent = msg;
      };

      const renderBonusBody = () => {
        const container = document.getElementById('bmBonusBodyContainer');
        if (!container) return;

        const counts = {
          video: lessonBonus.filter((x) => x.category === 'video').length,
          image: lessonBonus.filter((x) => x.category === 'image').length,
          file: lessonBonus.filter((x) => x.category === 'file').length,
          note: lessonBonus.filter((x) => x.category === 'note').length
        };

        const visibleItems = lessonBonus
          .map((item, globalIdx) => ({ item, globalIdx }))
          .filter(({ item }) => item.category === activeBonusTab);

        const moveWithinCategory = (globalIdx, delta) => {
          const indices = lessonBonus
            .map((x, idx) => (x.category === activeBonusTab ? idx : -1))
            .filter((idx) => idx >= 0);
          const pos = indices.indexOf(globalIdx);
          const targetPos = pos + delta;
          if (pos < 0 || targetPos < 0 || targetPos >= indices.length) return;
          const swapIdx = indices[targetPos];
          const tmp = lessonBonus[globalIdx];
          lessonBonus[globalIdx] = lessonBonus[swapIdx];
          lessonBonus[swapIdx] = tmp;
          renderBonusBody();
        };

        let controlsHtml = '';
        const renderBonusVideoPreviewHtml = (item, catIdx) => {
          const rawUrl = String((item && item.url) || '').trim();
          if (!rawUrl) {
            return {
              stageHtml: '<span>No video attached</span>',
              showFs: false,
              badgeHtml: ''
            };
          }
          const parsed = parseAdminVideoSource(rawUrl);
          if (parsed.isEmbed && parsed.embedUrl) {
            return {
              stageHtml: `<iframe src="${escapeHTML(parsed.embedUrl)}" title="${escapeHTML(item.title || `Bonus Video #${catIdx + 1}`)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen loading="lazy" style="width:100%; height:100%; border:0; display:block;"></iframe>`,
              showFs: true,
              badgeHtml: `<span class="admin-media-provider-badge is-${escapeHTML(parsed.provider)}">${escapeHTML(parsed.label)}</span>`
            };
          }
          const previewUrl = parsed.isExternal && parsed.streamUrl ? parsed.streamUrl : assetUrl(rawUrl);
          return {
            stageHtml: `<video src="${escapeHTML(previewUrl)}" controls controlsList="nodownload" preload="metadata" style="width:100%; height:100%; object-fit:contain;"></video>`,
            showFs: true,
            badgeHtml: parsed.isExternal
              ? `<span class="admin-media-provider-badge is-${escapeHTML(parsed.provider)}">${escapeHTML(parsed.label)}</span>`
              : ''
          };
        };

        if (activeBonusTab === 'video') {
          controlsHtml = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:12px;">
              <div style="font-size:0.83rem; color:#475569;">
                Students can watch Bonus Videos online only. Upload videos or paste YouTube, Google Drive, Google Cloud Storage, or direct MP4 links.
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <input type="file" id="bmUploadVideosInput" accept=".mp4,.webm,.mov,.m4v,video/*" multiple hidden />
                <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="bmUploadVideosBtn">Upload Multiple Videos</button>
                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="bmAddVideoUrlBtn">+ Add Video / Link</button>
              </div>
            </div>
          `;
        } else if (activeBonusTab === 'image') {
          controlsHtml = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:12px;">
              <div style="font-size:0.83rem; color:#475569;">
                Students can view &amp; zoom Bonus Images only (downloads disabled). Upload images or paste image URLs.
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <input type="file" id="bmUploadImagesInput" accept=".jpg,.jpeg,.png,.webp,.gif,.svg,image/*" multiple hidden />
                <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="bmUploadImagesBtn">Upload Multiple Images</button>
                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="bmAddImageUrlBtn">+ Add Image / Link</button>
              </div>
            </div>
          `;
        } else if (activeBonusTab === 'file') {
          controlsHtml = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:12px;">
              <div style="font-size:0.83rem; color:#475569;">
                <strong>Downloadable Files:</strong> Only <strong>PDF, Docs (.doc, .docx, .txt, .rtf, .odt), and ZIP</strong> files are permitted here.
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <input type="file" id="bmUploadFilesInput" accept=".pdf,.doc,.docx,.txt,.rtf,.odt,.zip" multiple hidden />
                <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="bmUploadFilesBtn">Upload PDF / Docs / ZIP</button>
                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="bmAddFileUrlBtn">+ Add File / Link</button>
              </div>
            </div>
          `;
        } else {
          controlsHtml = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:12px;">
              <div style="font-size:0.83rem; color:#475569;">
                Add cultural notes, grammar explanations, or extra Chinese study text for this lesson.
              </div>
              <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="bmAddNoteBtn">+ Add Text Note</button>
            </div>
          `;
        }

        const emptySectionActionHtml =
          activeBonusTab === 'video'
            ? `<div style="display:flex; justify-content:center; gap:8px; flex-wrap:wrap; margin-top:12px;">
                 <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-bm-empty-upload="video">Upload Video File</button>
                 <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-empty-add="video">+ Paste Video Link</button>
               </div>`
            : activeBonusTab === 'image'
            ? `<div style="display:flex; justify-content:center; gap:8px; flex-wrap:wrap; margin-top:12px;">
                 <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-bm-empty-upload="image">Upload Image File</button>
                 <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-empty-add="image">+ Paste Image Link</button>
               </div>`
            : activeBonusTab === 'file'
            ? `<div style="display:flex; justify-content:center; gap:8px; flex-wrap:wrap; margin-top:12px;">
                 <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-bm-empty-upload="file">Upload PDF / Doc / ZIP</button>
                 <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-empty-add="file">+ Paste File Link</button>
               </div>`
            : `<div style="display:flex; justify-content:center; gap:8px; flex-wrap:wrap; margin-top:12px;">
                 <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-bm-empty-add="note">+ Add Text Note</button>
               </div>`;

        const itemsHtml = visibleItems.length
          ? visibleItems
              .map(({ item, globalIdx }, catIdx) => {
                const headerActions = `
                  <div style="display:flex; gap:6px; align-items:center;">
                    <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-move="${globalIdx}:-1" ${catIdx === 0 ? 'disabled' : ''} title="Move Up">↑</button>
                    <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-move="${globalIdx}:1" ${catIdx === visibleItems.length - 1 ? 'disabled' : ''} title="Move Down">↓</button>
                    <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-bm-del="${globalIdx}">Remove</button>
                  </div>
                `;

                if (item.category === 'video') {
                  const parsedItemVid = parseAdminVideoSource(item.url);
                  const vidMode = item._inputMode || (item.url && parsedItemVid.isExternal ? 'link' : 'upload');
                  const previewMeta = renderBonusVideoPreviewHtml(item, catIdx);
                  return `
                    <div style="border:1px solid #e2e8f0; border-radius:12px; padding:14px; background:#fff; margin-bottom:12px;">
                      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:10px; flex-wrap:wrap;">
                        <div style="display:flex; align-items:center; gap:8px;">
                          <strong style="font-size:0.9rem;">Video #${catIdx + 1}</strong>
                          <span data-bm-video-badge="${globalIdx}">${previewMeta.badgeHtml}</span>
                        </div>
                        ${headerActions}
                      </div>
                      <div style="display:grid; grid-template-columns: 220px 1fr; gap:14px; align-items:start;">
                        <div class="lp-video-fs-host" data-bm-video-preview="${globalIdx}" style="background:#0f172a; border-radius:8px; overflow:hidden; display:flex; flex-direction:column;">
                          <div style="aspect-ratio:16/9; display:flex; align-items:center; justify-content:center; color:#94a3b8; font-size:0.78rem;">
                            ${previewMeta.stageHtml}
                          </div>
                          ${
                            previewMeta.showFs
                              ? `<div class="lp-video-fs-inline-bar" style="padding:4px 8px;">
                                   <button type="button" class="lp-video-fs-inline-btn" data-lp-video-fs data-lp-video-protected="1" data-lp-video-title="${escapeHTML(item.title || `Bonus Video #${catIdx + 1}`)}" style="min-height:28px; padding:3px 10px; font-size:0.74rem;">⛶ Fullscreen</button>
                                 </div>`
                              : ''
                          }
                        </div>
                        <div style="display:flex; flex-direction:column; gap:8px;">
                          <input type="text" class="admin-input" data-bm-field="${globalIdx}:title" value="${escapeHTML(item.title)}" placeholder="Video title (e.g. Cultural Context Clip)" />
                          <div class="admin-video-mode-tabs" role="tablist" aria-label="Bonus video source type">
                            <button type="button" class="admin-video-mode-tab ${vidMode === 'upload' ? 'is-active' : ''}" data-bm-video-mode="${globalIdx}:upload" role="tab" aria-selected="${vidMode === 'upload'}">Upload File</button>
                            <button type="button" class="admin-video-mode-tab ${vidMode === 'link' ? 'is-active' : ''}" data-bm-video-mode="${globalIdx}:link" role="tab" aria-selected="${vidMode === 'link'}">Paste Link</button>
                          </div>
                          <div style="display:flex; gap:6px; align-items:center;">
                            <input type="text" class="admin-input" data-bm-field="${globalIdx}:url" value="${escapeHTML(item.url)}" placeholder="${
                              vidMode === 'link'
                                ? 'https://youtube.com/..., drive.google.com/..., gs://..., or .mp4 URL'
                                : 'assets/video/... (or click Upload)'
                            }" />
                            ${
                              vidMode === 'upload'
                                ? `<label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; flex-shrink:0;">
                                     <span>Upload</span>
                                     <input type="file" accept=".mp4,.webm,.mov,.m4v,video/*" data-bm-single-upload="${globalIdx}:video" hidden />
                                   </label>`
                                : ''
                            }
                            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-clear-url="${globalIdx}" ${
                              item.url ? '' : 'hidden'
                            } title="Clear / detach video file or link" style="flex-shrink:0; color:#b91c1c;">Clear</button>
                          </div>
                          ${
                            vidMode === 'link'
                              ? '<div style="font-size:0.73rem; color:#64748b;">Supports YouTube, Google Drive share links, Google Cloud Storage (gs:// or storage.googleapis.com), or direct MP4 URLs.</div>'
                              : ''
                          }
                          <textarea class="admin-textarea" style="height:56px;" data-bm-field="${globalIdx}:description" placeholder="Optional caption or description">${escapeHTML(item.description)}</textarea>
                        </div>
                      </div>
                    </div>
                  `;
                }

                if (item.category === 'image') {
                  const previewUrl = item.url ? assetUrl(item.url) : '';
                  const imgMode = item._inputMode || (item.url && /^https?:\/\//i.test(String(item.url || '')) ? 'link' : 'upload');
                  return `
                    <div style="border:1px solid #e2e8f0; border-radius:12px; padding:14px; background:#fff; margin-bottom:12px;">
                      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:10px;">
                        <strong style="font-size:0.9rem;">Image #${catIdx + 1}</strong>
                        ${headerActions}
                      </div>
                      <div style="display:grid; grid-template-columns: 160px 1fr; gap:14px; align-items:start;">
                        <div data-bm-image-preview="${globalIdx}" style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden; aspect-ratio:4/3; display:flex; align-items:center; justify-content:center; color:#94a3b8; font-size:0.78rem;">
                          ${
                            previewUrl
                              ? `<img src="${escapeHTML(previewUrl)}" data-media-src="${escapeHTML(item.url)}" alt="${escapeHTML(item.title || 'Preview')}" style="width:100%; height:100%; object-fit:cover;" />`
                              : '<span>No image attached</span>'
                          }
                        </div>
                        <div style="display:flex; flex-direction:column; gap:8px;">
                          <input type="text" class="admin-input" data-bm-field="${globalIdx}:title" value="${escapeHTML(item.title)}" placeholder="Image title (optional)" />
                          <div class="admin-video-mode-tabs" role="tablist" aria-label="Bonus image source type">
                            <button type="button" class="admin-video-mode-tab ${imgMode === 'upload' ? 'is-active' : ''}" data-bm-video-mode="${globalIdx}:upload" role="tab" aria-selected="${imgMode === 'upload'}">Upload File</button>
                            <button type="button" class="admin-video-mode-tab ${imgMode === 'link' ? 'is-active' : ''}" data-bm-video-mode="${globalIdx}:link" role="tab" aria-selected="${imgMode === 'link'}">Paste Link</button>
                          </div>
                          <div style="display:flex; gap:6px; align-items:center;">
                            <input type="text" class="admin-input" data-bm-field="${globalIdx}:url" value="${escapeHTML(item.url)}" placeholder="${
                              imgMode === 'link'
                                ? 'https://... image link or Google Cloud Storage URL'
                                : 'assets/images/... or fb-media://... (or click Upload)'
                            }" />
                            ${
                              imgMode === 'upload'
                                ? `<label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; flex-shrink:0;">
                                     <span>Upload</span>
                                     <input type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.svg,image/*" data-bm-single-upload="${globalIdx}:image" hidden />
                                   </label>`
                                : ''
                            }
                            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-clear-url="${globalIdx}" ${
                              item.url ? '' : 'hidden'
                            } title="Clear / detach image file or link" style="flex-shrink:0; color:#b91c1c;">Clear</button>
                          </div>
                          <textarea class="admin-textarea" style="height:56px;" data-bm-field="${globalIdx}:description" placeholder="Optional caption or visual explanation">${escapeHTML(item.description)}</textarea>
                        </div>
                      </div>
                    </div>
                  `;
                }

                if (item.category === 'file') {
                  const fileMode = item._inputMode || (item.url && /^https?:\/\//i.test(String(item.url || '')) ? 'link' : 'upload');
                  return `
                    <div style="border:1px solid #e2e8f0; border-radius:12px; padding:14px; background:#fff; margin-bottom:12px;">
                      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:10px;">
                        <strong style="font-size:0.9rem;">Downloadable File #${catIdx + 1} ${item.filename ? `<span style="font-weight:500; color:#64748b;">(${escapeHTML(item.filename)})</span>` : ''}</strong>
                        ${headerActions}
                      </div>
                      <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px; margin-bottom:8px;">
                        <input type="text" class="admin-input" data-bm-field="${globalIdx}:title" value="${escapeHTML(item.title)}" placeholder="Display title (e.g. Vocabulary Worksheet PDF)" />
                        <input type="text" class="admin-input" data-bm-field="${globalIdx}:filename" value="${escapeHTML(item.filename)}" placeholder="Filename (e.g. worksheet.pdf)" />
                      </div>
                      <div style="display:flex; flex-direction:column; gap:8px;">
                        <div class="admin-video-mode-tabs" role="tablist" aria-label="Bonus file source type">
                          <button type="button" class="admin-video-mode-tab ${fileMode === 'upload' ? 'is-active' : ''}" data-bm-video-mode="${globalIdx}:upload" role="tab" aria-selected="${fileMode === 'upload'}">Upload File</button>
                          <button type="button" class="admin-video-mode-tab ${fileMode === 'link' ? 'is-active' : ''}" data-bm-video-mode="${globalIdx}:link" role="tab" aria-selected="${fileMode === 'link'}">Paste Link</button>
                        </div>
                        <div style="display:flex; gap:6px; align-items:center;">
                          <input type="text" class="admin-input" data-bm-field="${globalIdx}:url" value="${escapeHTML(item.url)}" placeholder="${
                            fileMode === 'link'
                              ? 'https://... link to .pdf, .doc, .docx, .txt, .rtf, .odt, or .zip'
                              : 'assets/documents/... (or click Upload)'
                          }" />
                          ${
                            fileMode === 'upload'
                              ? `<label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer; flex-shrink:0;">
                                   <span>Upload</span>
                                   <input type="file" accept=".pdf,.doc,.docx,.txt,.rtf,.odt,.zip" data-bm-single-upload="${globalIdx}:file" hidden />
                                 </label>`
                              : ''
                          }
                          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-clear-url="${globalIdx}" ${
                            item.url ? '' : 'hidden'
                          } title="Clear / detach downloadable file or link" style="flex-shrink:0; color:#b91c1c;">Clear</button>
                        </div>
                        <input type="text" class="admin-input" data-bm-field="${globalIdx}:description" value="${escapeHTML(item.description)}" placeholder="Optional short description of this download" />
                      </div>
                    </div>
                  `;
                }

                return `
                  <div style="border:1px solid #e2e8f0; border-radius:12px; padding:14px; background:#fff; margin-bottom:12px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:10px;">
                      <strong style="font-size:0.9rem;">Text Note #${catIdx + 1}</strong>
                      <div style="display:flex; gap:6px; align-items:center;">
                        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-bm-clear-note="${globalIdx}" title="Clear note text" style="color:#b91c1c;">Clear Text</button>
                        ${headerActions}
                      </div>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:8px;">
                      <input type="text" class="admin-input" data-bm-field="${globalIdx}:title" value="${escapeHTML(item.title)}" placeholder="Note heading (e.g. Grammar Tip: 是……的)" />
                      <input type="text" class="admin-input" data-bm-field="${globalIdx}:description" value="${escapeHTML(item.description)}" placeholder="Optional subtitle or summary" />
                      <textarea class="admin-textarea" style="min-height:110px; font-size:0.94rem; line-height:1.6;" data-bm-field="${globalIdx}:content" placeholder="Enter Chinese text, pinyin, explanations, or extra notes…">${escapeHTML(item.content)}</textarea>
                    </div>
                  </div>
                `;
              })
              .join('')
          : `<div style="text-align:center; padding:28px 16px; border:1px dashed #cbd5e1; border-radius:12px; color:#64748b; background:#f8fafc;">
              <div>No ${escapeHTML(activeBonusTab === 'video' ? 'Bonus Videos' : activeBonusTab === 'image' ? 'Bonus Images' : activeBonusTab === 'file' ? 'Downloadable Files' : 'Text Notes')} in this section yet.</div>
              <div style="font-size:0.78rem; margin-top:4px;">Use the buttons below or above to upload files, paste a link, or add notes. (If all 4 sections are empty, the Bonus tab is hidden on the lesson page.)</div>
              ${emptySectionActionHtml}
            </div>`;

        container.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:10px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <strong>Lesson:</strong>
              <select id="bmLessonSwitcher" class="admin-select" style="max-width:290px;">
                ${lessons
                  .map(
                    (l) =>
                      `<option value="${escapeHTML(l.id)}" ${isSameId(l.id, currentLessonId) ? 'selected' : ''}>${escapeHTML(
                        l.id
                      )} — ${escapeHTML(l.title)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div style="font-size:0.82rem; color:#64748b;">
              Total items: <strong>${lessonBonus.length}</strong> ${lessonBonus.length === 0 ? '(Bonus tab hidden on lesson page)' : '(Bonus tab visible on lesson page)'}
            </div>
          </div>

          <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px; border-bottom:1px solid #e2e8f0; padding-bottom:10px;">
            <button type="button" class="admin-btn ${activeBonusTab === 'video' ? 'admin-btn-primary' : 'admin-btn-secondary'} admin-btn-sm" data-bm-tab="video">Videos (${counts.video})</button>
            <button type="button" class="admin-btn ${activeBonusTab === 'image' ? 'admin-btn-primary' : 'admin-btn-secondary'} admin-btn-sm" data-bm-tab="image">Images (${counts.image})</button>
            <button type="button" class="admin-btn ${activeBonusTab === 'file' ? 'admin-btn-primary' : 'admin-btn-secondary'} admin-btn-sm" data-bm-tab="file">Downloadable Files (${counts.file})</button>
            <button type="button" class="admin-btn ${activeBonusTab === 'note' ? 'admin-btn-primary' : 'admin-btn-secondary'} admin-btn-sm" data-bm-tab="note">Text Notes (${counts.note})</button>
          </div>

          <div id="bmUploadStatus" style="display:none; padding:10px 12px; border:1px solid #bfdbfe; border-radius:10px; margin-bottom:12px; font-size:0.85rem; font-weight:600;"></div>

          ${controlsHtml}

          <div style="max-height:380px; overflow-y:auto; padding-right:4px;">
            ${itemsHtml}
          </div>
        `;

        if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
          window.LinguaBackend.hydrateMediaElements(container);
        }

        const switcher = document.getElementById('bmLessonSwitcher');
        if (switcher) {
          switcher.onchange = (e) => {
            currentLessonId = e.target.value;
            renderBonusModalContent();
          };
        }

        container.querySelectorAll('[data-bm-tab]').forEach((btn) => {
          btn.onclick = () => {
            if (uploadInProgress) return;
            activeBonusTab = btn.getAttribute('data-bm-tab') || 'video';
            renderBonusBody();
          };
        });

        container.querySelectorAll('[data-bm-field]').forEach((inp) => {
          inp.oninput = () => {
            const [idxStr, fieldKey] = inp.getAttribute('data-bm-field').split(':');
            const idx = Number(idxStr);
            if (lessonBonus[idx]) {
              lessonBonus[idx][fieldKey] = inp.value;
              if (fieldKey === 'url') {
                const rowClearBtn = container.querySelector(`[data-bm-clear-url="${idx}"]`);
                if (rowClearBtn) {
                  rowClearBtn.hidden = !String(inp.value || '').trim();
                }
              }
              if (lessonBonus[idx].category === 'video' && fieldKey === 'url') {
                const previewHost = container.querySelector(`[data-bm-video-preview="${idx}"]`);
                const badgeHost = container.querySelector(`[data-bm-video-badge="${idx}"]`);
                const catIndex = visibleItems.findIndex((x) => x.globalIdx === idx);
                const meta = renderBonusVideoPreviewHtml(lessonBonus[idx], catIndex >= 0 ? catIndex : idx);
                if (badgeHost) badgeHost.innerHTML = meta.badgeHtml;
                if (previewHost) {
                  previewHost.innerHTML = `
                    <div style="aspect-ratio:16/9; display:flex; align-items:center; justify-content:center; color:#94a3b8; font-size:0.78rem;">
                      ${meta.stageHtml}
                    </div>
                    ${
                      meta.showFs
                        ? `<div class="lp-video-fs-inline-bar" style="padding:4px 8px;">
                             <button type="button" class="lp-video-fs-inline-btn" data-lp-video-fs data-lp-video-protected="1" data-lp-video-title="${escapeHTML(lessonBonus[idx].title || `Bonus Video #${(catIndex >= 0 ? catIndex : idx) + 1}`)}" style="min-height:28px; padding:3px 10px; font-size:0.74rem;">⛶ Fullscreen</button>
                           </div>`
                        : ''
                    }
                  `;
                }
              } else if (lessonBonus[idx].category === 'image' && fieldKey === 'url') {
                const imgHost = container.querySelector(`[data-bm-image-preview="${idx}"]`);
                if (imgHost) {
                  const nextUrl = String(inp.value || '').trim();
                  imgHost.innerHTML = nextUrl
                    ? `<img src="${escapeHTML(assetUrl(nextUrl))}" data-media-src="${escapeHTML(nextUrl)}" alt="${escapeHTML(lessonBonus[idx].title || 'Preview')}" style="width:100%; height:100%; object-fit:cover;" />`
                    : '<span>No image attached</span>';
                  if (nextUrl && window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
                    window.LinguaBackend.hydrateMediaElements(imgHost);
                  }
                }
              }
            }
          };
        });

        container.querySelectorAll('[data-bm-video-mode]').forEach((btn) => {
          btn.onclick = () => {
            const [idxStr, mode] = btn.getAttribute('data-bm-video-mode').split(':');
            const idx = Number(idxStr);
            if (!lessonBonus[idx]) return;
            lessonBonus[idx]._inputMode = mode === 'link' ? 'link' : 'upload';
            renderBonusBody();
          };
        });

        container.querySelectorAll('[data-bm-clear-url]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-bm-clear-url'));
            if (!lessonBonus[idx]) return;
            lessonBonus[idx].url = '';
            lessonBonus[idx].filename = '';
            lessonBonus[idx].mimeType = '';
            renderBonusBody();
            setUploadStatus('Detached media URL from this item. Paste/upload a new file or click "Save Bonus Content" to detach it (unattached files appear in Connection → Scan & Clean Unused Media).', false);
          };
        });

        container.querySelectorAll('[data-bm-clear-note]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-bm-clear-note'));
            if (!lessonBonus[idx]) return;
            lessonBonus[idx].title = '';
            lessonBonus[idx].description = '';
            lessonBonus[idx].content = '';
            renderBonusBody();
          };
        });

        container.querySelectorAll('[data-bm-single-upload]').forEach((inp) => {
          inp.onchange = async () => {
            const [idxStr, catHint] = String(inp.getAttribute('data-bm-single-upload') || '').split(':');
            const idx = Number(idxStr);
            const f = inp.files && inp.files[0];
            inp.value = '';
            if (!f || !lessonBonus[idx] || uploadInProgress) return;
            const itemCat = catHint || lessonBonus[idx].category || 'video';
            if (itemCat === 'file' && !isValidAdminBonusFileExt(f.name)) {
              toast(
                `Blocked unsupported file "${f.name}". Only PDF, Docs (.doc, .docx, .txt, .rtf, .odt), and ZIP files can be uploaded for download.`,
                'error'
              );
              return;
            }
            const kindHint = itemCat === 'video' ? 'video' : itemCat === 'image' ? 'image' : 'document';
            uploadInProgress = true;
            setUploadStatus(`Uploading ${f.name}…`, false);
            try {
              const uploaded = await uploadAdminMediaFile(f, kindHint, ({ percent, label }) => {
                const pct = Number.isFinite(percent) ? ` (${Math.round(percent)}%)` : '';
                setUploadStatus(`Uploading ${label || f.name}${pct}`, false);
              });
              lessonBonus[idx].url = uploaded.url;
              lessonBonus[idx].filename = f.name;
              lessonBonus[idx].mimeType = f.type || '';
              lessonBonus[idx]._inputMode = 'upload';
              if (!lessonBonus[idx].title) {
                lessonBonus[idx].title = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || f.name;
              }
              setUploadStatus(`Uploaded ${f.name}. Click "Save Bonus Content" to publish.`, false);
            } catch (upErr) {
              setUploadStatus(`Upload failed for ${f.name}.`, true);
              toast(`Failed uploading "${f.name}": ${upErr instanceof Error ? upErr.message : String(upErr)}`, 'error');
            } finally {
              uploadInProgress = false;
              renderBonusBody();
            }
          };
        });

        container.querySelectorAll('[data-bm-empty-upload]').forEach((btn) => {
          btn.onclick = () => {
            const cat = btn.getAttribute('data-bm-empty-upload');
            if (cat === 'video') document.getElementById('bmUploadVideosBtn')?.click();
            else if (cat === 'image') document.getElementById('bmUploadImagesBtn')?.click();
            else if (cat === 'file') document.getElementById('bmUploadFilesBtn')?.click();
          };
        });

        container.querySelectorAll('[data-bm-empty-add]').forEach((btn) => {
          btn.onclick = () => {
            const cat = btn.getAttribute('data-bm-empty-add');
            if (cat === 'video') document.getElementById('bmAddVideoUrlBtn')?.click();
            else if (cat === 'image') document.getElementById('bmAddImageUrlBtn')?.click();
            else if (cat === 'file') document.getElementById('bmAddFileUrlBtn')?.click();
            else if (cat === 'note') document.getElementById('bmAddNoteBtn')?.click();
          };
        });

        container.querySelectorAll('[data-bm-move]').forEach((btn) => {
          btn.onclick = () => {
            const [idxStr, deltaStr] = btn.getAttribute('data-bm-move').split(':');
            moveWithinCategory(Number(idxStr), Number(deltaStr));
          };
        });

        container.querySelectorAll('[data-bm-del]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-bm-del'));
            lessonBonus.splice(idx, 1);
            renderBonusBody();
          };
        });

        const handleBatchUpload = async (fileList, category, kindHint) => {
          const files = Array.from(fileList || []);
          if (!files.length || uploadInProgress) return;

          if (category === 'file') {
            const invalid = files.filter((f) => !isValidAdminBonusFileExt(f.name));
            if (invalid.length > 0) {
              const names = invalid.map((f) => f.name).join(', ');
              toast(
                `Blocked unsupported file(s): ${names}. Only PDF, Docs (.doc, .docx, .txt, .rtf, .odt), and ZIP files can be uploaded for download.`,
                'error'
              );
              const validOnly = files.filter((f) => isValidAdminBonusFileExt(f.name));
              if (!validOnly.length) return;
              files.length = 0;
              files.push(...validOnly);
            }
          }

          uploadInProgress = true;
          let successCount = 0;
          let failedCount = 0;
          try {
            for (let i = 0; i < files.length; i++) {
              const f = files[i];
              setUploadStatus(`Uploading ${i + 1} of ${files.length}: ${f.name}…`, false);
              try {
                const uploaded = await uploadAdminMediaFile(f, kindHint, ({ percent, label }) => {
                  const pct = Number.isFinite(percent) ? ` (${Math.round(percent)}%)` : '';
                  setUploadStatus(`Uploading ${i + 1} of ${files.length}: ${label || f.name}${pct}`, false);
                });
                const cleanTitle = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
                lessonBonus.push({
                  lessonId: currentLessonId,
                  order: lessonBonus.length + 1,
                  category,
                  title: cleanTitle || f.name,
                  description: '',
                  url: uploaded.url,
                  filename: f.name,
                  mimeType: f.type || '',
                  content: ''
                });
                successCount += 1;
              } catch (upErr) {
                failedCount += 1;
                toast(`Failed uploading "${f.name}": ${upErr instanceof Error ? upErr.message : String(upErr)}`, 'error');
              }
            }
          } finally {
            uploadInProgress = false;
            renderBonusBody();
            if (successCount > 0) {
              setUploadStatus(
                `Uploaded ${successCount} file${successCount === 1 ? '' : 's'}${failedCount ? ` (${failedCount} failed)` : ''}. Click "Save Bonus Content" to publish.`,
                false
              );
            } else if (failedCount > 0) {
              setUploadStatus(`Upload failed for ${failedCount} file${failedCount === 1 ? '' : 's'}.`, true);
            }
          }
        };

        const upVideosBtn = document.getElementById('bmUploadVideosBtn');
        const upVideosInp = document.getElementById('bmUploadVideosInput');
        if (upVideosBtn && upVideosInp) {
          upVideosBtn.onclick = () => upVideosInp.click();
          upVideosInp.onchange = () => {
            const list = upVideosInp.files;
            handleBatchUpload(list, 'video', 'video');
            upVideosInp.value = '';
          };
        }
        const addVidUrlBtn = document.getElementById('bmAddVideoUrlBtn');
        if (addVidUrlBtn) {
          addVidUrlBtn.onclick = () => {
            lessonBonus.push({
              lessonId: currentLessonId,
              order: lessonBonus.length + 1,
              category: 'video',
              title: '',
              description: '',
              url: '',
              filename: '',
              mimeType: '',
              content: '',
              _inputMode: 'link'
            });
            renderBonusBody();
          };
        }

        const upImagesBtn = document.getElementById('bmUploadImagesBtn');
        const upImagesInp = document.getElementById('bmUploadImagesInput');
        if (upImagesBtn && upImagesInp) {
          upImagesBtn.onclick = () => upImagesInp.click();
          upImagesInp.onchange = () => {
            const list = upImagesInp.files;
            handleBatchUpload(list, 'image', 'image');
            upImagesInp.value = '';
          };
        }
        const addImgUrlBtn = document.getElementById('bmAddImageUrlBtn');
        if (addImgUrlBtn) {
          addImgUrlBtn.onclick = () => {
            lessonBonus.push({
              lessonId: currentLessonId,
              order: lessonBonus.length + 1,
              category: 'image',
              title: '',
              description: '',
              url: '',
              filename: '',
              mimeType: '',
              content: ''
            });
            renderBonusBody();
          };
        }

        const upFilesBtn = document.getElementById('bmUploadFilesBtn');
        const upFilesInp = document.getElementById('bmUploadFilesInput');
        if (upFilesBtn && upFilesInp) {
          upFilesBtn.onclick = () => upFilesInp.click();
          upFilesInp.onchange = () => {
            const list = upFilesInp.files;
            handleBatchUpload(list, 'file', 'document');
            upFilesInp.value = '';
          };
        }
        const addFileUrlBtn = document.getElementById('bmAddFileUrlBtn');
        if (addFileUrlBtn) {
          addFileUrlBtn.onclick = () => {
            lessonBonus.push({
              lessonId: currentLessonId,
              order: lessonBonus.length + 1,
              category: 'file',
              title: '',
              description: '',
              url: '',
              filename: '',
              mimeType: '',
              content: ''
            });
            renderBonusBody();
          };
        }

        const addNoteBtn = document.getElementById('bmAddNoteBtn');
        if (addNoteBtn) {
          addNoteBtn.onclick = () => {
            lessonBonus.push({
              lessonId: currentLessonId,
              order: lessonBonus.length + 1,
              category: 'note',
              title: '',
              description: '',
              url: '',
              filename: '',
              mimeType: '',
              content: ''
            });
            renderBonusBody();
          };
        }
      };

      openModal(`
        <div class="admin-panel-head" style="margin-bottom:14px;">
          <div>
            <h2>Bonus Content: ${escapeHTML(lesson.title || currentLessonId)}</h2>
            <p>Upload multiple view-only videos &amp; images, downloadable PDF/Docs/ZIP files, or text notes for <code>${escapeHTML(
              currentLessonId
            )}</code>. Empty sections and empty Bonus tabs are automatically hidden on the lesson page.</p>
          </div>
          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="bmCloseBtn">✕</button>
        </div>

        <div id="bmBonusBodyContainer"></div>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px; border-top:1px solid #e2e8f0; padding-top:14px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="bmCancelBtn">Cancel</button>
          <button type="button" class="admin-btn admin-btn-primary" id="bmSaveBtn">Save Bonus Content</button>
        </div>
      `);

      renderBonusBody();
      setModalDirtySnapshot(() => JSON.stringify(lessonBonus || []));

      document.getElementById('bmCloseBtn').onclick = requestCloseModal;
      document.getElementById('bmCancelBtn').onclick = requestCloseModal;

      document.getElementById('bmSaveBtn').onclick = async () => {
        if (uploadInProgress) {
          toast('Please wait for the current upload batch to finish.', 'info');
          return;
        }
        const saveBtn = document.getElementById('bmSaveBtn');

        // Validate downloadable files strictly against PDF / Docs / ZIP allowlist
        const invalidFiles = lessonBonus.filter(
          (item) =>
            item.category === 'file' &&
            String(item.url || '').trim() &&
            !isValidAdminBonusFileExt(item.filename) &&
            !isValidAdminBonusFileExt(item.url)
        );
        if (invalidFiles.length > 0) {
          toast(
            'Downloadable Files only allow PDF, Docs (.doc, .docx, .txt, .rtf, .odt), and ZIP files. Videos and images cannot be downloadable.',
            'error'
          );
          activeBonusTab = 'file';
          renderBonusBody();
          return;
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';

        try {
          const cleaned = lessonBonus
            .filter((b) => {
              if (b.category === 'note') {
                return Boolean(String(b.content || '').trim() || String(b.title || '').trim() || String(b.description || '').trim());
              }
              return Boolean(String(b.url || '').trim());
            })
            .map((b, i) => ({
              lessonId: currentLessonId,
              order: i + 1,
              category: b.category,
              title: String(b.title || '').trim(),
              description: String(b.description || '').trim(),
              url: b.category === 'note' ? '' : String(b.url || '').trim(),
              filename: b.category === 'note' ? '' : String(b.filename || '').trim(),
              mimeType: b.category === 'note' ? '' : String(b.mimeType || '').trim(),
              content: b.category === 'note' ? String(b.content || '').trim() : ''
            }));

          const otherBonus = (state.lessonsData.Bonus || []).filter((b) => !isSameId(b.lessonId, currentLessonId));
          const nextBonus = [...otherBonus, ...cleaned];

          setSyncStatus('Saving Bonus content…');
          const res = await getContentStore().saveLessonsSheets({
            Bonus: nextBonus
          });
          state.lessonsData = { ...state.lessonsData, ...res.sheets };
          closeModal();
          applySyncFeedback(
            res,
            `Saved ${cleaned.length} Bonus item(s) for "${lesson.title}" to Firebase Cloud, Excel & DB.`,
            `Saved ${cleaned.length} Bonus item(s) for "${lesson.title}" locally.`
          );
          renderActiveTab();
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Bonus Content';
          toast(err instanceof Error ? err.message : 'Failed to save Bonus content.', 'error');
        }
      };
    };

    renderBonusModalContent();
  }

  // --- Tab 5: Wordwall Games ---
  function renderGamesTab(viewport) {
    const games = [...(state.lessonsData.Games || [])].sort(
      (a, b) => (Number(a.order) || 999) - (Number(b.order) || 999)
    );
    const featSet = new Set(((state.siteConfig && state.siteConfig.featuredGameIds) || []).map((x) => x.toLowerCase()));

    viewport.innerHTML = `
      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>
              Wordwall Interactive Games (${games.length})
              <span class="admin-feat-count-pill" data-featured-count-badge="featuredGameIds">${featSet.size} Featured on Home</span>
            </h2>
            <p>Add, edit, reorder, activate/deactivate, delete Wordwall links, and choose games featured on the homepage.</p>
          </div>
          <button type="button" class="admin-btn admin-btn-primary" id="btnAddGame">+ Add Wordwall Game</button>
        </div>
        ${renderWorkbookSyncToolbar('lessons', 'lessons.xlsx')}

        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Featured</th>
                <th>Order</th>
                <th>Title &amp; Category</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                games.length
                  ? games
                      .map((g, idx) => {
                        const isFeat = featSet.has(String(g.id || '').toLowerCase());
                        const isActive = isGameActiveFlag(g.active);
                        return `
                        <tr>
                          <td>
                            <input type="checkbox" data-feat-game="${escapeHTML(g.id)}" ${isFeat ? 'checked' : ''} />
                          </td>
                          <td>
                            <div style="display:flex; align-items:center; gap:4px;">
                              <strong>#${idx + 1}</strong>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-move-game="${idx}:-1" ${
                                idx === 0 ? 'disabled' : ''
                              } aria-label="Move up">↑</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-move-game="${idx}:1" ${
                                idx === games.length - 1 ? 'disabled' : ''
                              } aria-label="Move down">↓</button>
                            </div>
                          </td>
                          <td>
                            <strong>${escapeHTML(g.title || g.id)}</strong>
                            <div style="font-size:0.78rem; color:#64748b;">${escapeHTML(g.category || '')} · ${escapeHTML(
                          g.embed_url || extractIframeUrl(g.embed_code)
                        )}</div>
                          </td>
                          <td>
                            <label class="admin-check-row">
                              <input type="checkbox" data-toggle-game-active="${escapeHTML(g.id)}" ${isActive ? 'checked' : ''} />
                              <span class="${isActive ? 'admin-status-active' : 'admin-status-free'}">${
                          isActive ? 'Active' : 'Hidden'
                        }</span>
                            </label>
                          </td>
                          <td>
                            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-edit-game="${escapeHTML(
                                g.id
                              )}">Edit</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-dup-game="${escapeHTML(
                                g.id
                              )}">Duplicate</button>
                              <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-del-game="${escapeHTML(
                                g.id
                              )}">Delete</button>
                            </div>
                          </td>
                        </tr>
                      `;
                      })
                      .join('')
                  : `<tr><td colspan="5" style="text-align:center; color:#64748b; padding:24px;">No Wordwall games added yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    wireWorkbookSyncToolbar(viewport);

    const persistGames = async (nextList, message) => {
      const normalized = nextList.map((g, i) => ({ ...g, order: i + 1 }));
      try {
        setSyncStatus('Saving games…');
        const res = await getContentStore().saveLessonsSheets({ Games: normalized });
        state.lessonsData = { ...state.lessonsData, ...res.sheets };
        updateNavCounts();
        if (message) {
          applySyncFeedback(res, `${message} Synced to Excel & DB.`, `${message} Saved locally.`);
        } else {
          setSyncStatus(res && res.syncedToServer ? 'Synced to Excel & DB' : 'Saved locally');
        }
        renderActiveTab();
        return true;
      } catch (err) {
        setSyncStatus('Save error');
        toast(err instanceof Error ? err.message : 'Failed to save games.', 'error');
        return false;
      }
    };

    document.getElementById('btnAddGame').onclick = () => openGameEditorModal(null, persistGames);

    viewport.querySelectorAll('[data-feat-game]').forEach((cb) => {
      cb.onchange = () => toggleFeaturedId('featuredGameIds', cb.getAttribute('data-feat-game'), cb.checked, cb);
    });

    viewport.querySelectorAll('[data-move-game]').forEach((btn) => {
      btn.onclick = () => {
        const [idxStr, deltaStr] = btn.getAttribute('data-move-game').split(':');
        const idx = Number(idxStr);
        const swapIdx = idx + Number(deltaStr);
        if (swapIdx < 0 || swapIdx >= games.length) return;
        const copy = [...games];
        const [moved] = copy.splice(idx, 1);
        copy.splice(swapIdx, 0, moved);
        persistGames(copy, 'Updated game display order.');
      };
    });

    viewport.querySelectorAll('[data-toggle-game-active]').forEach((cb) => {
      cb.onchange = () => {
        const id = cb.getAttribute('data-toggle-game-active');
        const nextList = games.map((g) => (isSameId(g.id, id) ? { ...g, active: cb.checked ? 'TRUE' : 'FALSE' } : g));
        persistGames(nextList, `Game ${id} is now ${cb.checked ? 'Active' : 'Hidden'}.`);
      };
    });

    viewport.querySelectorAll('[data-edit-game]').forEach((btn) => {
      btn.onclick = () => {
        const g = games.find((x) => isSameId(x.id, btn.getAttribute('data-edit-game')));
        openGameEditorModal(g || null, persistGames);
      };
    });

    viewport.querySelectorAll('[data-dup-game]').forEach((btn) => {
      btn.onclick = () => {
        const src = games.find((x) => isSameId(x.id, btn.getAttribute('data-dup-game')));
        if (!src) return;
        openDuplicateModal({
          entityLabel: 'Wordwall Game',
          sourceTitle: src.title || src.id,
          sourceId: src.id,
          existingIds: games.map((x) => x.id),
          helpText: 'Copies category, badge, Wordwall embed URL, iframe code, dimensions, description & active status.',
          onConfirm: async ({ newTitle, newId }) => {
            const copiedGame = { ...src, id: newId, title: newTitle, order: games.length + 1 };
            await persistGames([...games, copiedGame], `Duplicated game "${newTitle}" (${newId}).`);
          }
        });
      };
    });

    viewport.querySelectorAll('[data-del-game]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute('data-del-game');
        openConfirmDialog({
          title: `Delete game "${id}"?`,
          message: 'This permanently removes this Wordwall embed from the Games Arcade.',
          confirmLabel: 'Delete Game',
          onConfirm: async () => {
            await persistGames(games.filter((x) => !isSameId(x.id, id)), `Deleted game ${id}.`);
            if (featSet.has(String(id || '').trim().toLowerCase())) {
              await toggleFeaturedId('featuredGameIds', id, false);
            }
          }
        });
      };
    });
  }

  function openGameEditorModal(game, persistGames) {
    const isNew = !game;
    const base = game || {
      id: `game-${String((state.lessonsData.Games || []).length + 1).padStart(2, '0')}`,
      order: (state.lessonsData.Games || []).length + 1,
      title: '',
      category: 'Interactive Practice',
      badge: 'Wordwall Challenge',
      description: '',
      embed_code: '',
      embed_url: '',
      width: 500,
      height: 380,
      active: 'TRUE'
    };
    const featSet = new Set(((state.siteConfig && state.siteConfig.featuredGameIds) || []).map((x) => x.toLowerCase()));
    const isFeatured = featSet.has(String(base.id).toLowerCase());

    openModal(`
      <div class="admin-panel-head" style="margin-bottom:14px;">
        <div>
          <h2>${isNew ? 'Add Wordwall Game' : `Edit Game: ${escapeHTML(base.title)}`}</h2>
          <p>Paste either a Wordwall embed URL or full &lt;iframe&gt; embed code — URLs are extracted automatically.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="gmCloseModalBtn">✕</button>
      </div>

      <form id="gameEditForm">
        <div class="admin-grid-3">
          <div class="admin-field">
            <label for="gmId">Game ID *</label>
            <input type="text" class="admin-input" id="gmId" value="${escapeHTML(base.id)}" ${isNew ? '' : 'readonly'} required />
          </div>
          <div class="admin-field">
            <label for="gmTitle">Title *</label>
            <input type="text" class="admin-input" id="gmTitle" value="${escapeHTML(base.title || '')}" required />
          </div>
          <div class="admin-field">
            <label for="gmCat">Category</label>
            <input type="text" class="admin-input" id="gmCat" value="${escapeHTML(base.category || '')}" />
          </div>
          <div class="admin-field">
            <label for="gmBadge">Badge Label</label>
            <input type="text" class="admin-input" id="gmBadge" value="${escapeHTML(base.badge || '')}" />
          </div>
          <div class="admin-field">
            <label for="gmHeight">Height (px)</label>
            <input type="number" class="admin-input" id="gmHeight" min="250" max="900" value="${escapeHTML(base.height || 380)}" />
          </div>
          <div class="admin-field">
            <label for="gmActive">Visibility</label>
            <select class="admin-select" id="gmActive">
              <option value="TRUE" ${isGameActiveFlag(base.active) ? 'selected' : ''}>Active</option>
              <option value="FALSE" ${!isGameActiveFlag(base.active) ? 'selected' : ''}>Hidden</option>
            </select>
          </div>
        </div>

        <div class="admin-field" style="margin-top:10px;">
          <label for="gmUrl">Wordwall Embed URL or Paste Full &lt;iframe&gt; Code *</label>
          <input type="text" class="admin-input" id="gmUrl" value="${escapeHTML(
            base.embed_url || extractIframeUrl(base.embed_code)
          )}" placeholder="https://wordwall.net/embed/..." required />
        </div>

        <div class="admin-field" style="margin-top:10px;">
          <label for="gmDesc">Description</label>
          <textarea class="admin-textarea" id="gmDesc">${escapeHTML(base.description || '')}</textarea>
        </div>

        <label class="admin-check-row" style="margin:12px 0;">
          <input type="checkbox" id="gmFeatured" ${isFeatured ? 'checked' : ''} />
          <span>Feature this Game on Homepage</span>
        </label>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="gmCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="gmSaveBtn">Save Game</button>
        </div>
      </form>
    `);

    document.getElementById('gmCloseModalBtn').onclick = requestCloseModal;
    document.getElementById('gmCancelBtn').onclick = requestCloseModal;

    let isGameSaving = false;
    const gameForm = document.getElementById('gameEditForm');
    gameForm.onsubmit = async (e) => {
      e.preventDefault();
      if (isGameSaving) return;
      isGameSaving = true;
      const saveBtn = document.getElementById('gmSaveBtn');
      const origSaveLabel = saveBtn ? saveBtn.textContent : 'Save Game';
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
      }

      const id = document.getElementById('gmId').value.trim();
      const isFeaturedChecked = Boolean(document.getElementById('gmFeatured')?.checked);
      const rawUrlInput = document.getElementById('gmUrl').value.trim();
      const cleanUrl = extractIframeUrl(rawUrlInput);
      const height = Number(document.getElementById('gmHeight').value) || 380;
      const rec = {
        id,
        order: base.order || 1,
        title: document.getElementById('gmTitle').value.trim(),
        category: document.getElementById('gmCat').value.trim() || 'Interactive Game',
        badge: document.getElementById('gmBadge').value.trim() || 'Wordwall Challenge',
        description: document.getElementById('gmDesc').value.trim(),
        embed_url: cleanUrl,
        embed_code: rawUrlInput.toLowerCase().includes('<iframe')
          ? rawUrlInput
          : buildIframeHtml(cleanUrl, 500, height),
        width: 500,
        height,
        active: document.getElementById('gmActive').value
      };

      const nextList = [...(state.lessonsData.Games || [])];
      const idx = nextList.findIndex((x) => isSameId(x.id, id));
      if (idx >= 0) nextList[idx] = rec;
      else nextList.push(rec);

      try {
        const savedOk = await persistGames(nextList, `Saved Wordwall game "${rec.title}".`);
        if (savedOk === false) {
          isGameSaving = false;
          if (saveBtn && saveBtn.isConnected) {
            saveBtn.disabled = false;
            saveBtn.textContent = origSaveLabel;
          }
          return;
        }
        await toggleFeaturedId('featuredGameIds', id, isFeaturedChecked);
        if (gameForm && gameForm.isConnected) {
          closeModal();
        }
      } catch (err) {
        isGameSaving = false;
        if (saveBtn && saveBtn.isConnected) {
          saveBtn.disabled = false;
          saveBtn.textContent = origSaveLabel;
        }
        toast(err instanceof Error ? err.message : 'Failed to save game.', 'error');
      }
    };
  }

  function normalizeAccountStatusAdmin(rawStatus, email) {
    if (String(email || '').trim().toLowerCase() === 'syndkyaw@gmail.com') return 'active';
    const s = String(rawStatus || '').trim().toLowerCase();
    return s === 'inactive' || s === 'disabled' || s === 'suspended' ? 'inactive' : 'active';
  }

  function normalizeMembershipStatusAdmin(rawStatus) {
    const s = String(rawStatus || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (s === 'active') return 'active';
    if (s === 'pending') return 'pending';
    if (s === 'grace_period' || s === 'grace' || s === 'expiring_soon') return 'grace_period';
    if (s === 'inactive' || s === 'expired') return 'inactive';
    return 'free';
  }

  function getDaysUntilExpiryAdmin(expiresAt) {
    const s = String(expiresAt || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const parts = s.split('-').map(Number);
    const now = new Date();
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const targetUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    return Math.round((targetUtc - todayUtc) / 86400000);
  }

  function evaluateMembershipAdmin(rawStatus, expiresAt) {
    if (window.LinguaAuth && typeof window.LinguaAuth.evaluateMembershipLifecycle === 'function') {
      return window.LinguaAuth.evaluateMembershipLifecycle(rawStatus, expiresAt);
    }
    const base = normalizeMembershipStatusAdmin(rawStatus);
    const days = getDaysUntilExpiryAdmin(expiresAt);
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

  function formatMembershipOptionHint(status, days) {
    if (status === 'grace_period') {
      if (typeof days === 'number') {
        return days === 0 ? 'Grace Period · Ends today' : `Grace Period · ${days}d left`;
      }
      return 'Grace Period · Ending soon';
    }
    if (status === 'inactive') {
      return typeof days === 'number' && days < 0
        ? `Expired ${Math.abs(days)}d ago`
        : 'Expired / Inactive';
    }
    if (status === 'active' && typeof days === 'number') {
      return `${days}d remaining`;
    }
    return '';
  }

  function formatMembershipStatusLabelAdmin(status) {
    const s = normalizeMembershipStatusAdmin(status);
    if (s === 'active') return 'Active';
    if (s === 'pending') return 'Pending';
    if (s === 'grace_period') return 'Grace Period';
    if (s === 'inactive') return 'Inactive (Expired)';
    return 'Free';
  }

  function formatMembershipPlanLabelAdmin(plan) {
    const p = String(plan || 'none').trim().toLowerCase();
    if (p === 'per_lesson') return 'Per Lesson (Full)';
    if (p === 'practice_lesson') return 'Practice Lesson';
    if (p === 'course') return 'Course (Full)';
    if (p === 'practice_course') return 'Practice Course';
    if (p === 'monthly') return 'Monthly All-Access';
    if (p === 'annual') return 'Annual All-Access';
    return 'None';
  }

  function parseRegistrationTimestampMs(val) {
    if (!val) return 0;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (typeof val === 'object') {
      if (typeof val.toDate === 'function') {
        try {
          const d = val.toDate();
          return d && Number.isFinite(d.getTime()) ? d.getTime() : 0;
        } catch (_) {
          return 0;
        }
      }
      if (typeof val.seconds === 'number') {
        return val.seconds * 1000 + Math.round((Number(val.nanoseconds) || 0) / 1e6);
      }
    }
    const ms = Date.parse(String(val).trim());
    return Number.isFinite(ms) ? ms : 0;
  }

  function formatRegistrationDateTimeAdmin(val) {
    const ms = parseRegistrationTimestampMs(val);
    if (!ms) return 'Not recorded';
    try {
      return new Date(ms).toLocaleString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
      });
    } catch (_) {
      return new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
    }
  }

  function formatRegistrationDatePartsAdmin(val) {
    const ms = parseRegistrationTimestampMs(val);
    if (!ms) return null;
    try {
      const d = new Date(ms);
      return {
        date: d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }),
        time: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }),
        full: formatRegistrationDateTimeAdmin(ms)
      };
    } catch (_) {
      const iso = new Date(ms).toISOString();
      return { date: iso.slice(0, 10), time: iso.slice(11, 16), full: iso };
    }
  }

  function pickEarliestRegistrationMsAdmin(u) {
    if (!u || typeof u !== 'object') return 0;
    const ms1 = parseRegistrationTimestampMs(u.registeredAt);
    const ms2 = parseRegistrationTimestampMs(u.createdAt);
    if (ms1 > 0 && ms2 > 0) return Math.min(ms1, ms2);
    return ms1 || ms2 || 0;
  }

  function formatInactivityDurationLabel(minutes) {
    const mins = Math.max(5, Math.min(1440, Math.round(Number(minutes) || 60)));
    if (mins % 60 === 0) {
      const hrs = mins / 60;
      return `${hrs} ${hrs === 1 ? 'hour' : 'hours'} (${mins} min)`;
    }
    if (mins > 60) {
      const hrs = Math.floor(mins / 60);
      const rem = mins % 60;
      return `${hrs}h ${rem}m (${mins} min)`;
    }
    return `${mins} minutes`;
  }

  const ADMIN_TAB_ORDER = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
  const ADMIN_TAB_LABELS = {
    video: 'Video',
    listening: 'Listening',
    reading: 'Reading',
    writing: 'Writing',
    speaking: 'Speaking',
    bonus: 'Bonus'
  };

  function getAdminAllUserProgressMap() {
    if (window.LinguaAuth && typeof window.LinguaAuth.getAdminAllUserProgress === 'function') {
      try {
        const res = window.LinguaAuth.getAdminAllUserProgress();
        if (res && typeof res === 'object') return res;
      } catch (_) {}
    }
    return state.authState?.allProgress && typeof state.authState.allProgress === 'object' ? state.authState.allProgress : {};
  }

  function getAdminUserProgressRecord(user, allProgMap) {
    if (!user || !allProgMap || typeof allProgMap !== 'object') return null;
    const candidates = [user.uid, user.studentUid, user.firestoreUid]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    for (const id of candidates) {
      if (allProgMap[id]) return allProgMap[id];
    }
    const lowerSet = new Set(candidates.map((c) => c.toLowerCase()));
    for (const [k, v] of Object.entries(allProgMap)) {
      if (lowerSet.has(String(k || '').trim().toLowerCase())) return v;
    }
    return null;
  }

  function summarizeUserLessonProgressAdmin(user, allProgMap) {
    const prog = getAdminUserProgressRecord(user, allProgMap);
    const lessonsList = Array.isArray(state.lessonsData?.Lessons) ? state.lessonsData.Lessons : [];
    const lessonLookup = new Map();
    lessonsList.forEach((l) => {
      const id = String(l?.id || l?.lessonId || '').trim();
      if (id) lessonLookup.set(id.toLowerCase(), l);
    });

    if (!prog) {
      return {
        entries: [],
        completedCount: 0,
        activeCount: 0,
        summaryText: 'No activity yet',
        summaryPct: 0,
        summaryBadge: 'is-idle'
      };
    }

    const completedIds = Array.isArray(prog.completedLessonIds) ? prog.completedLessonIds : [];
    const completedSet = new Set(completedIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean));
    const skillMap = prog.skillProgress && typeof prog.skillProgress === 'object' ? prog.skillProgress : {};
    const allLessonKeys = new Set([...completedIds, ...Object.keys(skillMap)]);

    const entries = [];
    allLessonKeys.forEach((rawId) => {
      const cleanId = String(rawId || '').trim();
      if (!cleanId) return;
      const normId = cleanId.toLowerCase();
      const lessonMeta = lessonLookup.get(normId);
      const title = lessonMeta ? String(lessonMeta.title || lessonMeta.id || cleanId).trim() : cleanId;
      const skillEntry = skillMap[cleanId] || skillMap[Object.keys(skillMap).find((k) => k.toLowerCase() === normId) || ''] || null;
      const tp = skillEntry && skillEntry.tabProgress && typeof skillEntry.tabProgress === 'object' ? skillEntry.tabProgress : null;
      const isCompleted = completedSet.has(normId) || Boolean(tp && Number(tp.progressPct) >= 100);

      if (isCompleted) {
        entries.push({
          lessonId: cleanId,
          title,
          isCompleted: true,
          pct: 100,
          tabStatusText: '✓ Completed (All Tabs)',
          updatedAt: String(tp?.updatedAt || '')
        });
        return;
      }

      if (tp) {
        const doneTabs = Array.isArray(tp.completedTabs)
          ? tp.completedTabs.map((t) => String(t || '').trim().toLowerCase()).filter((t) => ADMIN_TAB_ORDER.includes(t))
          : [];
        const lastTab = String(tp.lastCompletedTab || '').trim().toLowerCase() || (doneTabs[doneTabs.length - 1] || '');
        const highestTab = String(tp.highestUnlockedTab || 'video').trim().toLowerCase();
        const pct = Math.max(0, Math.min(99, Math.round(Number(tp.progressPct) || 0)));
        const lastLbl = ADMIN_TAB_LABELS[lastTab] || '';
        const nextLbl = ADMIN_TAB_LABELS[highestTab] || '';
        const tabStatusText = lastLbl
          ? nextLbl && highestTab !== lastTab
            ? `Finished ${lastLbl} · Next: ${nextLbl}`
            : `Finished up to ${lastLbl}`
          : pct > 0 || (highestTab && highestTab !== 'video')
          ? `At ${nextLbl || 'Video'}`
          : 'Started';
        entries.push({
          lessonId: cleanId,
          title,
          isCompleted: false,
          pct,
          tabStatusText,
          updatedAt: String(tp.updatedAt || '')
        });
        return;
      }

      if (skillEntry && typeof skillEntry === 'object') {
        const activeSkills = ['speaking', 'writing', 'reading', 'listening'].filter((sk) => {
          const st = skillEntry[sk];
          return st && (Number(st.attempted) > 0 || Number(st.bestScore) > 0);
        });
        if (activeSkills.length > 0) {
          const furthest = activeSkills[0];
          const idx = Math.max(1, ADMIN_TAB_ORDER.indexOf(furthest));
          const approxPct = Math.min(95, Math.round((idx / 5) * 100));
          entries.push({
            lessonId: cleanId,
            title,
            isCompleted: false,
            pct: approxPct,
            tabStatusText: `In ${ADMIN_TAB_LABELS[furthest] || furthest}`,
            updatedAt: String(skillEntry[furthest]?.updatedAt || '')
          });
        }
      }
    });

    entries.sort((a, b) => {
      if (a.isCompleted !== b.isCompleted) return a.isCompleted ? 1 : -1;
      const cmp = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      if (cmp !== 0) return cmp;
      return a.title.localeCompare(b.title);
    });

    const completedCount = entries.filter((e) => e.isCompleted).length;
    const inProgress = entries.filter((e) => !e.isCompleted);
    if (entries.length === 0) {
      return {
        entries,
        completedCount: 0,
        activeCount: 0,
        summaryText: 'No activity yet',
        summaryPct: 0,
        summaryBadge: 'is-idle'
      };
    }
    if (inProgress.length > 0) {
      const latest = inProgress[0];
      const prefix = completedCount > 0 ? `${completedCount} done · ` : '';
      return {
        entries,
        completedCount,
        activeCount: inProgress.length,
        summaryText: `${prefix}${latest.title}: ${latest.tabStatusText}`,
        summaryPct: latest.pct,
        summaryBadge: 'is-active'
      };
    }
    return {
      entries,
      completedCount,
      activeCount: 0,
      summaryText: `✓ ${completedCount} lesson${completedCount === 1 ? '' : 's'} completed`,
      summaryPct: 100,
      summaryBadge: 'is-done'
    };
  }

  function openUserDetailModal(user, viewportRef = null) {
    if (!user) return;
    const liveUsers = window.LinguaAuth?.getState?.().allUsers || state.authState?.allUsers || [];
    user = liveUsers.find((x) => x && x.uid === user.uid) || user;
    // Mark newly registered user as reviewed when Admin opens View / Edit (profile review only; never modifies Membership)
    if (user.isNewUser === true && window.LinguaAuth && typeof window.LinguaAuth.markUserReviewedAdmin === 'function') {
      void window.LinguaAuth.markUserReviewedAdmin(user.uid).catch(() => {});
    }
    const myUid = String(state.authState?.user?.uid || '');
    const userEmailLower = String(user.email || '').trim().toLowerCase();
    const isProtectedAdmin = userEmailLower === 'syndkyaw@gmail.com' || (myUid && user.uid === myUid);
    const curRole = user.role === 'admin' || userEmailLower === 'syndkyaw@gmail.com'
      ? 'admin'
      : user.role === 'teacher'
      ? 'teacher'
      : 'student';
    const curAccStatus = normalizeAccountStatusAdmin(user.accountStatus, userEmailLower);
    const registeredFormatted = formatRegistrationDateTimeAdmin(pickEarliestRegistrationMsAdmin(user));
    const userProgSummary = summarizeUserLessonProgressAdmin(user, getAdminAllUserProgressMap());

    openModal(`
      <div class="admin-panel-head" style="margin-bottom:14px;">
        <div>
          <h2>User Profile · ${escapeHTML(user.username || user.email)}</h2>
          <p>View and edit profile information, user type, and account sign-in status. Click <strong>Membership</strong> in Actions to manage plan, expiry, or unlocked lessons.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="udCloseBtn">✕</button>
      </div>

      <form id="userDetailForm">
        <div class="admin-grid-2">
          <div class="admin-field">
            <label for="udUsername">Username *</label>
            <input type="text" class="admin-input" id="udUsername" value="${escapeHTML(user.username || '')}" required />
          </div>
          <div class="admin-field">
            <label for="udEmail">Email Address *</label>
            <input type="email" class="admin-input" id="udEmail" value="${escapeHTML(user.email || '')}" ${isProtectedAdmin && userEmailLower === 'syndkyaw@gmail.com' ? 'readonly' : ''} required />
          </div>
          <div class="admin-field">
            <label for="udPhone">Phone Number</label>
            <input type="text" class="admin-input" id="udPhone" value="${escapeHTML(user.phoneNumber || '')}" />
          </div>
          <div class="admin-field">
            <label for="udDob">Date of Birth</label>
            <input type="date" class="admin-input" id="udDob" value="${escapeHTML(user.dob || '')}" />
          </div>
          <div class="admin-field">
            <label for="udRole">User Type</label>
            <select class="admin-select" id="udRole" ${isProtectedAdmin ? 'disabled title="Primary Admin or active self admin role cannot be demoted"' : ''}>
              <option value="student" ${curRole === 'student' ? 'selected' : ''}>Student (Public + Lessons)</option>
              <option value="teacher" ${curRole === 'teacher' ? 'selected' : ''}>Teacher (+ Teacher Portal)</option>
              <option value="admin" ${curRole === 'admin' ? 'selected' : ''}>Admin (+ Teacher &amp; Admin Portals)</option>
            </select>
          </div>
          <div class="admin-field">
            <label for="udAccountStatus">User Status</label>
            <select class="admin-select" id="udAccountStatus" ${isProtectedAdmin ? 'disabled title="Primary Admin or your own account cannot be set to Inactive"' : ''}>
              <option value="active" ${curAccStatus === 'active' ? 'selected' : ''}>Active (Sign-In Allowed)</option>
              <option value="inactive" ${curAccStatus === 'inactive' ? 'selected' : ''}>Inactive (Blocked)</option>
            </select>
          </div>
          <div class="admin-field" style="grid-column:1 / -1;">
            <label for="udCreatedAt">Registered Date &amp; Time</label>
            <input type="text" class="admin-input admin-input-readonly" id="udCreatedAt" value="${escapeHTML(registeredFormatted)}" readonly />
          </div>
        </div>

        <div class="admin-user-progress-panel">
          <div class="admin-user-progress-panel-head">
            <strong>Lesson Progress &amp; Tab Trace</strong>
            <span>${userProgSummary.completedCount} completed · ${userProgSummary.activeCount} in progress</span>
          </div>
          ${
            userProgSummary.entries.length === 0
              ? '<p class="admin-user-progress-empty">No lesson activity recorded yet for this account.</p>'
              : `<div class="admin-user-progress-list">
                  ${userProgSummary.entries
                    .map(
                      (item) => `
                    <div class="admin-user-progress-row">
                      <div class="admin-user-progress-row-top">
                        <span class="admin-user-progress-lesson">${escapeHTML(item.title)}</span>
                        <span class="admin-user-progress-pct ${item.isCompleted ? 'is-done' : 'is-active'}">${item.pct}%</span>
                      </div>
                      <div class="admin-user-progress-status">${escapeHTML(item.tabStatusText)}</div>
                      <div class="admin-user-progress-bar">
                        <div class="admin-user-progress-fill ${item.isCompleted ? 'is-done' : 'is-active'}" style="width:${item.pct}%;"></div>
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                </div>`
          }
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:16px; border-top:1px solid #e2e8f0; padding-top:14px;">
          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="udResetPwBtn">🔑 Reset Temporary Password</button>
          <div style="display:flex; gap:10px;">
            <button type="button" class="admin-btn admin-btn-secondary" id="udCancelBtn">Cancel</button>
            <button type="submit" class="admin-btn admin-btn-primary" id="udSaveBtn">Save Changes</button>
          </div>
        </div>
      </form>
    `);

    document.getElementById('udCloseBtn').onclick = requestCloseModal;
    document.getElementById('udCancelBtn').onclick = requestCloseModal;

    document.getElementById('udResetPwBtn').onclick = () => {
      closeModal();
      const resetBtn = document.querySelector(`[data-u-resetpw="${CSS.escape(user.uid)}"]`);
      if (resetBtn) resetBtn.click();
    };

    document.getElementById('userDetailForm').onsubmit = async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('udSaveBtn');
      const payload = {
        username: document.getElementById('udUsername').value.trim(),
        email: document.getElementById('udEmail').value.trim().toLowerCase(),
        phoneNumber: document.getElementById('udPhone').value.trim(),
        dob: document.getElementById('udDob').value.trim(),
        role: isProtectedAdmin ? curRole : document.getElementById('udRole').value,
        accountStatus: isProtectedAdmin ? 'active' : document.getElementById('udAccountStatus').value
      };
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
      }
      try {
        const res = await window.LinguaAuth.adminUpdateUserDetails(user.uid, payload);
        resetModalDirtyGuard();
        closeModal();
        if (viewportRef && state.activeTab === 'users') {
          renderUsersTab(viewportRef);
        }
        const suffix = res?._githubSynced
          ? ' (synced to GitHub & Excel)'
          : res?._firestoreSynced
          ? ' (synced to Cloud Queue — Export users.xlsx for GitHub)'
          : ' (saved locally — Export users.xlsx for GitHub)';
        toast(`Updated profile for "${payload.username || payload.email}"${suffix}.`);
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to update user profile.', 'error');
      } finally {
        if (saveBtn && document.body.contains(saveBtn)) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Changes';
        }
      }
    };
  }

  function openUserMembershipModal(user, viewportRef = null) {
    if (!user) return;
    const liveUsers = window.LinguaAuth?.getState?.().allUsers || state.authState?.allUsers || [];
    user = liveUsers.find((x) => x && x.uid === user.uid) || user;
    const normLessonKey = (val) => String(val || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-').toLowerCase();
    const unlocked = new Set((user.subscribedLessonIds || []).map(normLessonKey));
    const unlockedCourses = new Set((user.subscribedCourses || []).map((c) => courseSlug(c)));
    const practiceLessons = new Set((user.practiceLessonIds || []).map(normLessonKey));
    const practiceCourses = new Set((user.practiceCourses || []).map((c) => courseSlug(c)));
    const allLessons = state.lessonsData.Lessons || [];
    const activeLessonKeys = new Set(allLessons.map((l) => normLessonKey(l.id || l.lessonId)));
    const staleCount = [...(user.subscribedLessonIds || []), ...(user.practiceLessonIds || [])].filter(
      (id) => id && !activeLessonKeys.has(normLessonKey(id))
    ).length;
    const coursesList = getAdminCoursesList();
    const curMemStatus = evaluateMembershipAdmin(user.membershipStatus, user.membershipExpiresAt).status;
    const curPlan = String(user.membershipPlan || 'none').trim() || 'none';
    const curExpiry = String(user.membershipExpiresAt || '').trim();

    openModal(`
      <div class="admin-panel-head" style="margin-bottom:12px;">
        <div>
          <h2>Membership &amp; Unlocked Access · ${escapeHTML(user.username || user.email)}</h2>
          <p>Update membership status, plan, expiration date, and full or practice-only unlocked courses and lessons.</p>
        </div>
        <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="umCloseBtn">✕</button>
      </div>
      ${
        staleCount > 0
          ? `<div class="admin-backend-status is-info" style="margin-bottom:12px;">${staleCount} deleted lesson reference(s) found on this profile will be cleaned automatically when you click Save Membership.</div>`
          : ''
      }

      <form id="userMembershipForm">
        <div class="admin-grid-2" style="margin-bottom:14px;">
          <div class="admin-field">
            <label for="umStatus">Membership Status</label>
            <select class="admin-select" id="umStatus">
              <option value="free" ${curMemStatus === 'free' ? 'selected' : ''}>Free</option>
              <option value="pending" ${curMemStatus === 'pending' ? 'selected' : ''}>Pending</option>
              <option value="active" ${curMemStatus === 'active' ? 'selected' : ''}>Active</option>
              <option value="grace_period" ${curMemStatus === 'grace_period' ? 'selected' : ''}>Grace Period (Ending Soon)</option>
              <option value="inactive" ${curMemStatus === 'inactive' ? 'selected' : ''}>Inactive (Expired)</option>
            </select>
          </div>
          <div class="admin-field">
            <label for="umPlan">Membership Plan</label>
            <select class="admin-select" id="umPlan">
              <option value="none" ${curPlan === 'none' ? 'selected' : ''}>none</option>
              <option value="per_lesson" ${curPlan === 'per_lesson' ? 'selected' : ''}>per_lesson (Full Lesson Pass)</option>
              <option value="practice_lesson" ${curPlan === 'practice_lesson' ? 'selected' : ''}>practice_lesson (Practice Only · Lesson)</option>
              <option value="course" ${curPlan === 'course' ? 'selected' : ''}>course (Full Course Pass)</option>
              <option value="practice_course" ${curPlan === 'practice_course' ? 'selected' : ''}>practice_course (Practice Only · Course)</option>
              <option value="monthly" ${curPlan === 'monthly' ? 'selected' : ''}>monthly (Monthly All-Access)</option>
              <option value="annual" ${curPlan === 'annual' ? 'selected' : ''}>annual (Annual All-Access)</option>
            </select>
          </div>
          <div class="admin-field" style="grid-column: 1 / -1;">
            <label for="umExpiry">Membership Expiry Date</label>
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
              <input type="date" class="admin-input" id="umExpiry" style="flex:1 1 200px; max-width:260px;" value="${escapeHTML(curExpiry)}" />
              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="umClearExpiryBtn">Clear Date</button>
            </div>
            <small id="umExpiryHint" style="color:#64748b; font-size:0.76rem; display:block; margin-top:4px;"></small>
          </div>
        </div>

        <strong style="display:block; font-size:0.84rem; margin-bottom:6px;">Full Course Pass (Video + Practice)</strong>
        <div class="admin-featured-checklist" style="margin-bottom:12px;">
          ${coursesList
            .map(
              (cName) => `
            <label class="admin-featured-item">
              <input type="checkbox" name="ulCourse" value="${escapeHTML(cName)}" ${
                unlockedCourses.has(courseSlug(cName)) ? 'checked' : ''
              } />
              <span>${escapeHTML(cName)}</span>
            </label>
          `
            )
            .join('')}
        </div>

        <strong style="display:block; font-size:0.84rem; margin-bottom:6px;">Practice-Only Courses (Exercises, Writing &amp; Pronunciation · No Video)</strong>
        <div class="admin-featured-checklist" style="margin-bottom:14px;">
          ${coursesList
            .map((cName) => {
              const cEx = getCourseExerciseCountAdmin(cName);
              const cPrac = getCoursePracticePriceAdmin(cName);
              return `
            <label class="admin-featured-item">
              <input type="checkbox" name="ulPracticeCourse" value="${escapeHTML(cName)}" ${
                practiceCourses.has(courseSlug(cName)) ? 'checked' : ''
              } />
              <span>${escapeHTML(cName)} (${cEx > 0 ? `${cPrac.toLocaleString()} Kyat` : 'No exercises'})</span>
            </label>
          `;
            })
            .join('')}
        </div>

        <strong style="display:block; font-size:0.84rem; margin-bottom:6px;">Individual Unlocked Lessons · Full Access (Video + Practice)</strong>
        <div class="admin-featured-checklist" style="max-height:170px; overflow-y:auto; margin-bottom:14px;">
          ${allLessons
            .map(
              (l) => `
            <label class="admin-featured-item">
              <input type="checkbox" name="ulLesson" value="${escapeHTML(l.id)}" ${unlocked.has(normLessonKey(l.id)) ? 'checked' : ''} />
              <span>${escapeHTML(l.title || l.id)} (${escapeHTML(getLessonCourse(l))})</span>
            </label>
          `
            )
            .join('')}
        </div>

        <strong style="display:block; font-size:0.84rem; margin-bottom:6px;">Individual Unlocked Lessons · Practice Only (No Video)</strong>
        <div class="admin-featured-checklist" style="max-height:170px; overflow-y:auto;">
          ${allLessons
            .map((l) => {
              const exCnt = getLessonExerciseCountAdmin(l.id);
              const lp = window.LinguaAuth
                ? window.LinguaAuth.getLessonPricing({ ...l, course: getLessonCourse(l), exerciseCount: exCnt })
                : { practicePrice: getCoursePracticePriceAdmin(getLessonCourse(l)) };
              return `
            <label class="admin-featured-item">
              <input type="checkbox" name="ulPracticeLesson" value="${escapeHTML(l.id)}" ${
                practiceLessons.has(normLessonKey(l.id)) ? 'checked' : ''
              } />
              <span>${escapeHTML(l.title || l.id)} (${escapeHTML(getLessonCourse(l))} · ${
                exCnt > 0 ? `${Number(lp.practicePrice || 55000).toLocaleString()} Kyat` : '0 exercises'
              })</span>
            </label>
          `;
            })
            .join('')}
        </div>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px; border-top:1px solid #e2e8f0; padding-top:14px;">
          <button type="button" class="admin-btn admin-btn-secondary" id="umCancelBtn">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="umSaveBtn">Save Membership</button>
        </div>
      </form>
    `);

    const statusEl = document.getElementById('umStatus');
    const planEl = document.getElementById('umPlan');
    const expiryEl = document.getElementById('umExpiry');
    const hintEl = document.getElementById('umExpiryHint');
    const clearBtn = document.getElementById('umClearExpiryBtn');
    const saveBtn = document.getElementById('umSaveBtn');

    let manualStatusTouched = false;
    let manualPlanTouched = false;

    const refreshExpiryHint = () => {
      if (!hintEl || !statusEl || !expiryEl) return;
      const evalRes = evaluateMembershipAdmin(statusEl.value, expiryEl.value.trim());
      const hintText = formatMembershipOptionHint(evalRes.status, evalRes.daysRemaining);
      hintEl.textContent = hintText
        ? `${hintText} · Active memberships auto-enter Grace Period within 3 days of expiry.`
        : 'Active memberships auto-enter Grace Period within 3 days of expiry and Inactive after expiry.';
    };
    refreshExpiryHint();

    if (statusEl) {
      statusEl.onchange = () => {
        manualStatusTouched = true;
        refreshExpiryHint();
      };
    }
    if (planEl) {
      planEl.onchange = () => {
        manualPlanTouched = true;
      };
    }
    if (expiryEl) {
      expiryEl.onchange = refreshExpiryHint;
    }
    if (clearBtn && expiryEl) {
      clearBtn.onclick = () => {
        expiryEl.value = '';
        refreshExpiryHint();
      };
    }

    document.querySelectorAll('input[name="ulCourse"], input[name="ulPracticeCourse"], input[name="ulLesson"], input[name="ulPracticeLesson"]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const checkedCourses = document.querySelectorAll('input[name="ulCourse"]:checked').length;
        const checkedPracCourses = document.querySelectorAll('input[name="ulPracticeCourse"]:checked').length;
        const checkedLessons = document.querySelectorAll('input[name="ulLesson"]:checked').length;
        const checkedPracLessons = document.querySelectorAll('input[name="ulPracticeLesson"]:checked').length;
        const hasAny = checkedCourses + checkedPracCourses + checkedLessons + checkedPracLessons > 0;
        if (hasAny) {
          if (statusEl && !manualStatusTouched && statusEl.value === 'free') {
            statusEl.value = 'active';
            refreshExpiryHint();
          }
          if (planEl && !manualPlanTouched && planEl.value === 'none') {
            planEl.value = checkedCourses
              ? 'course'
              : checkedPracCourses
              ? 'practice_course'
              : checkedLessons
              ? 'per_lesson'
              : 'practice_lesson';
          }
        }
      });
    });

    document.getElementById('umCloseBtn').onclick = requestCloseModal;
    document.getElementById('umCancelBtn').onclick = requestCloseModal;

    document.getElementById('userMembershipForm').onsubmit = async (e) => {
      e.preventDefault();
      const checkedIds = Array.from(document.querySelectorAll('input[name="ulLesson"]:checked'))
        .map((c) => c.value)
        .filter((id) => activeLessonKeys.has(normLessonKey(id)));
      const checkedCourses = Array.from(document.querySelectorAll('input[name="ulCourse"]:checked')).map((c) => c.value);
      const checkedPracticeIds = Array.from(document.querySelectorAll('input[name="ulPracticeLesson"]:checked'))
        .map((c) => c.value)
        .filter((id) => activeLessonKeys.has(normLessonKey(id)));
      const checkedPracticeCourses = Array.from(document.querySelectorAll('input[name="ulPracticeCourse"]:checked')).map((c) => c.value);

      const finalStatus = statusEl ? statusEl.value : 'free';
      const finalPlan = planEl ? planEl.value : 'none';
      const finalExpiry = expiryEl ? expiryEl.value.trim() : '';

      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
      }
      try {
        const res = await window.LinguaAuth.updateUserMembershipAdmin(user.uid, {
          membershipStatus: finalStatus,
          membershipPlan: finalPlan,
          membershipExpiresAt: finalExpiry,
          subscribedLessonIds: checkedIds,
          subscribedCourses: checkedCourses,
          practiceLessonIds: checkedPracticeIds,
          practiceCourses: checkedPracticeCourses
        });
        resetModalDirtyGuard();
        closeModal();
        if (viewportRef && state.activeTab === 'users') {
          renderUsersTab(viewportRef);
        }
        const syncTag = res?._githubSynced
          ? ' (synced to GitHub & Excel)'
          : res?._firestoreSynced
          ? ' (Cloud Queue updated — Export users.xlsx for GitHub)'
          : ' (saved locally — Export users.xlsx for GitHub)';
        toast(
          `Saved membership (${formatMembershipStatusLabelAdmin(finalStatus)} · ${formatMembershipPlanLabelAdmin(
            finalPlan
          )})${syncTag}.`
        );
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to save membership.', 'error');
      } finally {
        if (saveBtn && document.body.contains(saveBtn)) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Membership';
        }
      }
    };
  }

  // --- Tab 6: Users & Memberships ---
  let lastAdminQueueAutoPullAt = 0;

  function renderUsersTab(viewport) {
    const authState = state.authState || { allRequests: [], allUsers: [] };
    const requests = authState.allRequests || [];
    const pendingReqs = requests.filter((r) => r.status === 'pending');
    const users = authState.allUsers || [];
    const allProgMap = getAdminAllUserProgressMap();
    const q = state.filters.userSearch.toLowerCase();
    const roleFilter = state.filters.userRole || 'all';
    const accFilter = state.filters.userAccountStatus || 'active';
    const memFilter = state.filters.userMembershipStatus || 'all';
    const filteredUsers = users.filter((u) => {
      const emailLower = String(u.email || '').trim().toLowerCase();
      const uRole = u.role === 'admin' || emailLower === 'syndkyaw@gmail.com' ? 'admin' : u.role === 'teacher' ? 'teacher' : 'student';
      const uAcc = normalizeAccountStatusAdmin(u.accountStatus, emailLower);
      const uMem = evaluateMembershipAdmin(u.membershipStatus, u.membershipExpiresAt).status;
      if (roleFilter !== 'all' && uRole !== roleFilter) return false;
      if (accFilter !== 'all' && uAcc !== accFilter) return false;
      if (memFilter !== 'all' && uMem !== memFilter) return false;
      return (
        !q ||
        String(u.username || '').toLowerCase().includes(q) ||
        emailLower.includes(q) ||
        String(u.phoneNumber || '').toLowerCase().includes(q)
      );
    }).sort((a, b) => {
      const tsB = pickEarliestRegistrationMsAdmin(b);
      const tsA = pickEarliestRegistrationMsAdmin(a);
      if (tsB !== tsA) return tsB - tsA;
      const updB = parseRegistrationTimestampMs(b.updatedAt);
      const updA = parseRegistrationTimestampMs(a.updatedAt);
      if (updB !== updA) return updB - updA;
      return String(a.username || a.email || '').localeCompare(String(b.username || b.email || ''));
    });

    const activeSiteConfig =
      (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === 'function'
        ? window.LinguaAuth.getSiteConfig()
        : null) ||
      state.siteConfig ||
      {};
    const currentInactivityMinutes = Math.max(
      5,
      Math.min(1440, Math.round(Number(activeSiteConfig.inactivityTimeoutMinutes) || 60))
    );

    const cloudQueueReady = Boolean(
      window.LinguaAuth &&
        typeof window.LinguaAuth.isFirestoreAdminReady === 'function' &&
        window.LinguaAuth.isFirestoreAdminReady()
    );

    const nowMs = Date.now();
    if (
      cloudQueueReady &&
      window.LinguaAuth &&
      typeof window.LinguaAuth.pullFirestoreRequestsAndUsersForAdmin === 'function' &&
      nowMs - lastAdminQueueAutoPullAt > 20000
    ) {
      lastAdminQueueAutoPullAt = nowMs;
      void window.LinguaAuth.pullFirestoreRequestsAndUsersForAdmin({ force: false }).catch(() => {});
    }

    const excelSummary = authState.excelSummary || {
      baseUsersCount: 0,
      overlayDeltaCount: 0,
      totalMergedUsers: users.length,
      workbookLoaded: false
    };

    viewport.innerHTML = `
      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>Users Excel Workbook (<code>data/users.xlsx</code>)</h2>
            <p>
              All sign-ins verify email &amp; password against <code>data/users.xlsx</code> merged with browser registrations.
              Export <code>users.xlsx</code> after approving members or registering learners and replace <code>data/users.xlsx</code> in your repository to share across all devices.
            </p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            <button type="button" class="admin-btn admin-btn-primary btn-sm" id="btnAddStudentAccount">+ Add User / Teacher</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnVerifyAdminGoogle">Verify Admin with Google</button>
            <button type="button" class="admin-btn admin-btn-primary btn-sm" id="btnSyncUsersToDb">Sync Local → DB &amp; Excel</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnRefreshUsersDb">Refresh DB &amp; Queue</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnExportUsersXlsx">Export users.xlsx</button>
            <label class="admin-btn admin-btn-secondary admin-btn-sm" style="margin:0; cursor:pointer;">
              <span>Import users.xlsx</span>
              <input type="file" id="inputImportUsersXlsx" accept=".xlsx,.xls" hidden />
            </label>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnReloadRepoUsersXlsx">Reload Repo File</button>
          </div>
        </div>
        <div class="admin-backend-status ${cloudQueueReady ? 'is-success' : 'is-info'}" style="margin-top:0;">
          Synced Users: <strong>${excelSummary.totalMergedUsers}</strong>
          · DB / <code>data/users.xlsx</code> Rows: <strong>${excelSummary.baseUsersCount}</strong>
          · Pending Local Accounts: <strong>${excelSummary.overlayDeltaCount}</strong>
          · Cloud Queue (No-VPN): <strong>${
            cloudQueueReady
              ? 'Ready ✓'
              : 'Not Verified (click Verify Admin with Google once)'
          }</strong>
        </div>
      </div>

      <div class="admin-panel-card admin-inactivity-card">
        <div class="admin-panel-head" style="margin-bottom:10px;">
          <div>
            <h2>Session Inactivity Auto-Logout (Student &amp; Teacher)</h2>
            <p>
              Automatically signs out inactive <strong>Student</strong> and <strong>Teacher</strong> accounts after the configured period so they must sign in again to continue lessons or the Teacher Portal.
              <strong>Admin accounts are exempt</strong>, and active lesson video playback counts as activity.
            </p>
          </div>
          <span class="admin-inactivity-pill" id="inactivityCurrentBadge">Current: ${escapeHTML(
            formatInactivityDurationLabel(currentInactivityMinutes)
          )}</span>
        </div>
        <div class="admin-inactivity-controls">
          <div class="admin-inactivity-presets" role="group" aria-label="Quick timeout presets">
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm ${currentInactivityMinutes === 15 ? 'is-selected-preset' : ''}" data-inactivity-preset="15">15 min</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm ${currentInactivityMinutes === 30 ? 'is-selected-preset' : ''}" data-inactivity-preset="30">30 min</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm ${currentInactivityMinutes === 60 ? 'is-selected-preset' : ''}" data-inactivity-preset="60">1 hour (60m)</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm ${currentInactivityMinutes === 120 ? 'is-selected-preset' : ''}" data-inactivity-preset="120">2 hours (120m)</button>
          </div>
          <div class="admin-inactivity-input-row">
            <label for="adminInactivityMinutesInput" class="admin-inactivity-label">Inactive Time Period (minutes):</label>
            <input
              type="number"
              class="admin-input admin-inactivity-number"
              id="adminInactivityMinutesInput"
              min="5"
              max="1440"
              step="1"
              value="${currentInactivityMinutes}"
            />
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnSaveInactivityTimeout">Save Timeout</button>
          </div>
        </div>
      </div>

      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>Pending QR Payment Subscription Requests (${pendingReqs.length})</h2>
            <p>Approve verified Telegram/Email QR payments (Kyat) to unlock single-lesson or full-course access via GitHub, Excel, and Cloud Queue.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnPullCloudQueue">Pull Cloud Queue</button>
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnImportReqCode">+ Import Request Code</button>
          </div>
        </div>

        ${
          pendingReqs.length === 0
            ? `<p style="font-size:0.86rem; color:#64748b; margin:0;">No pending subscription requests right now.${
                cloudQueueReady
                  ? ''
                  : ' Click "Verify Admin with Google" above to pull requests sent by non-VPN students, or click "+ Import Request Code".'
              }</p>`
            : `<div class="admin-table-wrap">
                <table class="admin-table">
                  <thead>
                    <tr>
                      <th>Learner</th>
                      <th>Requested Plan</th>
                      <th>Contact Channel &amp; Source</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${pendingReqs
                      .map((r) => {
                        const viaLabel =
                          r.deliveredVia === 'firestore'
                            ? 'Cloud Queue (No-VPN)'
                            : r.deliveredVia === 'local' || r._pendingServerSync
                            ? 'Local / Imported Code'
                            : 'GitHub & Excel';
                        return `
                      <tr>
                        <td>
                          <strong>${escapeHTML(r.username || 'Learner')}</strong>
                          <div style="font-size:0.78rem; color:#64748b;">${escapeHTML(r.userEmail || '')}${
                          r.userPhone ? ` · ${escapeHTML(r.userPhone)}` : ''
                        }</div>
                        </td>
                        <td>
                          <strong>${escapeHTML(r.lessonTitle || r.planType)}</strong>
                          <div style="font-size:0.78rem; color:#64748b;">${escapeHTML(r.amountLabel || '')}</div>
                        </td>
                        <td>
                          ${escapeHTML((r.contactChannel || 'viber').toUpperCase())}: ${escapeHTML(r.contactHandle || '')}
                          <div style="font-size:0.75rem; color:#475569; margin-top:2px;">Source: <strong>${viaLabel}</strong></div>
                          ${r.note ? `<div style="font-size:0.78rem; color:#64748b;">"${escapeHTML(r.note)}"</div>` : ''}
                        </td>
                        <td>
                          <div style="display:flex; gap:6px; flex-wrap:wrap;">
                            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-adm-approve="${escapeHTML(
                              r.requestId
                            )}">Approve &amp; Activate</button>
                            <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-adm-reject="${escapeHTML(
                              r.requestId
                            )}">Reject</button>
                          </div>
                        </td>
                      </tr>
                    `;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>`
        }
      </div>

      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>Registered Learner Accounts &amp; Memberships (<span style="font-variant-numeric:tabular-nums;">${filteredUsers.length} of ${users.length}</span>)</h2>
            <p>Read-only overview of user profiles, roles, statuses, membership details, and unlocked lessons. Click <strong>View / Edit</strong> or <strong>Membership</strong> in Actions to update.</p>
          </div>
        </div>

        <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:14px; align-items:center;">
          <input type="search" class="admin-input" id="userSearchInput" style="flex:1 1 240px; max-width:340px;" value="${escapeHTML(
            state.filters.userSearch
          )}" placeholder="Search username, email, or phone…" />
          <select class="admin-select" id="userRoleFilter" style="width:auto; min-width:140px;" aria-label="Filter by User Type">
            <option value="all" ${roleFilter === 'all' ? 'selected' : ''}>All User Types</option>
            <option value="student" ${roleFilter === 'student' ? 'selected' : ''}>Student</option>
            <option value="teacher" ${roleFilter === 'teacher' ? 'selected' : ''}>Teacher</option>
            <option value="admin" ${roleFilter === 'admin' ? 'selected' : ''}>Admin</option>
          </select>
          <select class="admin-select" id="userAccountStatusFilter" style="width:auto; min-width:145px;" aria-label="Filter by User Status">
            <option value="all" ${accFilter === 'all' ? 'selected' : ''}>All User Status</option>
            <option value="active" ${accFilter === 'active' ? 'selected' : ''}>Active</option>
            <option value="inactive" ${accFilter === 'inactive' ? 'selected' : ''}>Inactive</option>
          </select>
          <select class="admin-select" id="userMembershipFilter" style="width:auto; min-width:170px;" aria-label="Filter by Membership Status">
            <option value="all" ${memFilter === 'all' ? 'selected' : ''}>All Memberships</option>
            <option value="free" ${memFilter === 'free' ? 'selected' : ''}>Free</option>
            <option value="pending" ${memFilter === 'pending' ? 'selected' : ''}>Pending</option>
            <option value="active" ${memFilter === 'active' ? 'selected' : ''}>Active</option>
            <option value="grace_period" ${memFilter === 'grace_period' ? 'selected' : ''}>Grace Period</option>
            <option value="inactive" ${memFilter === 'inactive' ? 'selected' : ''}>Inactive (Expired)</option>
          </select>
        </div>

        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Registered</th>
                <th>Membership</th>
                <th>Plan</th>
                <th>Expiry Date</th>
                <th>Unlocked Lessons</th>
                <th>Lesson Progress</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                filteredUsers.length
                  ? filteredUsers
                      .map((u) => {
                        const activeKeySet = new Set(
                          (state.lessonsData.Lessons || [])
                            .map((l) => String(l?.id || l?.lessonId || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-').toLowerCase())
                            .filter(Boolean)
                        );
                        const filterActiveArr = (arr) => {
                          if (!Array.isArray(arr)) return [];
                          if (!state.loadedOnce) return arr;
                          return arr.filter((id) => activeKeySet.has(String(id || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-').toLowerCase()));
                        };
                        const unlockedCount = filterActiveArr(u.subscribedLessonIds).length;
                        const unlockedCoursesCount = Array.isArray(u.subscribedCourses) ? u.subscribedCourses.length : 0;
                        const pracCount = filterActiveArr(u.practiceLessonIds).length;
                        const pracCoursesCount = Array.isArray(u.practiceCourses) ? u.practiceCourses.length : 0;
                        const uEmailLower = String(u.email || '').trim().toLowerCase();
                        const uRole = u.role === 'admin' || uEmailLower === 'syndkyaw@gmail.com' ? 'admin' : u.role === 'teacher' ? 'teacher' : 'student';
                        const uRoleLabel = uRole === 'admin' ? 'Admin' : uRole === 'teacher' ? 'Teacher' : 'Student';
                        const uAccStatus = normalizeAccountStatusAdmin(u.accountStatus, uEmailLower);
                        const memLife = evaluateMembershipAdmin(u.membershipStatus, u.membershipExpiresAt);
                        const uMemStatus = memLife.status;
                        const memHint = formatMembershipOptionHint(uMemStatus, memLife.daysRemaining);
                        const tempTag = u.mustChangePassword ? ' · Temp PW active' : '';
                        const regParts = formatRegistrationDatePartsAdmin(pickEarliestRegistrationMsAdmin(u));
                        const isNewFlag = u.isNewUser === true;
                        const uProg = summarizeUserLessonProgressAdmin(u, allProgMap);
                        return `
                        <tr class="${uAccStatus === 'inactive' ? 'admin-row-inactive' : ''}${isNewFlag ? ' admin-row-new-user' : ''}">
                          <td>
                            <div class="admin-user-name-row">
                              <strong>${escapeHTML(u.username || 'Learner')}</strong>
                              <span class="admin-role-inline admin-role-${escapeHTML(uRole)}">${escapeHTML(uRoleLabel)}</span>
                              ${isNewFlag ? '<span class="admin-user-new-badge" title="Newly registered — click View / Edit to clear">New</span>' : ''}
                            </div>
                            <div style="font-size:0.78rem; color:#64748b;">${escapeHTML(u.email || '')}${
                          u.phoneNumber ? ` · ${escapeHTML(u.phoneNumber)}` : ''
                        }${escapeHTML(tempTag)}</div>
                          </td>
                          <td class="admin-registered-cell" title="${escapeHTML(regParts ? regParts.full : 'Not recorded')}">
                            ${
                              regParts
                                ? `<div class="admin-reg-date">${escapeHTML(regParts.date)}</div><div class="admin-reg-time">${escapeHTML(regParts.time)}</div>`
                                : '<span class="admin-muted-dash">—</span>'
                            }
                          </td>
                          <td>
                            <span class="admin-mem-pill is-${escapeHTML(uMemStatus)}">${escapeHTML(
                          formatMembershipStatusLabelAdmin(uMemStatus)
                        )}</span>
                            ${memHint ? `<div class="admin-expiry-hint is-${escapeHTML(uMemStatus)}">${escapeHTML(memHint)}</div>` : ''}
                          </td>
                          <td>
                            <span class="admin-plan-chip">${escapeHTML(formatMembershipPlanLabelAdmin(u.membershipPlan))}</span>
                          </td>
                          <td>
                            ${
                              u.membershipExpiresAt
                                ? `<span class="admin-date-read">${escapeHTML(u.membershipExpiresAt)}</span>`
                                : '<span class="admin-muted-dash">—</span>'
                            }
                          </td>
                          <td>
                            <div class="admin-unlocked-summary">
                              Full: C(${unlockedCoursesCount}) L(${unlockedCount})<br />
                              Practice: C(${pracCoursesCount}) L(${pracCount})
                            </div>
                          </td>
                          <td>
                            <div class="admin-user-progress-cell">
                              <div class="admin-user-progress-cell-top">
                                <span class="admin-user-progress-pill ${escapeHTML(uProg.summaryBadge)}">${escapeHTML(uProg.summaryText)}</span>
                                ${uProg.entries.length > 0 ? `<span class="admin-user-progress-pct-sm">${uProg.summaryPct}%</span>` : ''}
                              </div>
                              ${
                                uProg.entries.length > 0
                                  ? `<div class="admin-user-progress-bar-sm"><div class="admin-user-progress-fill-sm ${escapeHTML(uProg.summaryBadge)}" style="width:${uProg.summaryPct}%;"></div></div>`
                                  : ''
                              }
                            </div>
                          </td>
                          <td>
                            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-u-edit="${escapeHTML(
                                u.uid
                              )}">View / Edit</button>
                              <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-u-membership="${escapeHTML(
                                u.uid
                              )}">Membership</button>
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-u-resetpw="${escapeHTML(
                                u.uid
                              )}">Reset PW</button>
                            </div>
                          </td>
                        </tr>
                      `;
                      })
                      .join('')
                  : `<tr><td colspan="8" style="text-align:center; color:#64748b; padding:24px;">No registered users match your current filters.${
                      accFilter !== 'all' || roleFilter !== 'all' || memFilter !== 'all' || q
                        ? ` <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnResetUserFilters" style="margin-left:8px;">Show All Users</button>`
                        : ''
                    }</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    const inactivityInput = document.getElementById('adminInactivityMinutesInput');
    const inactivityBadge = document.getElementById('inactivityCurrentBadge');
    const btnSaveInactivityTimeout = document.getElementById('btnSaveInactivityTimeout');
    viewport.querySelectorAll('[data-inactivity-preset]').forEach((presetBtn) => {
      presetBtn.onclick = () => {
        const mins = Number(presetBtn.getAttribute('data-inactivity-preset')) || 60;
        if (inactivityInput) inactivityInput.value = String(mins);
        viewport.querySelectorAll('[data-inactivity-preset]').forEach((b) => {
          b.classList.toggle('is-selected-preset', b === presetBtn);
        });
      };
    });
    if (btnSaveInactivityTimeout && inactivityInput) {
      btnSaveInactivityTimeout.onclick = async () => {
        const rawVal = Number(inactivityInput.value);
        if (!Number.isFinite(rawVal) || rawVal < 5 || rawVal > 1440) {
          toast('Please enter an inactivity timeout between 5 and 1440 minutes.', 'error');
          return;
        }
        const cleanMinutes = Math.round(rawVal);
        inactivityInput.value = String(cleanMinutes);
        btnSaveInactivityTimeout.disabled = true;
        btnSaveInactivityTimeout.textContent = 'Saving…';
        try {
          const saved = await window.LinguaAuth.saveSiteConfig({
            inactivityTimeoutMinutes: cleanMinutes
          });
          if (saved) {
            state.siteConfig = saved;
          }
          if (inactivityBadge) {
            inactivityBadge.textContent = `Current: ${formatInactivityDurationLabel(cleanMinutes)}`;
          }
          viewport.querySelectorAll('[data-inactivity-preset]').forEach((b) => {
            b.classList.toggle('is-selected-preset', Number(b.getAttribute('data-inactivity-preset')) === cleanMinutes);
          });
          toast(`Inactivity auto-logout set to ${formatInactivityDurationLabel(cleanMinutes)} for Student & Teacher accounts.`);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Could not save inactivity timeout.', 'error');
        } finally {
          if (document.body.contains(btnSaveInactivityTimeout)) {
            btnSaveInactivityTimeout.disabled = false;
            btnSaveInactivityTimeout.textContent = 'Save Timeout';
          }
        }
      };
    }

    const btnSyncUsersToDb = document.getElementById('btnSyncUsersToDb');
    if (btnSyncUsersToDb) {
      btnSyncUsersToDb.onclick = async () => {
        btnSyncUsersToDb.disabled = true;
        btnSyncUsersToDb.textContent = 'Syncing…';
        try {
          setSyncStatus('Syncing users & requests to DB & GitHub…');
          const out = await window.LinguaAuth.syncLocalDataToDatabase();
          setSyncStatus('Users synced to DB');
          const syncedUsersCount = Number(out?.totalUsers ?? out?.mergedCount ?? state.authState?.allUsers?.length ?? 0);
          const syncedReqsCount = Number(out?.requestsCount ?? state.authState?.allRequests?.length ?? 0);
          const ghNote = out?.githubSync?.ok
            ? ' & committed to GitHub!'
            : ' (Export users.xlsx if GitHub token is offline).';
          const qNote =
            Number(out?.firestorePulledRequests || 0) > 0
              ? ` Pulled ${out.firestorePulledRequests} Cloud Queue request(s).`
              : '';
          toast(`Synced ${syncedUsersCount} accounts (${syncedReqsCount} requests)${ghNote}${qNote}`);
          renderUsersTab(viewport);
        } catch (err) {
          setSyncStatus('User sync failed');
          toast(err instanceof Error ? err.message : 'Failed to sync users to database.', 'error');
        } finally {
          btnSyncUsersToDb.disabled = false;
          btnSyncUsersToDb.textContent = 'Sync Local → DB & Excel';
        }
      };
    }

    const btnAddStudentAccount = document.getElementById('btnAddStudentAccount');
    if (btnAddStudentAccount) {
      btnAddStudentAccount.onclick = () => {
        openModal(`
          <div class="admin-panel-head" style="margin-bottom:12px;">
            <div>
              <h2>Create User / Teacher Account</h2>
              <p>Add a student or teacher directly into the Database &amp; Excel store so they can sign in from any device.</p>
            </div>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="createAccCloseBtn">✕</button>
          </div>
          <form id="createStudentAccForm">
            <div class="admin-grid-2">
              <div class="admin-field">
                <label for="newAccUsername">Full Name / Username *</label>
                <input type="text" class="admin-input" id="newAccUsername" required placeholder="e.g. Kay Zin Myint" />
              </div>
              <div class="admin-field">
                <label for="newAccRole">User Type *</label>
                <select class="admin-select" id="newAccRole">
                  <option value="student">Student (Public + Lessons)</option>
                  <option value="teacher">Teacher (+ Teacher Portal)</option>
                  <option value="admin">Admin (+ Teacher &amp; Admin Portals)</option>
                </select>
              </div>
            </div>
            <div class="admin-grid-2">
              <div class="admin-field">
                <label for="newAccEmail">Email Address *</label>
                <input type="email" class="admin-input" id="newAccEmail" required placeholder="teacher@jiede-edu.com" />
              </div>
              <div class="admin-field">
                <label for="newAccStatus">User Status</label>
                <select class="admin-select" id="newAccStatus">
                  <option value="active" selected>Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
            </div>
            <div class="admin-grid-2">
              <div class="admin-field">
                <label for="newAccPhone">Phone / Telegram Number</label>
                <input type="text" class="admin-input" id="newAccPhone" placeholder="+95 9..." />
              </div>
              <div class="admin-field">
                <label for="newAccDob">Date of Birth (YYYY-MM-DD)</label>
                <input type="date" class="admin-input" id="newAccDob" />
              </div>
            </div>
            <div class="admin-grid-2">
              <div class="admin-field">
                <label for="newAccPassword">Temporary Password (Optional)</label>
                <input type="text" class="admin-input" id="newAccPassword" placeholder="Auto-generated if blank" />
              </div>
              <div class="admin-field">
                <label for="newAccPlan">Initial Membership Plan</label>
                <select class="admin-select" id="newAccPlan">
                  <option value="none">Free (None)</option>
                  <option value="per_lesson">Single Lesson Pass</option>
                  <option value="course">Full Course Access</option>
                  <option value="monthly">Monthly All-Access</option>
                </select>
              </div>
            </div>
            <div class="admin-grid-2">
              <div class="admin-field">
                <label for="newAccMembershipStatus">Membership Status</label>
                <select class="admin-select" id="newAccMembershipStatus">
                  <option value="free" selected>Free</option>
                  <option value="pending">Pending</option>
                  <option value="active">Active</option>
                  <option value="grace_period">Grace Period (Ending Soon)</option>
                  <option value="inactive">Inactive (Expired)</option>
                </select>
              </div>
              <div class="admin-field">
                <label for="newAccMembershipExpiry">Membership Expiry Date (Optional)</label>
                <input type="date" class="admin-input" id="newAccMembershipExpiry" />
              </div>
            </div>
            <div id="createAccResultBox" class="admin-backend-status" hidden></div>
            <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
              <button type="button" class="admin-btn admin-btn-secondary" id="createAccCancelBtn">Cancel</button>
              <button type="submit" class="admin-btn admin-btn-primary" id="createAccSubmitBtn">Create Account</button>
            </div>
          </form>
        `);
        document.getElementById('createAccCloseBtn').onclick = requestCloseModal;
        document.getElementById('createAccCancelBtn').onclick = requestCloseModal;
        const planSelectEl = document.getElementById('newAccPlan');
        const memStatusSelectEl = document.getElementById('newAccMembershipStatus');
        if (planSelectEl && memStatusSelectEl) {
          planSelectEl.onchange = () => {
            if (planSelectEl.value !== 'none' && memStatusSelectEl.value === 'free') {
              memStatusSelectEl.value = 'active';
            }
          };
        }
        document.getElementById('createStudentAccForm').onsubmit = async (e) => {
          e.preventDefault();
          const username = (document.getElementById('newAccUsername')?.value || '').trim();
          const rawRole = document.getElementById('newAccRole')?.value || 'student';
          const role = rawRole === 'admin' ? 'admin' : rawRole === 'teacher' ? 'teacher' : 'student';
          const accountStatus = document.getElementById('newAccStatus')?.value === 'inactive' ? 'inactive' : 'active';
          const email = (document.getElementById('newAccEmail')?.value || '').trim().toLowerCase();
          const phoneNumber = (document.getElementById('newAccPhone')?.value || '').trim();
          const dob = (document.getElementById('newAccDob')?.value || '').trim();
          const password = (document.getElementById('newAccPassword')?.value || '').trim();
          const membershipPlan = document.getElementById('newAccPlan')?.value || 'none';
          const membershipStatus = document.getElementById('newAccMembershipStatus')?.value || (membershipPlan !== 'none' ? 'active' : 'free');
          const membershipExpiresAt = (document.getElementById('newAccMembershipExpiry')?.value || '').trim();
          const submitBtn = document.getElementById('createAccSubmitBtn');
          const resBox = document.getElementById('createAccResultBox');

          if (!username || !email) {
            toast('Name and email are required.', 'error');
            return;
          }
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating…';
          }
          try {
            const out = await window.LinguaAuth.adminCreateUserAccount({
              username,
              email,
              phoneNumber,
              dob,
              password: password || undefined,
              role,
              accountStatus,
              membershipPlan,
              membershipStatus,
              membershipExpiresAt
            });
            if (resBox) {
              resBox.hidden = false;
              resBox.className = 'admin-backend-status is-success';
              resBox.innerHTML = `
                <div>Account created &amp; synced successfully! Temporary password:</div>
                <code style="font-size:0.95rem; font-weight:800; padding:4px 8px; background:rgba(15,23,42,0.08); border-radius:6px; margin-top:6px; display:inline-block;">${escapeHTML(out.temporaryPassword)}</code>
              `;
            }
            resetModalDirtyGuard();
            toast(`Created account for ${email}.`);
            setTimeout(() => {
              closeModal();
              renderUsersTab(viewport);
            }, 1800);
          } catch (err) {
            if (resBox) {
              resBox.hidden = false;
              resBox.className = 'admin-backend-status is-error';
              resBox.textContent = err instanceof Error ? err.message : 'Failed to create account.';
            }
            toast(err instanceof Error ? err.message : 'Failed to create account.', 'error');
          } finally {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create Account';
            }
          }
        };
      };
    }

    const btnVerifyAdminGoogle = document.getElementById('btnVerifyAdminGoogle');
    if (btnVerifyAdminGoogle) {
      btnVerifyAdminGoogle.onclick = async () => {
        btnVerifyAdminGoogle.disabled = true;
        btnVerifyAdminGoogle.textContent = 'Verifying…';
        try {
          await window.LinguaAuth.verifyAdminWithGoogle();
          toast('Admin verified with Google and synced with Firestore & database!');
          renderUsersTab(viewport);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Google admin verification failed.', 'error');
        } finally {
          btnVerifyAdminGoogle.disabled = false;
          btnVerifyAdminGoogle.textContent = 'Verify Admin with Google';
        }
      };
    }

    const btnRefreshUsersDb = document.getElementById('btnRefreshUsersDb');
    if (btnRefreshUsersDb) {
      btnRefreshUsersDb.onclick = async () => {
        btnRefreshUsersDb.disabled = true;
        btnRefreshUsersDb.textContent = 'Refreshing…';
        let pulledQueue = null;
        let dbUsers = null;
        let dbErr = null;
        try {
          if (typeof window.LinguaAuth.pullFirestoreRequestsAndUsersForAdmin === 'function') {
            pulledQueue = await window.LinguaAuth.pullFirestoreRequestsAndUsersForAdmin({ force: true }).catch(() => null);
          }
          try {
            dbUsers = await window.LinguaAuth.refreshUsersFromBackend();
          } catch (err) {
            dbErr = err;
          }
          const count = Array.isArray(dbUsers) ? dbUsers.length : (state.authState?.allUsers?.length || 0);
          if (!dbErr) {
            const qSuffix =
              pulledQueue && !pulledQueue.skipped
                ? ` · Cloud Queue: ${pulledQueue.pulledRequests || 0} request(s)`
                : '';
            toast(`Loaded ${count} accounts from database${qSuffix}.`);
          } else if (pulledQueue && !pulledQueue.skipped) {
            toast(
              `Worker DB offline; pulled ${pulledQueue.pulledRequests || 0} request(s) & ${pulledQueue.pulledUsers || 0} account(s) from Cloud Queue.`,
              'info'
            );
          } else {
            toast(dbErr instanceof Error ? dbErr.message : 'Failed to refresh users from database.', 'error');
          }
          renderUsersTab(viewport);
        } finally {
          btnRefreshUsersDb.disabled = false;
          btnRefreshUsersDb.textContent = 'Refresh DB & Queue';
        }
      };
    }

    const btnPullCloudQueue = document.getElementById('btnPullCloudQueue');
    if (btnPullCloudQueue) {
      btnPullCloudQueue.onclick = async () => {
        if (!window.LinguaAuth || typeof window.LinguaAuth.pullFirestoreRequestsAndUsersForAdmin !== 'function') return;
        btnPullCloudQueue.disabled = true;
        btnPullCloudQueue.textContent = 'Pulling…';
        try {
          const out = await window.LinguaAuth.pullFirestoreRequestsAndUsersForAdmin({ force: true });
          if (out?.skipped) {
            toast('Click "Verify Admin with Google" above once to authorize Cloud Queue.', 'info');
          } else {
            toast(`Pulled ${out?.pulledRequests || 0} request(s) & ${out?.pulledUsers || 0} user(s) from Cloud Queue.`);
            renderUsersTab(viewport);
          }
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Could not pull Cloud Queue.', 'error');
        } finally {
          if (document.body.contains(btnPullCloudQueue)) {
            btnPullCloudQueue.disabled = false;
            btnPullCloudQueue.textContent = 'Pull Cloud Queue';
          }
        }
      };
    }

    const btnImportReqCode = document.getElementById('btnImportReqCode');
    if (btnImportReqCode) {
      btnImportReqCode.onclick = () => {
        openModal(`
          <div class="admin-panel-head" style="margin-bottom:12px;">
            <div>
              <h2>Import Student Request Code</h2>
              <p>Paste a student's <code>JIEDE-REQ1:...</code> code sent via Telegram or Email when the server is unreachable without a VPN.</p>
            </div>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="ircCloseBtn">✕</button>
          </div>
          <form id="importReqCodeForm">
            <div class="admin-field">
              <label for="importReqCodeInput">Request Code *</label>
              <textarea id="importReqCodeInput" class="admin-input" rows="4" required placeholder="Paste JIEDE-REQ1:... code here" style="font-family:monospace; font-size:0.8rem;"></textarea>
            </div>
            <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
              <button type="button" class="admin-btn admin-btn-secondary" id="ircCancelBtn">Cancel</button>
              <button type="submit" class="admin-btn admin-btn-primary" id="ircSubmitBtn">Import Request</button>
            </div>
          </form>
        `);
        document.getElementById('ircCloseBtn').onclick = requestCloseModal;
        document.getElementById('ircCancelBtn').onclick = requestCloseModal;
        document.getElementById('importReqCodeForm').onsubmit = async (e) => {
          e.preventDefault();
          const code = document.getElementById('importReqCodeInput')?.value?.trim() || '';
          try {
            const imported = await window.LinguaAuth.importSubscriptionRequestFromCode(code);
            resetModalDirtyGuard();
            closeModal();
            toast(`Imported request for ${imported.username || imported.userEmail} (${imported.lessonTitle}).`);
            renderUsersTab(viewport);
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Invalid request code.', 'error');
          }
        };
      };
    }

    const btnExportUsers = document.getElementById('btnExportUsersXlsx');
    if (btnExportUsers) {
      btnExportUsers.onclick = async () => {
        try {
          const out = await window.LinguaAuth.exportUsersWorkbook();
          toast(`Exported ${out.fileName} (${out.userCount} user rows). Replace data/users.xlsx to publish.`);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Export failed.', 'error');
        }
      };
    }

    const inputImportUsers = document.getElementById('inputImportUsersXlsx');
    if (inputImportUsers) {
      inputImportUsers.onchange = async () => {
        const file = inputImportUsers.files && inputImportUsers.files[0];
        if (!file) return;
        try {
          const buf = await file.arrayBuffer();
          const out = await window.LinguaAuth.importUsersWorkbook(buf);
          toast(`Imported ${out.userCount} users from ${file.name}.`);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Import failed.', 'error');
        } finally {
          inputImportUsers.value = '';
        }
      };
    }

    const btnReloadRepoUsers = document.getElementById('btnReloadRepoUsersXlsx');
    if (btnReloadRepoUsers) {
      btnReloadRepoUsers.onclick = async () => {
        try {
          const summary = await window.LinguaAuth.reloadUsersWorkbookFromRepo();
          toast(`Reloaded data/users.xlsx (${summary.baseUsersCount} repo user rows).`);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Reload failed.', 'error');
        }
      };
    }

    const userSearchEl = document.getElementById('userSearchInput');
    if (userSearchEl) {
      userSearchEl.oninput = (e) => {
        const pos = e.target.selectionStart || e.target.value.length;
        state.filters.userSearch = e.target.value;
        renderUsersTab(viewport);
        const nextSearch = document.getElementById('userSearchInput');
        if (nextSearch) {
          nextSearch.focus();
          try {
            nextSearch.setSelectionRange(pos, pos);
          } catch (_) {}
        }
      };
    }
    const btnResetUserFilters = document.getElementById('btnResetUserFilters');
    if (btnResetUserFilters) {
      btnResetUserFilters.onclick = () => {
        state.filters.userSearch = '';
        state.filters.userRole = 'all';
        state.filters.userAccountStatus = 'all';
        state.filters.userMembershipStatus = 'all';
        renderUsersTab(viewport);
      };
    }
    const userRoleFilterEl = document.getElementById('userRoleFilter');
    if (userRoleFilterEl) {
      userRoleFilterEl.onchange = (e) => {
        state.filters.userRole = e.target.value || 'all';
        renderUsersTab(viewport);
      };
    }
    const userAccFilterEl = document.getElementById('userAccountStatusFilter');
    if (userAccFilterEl) {
      userAccFilterEl.onchange = (e) => {
        state.filters.userAccountStatus = e.target.value || 'active';
        renderUsersTab(viewport);
      };
    }
    const userMemFilterEl = document.getElementById('userMembershipFilter');
    if (userMemFilterEl) {
      userMemFilterEl.onchange = (e) => {
        state.filters.userMembershipStatus = e.target.value || 'all';
        renderUsersTab(viewport);
      };
    }

    viewport.querySelectorAll('[data-adm-approve]').forEach((btn) => {
      btn.onclick = async () => {
        const req = pendingReqs.find((r) => r.requestId === btn.getAttribute('data-adm-approve'));
        if (!req) return;
        btn.disabled = true;
        try {
          const res = await window.LinguaAuth.approveSubscriptionRequest(req);
          if (res?._githubSynced) {
            toast(`Approved ${req.username || req.userEmail} & synced to GitHub + Excel!`);
          } else if (res?._firestoreSynced) {
            toast(`Approved via Cloud Queue! Click "Export users.xlsx" & upload to GitHub for permanent repo backup.`);
          } else {
            toast(`Approved locally! Click "Export users.xlsx" & upload to GitHub when online.`, 'info');
          }
          renderUsersTab(viewport);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Approval failed.', 'error');
        } finally {
          if (document.body.contains(btn)) btn.disabled = false;
        }
      };
    });

    viewport.querySelectorAll('[data-adm-reject]').forEach((btn) => {
      btn.onclick = async () => {
        const reqId = btn.getAttribute('data-adm-reject');
        btn.disabled = true;
        try {
          const res = await window.LinguaAuth.rejectSubscriptionRequest(reqId);
          toast(
            res?._githubSynced
              ? 'Request rejected & synced to GitHub/Excel.'
              : 'Request marked rejected (Cloud Queue / local). Export users.xlsx if server is offline.'
          );
          renderUsersTab(viewport);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Rejection failed.', 'error');
        } finally {
          if (document.body.contains(btn)) btn.disabled = false;
        }
      };
    });

    viewport.querySelectorAll('[data-u-edit]').forEach((btn) => {
      btn.onclick = () => {
        const uid = btn.getAttribute('data-u-edit');
        const liveUsers = window.LinguaAuth?.getState?.().allUsers || state.authState?.allUsers || users;
        const user = liveUsers.find((x) => x.uid === uid) || users.find((x) => x.uid === uid);
        openUserDetailModal(user, viewport);
      };
    });

    viewport.querySelectorAll('[data-u-membership]').forEach((btn) => {
      btn.onclick = () => {
        const uid = btn.getAttribute('data-u-membership');
        const liveUsers = window.LinguaAuth?.getState?.().allUsers || state.authState?.allUsers || users;
        const user = liveUsers.find((x) => x.uid === uid) || users.find((x) => x.uid === uid);
        openUserMembershipModal(user, viewport);
      };
    });

    viewport.querySelectorAll('[data-u-resetpw]').forEach((btn) => {
      btn.onclick = () => {
        const uid = btn.getAttribute('data-u-resetpw');
        const user = users.find((x) => x.uid === uid);
        if (!user) return;

        openModal(`
          <div class="admin-panel-head" style="margin-bottom:12px;">
            <div>
              <h2>Reset Password · ${escapeHTML(user.username || user.email)}</h2>
              <p>Set a temporary password for ${escapeHTML(user.email)} (leave blank to auto-generate a strong 12-character temporary password). Export <code>users.xlsx</code> afterward to sync to GitHub.</p>
            </div>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="rpCloseBtn">✕</button>
          </div>

          <form id="adminResetPwForm">
            <div class="admin-field">
              <label for="rpCustomPw">Custom Temporary Password (Optional, min. 6 chars)</label>
              <input type="text" class="admin-input" id="rpCustomPw" minlength="6" placeholder="Leave blank to auto-generate random password" />
            </div>
            <div id="rpResultBox" class="admin-backend-status" hidden></div>
            <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
              <button type="button" class="admin-btn admin-btn-secondary" id="rpCancelBtn">Close</button>
              <button type="submit" class="admin-btn admin-btn-primary" id="rpSubmitBtn">Reset User Password</button>
            </div>
          </form>
        `);

        document.getElementById('rpCloseBtn').onclick = requestCloseModal;
        document.getElementById('rpCancelBtn').onclick = requestCloseModal;
        document.getElementById('adminResetPwForm').onsubmit = async (e) => {
          e.preventDefault();
          const customPw = (document.getElementById('rpCustomPw')?.value || '').trim();
          const submitBtn = document.getElementById('rpSubmitBtn');
          const resBox = document.getElementById('rpResultBox');
          if (customPw && customPw.length < 6) {
            toast('Custom password must be at least 6 characters.', 'error');
            return;
          }
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Resetting…';
          }
          try {
            const out = await window.LinguaAuth.adminResetUserPassword(uid, {
              newPassword: customPw || undefined
            });
            if (resBox) {
              resBox.hidden = false;
              resBox.className = 'admin-backend-status is-success';
              resBox.innerHTML = `
                <div>Password updated! Share this temporary password with the learner (and click <strong>Export users.xlsx</strong> to publish to your repo):</div>
                <div style="margin-top:8px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <code style="font-size:0.95rem; font-weight:800; padding:4px 8px; background:rgba(15,23,42,0.08); border-radius:6px;">${escapeHTML(
                    out.temporaryPassword
                  )}</code>
                  <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="rpCopyTempBtn">Copy Password</button>
                </div>
              `;
              const copyBtn = document.getElementById('rpCopyTempBtn');
              if (copyBtn) {
                copyBtn.onclick = () => {
                  navigator.clipboard?.writeText(out.temporaryPassword).then(
                    () => toast('Temporary password copied.'),
                    () => toast('Copy failed — select manually.', 'info')
                  );
                };
              }
            }
            resetModalDirtyGuard();
            toast(`Temporary password updated for ${user.email}.`);
          } catch (err) {
            if (resBox) {
              resBox.hidden = false;
              resBox.className = 'admin-backend-status is-error';
              resBox.textContent = err instanceof Error ? err.message : 'Failed to reset password.';
            }
            toast(err instanceof Error ? err.message : 'Failed to reset password.', 'error');
          } finally {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Reset User Password';
            }
          }
        };
      };
    });
  }

  // --- Tab 7: Connection & Timestamp-Guarded Sync Center ---
  function renderConnectionTab(viewport) {
    const cfg = state.siteConfig || {};
    const rawWorkerUrl =
      (window.LinguaBackend && typeof window.LinguaBackend.getStoredOverride === 'function'
        ? window.LinguaBackend.getStoredOverride()
        : '') ||
      String(cfg.workerApiBaseUrl || '').trim() ||
      (window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
        ? window.LinguaBackend.getApiBase()
        : '');
    const currentWorkerUrl = /^https?:\/\/api\.jiede-edu\.com(\/|$)/i.test(rawWorkerUrl)
      ? (window.LinguaBackend && window.LinguaBackend.DEFAULT_WORKER_URL) || 'https://edu-learning-hub.suyi-huper.workers.dev'
      : rawWorkerUrl;

    viewport.innerHTML = `
      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>Cloudflare, Firebase Cloud, GitHub &amp; Excel Connection Center</h2>
            <p>Live 4-layer timestamp comparison across every page. <strong>Draft-First &amp; Newest-Wins Sync:</strong> uploads pending local browser drafts and strictly newer Firebase Cloud edits first, then syncs Cloudflare D1 and GitHub Excel.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="admin-btn admin-btn-primary" id="btnMasterConnectionSync">Sync Latest Across All Pages &amp; Media</button>
            <button type="button" class="admin-btn admin-btn-secondary" id="btnConnRefreshMatrix">Refresh Timestamps</button>
            <button type="button" class="admin-btn admin-btn-secondary" id="btnConnExportAll">Export All Live Files</button>
          </div>
        </div>

        <div id="connHealthCards" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:12px; margin-top:12px;">
          <div style="padding:12px 14px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc;">
            <div style="font-size:0.75rem; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:#64748b;">Firebase Cloud Relay</div>
            <div id="connHealthFbValue" style="font-size:0.96rem; font-weight:700; color:#0f172a; margin-top:4px;">Checking…</div>
            <div id="connHealthFbSub" style="font-size:0.76rem; color:#64748b; margin-top:2px;">Works without VPN across all devices</div>
          </div>
          <div style="padding:12px 14px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc;">
            <div style="font-size:0.75rem; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:#64748b;">Cloudflare D1 Database</div>
            <div id="connHealthCfValue" style="font-size:0.96rem; font-weight:700; color:#0f172a; margin-top:4px;">Checking…</div>
            <div id="connHealthCfSub" style="font-size:0.76rem; color:#64748b; margin-top:2px;">edu-hub-db</div>
          </div>
          <div style="padding:12px 14px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc;">
            <div style="font-size:0.75rem; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:#64748b;">GitHub Repository &amp; Excel</div>
            <div id="connHealthGhValue" style="font-size:0.96rem; font-weight:700; color:#0f172a; margin-top:4px;">Checking…</div>
            <div id="connHealthGhSub" style="font-size:0.76rem; color:#64748b; margin-top:2px;">suyi-kyaw/edu-learning-hub (main)</div>
          </div>
          <div style="padding:12px 14px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc;">
            <div style="font-size:0.75rem; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:#64748b;">Timestamp Lock Status</div>
            <div id="connHealthSyncValue" style="font-size:0.96rem; font-weight:700; color:#0f172a; margin-top:4px;">Checking…</div>
            <div id="connHealthSyncSub" style="font-size:0.76rem; color:#64748b; margin-top:2px;">Local &amp; Cloud edits promoted first</div>
          </div>
        </div>

        <div id="connMasterSyncStatus" style="margin-top:12px; padding:10px 12px; border-radius:8px; background:#f1f5f9; font-size:0.83rem; font-weight:600; color:#334155;" hidden></div>

        <div id="connMatrixTableWrap" style="margin-top:14px; font-size:0.83rem; color:#475569;">
          Loading live Local Draft, Firebase Cloud, Cloudflare D1, GitHub, and Excel timestamps for all pages…
        </div>
      </div>

      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>Worker Connection &amp; GitHub Token Health</h2>
            <p>Verify your Cloudflare Worker endpoint and GitHub write access (<code>Contents: Read and write</code>) so uploads and saves mirror directly to GitHub Excel &amp; JSON.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnConnTestWorker">Test &amp; Connect</button>
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnConnScanUnusedMedia" title="Scan Cloudflare D1/R2 and GitHub repository to preview and delete unused &amp; duplicate media files">Scan &amp; Clean Unused Media</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnConnReclaimStorage" title="Remove unreferenced duplicates &amp; offload already GitHub-synced video blobs from D1">Reclaim D1 Space</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnConnTestGithub">Test GitHub Sync</button>
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnToggleGithubFixGuide">How to Fix Token</button>
          </div>
        </div>
        <div class="admin-field">
          <label for="connWorkerApiBaseUrl">Cloudflare Worker URL</label>
          <input type="url" class="admin-input" id="connWorkerApiBaseUrl" value="${escapeHTML(currentWorkerUrl)}" placeholder="https://edu-learning-hub.suyi-huper.workers.dev" />
        </div>
        <div id="connWorkerStatusText" style="margin-top:8px; font-size:0.82rem; color:#64748b; font-weight:600;">
          ${currentWorkerUrl ? `Configured: ${escapeHTML(currentWorkerUrl)}` : 'Using same-origin server backend.'}
        </div>
        <div id="connGithubTestStatus" style="margin-top:6px; font-size:0.82rem; color:#64748b; font-weight:600;" hidden></div>
        <div id="connMediaCleanupPreviewWrap" style="margin-top:14px;" hidden></div>
        ${renderGithubTokenFixGuideHtml()}
      </div>

      <div class="admin-panel" id="connDomainGuidePanel" style="margin-top:16px; border:1px solid #e2e8f0; border-radius:12px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap; margin-bottom:14px;">
          <div>
            <h3 style="margin:0; font-size:1.02rem; font-weight:700;">Non-VPN Domain &amp; Cross-Device Sync Checklist</h3>
            <p class="admin-panel-sub" style="margin:4px 0 0; font-size:0.84rem;">
              Build <code style="font-variant-numeric:tabular-nums;">${escapeHTML(
                (window.LinguaContentStore && window.LinguaContentStore.BUILD_SYNC_VERSION) || 'excel40'
              )}</code> · Primary live database: Firebase Cloud (works with or without VPN) · Backup: Cloudflare D1 &amp; GitHub Excel
            </p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnConnVerifyGoogleAdmin">Verify Google Admin</button>
            <button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnConnRunDomainDiagnostics">Test Domain &amp; Cloud Sync</button>
          </div>
        </div>

        <div id="connDomainDiagGrid" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px; margin-bottom:16px; padding-bottom:16px; border-bottom:1px solid #e2e8f0;">
          <div>
            <div style="font-size:0.75rem; color:#64748b; font-weight:600; text-transform:uppercase; letter-spacing:0.04em;">Current Host &amp; Build</div>
            <div id="connDiagHostVal" style="font-size:0.9rem; font-weight:700; margin-top:4px; font-variant-numeric:tabular-nums;">Checking…</div>
            <div id="connDiagHostSub" style="font-size:0.78rem; color:#64748b; margin-top:2px;">Verify this matches excel40 on every device</div>
          </div>
          <div>
            <div style="font-size:0.75rem; color:#64748b; font-weight:600; text-transform:uppercase; letter-spacing:0.04em;">Firebase Cloud Primary</div>
            <div id="connDiagFbVal" style="font-size:0.9rem; font-weight:700; margin-top:4px;">Checking…</div>
            <div id="connDiagFbSub" style="font-size:0.78rem; color:#64748b; margin-top:2px;">Reads &amp; live updates across all browsers</div>
          </div>
          <div>
            <div style="font-size:0.75rem; color:#64748b; font-weight:600; text-transform:uppercase; letter-spacing:0.04em;">Admin Cloud Write Auth</div>
            <div id="connDiagAuthVal" style="font-size:0.9rem; font-weight:700; margin-top:4px;">Checking…</div>
            <div id="connDiagAuthSub" style="font-size:0.78rem; color:#64748b; margin-top:2px;">syndkyaw@gmail.com Google verification</div>
          </div>
          <div>
            <div style="font-size:0.75rem; color:#64748b; font-weight:600; text-transform:uppercase; letter-spacing:0.04em;">Custom API (api.jiede-edu.com)</div>
            <div id="connDiagApiVal" style="font-size:0.9rem; font-weight:700; margin-top:4px;">Checking…</div>
            <div id="connDiagApiSub" style="font-size:0.78rem; color:#64748b; margin-top:2px;">Enables Cloudflare &amp; GitHub Excel sync without VPN</div>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:18px; font-size:0.83rem; line-height:1.55;">
          <div>
            <div style="font-weight:700; margin-bottom:6px;">01. Enable One-Tap Non-VPN Saves on jiede-edu.com</div>
            <ol style="margin:0; padding-left:18px; color:#475569;">
              <li>Open <strong>Firebase Console → Authentication → Settings → Authorized domains</strong>.</li>
              <li>Click <strong>Add domain</strong> and add both <code>jiede-edu.com</code> and <code>www.jiede-edu.com</code>.</li>
              <li>Click <strong>Verify Google Admin</strong> above once per browser/iPad (popup or automatic Safari redirect). After that, every save publishes to all devices immediately without VPN.</li>
            </ol>
          </div>
          <div>
            <div style="font-weight:700; margin-bottom:6px;">02. Fix api.jiede-edu.com (HTTP 403) for Non-VPN GitHub Mirror</div>
            <ol style="margin:0; padding-left:18px; color:#475569;">
              <li>Open <strong>Cloudflare Dashboard → Workers &amp; Pages → edu-learning-hub → Settings → Domains &amp; Routes</strong>.</li>
              <li>Attach <code>api.jiede-edu.com</code> as a <strong>Custom Domain</strong> directly on the Worker (remove any old manual proxied A/CNAME placeholder pointing to an origin that returns 403).</li>
              <li>In <strong>Cloudflare → Security → WAF / Bots</strong>, ensure Bot Fight Mode does not challenge <code>api.jiede-edu.com/api/*</code>. Once <code>/api/health</code> returns HTTP 200, enter <code>https://api.jiede-edu.com</code> above and save.</li>
            </ol>
          </div>
        </div>
      </div>
    `;

    const workerInput = document.getElementById('connWorkerApiBaseUrl');
    const workerStatusEl = document.getElementById('connWorkerStatusText');
    const githubStatusEl = document.getElementById('connGithubTestStatus');
    const masterSyncBtn = document.getElementById('btnMasterConnectionSync');
    const refreshBtn = document.getElementById('btnConnRefreshMatrix');
    const exportBtn = document.getElementById('btnConnExportAll');
    const masterStatusEl = document.getElementById('connMasterSyncStatus');
    const tableWrap = document.getElementById('connMatrixTableWrap');
    const toggleGuideBtn = document.getElementById('btnToggleGithubFixGuide');
    const closeGuideBtn = document.getElementById('btnCloseGithubFixGuide');
    const copyCmdBtn = document.getElementById('btnCopyWranglerTokenCmd');

    const resolveConnOverrideBase = () => {
      const candidate = workerInput ? String(workerInput.value || '').trim().replace(/\/+$/, '') : '';
      if (!candidate || /^https?:\/\/api\.jiede-edu\.com(\/|$)/i.test(candidate)) return undefined;
      return candidate;
    };

    const connFetchJson = async (path, init, options) => {
      const opts = Object.assign({ retries: 1, timeoutMs: 12000 }, options || {});
      const explicitBase = resolveConnOverrideBase();
      const executeCall = async (reqInit) => {
        if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
          const attempt = await window.LinguaBackend.fetchApiWithFailover(
            path,
            reqInit,
            explicitBase && opts.useExplicitBase ? Object.assign({}, opts, { base: explicitBase }) : opts
          );
          return {
            res: attempt.res,
            data: attempt.parsed ? attempt.parsed.data : null,
            error: attempt.parsed ? attempt.parsed.error : ''
          };
        }
        const url = explicitBase ? `${explicitBase}${path}` : apiUrl(path);
        const res = await fetch(url, reqInit);
        const data = await res.json().catch(() => null);
        return { res, data, error: (data && data.error) || '' };
      };

      let result = await executeCall(init);
      if (result.res && result.res.status === 401 && opts.promptOn401 !== false) {
        const isBackgroundPoll = /\/api\/admin\/connection-status/i.test(String(path || ''));
        const refreshedHeaders = await recoverAdminAuthHeadersOn401(explicitBase, !isBackgroundPoll);
        if (refreshedHeaders && refreshedHeaders['Authorization']) {
          const nextInit = Object.assign({}, init || {}, {
            headers: Object.assign({}, (init && init.headers) || {}, refreshedHeaders)
          });
          result = await executeCall(nextInit);
        }
      }
      return result;
    };

    const parseTsMsSafe = (iso) => {
      if (!iso) return 0;
      const ms = Date.parse(String(iso));
      return Number.isFinite(ms) ? ms : 0;
    };

    const fmtTs = (iso) => {
      if (!iso) return 'Not stamped';
      const ms = Date.parse(String(iso));
      return Number.isFinite(ms) ? new Date(ms).toLocaleString() : String(iso);
    };

    const summarizeWorkbookCounts = (domainKey, sheets) => {
      if (!sheets || typeof sheets !== 'object') return '—';
      if (domainKey === 'games') {
        const g = Array.isArray(sheets.Games) ? sheets.Games.length : 0;
        return `${g} game(s)`;
      }
      if (domainKey === 'lessons') {
        const l = Array.isArray(sheets.Lessons) ? sheets.Lessons.length : 0;
        const w = Array.isArray(sheets.Writing) ? sheets.Writing.length : 0;
        const g = Array.isArray(sheets.Games) ? sheets.Games.length : 0;
        return `${l} lessons · ${w} writing · ${g} games`;
      }
      if (domainKey === 'stories') {
        const s = Array.isArray(sheets.Lessons) ? sheets.Lessons.length : 0;
        const ex = Array.isArray(sheets.Exercises) ? sheets.Exercises.length : 0;
        return `${s} stories · ${ex} exercises`;
      }
      if (domainKey === 'reels') {
        const v = Array.isArray(sheets.Videos) ? sheets.Videos.length : 0;
        return `${v} reel(s)`;
      }
      return '—';
    };

    const domainKeyToWorkbook = (k) => (k === 'games' ? 'lessons' : k === 'lessons' || k === 'stories' || k === 'reels' ? k : '');

    const renderDirectionBadge = (item, aheadSourceLabel, isDeploying) => {
      if (aheadSourceLabel) {
        return `<span style="color:#0e7490; background:#cffafe; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">${escapeHTML(aheadSourceLabel)} Newer → Push to Cloudflare &amp; GitHub</span>`;
      }
      if (!item) return '';
      if (isDeploying) {
        return '<span style="color:#0369a1; background:#e0f2fe; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">Synced to GitHub (Deploying…)</span>';
      }
      if (item.key === 'media') {
        const activeUnsynced = Number(
          item.activeUnsyncedCount !== undefined ? item.activeUnsyncedCount : item.unsyncedCount || 0
        );
        const unusedSkipped = Number(item.unusedUnsyncedCount || 0);
        const oversized = Number(item.oversizedCount || 0);
        const maxMb = Number(item.maxGithubMb || 100);
        if (activeUnsynced > 0) {
          const skipSuffix = unusedSkipped > 0 ? ` (${unusedSkipped} unused dup skipped)` : '';
          return `<span style="color:#b45309; background:#fef3c7; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">${activeUnsynced} Active Unsynced → Migrate to GitHub${skipSuffix}</span>`;
        }
        if (unusedSkipped > 0) {
          return `<span style="color:#047857; background:#d1fae5; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">All Active Synced (${unusedSkipped} unused dup skipped)</span>`;
        }
        if (oversized > 0) {
          return `<span style="color:#0369a1; background:#e0f2fe; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">All Synced (${oversized} &gt;${maxMb} MB on CF)</span>`;
        }
        return '<span style="color:#047857; background:#d1fae5; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">In Sync</span>';
      }
      if (item.direction === 'd1-to-github') {
        return '<span style="color:#b45309; background:#fef3c7; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">Cloudflare Newer → Push to GitHub &amp; Excel</span>';
      }
      if (item.direction === 'github-to-d1') {
        return '<span style="color:#4338ca; background:#e0e7ff; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">GitHub / Excel Newer → Pull to Cloudflare D1</span>';
      }
      if (item.mirrorMismatch) {
        return '<span style="color:#b45309; background:#fef3c7; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">JSON/Excel Mirror Out of Sync → Repair</span>';
      }
      return '<span style="color:#047857; background:#d1fae5; padding:3px 9px; border-radius:6px; font-weight:700; display:inline-block;">In Sync (Timestamps Match)</span>';
    };

    const loadConnectionMatrix = async () => {
      if (!tableWrap) return;
      tableWrap.innerHTML = '<span style="color:#64748b;">Inspecting Local Drafts, Firebase Cloud Relay, Cloudflare D1, GitHub main branch, and Excel timestamps across all pages…</span>';
      const store = window.LinguaContentStore;
      const pendingDrafts = store && typeof store.getPendingDraftSummary === 'function' ? store.getPendingDraftSummary() : [];
      const draftByDomain = {};
      pendingDrafts.forEach((d) => { draftByDomain[d.domain] = d; });

      const fbRelayPromise =
        store && typeof store.getCloudRelaySnapshotAll === 'function'
          ? store.getCloudRelaySnapshotAll(true).catch(() => ({}))
          : Promise.resolve({});
      const fbSiteConfigPromise =
        window.LinguaAuth && typeof window.LinguaAuth.fetchSiteConfigFromFirestore === 'function'
          ? window.LinguaAuth.fetchSiteConfigFromFirestore().catch(() => null)
          : Promise.resolve(null);
      const fbHealthPromise =
        window.LinguaAuth && typeof window.LinguaAuth.checkFirestoreRelayAvailable === 'function'
          ? window.LinguaAuth.checkFirestoreRelayAvailable(true).catch(() => ({ reachable: false, adminReady: false, email: '' }))
          : Promise.resolve({ reachable: false, adminReady: false, email: '' });

      const [fbSnapshots, fbSiteConfig, fbHealth] = await Promise.all([fbRelayPromise, fbSiteConfigPromise, fbHealthPromise]);

      const fbVal = document.getElementById('connHealthFbValue');
      const fbSub = document.getElementById('connHealthFbSub');
      if (fbVal) {
        fbVal.style.color = fbHealth.reachable ? (fbHealth.adminReady ? '#059669' : '#0284c7') : '#d97706';
        fbVal.textContent = fbHealth.reachable
          ? (fbHealth.adminReady ? 'Connected (Admin Write Ready)' : 'Readable (Sign in Google to Write)')
          : 'Offline / Unreachable';
      }
      if (fbSub) {
        const fbCount = Object.values(fbSnapshots || {}).filter(Boolean).length + (fbSiteConfig ? 1 : 0);
        fbSub.textContent = fbCount > 0
          ? `${fbCount} cloud snapshot(s) active · Works without VPN`
          : 'Non-VPN cloud relay ready for Homepage, Lessons, Games, Writing, Stories, Reels';
      }

      try {
        const authHeaders = await buildAdminAuthHeaders();
        const { res, data, error } = await connFetchJson(
          '/api/admin/connection-status?t=' + Date.now(),
          { method: 'GET', headers: authHeaders },
          { retries: 0, timeoutMs: 10000 }
        );
        if (!res.ok || !data || !data.success) {
          throw new Error(error || (data && data.error) || `Connection status check failed (HTTP ${res.status}).`);
        }

        const domains = data.domains || {};
        const { pendingItems: serverPendingItems, deployingItems: serverDeployingItems } = summarizeConnectionPendingDomains(domains);
        const pendingByKey = new Map();
        serverPendingItems.forEach((p) => pendingByKey.set(p.key, p));
        const promotedDomainsSeen = new Set();
        const orderedKeys = ['homepage', 'stories', 'reels', 'lessons', 'games', 'users', 'media'];
        const rowsHtml = orderedKeys
          .map((k) => domains[k])
          .filter(Boolean)
          .map((item) => {
            const wbDomain = domainKeyToWorkbook(item.key);
            const localDraft = wbDomain ? draftByDomain[wbDomain] || null : null;
            const fbSnap = wbDomain ? (fbSnapshots && fbSnapshots[wbDomain]) || null : null;
            const d1Ms = parseTsMsSafe(item.d1UpdatedAt);
            const effectiveGhTs = getEffectiveGithubSyncStamp(
              item.key,
              item.githubUpdatedAt || item.excelUpdatedAt,
              item.verifiedGithubSyncedAt
            );
            const ghMs = parseTsMsSafe(effectiveGhTs);
            const remoteMaxMs = Math.max(d1Ms, ghMs);
            const localMs = localDraft ? parseTsMsSafe(localDraft.updatedAt) : 0;
            const fbMs = fbSnap ? parseTsMsSafe(fbSnap.updatedAt) : 0;

            let aheadSourceLabel = '';
            let aheadReason = '';
            if (wbDomain) {
              const localAhead = Boolean(localDraft && (localDraft.pendingSync || !localDraft.githubSynced || localMs > remoteMaxMs + 2000));
              const fbAhead = Boolean(fbSnap && fbMs > 0 && fbMs > remoteMaxMs + 2000);
              if (localAhead && (!fbAhead || localMs >= fbMs)) {
                aheadSourceLabel = 'Local Browser Draft';
                aheadReason = `Pending browser edits (${summarizeWorkbookCounts(item.key, localDraft.sheets)}) will upload first.`;
              } else if (fbAhead) {
                aheadSourceLabel = 'Firebase Cloud Relay';
                aheadReason = `Newer non-VPN cloud edits (${summarizeWorkbookCounts(item.key, fbSnap.sheets)}) will mirror to Cloudflare & GitHub first.`;
              }
              if (aheadSourceLabel && !promotedDomainsSeen.has(wbDomain)) {
                promotedDomainsSeen.add(wbDomain);
                if (!pendingByKey.has(wbDomain)) {
                  pendingByKey.set(wbDomain, {
                    key: wbDomain,
                    label: item.label || wbDomain,
                    direction: 'local-to-cloud',
                    reason: `${aheadSourceLabel} has newer edits`
                  });
                }
              }
            } else if (item.key === 'homepage' && fbSiteConfig) {
              const fbCfgMs = parseTsMsSafe(fbSiteConfig.updatedAt);
              if (fbCfgMs > 0 && fbCfgMs > remoteMaxMs + 2000) {
                aheadSourceLabel = 'Firebase Cloud Relay';
                aheadReason = 'Newer non-VPN Homepage & Contact config in Firebase Cloud will promote first.';
                if (!pendingByKey.has('homepage')) {
                  pendingByKey.set('homepage', {
                    key: 'homepage',
                    label: item.label || 'Homepage & Contact',
                    direction: 'local-to-cloud',
                    reason: 'Firebase Cloud Relay has newer Homepage config'
                  });
                }
              }
            }

            const recentEntry = item.key !== 'media' ? getRecentGithubSyncEntry(item.key) : null;
            const recentlyCommitted = Boolean(
              recentEntry && Date.now() - Number(recentEntry.committedAt || 0) < PAGES_DEPLOY_WINDOW_MS
            );
            const coveredByVerified = item.key !== 'media' && isDomainCoveredByVerifiedGithubSync(
              item.key,
              item.d1UpdatedAt,
              item.verifiedGithubSyncedAt
            );
            const isDeploying =
              !aheadSourceLabel &&
              item.key !== 'media' &&
              coveredByVerified &&
              (item.direction === 'd1-to-github' || Boolean(item.mirrorMismatch) || recentlyCommitted);

            let cloudCellHtml = '<span style="color:#94a3b8;">—</span>';
            if (wbDomain) {
              const parts = [];
              if (localDraft) {
                parts.push(
                  `<div style="font-weight:700; color:#b45309;">Draft: ${escapeHTML(summarizeWorkbookCounts(item.key, localDraft.sheets))}</div>` +
                  `<div style="font-size:0.73rem; color:#92400e; font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHTML(fmtTs(localDraft.updatedAt))}</div>`
                );
              }
              if (fbSnap) {
                parts.push(
                  `<div style="font-weight:600; color:#0e7490;${localDraft ? ' margin-top:4px;' : ''}">Cloud: ${escapeHTML(summarizeWorkbookCounts(item.key, fbSnap.sheets))}</div>` +
                  `<div style="font-size:0.73rem; color:#64748b; font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHTML(fmtTs(fbSnap.updatedAt))}</div>`
                );
              }
              if (parts.length) cloudCellHtml = parts.join('');
            } else if (item.key === 'homepage' && fbSiteConfig) {
              cloudCellHtml =
                '<div style="font-weight:600; color:#0e7490;">Cloud: Homepage config</div>' +
                `<div style="font-size:0.73rem; color:#64748b; font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHTML(fmtTs(fbSiteConfig.updatedAt))}</div>`;
            }

            const displayReason = aheadReason
              ? aheadReason
              : isDeploying
              ? 'Committed to GitHub · GitHub Pages & CDN cache refreshing (~1–3 min).'
              : item.reason || '';

            return `
              <tr style="border-top:1px solid #e2e8f0;">
                <td style="padding:10px 8px; font-weight:700; color:#0f172a;">
                  ${escapeHTML(item.label || item.key)}
                  <div style="font-size:0.74rem; font-weight:500; color:#64748b; margin-top:2px;"><code>${escapeHTML(item.file || '')}</code></div>
                </td>
                <td style="padding:10px 8px;">${cloudCellHtml}</td>
                <td style="padding:10px 8px;">
                  <div style="font-weight:600; color:#0f172a;">${escapeHTML(item.d1CountLabel || '—')}</div>
                  <div style="font-size:0.75rem; color:#64748b; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; margin-top:2px;">${escapeHTML(fmtTs(item.d1UpdatedAt))}</div>
                </td>
                <td style="padding:10px 8px;">
                  <div style="font-weight:600; color:#0f172a;">${escapeHTML(item.excelCountLabel || '—')}</div>
                  <div style="font-size:0.75rem; color:#64748b; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; margin-top:2px;">${escapeHTML(fmtTs(effectiveGhTs))}</div>
                </td>
                <td style="padding:10px 8px;">
                  ${renderDirectionBadge(item, aheadSourceLabel, isDeploying)}
                  <div style="font-size:0.73rem; color:#64748b; margin-top:3px;">${escapeHTML(displayReason)}</div>
                </td>
              </tr>
            `;
          })
          .join('');

        const pendingList = Array.from(pendingByKey.values());
        const pending = pendingList.length;

        tableWrap.innerHTML = `
          <div style="overflow-x:auto;">
            <table style="width:100%; border-collapse:collapse; font-size:0.82rem;">
              <thead>
                <tr style="text-align:left; color:#64748b; background:#f8fafc;">
                  <th style="padding:8px;">Page / Domain</th>
                  <th style="padding:8px;">Local Draft &amp; Firebase Cloud</th>
                  <th style="padding:8px;">Cloudflare D1 (Live)</th>
                  <th style="padding:8px;">GitHub / Excel Mirror</th>
                  <th style="padding:8px;">Latest &amp; Sync Direction</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
          <div style="margin-top:8px; font-size:0.76rem; color:#64748b;">
            Last checked: ${escapeHTML(fmtTs(data.checkedAt))} · Rule: Pending Local Drafts &amp; strictly newer Firebase Cloud workbooks promote first, then newest timestamp wins across Cloudflare D1 &amp; GitHub Excel.
          </div>
        `;

        const cfVal = document.getElementById('connHealthCfValue');
        const cfSub = document.getElementById('connHealthCfSub');
        const ghVal = document.getElementById('connHealthGhValue');
        const ghSub = document.getElementById('connHealthGhSub');
        const syncVal = document.getElementById('connHealthSyncValue');
        const syncSub = document.getElementById('connHealthSyncSub');
        const navBadge = document.getElementById('countConnection');

        const hasR2 = Boolean(data.storage && data.storage.r2);
        const ms = data.mediaStorage || null;
        if (cfVal) {
          if (!hasR2 && ms && Number(ms.d1ChunkMb) > 350) {
            cfVal.style.color = '#b45309';
            cfVal.textContent = `Connected (${ms.d1ChunkMb} MB D1 Used)`;
          } else {
            cfVal.style.color = '#059669';
            cfVal.textContent = hasR2 ? 'Connected (D1 + R2 10GB)' : 'Connected';
          }
        }
        if (cfSub) {
          if (hasR2) {
            cfSub.textContent = `Database: ${data.database || 'edu-hub-db'} · R2 Active (${ms ? ms.r2FilesCount : 0} R2 · ${ms ? ms.d1ChunkMb : 0} MB D1)`;
          } else if (ms) {
            cfSub.textContent = `Database: ${data.database || 'edu-hub-db'} · D1 chunks: ${ms.d1ChunkMb} / ${ms.d1LimitMb || 500} MB · Proxy: ${ms.proxyFilesCount || 0}`;
          } else {
            cfSub.textContent = `Database: ${data.database || 'edu-hub-db'}`;
          }
        }

        if (ghVal) {
          ghVal.style.color = data.github && data.github.configured ? '#059669' : '#d97706';
          ghVal.textContent = data.github && data.github.configured ? 'Token Configured' : 'Token Not Set';
        }
        if (ghSub && data.github) {
          ghSub.textContent = `${data.github.repo || 'suyi-kyaw/edu-learning-hub'} (${data.github.branch || 'main'})`;
        }

        if (syncVal) {
          if (pending > 0) {
            syncVal.style.color = '#b45309';
            syncVal.textContent = `${pending} Domain(s) Need Sync`;
          } else if (serverDeployingItems.length > 0) {
            syncVal.style.color = '#0369a1';
            syncVal.textContent = 'Synced to GitHub (Deploying…)';
          } else {
            syncVal.style.color = '#059669';
            syncVal.textContent = 'All Pages In Sync';
          }
        }
        const mediaInfo = domains.media || {};
        const unusedSkipped = Number(mediaInfo.unusedUnsyncedCount || 0);
        if (syncSub) {
          if (pending > 0) {
            syncSub.textContent = `Pending: ${pendingList.map((p) => p.label).join(', ')}`;
          } else if (serverDeployingItems.length > 0) {
            syncSub.textContent = `Committed to GitHub (${serverDeployingItems.map((d) => d.label).join(', ')}) · Pages rebuilding (~1–3 min)`;
          } else if (unusedSkipped > 0) {
            syncSub.textContent = `All active page files synced (${unusedSkipped} unused duplicate(s) skipped)`;
          } else {
            syncSub.textContent = 'Older versions blocked from overwriting newer data';
          }
        }
        if (pending > 0) {
          showAdminGithubSyncAlert(formatPendingDomainsBannerMessage(pendingList));
        } else {
          clearAdminGithubSyncAlert();
        }
        if (navBadge) {
          navBadge.textContent = pending > 0 ? String(pending) : 'OK';
        }
        if (masterSyncBtn && !masterSyncBtn.disabled) {
          masterSyncBtn.textContent =
            pending > 0
              ? `Sync Latest Across All Pages & Media (${pending})`
              : 'Sync Latest Across All Pages & Media';
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to reach Cloudflare Worker.';
        const offlineRows = ['lessons', 'stories', 'reels']
          .map((dKey) => {
            const dLabel = dKey === 'lessons' ? 'Lessons, Writing & Games' : dKey === 'stories' ? 'Stories' : 'Short Reels';
            const dDraft = draftByDomain[dKey] || null;
            const dFb = (fbSnapshots && fbSnapshots[dKey]) || null;
            return `
              <tr style="border-top:1px solid #e2e8f0;">
                <td style="padding:8px; font-weight:700; color:#0f172a;">${escapeHTML(dLabel)}</td>
                <td style="padding:8px;">${dDraft ? `${escapeHTML(summarizeWorkbookCounts(dKey, dDraft.sheets))} <span style="color:#64748b;">(${escapeHTML(fmtTs(dDraft.updatedAt))})</span>` : '<span style="color:#94a3b8;">None</span>'}</td>
                <td style="padding:8px;">${dFb ? `<strong style="color:#0e7490;">${escapeHTML(summarizeWorkbookCounts(dKey, dFb.sheets))}</strong> <span style="color:#64748b;">(${escapeHTML(fmtTs(dFb.updatedAt))})</span>` : '<span style="color:#94a3b8;">Not yet mirrored</span>'}</td>
              </tr>
            `;
          })
          .join('');
        tableWrap.innerHTML = `
          <div style="padding:12px; border:1px solid #fde68a; background:#fffbeb; color:#92400e; border-radius:8px; margin-bottom:12px;">
            <strong>Cloudflare Worker is unreachable on this network (Non-VPN):</strong> ${escapeHTML(msg)}.
            ${fbHealth.reachable ? ' <strong>Firebase Cloud Relay is active</strong> — click <strong>Upload Local Draft</strong> above to publish edits to all browsers and devices right away, then run Connection → Sync when on a VPN/connected network to mirror to GitHub Excel.' : ''}
          </div>
          <div style="overflow-x:auto;">
            <table style="width:100%; border-collapse:collapse; font-size:0.82rem;">
              <thead>
                <tr style="text-align:left; color:#64748b; background:#f8fafc;">
                  <th style="padding:8px;">Content Domain</th>
                  <th style="padding:8px;">Local Browser Draft</th>
                  <th style="padding:8px;">Firebase Cloud Relay (Live Non-VPN)</th>
                </tr>
              </thead>
              <tbody>${offlineRows}</tbody>
            </table>
          </div>
        `;
        const cfVal = document.getElementById('connHealthCfValue');
        const syncVal = document.getElementById('connHealthSyncValue');
        if (cfVal) {
          cfVal.style.color = '#d97706';
          cfVal.textContent = 'Offline (Non-VPN)';
        }
        if (syncVal) {
          syncVal.style.color = fbHealth.reachable ? '#0284c7' : '#d97706';
          syncVal.textContent = fbHealth.reachable ? 'Firebase Cloud Mode' : 'Local Draft Mode';
        }
      }
    };

    if (toggleGuideBtn) {
      toggleGuideBtn.onclick = () => {
        const g = document.getElementById('cfgGithubTokenFixGuide');
        setGithubTokenFixGuideVisible(Boolean(g && g.hidden));
      };
    }
    if (closeGuideBtn) {
      closeGuideBtn.onclick = () => setGithubTokenFixGuideVisible(false);
    }
    if (copyCmdBtn) {
      copyCmdBtn.onclick = async () => {
        const cmdText = 'npx wrangler secret put GITHUB_TOKEN';
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(cmdText);
          }
          const orig = copyCmdBtn.textContent;
          copyCmdBtn.textContent = 'Copied ✓';
          toast('Copied: npx wrangler secret put GITHUB_TOKEN');
          setTimeout(() => {
            copyCmdBtn.textContent = orig;
          }, 1800);
        } catch (_) {
          toast('Run in terminal: npx wrangler secret put GITHUB_TOKEN', 'info');
        }
      };
    }

    const testWorkerBtn = document.getElementById('btnConnTestWorker');
    if (testWorkerBtn && workerInput) {
      testWorkerBtn.onclick = async () => {
        const candidate = String(workerInput.value || '').trim();
        testWorkerBtn.disabled = true;
        testWorkerBtn.textContent = 'Testing…';
        try {
          const check = await window.LinguaBackend.testConnection(candidate);
          if (!check || !check.ok) throw new Error((check && check.error) || 'Worker unreachable.');
          if (candidate && !/^https?:\/\/api\.jiede-edu\.com(\/|$)/i.test(candidate)) {
            window.LinguaBackend.setApiBase(candidate);
          }
          updateBackendBadge();
          if (workerStatusEl) {
            workerStatusEl.style.color = '#059669';
            workerStatusEl.textContent = `Connected: ${check.url || candidate || 'same-origin'} (D1 ${check.database || 'edu-hub-db'})`;
          }
          toast('Connected to Cloudflare Worker successfully.');
          await loadConnectionMatrix();
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Worker connection failed.';
          if (workerStatusEl) {
            workerStatusEl.style.color = '#dc2626';
            workerStatusEl.textContent = `Connection failed: ${msg}`;
          }
          toast(msg, 'error');
        } finally {
          testWorkerBtn.disabled = false;
          testWorkerBtn.textContent = 'Test & Connect';
        }
      };
    }

    const testGithubBtn = document.getElementById('btnConnTestGithub');
    if (testGithubBtn) {
      testGithubBtn.onclick = async () => {
        testGithubBtn.disabled = true;
        testGithubBtn.textContent = 'Testing GitHub…';
        if (githubStatusEl) {
          githubStatusEl.hidden = false;
          githubStatusEl.style.color = '#64748b';
          githubStatusEl.textContent = 'Verifying GITHUB_TOKEN read & write commit permissions…';
        }
        try {
          const authHeaders = await buildAdminAuthHeaders({
            interactive: true,
            explicitBase: resolveConnOverrideBase()
          });
          const { res, data, error } = await connFetchJson(
            '/api/admin/github-test',
            {
              method: 'POST',
              headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
              body: '{}'
            },
            { retries: 1, timeoutMs: 12000 }
          );
          if (!res.ok) throw new Error(error || (data && data.error) || `GitHub test failed (HTTP ${res.status}).`);
          if (data && data.ok && data.canWriteCommit) {
            const okMsg = `GitHub Sync Verified on ${data.repo || 'suyi-kyaw/edu-learning-hub'} (${data.branch || 'main'}).`;
            if (githubStatusEl) {
              githubStatusEl.style.color = '#059669';
              githubStatusEl.textContent = okMsg;
            }
            setGithubTokenFixGuideVisible(false);
            toast(okMsg);
          } else {
            const failMsg = (data && data.error) || 'GitHub write permission test failed.';
            if (githubStatusEl) {
              githubStatusEl.style.color = '#dc2626';
              githubStatusEl.textContent = `GitHub Sync Check Failed: ${failMsg}`;
            }
            if (isGithubTokenPermissionError(failMsg, data && data.errorCode)) {
              setGithubTokenFixGuideVisible(true);
            }
            toast(failMsg, 'error');
          }
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : 'GitHub test failed.';
          if (/failed to fetch|networkerror|load failed/i.test(rawMsg)) {
            let ghReachable = false;
            let latestSha = '';
            try {
              const ghCheck = await fetch('https://api.github.com/repos/suyi-kyaw/edu-learning-hub/branches/main', {
                headers: { Accept: 'application/vnd.github+json' }
              });
              if (ghCheck.ok) {
                const ghJson = await ghCheck.json().catch(() => null);
                ghReachable = true;
                latestSha = ghJson && ghJson.commit && ghJson.commit.sha ? String(ghJson.commit.sha).slice(0, 7) : '';
              }
            } catch (_) {}
            const friendlyMsg = ghReachable
              ? `GitHub repo suyi-kyaw/edu-learning-hub (main${latestSha ? ' @ ' + latestSha : ''}) is online, but the Cloudflare Worker endpoint is unreachable on this network (turn on VPN or connect to the Worker to test Worker→GitHub commits).`
              : 'Could not reach Cloudflare Worker or GitHub API on this network. Check your internet/VPN connection and Worker URL.';
            if (githubStatusEl) {
              githubStatusEl.style.color = ghReachable ? '#d97706' : '#dc2626';
              githubStatusEl.textContent = friendlyMsg;
            }
            toast(friendlyMsg, ghReachable ? 'info' : 'error');
          } else {
            if (githubStatusEl) {
              githubStatusEl.style.color = '#dc2626';
              githubStatusEl.textContent = `GitHub Sync Check Error: ${rawMsg}`;
            }
            if (isGithubTokenPermissionError(rawMsg)) setGithubTokenFixGuideVisible(true);
            toast(rawMsg, 'error');
          }
        } finally {
          testGithubBtn.disabled = false;
          testGithubBtn.textContent = 'Test GitHub Sync';
        }
      };
    }

    const reclaimBtn = document.getElementById('btnConnReclaimStorage');
    if (reclaimBtn) {
      reclaimBtn.onclick = async () => {
        const origLabel = reclaimBtn.textContent;
        reclaimBtn.disabled = true;
        reclaimBtn.textContent = 'Reclaiming…';
        try {
          const authHeaders = await buildAdminAuthHeaders();
          const data = await runBatchedAdminReclaimStorage({
            authHeaders,
            aggressive: true,
            timeoutMs: 180000,
            maxOffloadBatch: 5,
            explicitBase: resolveConnOverrideBase(),
            onProgress: (p) => {
              reclaimBtn.textContent = p.remainingToOffload > 0
                ? `Reclaiming (${p.freedMb} MB freed, ${p.remainingToOffload} left)…`
                : 'Finishing Reclaim…';
              if (workerStatusEl) {
                workerStatusEl.style.color = '#64748b';
                workerStatusEl.textContent = `Reclaiming Cloudflare D1 space (batch #${p.batchIdx}: ${p.freedMb} MB freed, ${p.remainingToOffload} synced file(s) remaining to offload)…`;
              }
            }
          });
          const freed = Number(data.freedMb || 0);
          const msg = `Reclaimed ${freed} MB in D1 (${data.staleDeleted || 0} stale, ${data.duplicatesDeleted || 0} unused duplicates, ${data.offloadedCount || 0} synced proxy-offloaded, ${data.migratedToR2Count || 0} moved to R2). Remaining D1 chunks: ${data.after ? data.after.d1ChunkMb : 0} MB.`;
          if (workerStatusEl) {
            workerStatusEl.style.color = '#059669';
            workerStatusEl.textContent = msg;
          }
          toast(msg);
          void updateBackendBadge();
          await loadConnectionMatrix();
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to reclaim Cloudflare space.';
          toast(msg, 'error');
        } finally {
          reclaimBtn.disabled = false;
          reclaimBtn.textContent = origLabel || 'Reclaim D1 Space';
        }
      };
    }

    const scanUnusedBtn = document.getElementById('btnConnScanUnusedMedia');
    const cleanupPreviewWrap = document.getElementById('connMediaCleanupPreviewWrap');
    if (scanUnusedBtn && cleanupPreviewWrap) {
      const formatCleanupSizeLabel = (bytes) => {
        const b = Math.max(0, Number(bytes) || 0);
        if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
        if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
        return `${b} B`;
      };

      const detectCleanupCategory = (p, mime) => {
        const lower = String(p || '').toLowerCase();
        const m = String(mime || '').toLowerCase();
        if (lower.includes('assets/video/') || m.startsWith('video/') || /\.(mp4|webm|mov)$/.test(lower)) return 'video';
        if (lower.includes('assets/documents/') || m.includes('pdf') || /\.pdf$/.test(lower)) return 'pdf';
        if (lower.includes('assets/audio/') || m.startsWith('audio/') || /\.(mp3|wav|ogg|m4a)$/.test(lower)) return 'audio';
        return 'image';
      };

      const stripUploadHash = (filename) =>
        String(filename || '').replace(/-[a-z0-9]{7,10}-[a-z0-9]{4}(?=\.[a-z0-9]+$|$)/i, '');

      const collectAuthoritativeClientActiveSet = (extraPreserveIds) => {
        const activeSet = new Set(Array.isArray(extraPreserveIds) ? extraPreserveIds : collectActiveInMemoryMediaIds());
        const activePathSet = new Set([
          'assets/images/favicon.jpg',
          'assets/images/logo.jpeg',
          'assets/images/logo-01.png',
          'assets/images/default-avatar.svg'
        ]);
        const scanPaths = (val) => {
          if (!val) return;
          if (typeof val === 'string') {
            const pRe = /(?:^|\/)(assets\/(?:video|images|audio|documents)\/[^\s"'<>?#)]+)/gi;
            let pm;
            while ((pm = pRe.exec(val)) !== null) {
              if (pm[1]) {
                let clean = pm[1].replace(/^\/+/, '');
                try { clean = decodeURIComponent(clean); } catch (_) {}
                activePathSet.add(clean);
                const base = clean.split('/').pop() || '';
                if (base) {
                  activeSet.add(base);
                  activeSet.add(base.replace(/\.[a-z0-9]+$/i, ''));
                }
              }
            }
            const mRe = /\/api\/media\/([a-z0-9][a-z0-9._-]{2,140})/gi;
            let mm;
            while ((mm = mRe.exec(val)) !== null) {
              if (mm[1]) {
                const raw = mm[1];
                activeSet.add(raw);
                activeSet.add(raw.replace(/\.[a-z0-9]+$/i, ''));
              }
            }
            return;
          }
          if (Array.isArray(val)) {
            val.forEach(scanPaths);
            return;
          }
          if (typeof val === 'object') {
            Object.keys(val).forEach((k) => scanPaths(val[k]));
          }
        };
        scanPaths(state.lessonsData);
        scanPaths(state.storiesData);
        scanPaths(state.reelsData);
        scanPaths(state.siteConfig);

        const isItemActive = (mediaId, filePath) => {
          const idStr = String(mediaId || '').trim();
          let normPath = String(filePath || '').replace(/^\/+/, '').trim();
          try { normPath = decodeURIComponent(normPath); } catch (_) {}
          const base = normPath ? normPath.split('/').pop() : '';
          const noExt = base ? base.replace(/\.[a-z0-9]+$/i, '') : '';
          if (normPath && activePathSet.has(normPath)) return true;
          if (idStr && activeSet.has(idStr)) return true;
          if (base && activeSet.has(base)) return true;
          if (noExt && activeSet.has(noExt)) return true;
          return false;
        };

        return {
          activeSet,
          activePathSet,
          authoritativeActivePaths: Array.from(activePathSet),
          isItemActive
        };
      };

      const reconcileCleanupAuditWithClientState = (serverData, extraPreserveIds) => {
        if (!serverData || typeof serverData !== 'object' || !state.loadedOnce) return serverData;
        const { isItemActive } = collectAuthoritativeClientActiveSet(extraPreserveIds);
        const rawUnused = Array.isArray(serverData.unusedItems) ? serverData.unusedItems.slice() : [];
        const rawActive = Array.isArray(serverData.activeItems) ? serverData.activeItems : [];
        const seenUnusedKeys = new Set(
          rawUnused.map((u) => String(u.path || u.mediaId || u.name || '').toLowerCase()).filter(Boolean)
        );
        const keptActive = [];
        for (const item of rawActive) {
          const itemPath = String(item.path || '').replace(/^\/+/, '').trim();
          const itemMediaId = String(item.mediaId || '').trim();
          if (isItemActive(itemMediaId, itemPath)) {
            keptActive.push(item);
          } else {
            const key = (itemPath || itemMediaId).toLowerCase();
            if (key && !seenUnusedKeys.has(key)) {
              seenUnusedKeys.add(key);
              const sizeBytes = Math.max(0, Number(item.sizeBytes || 0));
              const name = itemPath ? itemPath.split('/').pop() || itemPath : itemMediaId;
              const category = item.category || detectCleanupCategory(itemPath || name, '');
              rawUnused.push({
                key,
                mediaId: itemMediaId || name.replace(/\.[a-z0-9]+$/i, ''),
                name,
                path: itemPath || itemMediaId,
                category,
                sizeBytes,
                sizeLabel: item.sizeLabel || formatCleanupSizeLabel(sizeBytes),
                location: item.location || 'both',
                isDuplicate: stripUploadHash(name) !== name,
                reason: 'Unattached media (cleared from content)'
              });
            }
          }
        }

        rawUnused.sort((a, b) => Number(b.sizeBytes || 0) - Number(a.sizeBytes || 0));
        const byCategory = {};
        let totalUnusedBytes = 0;
        let cloudflareUnusedCount = 0;
        let githubUnusedCount = 0;
        for (const item of rawUnused) {
          const sb = Math.max(0, Number(item.sizeBytes || 0));
          totalUnusedBytes += sb;
          const loc = item.location || 'both';
          if (loc === 'cloudflare' || loc === 'both') cloudflareUnusedCount++;
          if (loc === 'github' || loc === 'both') githubUnusedCount++;
          const cat = item.category || detectCleanupCategory(item.path || item.name, '');
          if (!byCategory[cat]) {
            byCategory[cat] = { count: 0, sizeBytes: 0, sizeLabel: '0 B' };
          }
          byCategory[cat].count += 1;
          byCategory[cat].sizeBytes += sb;
          byCategory[cat].sizeLabel = formatCleanupSizeLabel(byCategory[cat].sizeBytes);
        }

        return Object.assign({}, serverData, {
          unusedItems: rawUnused,
          activeItems: keptActive,
          summary: {
            totalUnusedCount: rawUnused.length,
            totalUnusedBytes,
            totalUnusedMb: Number((totalUnusedBytes / (1024 * 1024)).toFixed(2)),
            cloudflareUnusedCount,
            githubUnusedCount,
            activeCount: keptActive.length,
            byCategory
          }
        });
      };

      const promotePendingLocalDraftsBeforeScan = async () => {
        try {
          const store = getContentStore();
          if (!store || typeof store.getPendingDraftSummary !== 'function' || typeof store.syncDomainToServer !== 'function') {
            return;
          }
          const pending = store.getPendingDraftSummary();
          if (!Array.isArray(pending) || pending.length === 0) return;
          for (const d of pending) {
            if (d && d.domain && d.sheets && typeof d.sheets === 'object') {
              const totalRows = Object.keys(d.sheets).reduce(
                (sum, k) => sum + (Array.isArray(d.sheets[k]) ? d.sheets[k].length : 0),
                0
              );
              if (totalRows > 0) {
                await store.syncDomainToServer(d.domain, d.sheets, { updatedAt: d.updatedAt }).catch(() => {});
              }
            }
          }
        } catch (_) {}
      };

      const buildFallbackMediaCleanupPreview = async (authHeaders, preserveIds) => {
        const { isItemActive } = collectAuthoritativeClientActiveSet(preserveIds);

        // 1. Fetch Cloudflare D1/R2 media list via /api/media
        let cfList = [];
        try {
          const cfRes = await connFetchJson(
            '/api/media?limit=500',
            { method: 'GET', headers: authHeaders },
            { retries: 0, timeoutMs: 25000 }
          );
          if (cfRes.res.ok && cfRes.data && Array.isArray(cfRes.data.items)) {
            cfList = cfRes.data.items;
          } else if (cfRes.res.ok && Array.isArray(cfRes.data)) {
            cfList = cfRes.data;
          }
        } catch (_) {}

        // 2. Fetch GitHub repo tree for suyi-kyaw/edu-learning-hub
        let ghBlobs = [];
        try {
          const ghRes = await fetch('https://api.github.com/repos/suyi-kyaw/edu-learning-hub/git/trees/main?recursive=1', {
            headers: { Accept: 'application/vnd.github+json' }
          });
          const ghCt = ghRes && ghRes.headers ? String(ghRes.headers.get('content-type') || '') : '';
          if (ghRes.ok && !/text\/html/i.test(ghCt)) {
            const ghData = await ghRes.json();
            if (ghData && Array.isArray(ghData.tree)) {
              ghBlobs = ghData.tree.filter(
                (node) =>
                  node &&
                  node.type === 'blob' &&
                  /^assets\/(video|images|audio|documents)\//i.test(String(node.path || '')) &&
                  !/\.gitkeep$/i.test(String(node.path || ''))
              );
            }
          }
        } catch (_) {}

        const unusedMap = new Map();
        const activeMap = new Map();

        for (const row of cfList) {
          const id = String(row.id || row.mediaId || '').trim();
          if (!id) continue;
          const name = String(row.filename || row.originalName || id).trim();
          const cat = detectCleanupCategory(name, row.mimeType || row.mime_type);
          const dir = cat === 'video' ? 'video' : cat === 'pdf' ? 'documents' : cat === 'audio' ? 'audio' : 'images';
          const extMatch = name.match(/\.[a-z0-9]+$/i);
          const ext = extMatch ? extMatch[0].toLowerCase() : '';
          const relPath = String(row.githubPath || `assets/${dir}/${ext && !id.endsWith(ext) ? id + ext : id}`).replace(/^\/+/, '');
          const sizeBytes = Math.max(0, Number(row.sizeBytes ?? row.size_bytes ?? row.size ?? 0));
          const active = isItemActive(id, relPath);
          if (active) {
            activeMap.set(relPath, {
              mediaId: id,
              path: relPath,
              category: cat,
              sizeBytes,
              sizeLabel: formatCleanupSizeLabel(sizeBytes),
              location: 'cloudflare'
            });
          } else {
            unusedMap.set(relPath, {
              mediaId: id,
              name,
              path: relPath,
              category: cat,
              sizeBytes,
              sizeLabel: formatCleanupSizeLabel(sizeBytes),
              location: 'cloudflare',
              isDuplicate: stripUploadHash(name) !== name,
              reason: 'Unattached in Cloudflare D1/R2'
            });
          }
        }

        for (const blob of ghBlobs) {
          const relPath = String(blob.path || '').replace(/^\/+/, '');
          const base = relPath.split('/').pop() || relPath;
          const noExt = base.replace(/\.[a-z0-9]+$/i, '');
          const sizeBytes = Math.max(0, Number(blob.size || 0));
          const cat = detectCleanupCategory(relPath, '');
          const active = isItemActive(noExt, relPath);
          if (active) {
            const existing = activeMap.get(relPath);
            if (existing) {
              existing.location = 'both';
              existing.sizeBytes = Math.max(existing.sizeBytes, sizeBytes);
              existing.sizeLabel = formatCleanupSizeLabel(existing.sizeBytes);
            } else {
              activeMap.set(relPath, {
                mediaId: noExt,
                path: relPath,
                category: cat,
                sizeBytes,
                sizeLabel: formatCleanupSizeLabel(sizeBytes),
                location: 'github'
              });
            }
          } else {
            const existing = unusedMap.get(relPath);
            if (existing) {
              existing.location = 'both';
              existing.sizeBytes = Math.max(existing.sizeBytes, sizeBytes);
              existing.sizeLabel = formatCleanupSizeLabel(existing.sizeBytes);
              existing.reason = 'Unattached file on Cloudflare + GitHub';
            } else {
              unusedMap.set(relPath, {
                mediaId: noExt,
                name: base,
                path: relPath,
                category: cat,
                sizeBytes,
                sizeLabel: formatCleanupSizeLabel(sizeBytes),
                location: 'github',
                isDuplicate: stripUploadHash(base) !== base,
                reason: 'Unattached file on GitHub'
              });
            }
          }
        }

        const unusedItems = Array.from(unusedMap.values()).sort((a, b) => b.sizeBytes - a.sizeBytes);
        const activeItems = Array.from(activeMap.values()).sort((a, b) => a.path.localeCompare(b.path));
        const byCategory = {};
        let totalUnusedBytes = 0;
        let cloudflareUnusedCount = 0;
        let githubUnusedCount = 0;
        for (const item of unusedItems) {
          totalUnusedBytes += item.sizeBytes;
          if (item.location === 'cloudflare' || item.location === 'both') cloudflareUnusedCount++;
          if (item.location === 'github' || item.location === 'both') githubUnusedCount++;
          if (!byCategory[item.category]) {
            byCategory[item.category] = { count: 0, sizeBytes: 0, sizeLabel: '0 B' };
          }
          byCategory[item.category].count += 1;
          byCategory[item.category].sizeBytes += item.sizeBytes;
          byCategory[item.category].sizeLabel = formatCleanupSizeLabel(byCategory[item.category].sizeBytes);
        }

        return {
          ok: true,
          repo: 'suyi-kyaw/edu-learning-hub',
          unusedItems,
          activeItems,
          summary: {
            totalUnusedCount: unusedItems.length,
            totalUnusedMb: Number((totalUnusedBytes / (1024 * 1024)).toFixed(2)),
            cloudflareUnusedCount,
            githubUnusedCount,
            activeCount: activeItems.length,
            byCategory
          }
        };
      };

      const renderCleanupPreviewPanel = (rawData) => {
        const data = reconcileCleanupAuditWithClientState(rawData);
        const unusedItems = Array.isArray(data && data.unusedItems) ? data.unusedItems : [];
        const activeItems = Array.isArray(data && data.activeItems) ? data.activeItems : [];
        const summary = (data && data.summary) || {
          totalUnusedCount: unusedItems.length,
          totalUnusedMb: 0,
          cloudflareUnusedCount: 0,
          githubUnusedCount: 0,
          activeCount: activeItems.length,
          byCategory: {}
        };
        const byCat = summary.byCategory || {};
        const catBadges = ['video', 'pdf', 'image', 'audio']
          .map((cat) => {
            const cInfo = byCat[cat];
            if (!cInfo || !cInfo.count) return '';
            const label = cat === 'video' ? 'Videos' : cat === 'pdf' ? 'PDFs' : cat === 'image' ? 'Images' : 'Audio';
            return `<span style="background:#f1f5f9; color:#334155; padding:3px 9px; border-radius:6px; font-size:0.76rem; font-weight:700;">${escapeHTML(label)}: ${cInfo.count} (${escapeHTML(cInfo.sizeLabel || '0 B')})</span>`;
          })
          .filter(Boolean)
          .join(' ');

        const locBadgeHtml = (loc) => {
          if (loc === 'both') {
            return '<span style="background:#fef3c7; color:#b45309; padding:2px 7px; border-radius:4px; font-size:0.72rem; font-weight:700;">Cloudflare + GitHub</span>';
          }
          if (loc === 'cloudflare') {
            return '<span style="background:#e0f2fe; color:#0369a1; padding:2px 7px; border-radius:4px; font-size:0.72rem; font-weight:700;">Cloudflare Only</span>';
          }
          return '<span style="background:#ede9fe; color:#5b21b6; padding:2px 7px; border-radius:4px; font-size:0.72rem; font-weight:700;">GitHub Only</span>';
        };

        const getCleanupRowKey = (item, idx) =>
          String(
            (item && (item.key || item.path || (item.mediaId ? `cf:${item.mediaId}` : '') || item.name)) ||
              `row-${idx}`
          )
            .trim()
            .toLowerCase();

        const getLocationText = (loc) => {
          if (loc === 'both') return 'Cloudflare D1/R2 & GitHub';
          if (loc === 'cloudflare') return 'Cloudflare D1/R2';
          return 'GitHub';
        };

        const rowEntries = unusedItems.map((item, idx) => ({
          item,
          rowKey: getCleanupRowKey(item, idx),
          index: idx
        }));
        const entryByKey = new Map(rowEntries.map((entry) => [entry.rowKey, entry]));
        const selectedKeys = new Set();
        let isExecutingCleanup = false;

        const rowsHtml = rowEntries
          .map(
            ({ item, rowKey, index }) => `
            <tr data-cleanup-row-key="${escapeHTML(rowKey)}" style="border-top:1px solid #e2e8f0; transition:background-color 0.12s ease;">
              <td style="padding:7px 8px; color:#64748b; font-variant-numeric:tabular-nums;">${index + 1}</td>
              <td style="padding:7px 8px; font-weight:700; text-transform:uppercase; font-size:0.72rem; color:#475569;">${escapeHTML(item.category || 'file')}</td>
              <td style="padding:7px 8px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:0.76rem; color:#0f172a; word-break:break-all;">${escapeHTML(item.path || item.name || item.mediaId)}</td>
              <td style="padding:7px 8px; white-space:nowrap; font-weight:600; font-variant-numeric:tabular-nums; color:#0f172a;">${escapeHTML(item.sizeLabel || '0 B')}</td>
              <td style="padding:7px 8px; white-space:nowrap;">${locBadgeHtml(item.location)}</td>
              <td style="padding:7px 8px; font-size:0.75rem; color:${item.isDuplicate ? '#b45309' : '#64748b'};">${escapeHTML(item.reason || 'Unused media file')}</td>
              <td style="padding:7px 8px; white-space:nowrap; text-align:right;">
                <div style="display:inline-flex; align-items:center; justify-content:flex-end; gap:8px;">
                  <input
                    type="checkbox"
                    class="conn-cleanup-row-chk"
                    data-cleanup-key="${escapeHTML(rowKey)}"
                    aria-label="Select ${escapeHTML(item.path || item.name || item.mediaId)}"
                    style="width:15px; height:15px; margin:0; cursor:pointer; accent-color:#dc2626;"
                  />
                  <button
                    type="button"
                    class="conn-cleanup-row-delete"
                    data-cleanup-key="${escapeHTML(rowKey)}"
                    title="Delete this file only"
                    style="padding:3px 9px; font-size:0.72rem; font-weight:700; color:#dc2626; background:#fff1f2; border:1px solid #fecdd3; border-radius:6px; cursor:pointer;"
                  >Delete</button>
                </div>
              </td>
            </tr>`
          )
          .join('');

        const activeListHtml = activeItems
          .map(
            (a) =>
              `<li style="padding:3px 0; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:0.74rem; color:#047857;"><code>${escapeHTML(a.path)}</code> <span style="color:#64748b;">(${escapeHTML(a.sizeLabel || '')})</span></li>`
          )
          .join('');

        cleanupPreviewWrap.hidden = false;
        cleanupPreviewWrap.innerHTML = `
          <div style="border:1px solid #cbd5e1; border-radius:10px; background:#ffffff; padding:14px;">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap;">
              <div>
                <h3 style="margin:0; font-size:0.96rem; font-weight:700; color:#0f172a;">
                  Unused &amp; Duplicate Media Audit (${summary.totalUnusedCount} Unused · ${summary.totalUnusedMb} MB)
                </h3>
                <p style="margin:4px 0 0; font-size:0.8rem; color:#475569;">
                  Cloudflare D1/R2 unused: <strong>${summary.cloudflareUnusedCount}</strong> · GitHub (<code>${escapeHTML((data && data.repo) || 'suyi-kyaw/edu-learning-hub')}</code>) unused: <strong>${summary.githubUnusedCount}</strong> · Protected active media: <strong style="color:#047857;">${summary.activeCount} kept safe</strong>
                </p>
                ${catBadges ? `<div style="margin-top:8px; display:flex; gap:6px; flex-wrap:wrap;">${catBadges}</div>` : ''}
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                ${
                  unusedItems.length > 0
                    ? `<button type="button" class="admin-btn admin-btn-primary admin-btn-sm" id="btnConnExecuteMediaCleanup" disabled style="background:#dc2626; border-color:#dc2626; opacity:0.55; cursor:not-allowed;">Delete Selected (0)</button>`
                    : `<span style="background:#d1fae5; color:#047857; padding:6px 12px; border-radius:6px; font-size:0.8rem; font-weight:700;">All Cloudflare &amp; GitHub Media Clean</span>`
                }
                <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="btnConnCloseCleanupPreview">Close</button>
              </div>
            </div>

            ${
              unusedItems.length > 0
                ? `<div style="max-height:360px; overflow-y:auto; margin-top:12px; border:1px solid #e2e8f0; border-radius:8px;">
                    <table style="width:100%; border-collapse:collapse; font-size:0.78rem;">
                      <thead>
                        <tr style="text-align:left; background:#f8fafc; color:#475569; position:sticky; top:0; z-index:2; box-shadow:0 1px 0 #e2e8f0;">
                          <th style="padding:8px;">#</th>
                          <th style="padding:8px;">Type</th>
                          <th style="padding:8px;">File Path / Media ID</th>
                          <th style="padding:8px;">Size</th>
                          <th style="padding:8px;">Location</th>
                          <th style="padding:8px;">Status / Duplicate Info</th>
                          <th style="padding:8px; text-align:right; white-space:nowrap;">
                            <label style="display:inline-flex; align-items:center; justify-content:flex-end; gap:6px; cursor:pointer; user-select:none; font-weight:700; color:#334155;">
                              <input
                                type="checkbox"
                                id="chkConnCleanupSelectAll"
                                title="Select or deselect all unused files"
                                style="width:15px; height:15px; margin:0; cursor:pointer; accent-color:#dc2626;"
                              />
                              <span>Select All</span>
                            </label>
                          </th>
                        </tr>
                      </thead>
                      <tbody>${rowsHtml}</tbody>
                    </table>
                  </div>`
                : ''
            }

            <details style="margin-top:10px; font-size:0.79rem; color:#334155;">
              <summary style="cursor:pointer; font-weight:700; color:#047857;">
                View Protected Active Media Files (${summary.activeCount} files kept safe)
              </summary>
              <ul style="max-height:200px; overflow-y:auto; margin:8px 0 0; padding-left:20px;">
                ${activeListHtml || '<li>No active files listed</li>'}
              </ul>
            </details>
          </div>
        `;

        const closeBtn = document.getElementById('btnConnCloseCleanupPreview');
        if (closeBtn) {
          closeBtn.onclick = () => {
            cleanupPreviewWrap.hidden = true;
          };
        }

        const execBtn = document.getElementById('btnConnExecuteMediaCleanup');
        const selectAllChk = document.getElementById('chkConnCleanupSelectAll');
        const rowCheckboxes = Array.from(cleanupPreviewWrap.querySelectorAll('.conn-cleanup-row-chk'));
        const rowDeleteBtns = Array.from(cleanupPreviewWrap.querySelectorAll('.conn-cleanup-row-delete'));

        const getSelectedItems = () =>
          rowEntries.filter((entry) => selectedKeys.has(entry.rowKey)).map((entry) => entry.item);

        const syncSelectionUi = () => {
          const total = rowEntries.length;
          const selectedCount = selectedKeys.size;
          let selectedBytes = 0;

          rowCheckboxes.forEach((chk) => {
            const key = String(chk.getAttribute('data-cleanup-key') || '');
            const isChecked = selectedKeys.has(key);
            chk.checked = isChecked;
            const tr = chk.closest('tr');
            if (tr) {
              tr.style.backgroundColor = isChecked ? '#fff1f2' : '';
            }
          });

          for (const key of selectedKeys) {
            const entry = entryByKey.get(key);
            if (entry && entry.item) {
              selectedBytes += Math.max(0, Number(entry.item.sizeBytes || 0));
            }
          }

          if (selectAllChk) {
            selectAllChk.checked = total > 0 && selectedCount === total;
            selectAllChk.indeterminate = selectedCount > 0 && selectedCount < total;
          }

          if (execBtn && !isExecutingCleanup) {
            if (selectedCount === 0) {
              execBtn.disabled = true;
              execBtn.style.opacity = '0.55';
              execBtn.style.cursor = 'not-allowed';
              execBtn.textContent = 'Delete Selected (0)';
            } else {
              execBtn.disabled = false;
              execBtn.style.opacity = '1';
              execBtn.style.cursor = 'pointer';
              execBtn.textContent = `Delete Selected (${selectedCount} · ${formatCleanupSizeLabel(selectedBytes)})`;
            }
          }
        };

        const setCleanupControlsBusy = (busy, label) => {
          isExecutingCleanup = Boolean(busy);
          if (selectAllChk) selectAllChk.disabled = isExecutingCleanup;
          rowCheckboxes.forEach((chk) => {
            chk.disabled = isExecutingCleanup;
          });
          rowDeleteBtns.forEach((btn) => {
            btn.disabled = isExecutingCleanup;
            btn.style.opacity = isExecutingCleanup ? '0.5' : '1';
            btn.style.cursor = isExecutingCleanup ? 'not-allowed' : 'pointer';
          });
          if (execBtn) {
            if (isExecutingCleanup) {
              execBtn.disabled = true;
              execBtn.style.opacity = '0.75';
              execBtn.style.cursor = 'wait';
              execBtn.textContent = label || 'Deleting selected files…';
            } else {
              syncSelectionUi();
            }
          }
        };

        const executeCleanupForItems = async (targetItems) => {
          const items = Array.isArray(targetItems) ? targetItems.filter(Boolean) : [];
          if (!items.length || isExecutingCleanup) return;
          const countLabel = items.length === 1 ? '1 Selected File' : `${items.length} Selected Files`;
          setCleanupControlsBusy(true, `Deleting ${countLabel} across Cloudflare & GitHub…`);
          try {
            await promotePendingLocalDraftsBeforeScan();
            const authHeaders = await buildAdminAuthHeaders();
            const preserveMediaIds = collectActiveInMemoryMediaIds();
            const { authoritativeActivePaths } = collectAuthoritativeClientActiveSet(preserveMediaIds);
            const selectedItemsPayload = items.map((u, idx) => ({
              key: getCleanupRowKey(u, idx),
              path: String(u.path || '').trim(),
              mediaId: String(u.mediaId || '').trim()
            }));
            const unusedPaths = items.map((u) => u.path || u.mediaId).filter(Boolean);
            let { res, data: execData, error } = await connFetchJson(
              '/api/admin/media-cleanup-execute',
              {
                method: 'POST',
                headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
                body: JSON.stringify({
                  preserveMediaIds,
                  authoritativeActivePaths,
                  selectedItems: selectedItemsPayload,
                  unusedPaths
                })
              },
              { retries: 1, timeoutMs: 180000 }
            );
            // Only allow legacy fallback if ALL unused items were selected; never wipe unselected files on older deployments
            if (res && res.status === 404) {
              if (items.length === unusedItems.length) {
                const recData = await runBatchedAdminReclaimStorage({
                  authHeaders,
                  aggressive: true,
                  timeoutMs: 180000,
                  maxOffloadBatch: 5,
                  preserveMediaIds,
                  explicitBase: resolveConnOverrideBase()
                });
                const cleanedCount = Number(recData.staleDeleted || 0) + Number(recData.duplicatesDeleted || 0);
                execData = {
                  ok: true,
                  totalDeletedCount: cleanedCount,
                  deletedCloudflareCount: cleanedCount,
                  deletedGitHubCount: 0,
                  reclaimedMb: Number(recData.freedMb || 0)
                };
                res = { ok: true, status: 200 };
              } else {
                throw new Error(
                  'Selective deletion requires the updated cleanup endpoint. Please deploy the latest Worker or use the local Admin server.'
                );
              }
            }
            if (!res.ok || !execData || !execData.ok) {
              throw new Error(error || (execData && execData.error) || `Media cleanup failed (HTTP ${res.status}).`);
            }
            const ghWarn = execData.githubError ? ` (GitHub note: ${execData.githubError})` : '';
            const doneMsg = `Deleted ${execData.totalDeletedCount || 0} selected media file(s) (${execData.reclaimedMb || 0} MB reclaimed: ${execData.deletedCloudflareCount || 0} removed from Cloudflare D1/R2, ${execData.deletedGitHubCount || 0} deleted from GitHub).${ghWarn}`;
            if (workerStatusEl) {
              workerStatusEl.style.color = '#059669';
              workerStatusEl.textContent = doneMsg;
            }
            toast(doneMsg);
            // Re-scan to show the clean post-deletion state (resets checkboxes cleanly to unchecked)
            const refreshRes = await connFetchJson(
              '/api/admin/media-cleanup-preview',
              {
                method: 'POST',
                headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
                body: JSON.stringify({ preserveMediaIds, authoritativeActivePaths })
              },
              { retries: 0, timeoutMs: 60000 }
            );
            if (refreshRes.res.ok && refreshRes.data && refreshRes.data.ok) {
              renderCleanupPreviewPanel(refreshRes.data);
            } else {
              const fbPreview = await buildFallbackMediaCleanupPreview(authHeaders, preserveMediaIds);
              renderCleanupPreviewPanel(fbPreview);
            }
            void updateBackendBadge();
            await loadConnectionMatrix();
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to delete selected unused media.';
            toast(msg, 'error');
            setCleanupControlsBusy(false);
          }
        };

        if (selectAllChk) {
          selectAllChk.onchange = () => {
            if (isExecutingCleanup) return;
            if (selectAllChk.checked) {
              rowEntries.forEach((entry) => selectedKeys.add(entry.rowKey));
            } else {
              selectedKeys.clear();
            }
            syncSelectionUi();
          };
        }

        rowCheckboxes.forEach((chk) => {
          chk.onchange = () => {
            if (isExecutingCleanup) return;
            const key = String(chk.getAttribute('data-cleanup-key') || '');
            if (!key) return;
            if (chk.checked) {
              selectedKeys.add(key);
            } else {
              selectedKeys.delete(key);
            }
            syncSelectionUi();
          };
        });

        rowDeleteBtns.forEach((btn) => {
          btn.onclick = () => {
            if (isExecutingCleanup) return;
            const key = String(btn.getAttribute('data-cleanup-key') || '');
            const entry = entryByKey.get(key);
            if (!entry || !entry.item) return;
            const target = entry.item;
            const label = target.path || target.name || target.mediaId || 'this file';
            openConfirmDialog({
              title: 'Delete Unused Media File',
              message: `Permanently delete "${label}" (${target.sizeLabel || '0 B'}) from ${getLocationText(target.location)}? Other unused files and protected active media will stay untouched.`,
              confirmLabel: 'Delete File',
              onConfirm: () => executeCleanupForItems([target])
            });
          };
        });

        if (execBtn) {
          execBtn.onclick = () => {
            if (isExecutingCleanup) return;
            const chosenItems = getSelectedItems();
            if (!chosenItems.length) return;
            const chosenBytes = chosenItems.reduce((sum, u) => sum + Math.max(0, Number(u.sizeBytes || 0)), 0);
            const chosenSizeLabel = formatCleanupSizeLabel(chosenBytes);
            openConfirmDialog({
              title: 'Delete Selected Unused Media',
              message: `Permanently delete ${chosenItems.length} selected unused file${chosenItems.length === 1 ? '' : 's'} (${chosenSizeLabel}) from Cloudflare D1/R2 and GitHub? Unselected files and protected active media will not be touched.`,
              confirmLabel: `Delete ${chosenItems.length} File${chosenItems.length === 1 ? '' : 's'}`,
              onConfirm: () => executeCleanupForItems(chosenItems)
            });
          };
        }

        syncSelectionUi();
      };

      scanUnusedBtn.onclick = async () => {
        const origText = scanUnusedBtn.textContent;
        scanUnusedBtn.disabled = true;
        scanUnusedBtn.textContent = 'Scanning Cloudflare & GitHub…';
        cleanupPreviewWrap.hidden = false;
        cleanupPreviewWrap.innerHTML = '<div style="padding:12px; border:1px solid #e2e8f0; border-radius:8px; background:#f8fafc; font-size:0.82rem; color:#475569;">Scanning Cloudflare D1/R2 and GitHub repository (<code>suyi-kyaw/edu-learning-hub</code>) for unused and duplicate media files…</div>';
        try {
          await promotePendingLocalDraftsBeforeScan();
          const authHeaders = await buildAdminAuthHeaders();
          const preserveMediaIds = collectActiveInMemoryMediaIds();
          const { authoritativeActivePaths } = collectAuthoritativeClientActiveSet(preserveMediaIds);
          let { res, data, error } = await connFetchJson(
            '/api/admin/media-cleanup-preview',
            {
              method: 'POST',
              headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
              body: JSON.stringify({ preserveMediaIds, authoritativeActivePaths })
            },
            { retries: 1, timeoutMs: 60000 }
          );
          if (res && res.status === 404) {
            data = await buildFallbackMediaCleanupPreview(authHeaders, preserveMediaIds);
            res = { ok: true, status: 200 };
          }
          if (!res.ok || !data || !data.ok) {
            throw new Error(error || (data && data.error) || `Media scan failed (HTTP ${res.status}).`);
          }
          renderCleanupPreviewPanel(data);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Could not scan unused media.';
          cleanupPreviewWrap.innerHTML = `<div style="padding:12px; border:1px solid #fecaca; border-radius:8px; background:#fef2f2; font-size:0.82rem; color:#dc2626;"><strong>Media Scan Failed:</strong> ${escapeHTML(msg)}</div>`;
          toast(msg, 'error');
        } finally {
          scanUnusedBtn.disabled = false;
          scanUnusedBtn.textContent = origText || 'Scan & Clean Unused Media';
        }
      };
    }

    if (masterSyncBtn) {
      masterSyncBtn.onclick = async () => {
        const origText = masterSyncBtn.textContent;
        masterSyncBtn.disabled = true;
        masterSyncBtn.textContent = 'Syncing Latest Data & Media…';
        if (masterStatusEl) {
          masterStatusEl.hidden = false;
          masterStatusEl.style.color = '#334155';
          masterStatusEl.textContent = 'Step 1/3: Promoting pending local drafts & newer Firebase Cloud edits to Cloudflare D1 and GitHub Excel…';
        }

        try {
          const store = getContentStore();
          const authHeaders = await buildAdminAuthHeaders();
          const failedList = [];
          let totalPromoted = 0;

          // Step 1/3 (Draft-First & Newest-Cloud-First):
          // Upload any pending local browser drafts AND push any strictly newer Firebase Cloud workbooks BEFORE D1 <-> GitHub sync
          const pendingDrafts = store && typeof store.getPendingDraftSummary === 'function' ? store.getPendingDraftSummary() : [];
          const draftMap = {};
          pendingDrafts.forEach((d) => { draftMap[d.domain] = d; });
          const fbSnapshots =
            store && typeof store.getCloudRelaySnapshotAll === 'function'
              ? await store.getCloudRelaySnapshotAll(true).catch(() => ({}))
              : {};
          const fbSiteCfg =
            window.LinguaAuth && typeof window.LinguaAuth.fetchSiteConfigFromFirestore === 'function'
              ? await window.LinguaAuth.fetchSiteConfigFromFirestore().catch(() => null)
              : null;

          let preStatusDomains = {};
          let workerReachable = true;
          try {
            const preCheck = await connFetchJson(
              '/api/admin/connection-status?t=' + Date.now(),
              { method: 'GET', headers: authHeaders },
              { retries: 0, timeoutMs: 9000 }
            );
            if (preCheck.res.ok && preCheck.data && preCheck.data.success) {
              preStatusDomains = preCheck.data.domains || {};
            } else {
              workerReachable = false;
            }
          } catch (_) {
            workerReachable = false;
          }

          // If Cloudflare Worker is completely unreachable (non-VPN), upload local drafts to Firebase Cloud Relay right away!
          if (!workerReachable) {
            let fbUploaded = 0;
            for (const d of pendingDrafts) {
              const resFb = await syncSingleDomainWithCloudFallback(d.domain, d.sheets, d.updatedAt || new Date().toISOString());
              if (resFb && (resFb.firebaseSynced || resFb.syncedToServer)) {
                fbUploaded += 1;
              } else if (resFb && resFb.error) {
                failedList.push(`${d.domain}: ${resFb.error}`);
              }
            }
            const offlineMsg = fbUploaded > 0
              ? `Cloudflare Worker is offline (Non-VPN) — uploaded ${fbUploaded} draft(s) to Firebase Cloud! Every browser and device can see these updates now. Run Connection → Sync when on a VPN/connected network to mirror to GitHub Excel.`
              : failedList.length
              ? `Cloudflare Worker offline · ${failedList.join('; ')}`
              : 'Cloudflare Worker is offline (Non-VPN) and no pending local drafts were found in this browser.';
            if (masterStatusEl) {
              masterStatusEl.style.color = fbUploaded > 0 ? '#059669' : '#d97706';
              masterStatusEl.textContent = offlineMsg;
            }
            toast(offlineMsg, fbUploaded > 0 ? 'success' : 'info');
            await loadAllContentData(true);
            refreshLocalDraftBanner();
            void updateBackendBadge();
            await loadConnectionMatrix();
            return;
          }

          // Promote strictly newer Firebase Cloud / local pending Homepage siteConfig before syncing domains
          const homeRemoteInfo = preStatusDomains.homepage || {};
          const homeRemoteMaxMs = Math.max(
            parseTsMsSafe(homeRemoteInfo.d1UpdatedAt),
            parseTsMsSafe(homeRemoteInfo.githubUpdatedAt || homeRemoteInfo.excelUpdatedAt)
          );
          const localCfg = state.siteConfig || (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === 'function' ? window.LinguaAuth.getSiteConfig() : null);
          const localCfgMs = localCfg ? parseTsMsSafe(localCfg.updatedAt) : 0;
          const fbCfgMs = fbSiteCfg ? parseTsMsSafe(fbSiteCfg.updatedAt) : 0;
          let siteCfgToPromote = null;
          let siteCfgSource = '';
          if (localCfg && localCfg._pendingServerSync && localCfgMs > homeRemoteMaxMs + 2000 && (!fbSiteCfg || localCfgMs >= fbCfgMs)) {
            siteCfgToPromote = localCfg;
            siteCfgSource = 'Local Browser Draft';
          } else if (fbSiteCfg && fbCfgMs > homeRemoteMaxMs + 2000) {
            siteCfgToPromote = fbSiteCfg;
            siteCfgSource = 'Firebase Cloud Relay';
          }
          if (siteCfgToPromote) {
            if (masterStatusEl) {
              masterStatusEl.textContent = `Step 1/3: Promoting ${siteCfgSource} (homepage) to Cloudflare D1 & GitHub…`;
            }
            const scPromo = await connFetchJson(
              '/api/admin/site-config',
              {
                method: 'PUT',
                headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
                body: JSON.stringify(siteCfgToPromote)
              },
              { retries: 1, timeoutMs: 180000 }
            );
            if (scPromo.res.ok && scPromo.data && scPromo.data.success !== false) {
              totalPromoted += 1;
            } else {
              failedList.push(`Promote homepage: ${scPromo.error || (scPromo.data && scPromo.data.error) || 'failed'}`);
            }
          }

          const workbookDomains = ['lessons', 'stories', 'reels'];
          for (const wbDomain of workbookDomains) {
            const dDraft = draftMap[wbDomain] || null;
            const dFb = (fbSnapshots && fbSnapshots[wbDomain]) || null;
            const remoteInfo = preStatusDomains[wbDomain] || {};
            const remoteMaxMs = Math.max(
              parseTsMsSafe(remoteInfo.d1UpdatedAt),
              parseTsMsSafe(remoteInfo.githubUpdatedAt || remoteInfo.excelUpdatedAt)
            );
            const draftMs = dDraft ? parseTsMsSafe(dDraft.updatedAt) : 0;
            const fbMs = dFb ? parseTsMsSafe(dFb.updatedAt) : 0;

            let candidateToPromote = null;
            let candidateSource = '';
            const draftNeedsPromote = Boolean(dDraft && (dDraft.pendingSync || !dDraft.githubSynced || draftMs > remoteMaxMs + 2000));
            const fbNeedsPromote = Boolean(dFb && dFb.sheets && fbMs > remoteMaxMs + 2000);

            if (draftNeedsPromote && (!fbNeedsPromote || draftMs >= fbMs)) {
              candidateToPromote = { sheets: dDraft.sheets, updatedAt: dDraft.updatedAt || new Date().toISOString() };
              candidateSource = 'Local Browser Draft';
            } else if (fbNeedsPromote) {
              candidateToPromote = { sheets: dFb.sheets, updatedAt: dFb.updatedAt || new Date().toISOString() };
              candidateSource = 'Firebase Cloud Relay';
            }

            if (candidateToPromote && store && typeof store.syncDomainToServer === 'function') {
              if (masterStatusEl) {
                masterStatusEl.textContent = `Step 1/3: Promoting ${candidateSource} (${wbDomain}) to Cloudflare D1 & GitHub Excel…`;
              }
              const promoRes = await store.syncDomainToServer(wbDomain, candidateToPromote.sheets, {
                updatedAt: candidateToPromote.updatedAt,
                skipFirebaseFallback: true,
                timeoutMs: 180000
              });
              if (promoRes && promoRes.syncedToServer) {
                totalPromoted += 1;
              } else {
                failedList.push(`Promote ${wbDomain}: ${(promoRes && promoRes.error) || 'failed'}`);
              }
            }
          }

          // Collect every Cloudflare /api/media/... or assets/.../<id>.<ext> ID referenced in Firebase Cloud, pending drafts, or local state
          const preserveMediaIds = collectActiveInMemoryMediaIds([pendingDrafts, fbSnapshots, fbSiteCfg]);

          // Step 2/3: Migrate unsynced Cloudflare-only media 1 file per Worker call (3-minute timeout, retry once then skip)
          // and run duplicate cleanup + D1 chunk offloading in fast bounded batches
          if (masterStatusEl) {
            masterStatusEl.textContent = 'Step 2/3: Planning active Cloudflare media migration to GitHub…';
          }
          let totalMediaSynced = 0;
          let totalLinksRewritten = 0;
          let totalCleanedUnused = 0;
          let totalFreedMb = 0;
          let lastUnusedSkipped = 0;
          let mediaPermBlocked = false;
          const skippedMediaIds = new Set();

          const handleStep2PermCheck = (mData, rawErr) => {
            const mErr = String((mData && mData.error) || rawErr || '').trim();
            if (isGithubTokenPermissionError(mErr, mData && mData.errorCode)) {
              mediaPermBlocked = true;
              setGithubTokenFixGuideVisible(true);
              const isBadCreds = (mData && mData.errorCode === 'invalid_token') || /bad credentials|401/i.test(mErr);
              const msgText = isBadCreds
                ? `Stopped: GitHub rejected GITHUB_TOKEN (${mErr || 'Bad credentials'}). Paste only the raw github_pat_... token in Cloudflare Secrets and click Save & Deploy.`
                : `Stopped: GitHub token needs "Contents: Read and write" permission (${mErr || '403'}). Follow the Token Fix Guide below, then retry.`;
              if (masterStatusEl) {
                masterStatusEl.style.color = '#dc2626';
                masterStatusEl.textContent = msgText;
              }
              toast(msgText, 'error');
              return true;
            }
            return false;
          };

          const recordStep2BatchMetrics = (mData) => {
            if (!mData) return 0;
            const batchSynced = Number(mData.syncedCount || 0);
            totalCleanedUnused += Number(mData.cleanedUnusedCount || 0);
            totalFreedMb = Number((totalFreedMb + Number(mData.freedMb || 0)).toFixed(2));
            lastUnusedSkipped = Number(mData.unusedSkippedCount || 0);
            totalMediaSynced += batchSynced;
            totalLinksRewritten += Number(mData.rewrittenRefs || 0);
            return batchSynced;
          };

          // Phase 2A: Request lightweight active queue plan (and rewrite any already-synced active media links)
          let plannedQueue = null;
          let initialRemaining = 0;
          try {
            const planCall = await connFetchJson(
              '/api/admin/sync-media-to-github',
              {
                method: 'POST',
                headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
                body: JSON.stringify({
                  planOnly: true,
                  batchSize: 1,
                  skipWorkbookRebuild: true,
                  activeOnly: true,
                  cleanupUnusedDuplicates: false,
                  skipReclaim: true,
                  preserveMediaIds
                })
              },
              { retries: 0, timeoutMs: 180000 }
            );
            if (handleStep2PermCheck(planCall.data, planCall.error)) {
              await loadConnectionMatrix();
              return;
            }
            if (planCall.res.ok && planCall.data) {
              recordStep2BatchMetrics(planCall.data);
              initialRemaining = Number(planCall.data.remainingCount || 0);
              if (Array.isArray(planCall.data.plannedQueue)) {
                plannedQueue = planCall.data.plannedQueue;
              }
            }
          } catch (_) {
            // If planning call fails on an older Worker or transient glitch, fall back to sequential loop below
          }

          // Phase 2B: Migrate active unsynced files 1 by 1 with 3-minute timeout and retry-once-then-skip resilience
          if (Array.isArray(plannedQueue)) {
            for (let idx = 0; idx < plannedQueue.length; idx++) {
              const item = plannedQueue[idx];
              const fileLabel = item && item.filename ? item.filename : `file #${idx + 1}`;
              const sizeMb = item && item.sizeBytes ? `${(Number(item.sizeBytes) / (1024 * 1024)).toFixed(1)} MB` : '';
              let fileMigrated = false;
              let lastFileErr = '';

              for (let attempt = 0; attempt < 2; attempt++) {
                if (masterStatusEl) {
                  masterStatusEl.textContent =
                    attempt === 0
                      ? `Step 2/3: Migrating "${fileLabel}"${sizeMb ? ` (${sizeMb})` : ''} to GitHub (${idx + 1}/${plannedQueue.length})…`
                      : `Step 2/3: Retrying "${fileLabel}"${sizeMb ? ` (${sizeMb})` : ''} (attempt 2/2)…`;
                }
                try {
                  const { res: mRes, data: mData, error: mCallErr } = await connFetchJson(
                    '/api/admin/sync-media-to-github',
                    {
                      method: 'POST',
                      headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
                      body: JSON.stringify({
                        targetMediaId: item.id,
                        batchSize: 1,
                        skipWorkbookRebuild: true,
                        activeOnly: true,
                        cleanupUnusedDuplicates: false,
                        skipReclaim: true,
                        skipMediaIds: Array.from(skippedMediaIds),
                        preserveMediaIds
                      })
                    },
                    { retries: 0, timeoutMs: 180000 }
                  );
                  if (handleStep2PermCheck(mData, mCallErr)) {
                    break;
                  }
                  if (mRes.ok && mData) {
                    const failedInCall = Array.isArray(mData.failedItems) && mData.failedItems.length > 0;
                    if (!failedInCall) {
                      recordStep2BatchMetrics(mData);
                      fileMigrated = true;
                      break;
                    }
                    lastFileErr = String(mData.failedItems[0].error || mData.error || 'GitHub migration failed');
                  } else {
                    lastFileErr = String(mCallErr || (mData && mData.error) || `HTTP ${mRes.status}`);
                  }
                } catch (stepErr) {
                  lastFileErr = stepErr instanceof Error ? stepErr.message : 'Request timed out';
                }
                if (mediaPermBlocked) break;
                if (attempt === 0) {
                  await new Promise((r) => setTimeout(r, 1200));
                }
              }

              if (mediaPermBlocked) break;
              if (!fileMigrated) {
                if (item && item.id) skippedMediaIds.add(String(item.id));
                failedList.push(`Media ${fileLabel}: ${lastFileErr || 'skipped after retry'}`);
              }
            }
          } else if (initialRemaining > 0 || plannedQueue === null) {
            // Backward-compatible sequential fallback if remote Worker does not yet return plannedQueue
            for (let round = 0; round < 120; round++) {
              let roundOk = false;
              let lastRoundErr = '';
              let shouldStopLoop = false;

              for (let attempt = 0; attempt < 2; attempt++) {
                if (masterStatusEl) {
                  masterStatusEl.textContent =
                    attempt === 0
                      ? `Step 2/3: Migrating active Cloudflare media to GitHub (batch #${round + 1})…`
                      : `Step 2/3: Retrying active media batch #${round + 1} (attempt 2/2)…`;
                }
                try {
                  const { res: mRes, data: mData, error: mCallErr } = await connFetchJson(
                    '/api/admin/sync-media-to-github',
                    {
                      method: 'POST',
                      headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
                      body: JSON.stringify({
                        batchSize: 1,
                        skipWorkbookRebuild: true,
                        activeOnly: true,
                        cleanupUnusedDuplicates: false,
                        skipReclaim: true,
                        skipMediaIds: Array.from(skippedMediaIds),
                        preserveMediaIds
                      })
                    },
                    { retries: 0, timeoutMs: 180000 }
                  );
                  if (handleStep2PermCheck(mData, mCallErr)) {
                    break;
                  }
                  if (mRes.ok && mData) {
                    const batchSynced = recordStep2BatchMetrics(mData);
                    const remaining = Number(mData.remainingCount || 0);
                    if (Array.isArray(mData.failedItems) && mData.failedItems.length) {
                      mData.failedItems.forEach((f) => {
                        if (f && f.filename) failedList.push(`${f.filename}: ${f.error || 'failed'}`);
                      });
                    }
                    if (masterStatusEl && (totalMediaSynced > 0 || remaining > 0)) {
                      masterStatusEl.textContent = `Step 2/3: Migrated ${totalMediaSynced} active media file(s) to GitHub (${remaining} active remaining)…`;
                    }
                    roundOk = true;
                    if (remaining <= 0 || batchSynced <= 0) {
                      shouldStopLoop = true;
                    }
                    break;
                  }
                  lastRoundErr = String(mCallErr || (mData && mData.error) || `HTTP ${mRes.status}`);
                } catch (roundErr) {
                  lastRoundErr = roundErr instanceof Error ? roundErr.message : 'Request timed out';
                }
                if (mediaPermBlocked) break;
                if (attempt === 0) {
                  await new Promise((r) => setTimeout(r, 1200));
                }
              }

              if (mediaPermBlocked || shouldStopLoop) break;
              if (!roundOk) {
                failedList.push(`Step 2 media batch #${round + 1}: ${lastRoundErr || 'skipped after retry'}`);
                break;
              }
            }
          }

          if (mediaPermBlocked) {
            await loadConnectionMatrix();
            return;
          }

          // Phase 2C: Batched duplicate cleanup & D1 synced-chunk offloading (<=5 files per Worker call, 3-minute timeout)
          if (masterStatusEl) {
            masterStatusEl.textContent = 'Step 2/3: Cleaning unused duplicates & offloading synced D1 storage in batches…';
          }
          try {
            const reclaimData = await runBatchedAdminReclaimStorage({
              authHeaders,
              aggressive: false,
              timeoutMs: 180000,
              maxOffloadBatch: 5,
              preserveMediaIds,
              explicitBase: resolveConnOverrideBase(),
              onProgress: (p) => {
                if (masterStatusEl) {
                  const cleanNote = (p.staleDeleted + p.duplicatesDeleted) > 0
                    ? ` · ${p.staleDeleted + p.duplicatesDeleted} duplicate(s) cleaned`
                    : '';
                  const freeNote = p.freedMb > 0 ? ` · ${p.freedMb} MB D1 freed` : '';
                  const leftNote = p.remainingToOffload > 0 ? ` (${p.remainingToOffload} synced file(s) left to offload)` : '';
                  masterStatusEl.textContent = `Step 2/3: Cleaning duplicates & offloading D1 storage${cleanNote}${freeNote}${leftNote}…`;
                }
              }
            });
            if (reclaimData) {
              totalCleanedUnused += Number(reclaimData.staleDeleted || 0) + Number(reclaimData.duplicatesDeleted || 0);
              totalFreedMb = Number((totalFreedMb + Number(reclaimData.freedMb || 0)).toFixed(2));
              lastUnusedSkipped = 0;
            }
          } catch (_) {
            // Non-fatal if older Worker deployment lacks /api/admin/reclaim-storage
          }

          // Step 3/3: Run timestamp-guarded latest-wins sync ONE domain per Worker call (3-minute timeout)
          const domainSteps = [
            { key: 'homepage', label: 'Homepage & Contact' },
            { key: 'stories', label: 'Stories & Exercises' },
            { key: 'reels', label: 'Short Reels' },
            { key: 'lessons', label: 'Lessons, Writing & Games' },
            { key: 'users', label: 'Users & Memberships' }
          ];

          let totalPushed = 0;
          let totalPulled = 0;
          let domainPermBlocked = false;

          for (let i = 0; i < domainSteps.length; i++) {
            const step = domainSteps[i];
            if (masterStatusEl) {
              masterStatusEl.textContent = `Step 3/3: Syncing ${step.label} (${i + 1}/${domainSteps.length})…`;
            }
            const { res: cRes, data: cData, error: cErr } = await connFetchJson(
              '/api/admin/connection-sync',
              {
                method: 'POST',
                headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders),
                body: JSON.stringify({ domain: step.key })
              },
              { retries: 1, timeoutMs: 180000 }
            );
            if (!cRes.ok || !cData) {
              const errMsg = cErr || (cData && cData.error) || `Connection sync failed for ${step.label} (HTTP ${cRes.status}).`;
              failedList.push(`${step.label}: ${errMsg}`);
              if (isGithubTokenPermissionError(errMsg, cData && cData.errorCode)) {
                setGithubTokenFixGuideVisible(true);
                domainPermBlocked = true;
                break;
              }
              continue;
            }

            if (cData.errorCode && isGithubTokenPermissionError('', cData.errorCode)) {
              setGithubTokenFixGuideVisible(true);
              domainPermBlocked = true;
            }

            totalPushed += Number(cData.pushedCount || 0);
            totalPulled += Number(cData.pulledCount || 0);
            const stepRes = (cData.results && cData.results[step.key]) || null;
            if (stepRes && stepRes.ok) {
              recordRecentGithubSyncStamp(step.key, stepRes.updatedAt || cData.timestamp || new Date().toISOString());
            } else if (stepRes && !stepRes.ok) {
              const stepErr = String(stepRes.error || 'failed');
              failedList.push(`${step.label}: ${stepErr}`);
              if (isGithubTokenPermissionError(stepErr, stepRes.errorCode)) {
                setGithubTokenFixGuideVisible(true);
                domainPermBlocked = true;
                break;
              }
            }
          }

          // Reload Admin state & browser caches so every tab immediately reflects the newest games, writing, stories, and reels
          await loadAllContentData(true);

          // Mirror final canonical state to Firebase Cloud Relay (if Google admin session is active) so non-VPN devices stay 100% matched
          const mirrorTasks = [];
          if (store && typeof store.mirrorWorkbookToFirebaseCloud === 'function') {
            const dsAll = typeof store.getAllDataSourceStatuses === 'function' ? store.getAllDataSourceStatuses() : {};
            const mirrorPairs = [
              { domain: 'lessons', sheets: state.lessonsData, stamp: (dsAll.lessons && dsAll.lessons.updatedAt) || new Date().toISOString() },
              { domain: 'stories', sheets: state.storiesData, stamp: (dsAll.stories && dsAll.stories.updatedAt) || new Date().toISOString() },
              { domain: 'reels', sheets: state.reelsData, stamp: (dsAll.reels && dsAll.reels.updatedAt) || new Date().toISOString() }
            ];
            mirrorPairs.forEach((p) => mirrorTasks.push(store.mirrorWorkbookToFirebaseCloud(p.domain, p.sheets, p.stamp)));
          }
          if (window.LinguaAuth && typeof window.LinguaAuth.mirrorSiteConfigToFirestore === 'function' && state.siteConfig) {
            mirrorTasks.push(window.LinguaAuth.mirrorSiteConfigToFirestore(state.siteConfig));
          }
          if (mirrorTasks.length) {
            await Promise.allSettled(mirrorTasks);
          }

          const summaryParts = [];
          if (totalPromoted > 0) summaryParts.push(`${totalPromoted} local/cloud edit(s) promoted first`);
          if (totalMediaSynced > 0) summaryParts.push(`${totalMediaSynced} active media file(s) migrated`);
          if (totalLinksRewritten > 0) summaryParts.push(`${totalLinksRewritten} link(s) updated to GitHub paths`);
          if (totalCleanedUnused > 0) summaryParts.push(`${totalCleanedUnused} old unused duplicate(s) cleaned up`);
          if (totalFreedMb > 0) summaryParts.push(`${totalFreedMb} MB D1 storage freed`);
          if (totalPushed > 0) summaryParts.push(`${totalPushed} domain(s) pushed Cloudflare → GitHub`);
          if (totalPulled > 0) summaryParts.push(`${totalPulled} domain(s) pulled GitHub → Cloudflare`);
          if (lastUnusedSkipped > 0) summaryParts.push(`${lastUnusedSkipped} old unused duplicate(s) skipped`);
          if (!summaryParts.length && !failedList.length) summaryParts.push('All active pages & media are already in sync');

          const finalMsg = failedList.length
            ? `Sync completed with notes: ${summaryParts.join(', ')} · Issues: ${failedList.join('; ')}`
            : `Sync Complete: ${summaryParts.join(', ')}.`;

          if (masterStatusEl) {
            masterStatusEl.style.color = domainPermBlocked ? '#dc2626' : failedList.length ? '#d97706' : '#059669';
            masterStatusEl.textContent = finalMsg;
          }
          if (!failedList.length && !domainPermBlocked) {
            clearAdminGithubSyncAlert();
          }
          setSyncStatus(failedList.length ? 'Sync completed with notes' : 'All pages & media synced');
          toast(finalMsg, failedList.length ? 'info' : 'success');

          updateNavCounts();
          refreshLocalDraftBanner();
          await loadConnectionMatrix();
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Master sync failed.';
          if (isGithubTokenPermissionError(msg)) setGithubTokenFixGuideVisible(true);
          if (masterStatusEl) {
            masterStatusEl.hidden = false;
            masterStatusEl.style.color = '#dc2626';
            masterStatusEl.textContent = `Sync Error: ${msg}`;
          }
          toast(msg, 'error');
        } finally {
          masterSyncBtn.disabled = false;
          masterSyncBtn.textContent = origText;
        }
      };
    }

    if (refreshBtn) {
      refreshBtn.onclick = () => {
        void loadConnectionMatrix();
      };
    }

    if (exportBtn) {
      exportBtn.onclick = async () => {
        await runAdminExportAllLiveFiles(exportBtn, masterStatusEl);
      };
    }

    const runDomainDiagnostics = async () => {
      const hostVal = document.getElementById('connDiagHostVal');
      const hostSub = document.getElementById('connDiagHostSub');
      const fbVal = document.getElementById('connDiagFbVal');
      const fbSub = document.getElementById('connDiagFbSub');
      const authVal = document.getElementById('connDiagAuthVal');
      const authSub = document.getElementById('connDiagAuthSub');
      const apiVal = document.getElementById('connDiagApiVal');
      const apiSub = document.getElementById('connDiagApiSub');

      const buildVer = (window.LinguaContentStore && window.LinguaContentStore.BUILD_SYNC_VERSION) || 'excel40';
      if (hostVal) hostVal.textContent = `${window.location.hostname || 'local'} · ${buildVer}`;
      if (hostSub) hostSub.textContent = window.location.origin || '';

      try {
        const diag =
          window.LinguaAuth && typeof window.LinguaAuth.getFirebaseDomainDiagnostics === 'function'
            ? await window.LinguaAuth.getFirebaseDomainDiagnostics()
            : null;
        if (fbVal) {
          fbVal.style.color = diag && diag.firestoreReachable ? '#16a34a' : '#d97706';
          fbVal.textContent = diag && diag.firestoreReachable ? 'Connected (Live Primary)' : 'Offline / Retrying';
        }
        if (fbSub && diag) {
          fbSub.textContent = `Project: ${diag.projectId || 'configured'}`;
        }
        if (authVal) {
          authVal.style.color = diag && diag.isAdminVerified ? '#16a34a' : '#d97706';
          authVal.textContent =
            diag && diag.isAdminVerified
              ? 'Verified (syndkyaw@gmail.com)'
              : 'Click "Verify Google Admin" once';
        }
        if (authSub && diag) {
          authSub.textContent = diag.isAdminVerified
            ? 'Ready for instant non-VPN saves & draft uploads'
            : diag.isCustomDomain
            ? `Ensure ${diag.currentHost} is in Firebase Authorized Domains`
            : 'Required once per browser to write directly to Firebase Cloud';
        }
      } catch (_) {}

      if (apiVal) {
        apiVal.style.color = '#64748b';
        apiVal.textContent = 'Testing…';
      }
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const tId = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
        const res = await fetch('https://api.jiede-edu.com/api/health', {
          method: 'GET',
          mode: 'cors',
          cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined
        });
        if (tId) clearTimeout(tId);
        if (apiVal) {
          apiVal.style.color = res.ok ? '#16a34a' : '#dc2626';
          apiVal.textContent = res.ok ? 'HTTP 200 (Ready)' : `HTTP ${res.status} (Blocked / WAF)`;
        }
        if (apiSub) {
          apiSub.textContent = res.ok
            ? 'Custom domain Worker is healthy for non-VPN GitHub sync'
            : 'Follow Step 02 below to bind Worker Custom Domain & clear 403';
        }
      } catch (_) {
        if (apiVal) {
          apiVal.style.color = '#d97706';
          apiVal.textContent = 'Unreachable / CORS Blocked';
        }
        if (apiSub) {
          apiSub.textContent = 'Follow Step 02 below (Firebase Cloud Primary still works without VPN)';
        }
      }
    };

    const diagBtn = document.getElementById('btnConnRunDomainDiagnostics');
    if (diagBtn) {
      diagBtn.onclick = async () => {
        diagBtn.disabled = true;
        diagBtn.textContent = 'Testing…';
        try {
          await runDomainDiagnostics();
          await loadConnectionMatrix();
        } finally {
          diagBtn.disabled = false;
          diagBtn.textContent = 'Test Domain & Cloud Sync';
        }
      };
    }

    const verifyGoogleBtn = document.getElementById('btnConnVerifyGoogleAdmin');
    if (verifyGoogleBtn) {
      verifyGoogleBtn.onclick = async () => {
        if (!window.LinguaAuth || typeof window.LinguaAuth.verifyAdminWithGoogle !== 'function') {
          toast('Google Admin verification helper is unavailable. Reload the page.', 'error');
          return;
        }
        verifyGoogleBtn.disabled = true;
        verifyGoogleBtn.textContent = 'Verifying…';
        try {
          const ok = await window.LinguaAuth.verifyAdminWithGoogle({
            allowRedirect: true,
            resumeKey: 'upload_drafts'
          });
          if (ok) {
            toast('Verified syndkyaw@gmail.com for Firebase Cloud Sync! Non-VPN saves are now active.');
            updateBackendBadge();
            await runDomainDiagnostics();
            await loadConnectionMatrix();
          } else {
            toast('Continuing Google verification via redirect…', 'info');
          }
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Google Admin verification failed.', 'error');
        } finally {
          verifyGoogleBtn.disabled = false;
          verifyGoogleBtn.textContent = 'Verify Google Admin';
        }
      };
    }

    void runDomainDiagnostics();
    void loadConnectionMatrix();
  }

  async function loadAdminClassesData(forceReload = false, options = {}) {
    const silent = Boolean(options && options.silent);
    if (state.classesData.loading && classesLoadPromise) {
      if (!forceReload) return classesLoadPromise;
      await classesLoadPromise.catch(() => {});
    }
    if (state.classesData.loaded && !forceReload) return;
    const auth = window.LinguaAuth;
    if (!auth || typeof auth.adminFetchClassBatches !== 'function') return;
    state.classesData.loading = true;
    classesLoadPromise = (async () => {
      try {
        const res = await auth.adminFetchClassBatches();
        state.classesData.batches = Array.isArray(res?.batches) ? res.batches : [];
        state.classesData.teachers = Array.isArray(res?.teachers) ? res.teachers : [];
        state.classesData.students = Array.isArray(res?.students) ? res.students : [];
        state.classesData.loaded = true;
        updateNavCounts();
      } catch (err) {
        if (!silent || state.activeTab === 'classes') {
          toast(err instanceof Error ? err.message : 'Failed to load class batches.', 'error');
        }
      } finally {
        state.classesData.loading = false;
        classesLoadPromise = null;
        updateNavCounts();
        if (state.activeTab === 'classes') {
          const vp = document.getElementById('adminViewport');
          if (vp) renderClassesTab(vp);
        }
      }
    })();
    return classesLoadPromise;
  }

  function openClassBatchModal(existingBatch) {
    const isEdit = Boolean(existingBatch);
    const teachers = state.classesData.teachers || [];
    const activeStudents = (state.classesData.students || []).filter(
      (s) => String(s.accountStatus || 'active').trim().toLowerCase() !== 'inactive'
    );
    const configuredCourses = getAdminCoursesList();
    const initialCourse = String(existingBatch?.courseLevel || configuredCourses[0] || 'HSK 2').trim() || 'HSK 2';
    const courseOptions = [...configuredCourses];
    if (initialCourse && !courseOptions.some((c) => courseSlug(c) === courseSlug(initialCourse))) {
      courseOptions.unshift(initialCourse);
    }

    const batch = existingBatch || {
      batchId: `batch_${Date.now().toString(36)}`,
      name: '',
      courseLevel: initialCourse,
      lessonId: '',
      lessonTitle: '',
      teacherUid: teachers[0]?.uid || '',
      teacherName: teachers[0]?.displayName || '',
      studentUids: [],
      attendanceByStudent: {},
      scheduleSlots: [],
      sessionNotes: ''
    };
    const selectedSet = new Set(Array.isArray(batch.studentUids) ? batch.studentUids : []);
    const existingAttendanceMap = Object.assign({}, batch.attendanceByStudent || {});

    const getLessonsForCourse = (courseName) => {
      const targetSlug = courseSlug(courseName);
      return (state.lessonsData.Lessons || [])
        .filter((l) => !targetSlug || courseSlug(getLessonCourse(l)) === targetSlug)
        .map((l) => {
          const id = String(l.id || '').trim();
          const title = String(l.title || id || 'Untitled Lesson').trim();
          const cn = String(l.chineseTitle || '').trim();
          return {
            id,
            title,
            label: cn ? `${title} (${cn})` : title
          };
        })
        .filter((l) => Boolean(l.id));
    };

    const formatStudentName = (s) =>
      String(s?.displayName || '').trim() || String(s?.email || '').split('@')[0] || 'Student';

    const buildTriggerLabel = () => {
      const count = selectedSet.size;
      if (count === 0) return 'Select active students (0 selected)';
      const pickedNames = activeStudents
        .filter((s) => selectedSet.has(s.uid))
        .map((s) => formatStudentName(s));
      const preview =
        pickedNames.length > 2
          ? `${pickedNames.slice(0, 2).join(', ')} +${pickedNames.length - 2} more`
          : pickedNames.join(', ');
      return `${count} active student${count === 1 ? '' : 's'} selected${preview ? ` · ${preview}` : ''}`;
    };

    const renderStudentDropdownRows = (filterText) => {
      const q = String(filterText || '').trim().toLowerCase();
      const filtered = activeStudents.filter((s) => {
        if (!q) return true;
        const nm = formatStudentName(s).toLowerCase();
        const em = String(s.email || '').toLowerCase();
        const id = String(s.uid || '').toLowerCase();
        return nm.includes(q) || em.includes(q) || id.includes(q);
      });
      if (!filtered.length) {
        return '<div class="admin-multiselect-empty">No active students match this search.</div>';
      }
      return filtered
        .map((s) => {
          const checked = selectedSet.has(s.uid);
          const nameLabel = formatStudentName(s);
          const emailLabel = String(s.email || '').trim();
          return `
            <label class="admin-multiselect-row ${checked ? 'is-selected' : ''}">
              <input type="checkbox" data-batch-stu-chk="${escapeHTML(s.uid)}" ${checked ? 'checked' : ''} />
              <div class="admin-multiselect-meta">
                <span class="admin-multiselect-name">${escapeHTML(nameLabel)}</span>
                ${emailLabel ? `<span class="admin-multiselect-email">${escapeHTML(emailLabel)}</span>` : ''}
              </div>
              <span class="admin-multiselect-status">Active</span>
            </label>
          `;
        })
        .join('');
    };

    const initialCourseLessons = getLessonsForCourse(batch.courseLevel || initialCourse);
    const renderLessonOptionsHtml = (courseName, chosenLessonId, chosenLessonTitle) => {
      const list = getLessonsForCourse(courseName);
      const idKey = String(chosenLessonId || '').trim();
      const titleKey = String(chosenLessonTitle || '').trim().toLowerCase();
      let matchedId = '';
      if (idKey && list.some((l) => l.id === idKey)) {
        matchedId = idKey;
      } else if (titleKey) {
        const byTitle = list.find((l) => l.title.toLowerCase() === titleKey);
        if (byTitle) matchedId = byTitle.id;
      }
      const opts = [
        `<option value="" data-lesson-title="">-- General Course / All Lessons --</option>`,
        ...list.map(
          (l) =>
            `<option value="${escapeHTML(l.id)}" data-lesson-title="${escapeHTML(l.title)}" ${
              matchedId === l.id ? 'selected' : ''
            }>${escapeHTML(l.label)}</option>`
        )
      ];
      return opts.join('');
    };

    openModal(
      `
      <div class="admin-modal-header">
        <div>
          <h2>${isEdit ? 'Edit Class Batch' : 'Create Class Batch'}</h2>
          <p style="margin:2px 0 0; font-size:0.84rem; color:#64748b;">Select Course Level, Focus Lesson, Assigned Teacher, and active Students. Attendance is marked by teachers inside the Teacher Portal.</p>
        </div>
        <button type="button" class="admin-modal-close" id="btnCloseBatchModal">✕</button>
      </div>
      <form id="adminBatchForm" style="margin-top:14px;">
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:12px;">
          <div class="admin-field">
            <label for="batchNameInp">Batch Name *</label>
            <input type="text" class="admin-input" id="batchNameInp" required maxlength="120" value="${escapeHTML(batch.name)}" placeholder="e.g. HSK 2 Evening Cohort A" />
          </div>
          <div class="admin-field">
            <label for="batchCourseSel">Course Level *</label>
            <select id="batchCourseSel" class="admin-select" required>
              ${courseOptions
                .map(
                  (c) =>
                    `<option value="${escapeHTML(c)}" ${
                      courseSlug(batch.courseLevel || initialCourse) === courseSlug(c) ? 'selected' : ''
                    }>${escapeHTML(c)}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:12px;">
          <div class="admin-field">
            <label for="batchLessonSel">Focus Lesson Title</label>
            <select id="batchLessonSel" class="admin-select">
              ${renderLessonOptionsHtml(batch.courseLevel || initialCourse, batch.lessonId, batch.lessonTitle)}
            </select>
          </div>
          <div class="admin-field">
            <label for="batchTeacherSel">Assigned Teacher *</label>
            <select id="batchTeacherSel" class="admin-select">
              <option value="">-- Unassigned --</option>
              ${teachers
                .map((t) => {
                  const tName = String(t.displayName || '').trim() || String(t.email || '').split('@')[0] || 'Teacher';
                  const tMeta = t.email ? `${tName} · ${t.email} (${t.role})` : `${tName} (${t.role})`;
                  return `<option value="${escapeHTML(t.uid)}" ${batch.teacherUid === t.uid ? 'selected' : ''}>${escapeHTML(tMeta)}</option>`;
                })
                .join('')}
            </select>
          </div>
        </div>

        <div class="admin-field" style="margin-bottom:12px;">
          <label for="batchStuDropdownTrigger">Active Students (<span id="batchSelectedStuCount">${selectedSet.size}</span> selected)</label>
          <div id="batchStudentDropdownWrap" class="admin-multiselect-wrap">
            <button type="button" id="batchStuDropdownTrigger" class="admin-multiselect-trigger" aria-expanded="false" aria-controls="batchStuDropdownPanel">
              <span id="batchStuTriggerText" class="admin-multiselect-trigger-text">${escapeHTML(buildTriggerLabel())}</span>
              <span class="admin-multiselect-caret" aria-hidden="true">▾</span>
            </button>
            <div id="batchStuDropdownPanel" class="admin-multiselect-panel" hidden>
              <div class="admin-multiselect-search-bar">
                <input type="search" id="batchStuFilterInp" class="admin-input" placeholder="Search active students by name or email…" />
              </div>
              <div id="batchStudentChecklist" class="admin-multiselect-list">
                ${renderStudentDropdownRows('')}
              </div>
            </div>
          </div>
        </div>

        <div class="admin-field" style="margin-bottom:16px;">
          <label for="batchNotesInp">Session Notes (Optional)</label>
          <textarea id="batchNotesInp" class="admin-textarea" rows="2" maxlength="4000" placeholder="Shared notes for live online classes…">${escapeHTML(batch.sessionNotes || '')}</textarea>
        </div>

        <div class="admin-modal-actions">
          <button type="button" class="admin-btn admin-btn-secondary" id="btnCancelBatchModal">Cancel</button>
          <button type="submit" class="admin-btn admin-btn-primary" id="btnSubmitBatchModal">Save Class Batch</button>
        </div>
      </form>
      `,
      { guardUnsaved: false }
    );

    const dropdownWrap = document.getElementById('batchStudentDropdownWrap');
    const dropdownTrigger = document.getElementById('batchStuDropdownTrigger');
    const dropdownPanel = document.getElementById('batchStuDropdownPanel');
    const triggerTextEl = document.getElementById('batchStuTriggerText');
    const checklistEl = document.getElementById('batchStudentChecklist');
    const countSpan = document.getElementById('batchSelectedStuCount');
    const filterInp = document.getElementById('batchStuFilterInp');
    const courseSel = document.getElementById('batchCourseSel');
    const lessonSel = document.getElementById('batchLessonSel');

    let isDropdownOpen = false;
    const setDropdownOpen = (nextOpen) => {
      isDropdownOpen = Boolean(nextOpen);
      if (dropdownPanel) dropdownPanel.hidden = !isDropdownOpen;
      if (dropdownTrigger) dropdownTrigger.setAttribute('aria-expanded', isDropdownOpen ? 'true' : 'false');
      if (dropdownWrap) dropdownWrap.classList.toggle('is-open', isDropdownOpen);
      if (isDropdownOpen && filterInp) {
        setTimeout(() => filterInp.focus(), 10);
      }
    };

    const handleOutsideClick = (evt) => {
      if (!dropdownWrap || !dropdownWrap.isConnected) {
        document.removeEventListener('mousedown', handleOutsideClick);
        document.removeEventListener('keydown', handleEscapeDropdown);
        return;
      }
      if (isDropdownOpen && !dropdownWrap.contains(evt.target)) {
        setDropdownOpen(false);
      }
    };

    const handleEscapeDropdown = (evt) => {
      if (!dropdownWrap || !dropdownWrap.isConnected) {
        document.removeEventListener('mousedown', handleOutsideClick);
        document.removeEventListener('keydown', handleEscapeDropdown);
        return;
      }
      if (evt.key === 'Escape' && isDropdownOpen) {
        evt.stopPropagation();
        setDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscapeDropdown);

    const cleanupModalClose = () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscapeDropdown);
      closeModal();
    };

    const closeBtn = document.getElementById('btnCloseBatchModal');
    const cancelBtn = document.getElementById('btnCancelBatchModal');
    if (closeBtn) closeBtn.onclick = cleanupModalClose;
    if (cancelBtn) cancelBtn.onclick = cleanupModalClose;

    if (dropdownTrigger) {
      dropdownTrigger.onclick = () => setDropdownOpen(!isDropdownOpen);
    }

    if (courseSel && lessonSel) {
      courseSel.onchange = () => {
        const currentLessonId = lessonSel.value;
        const currentTitle = lessonSel.selectedOptions?.[0]?.getAttribute('data-lesson-title') || '';
        lessonSel.innerHTML = renderLessonOptionsHtml(courseSel.value, currentLessonId, currentTitle);
      };
    }

    const syncSelectedSummaryUi = () => {
      if (countSpan) countSpan.textContent = String(selectedSet.size);
      if (triggerTextEl) triggerTextEl.textContent = buildTriggerLabel();
    };

    const wireChecklistInputs = () => {
      if (!checklistEl) return;
      checklistEl.querySelectorAll('[data-batch-stu-chk]').forEach((chk) => {
        chk.onchange = () => {
          const uid = chk.getAttribute('data-batch-stu-chk');
          if (!uid) return;
          if (chk.checked) selectedSet.add(uid);
          else selectedSet.delete(uid);
          const rowEl = chk.closest('.admin-multiselect-row');
          if (rowEl) rowEl.classList.toggle('is-selected', chk.checked);
          syncSelectedSummaryUi();
        };
      });
    };
    wireChecklistInputs();

    if (filterInp && checklistEl) {
      filterInp.oninput = () => {
        checklistEl.innerHTML = renderStudentDropdownRows(filterInp.value);
        wireChecklistInputs();
      };
    }

    const formEl = document.getElementById('adminBatchForm');
    if (formEl) {
      formEl.onsubmit = async (e) => {
        e.preventDefault();
        const saveBtn = document.getElementById('btnSubmitBatchModal');
        const tSel = document.getElementById('batchTeacherSel');
        const teacherUid = tSel ? tSel.value : '';
        const teacherObj = teachers.find((t) => t.uid === teacherUid);
        const studentUids = Array.from(selectedSet);
        const preservedAtt = {};
        studentUids.forEach((uid) => {
          if (existingAttendanceMap[uid]) preservedAtt[uid] = existingAttendanceMap[uid];
        });

        const selectedCourse = String(courseSel?.value || initialCourse).trim();
        const selectedLessonId = String(lessonSel?.value || '').trim();
        const selectedLessonTitle = String(
          lessonSel?.selectedOptions?.[0]?.getAttribute('data-lesson-title') || ''
        ).trim();

        const payload = {
          batchId: batch.batchId,
          name: String(document.getElementById('batchNameInp')?.value || '').trim(),
          courseLevel: selectedCourse || 'HSK 2',
          lessonId: selectedLessonId,
          lessonTitle: selectedLessonTitle,
          teacherUid,
          teacherName: teacherObj ? teacherObj.displayName : '',
          studentUids,
          attendanceByStudent: preservedAtt,
          scheduleSlots: Array.isArray(batch.scheduleSlots) ? batch.scheduleSlots : [],
          sessionNotes: String(document.getElementById('batchNotesInp')?.value || '').trim()
        };

        if (saveBtn) {
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving…';
        }
        try {
          const saved = await window.LinguaAuth.adminSaveClassBatch(payload);
          state.classesData.batches = [
            saved,
            ...(state.classesData.batches || []).filter((b) => b.batchId !== saved.batchId)
          ];
          updateNavCounts();
          cleanupModalClose();
          toast(`Saved batch "${saved.name}".`, 'success');
          renderActiveTab();
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Failed to save class batch.', 'error');
          if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save Class Batch';
          }
        }
      };
    }
  }

  function renderClassesTab(viewport) {
    if (!state.classesData.loaded && !state.classesData.loading) {
      void loadAdminClassesData(false);
    }
    const batches = state.classesData.batches || [];

    viewport.innerHTML = `
      <div class="admin-panel-card">
        <div class="admin-panel-head">
          <div>
            <h2>Classes &amp; Batches (${batches.length})</h2>
            <p>Assign teachers and student batches for the Teacher Portal (My Classes, Student Progress, and Online Class).</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="admin-btn admin-btn-secondary" id="btnRefreshClasses">Refresh Batches</button>
            <button type="button" class="admin-btn admin-btn-primary" id="btnCreateClassBatch">+ Create Class Batch</button>
          </div>
        </div>

        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Batch Name</th>
                <th>Course &amp; Focus Lesson</th>
                <th>Assigned Teacher</th>
                <th>Students</th>
                <th>Schedule Slots</th>
                <th>Updated</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                state.classesData.loading && !state.classesData.loaded
                  ? `<tr><td colspan="7" style="text-align:center; color:#64748b; padding:24px;">Loading class batches…</td></tr>`
                  : batches.length === 0
                  ? `<tr><td colspan="7" style="text-align:center; color:#64748b; padding:24px;">No class batches created yet. Click "+ Create Class Batch" to assign students to a teacher.</td></tr>`
                  : batches
                      .map((b) => {
                        const slotCount = Array.isArray(b.scheduleSlots) ? b.scheduleSlots.length : 0;
                        const stuCount = Array.isArray(b.studentUids) ? b.studentUids.length : 0;
                        const upd = b.updatedAt ? String(b.updatedAt).slice(0, 10) : '—';
                        return `
                        <tr>
                          <td><strong>${escapeHTML(b.name)}</strong></td>
                          <td>
                            <div style="font-weight:600;">${escapeHTML(b.courseLevel || 'HSK 2')}</div>
                            ${b.lessonTitle ? `<div style="font-size:0.78rem; color:#64748b; margin-top:2px;">${escapeHTML(b.lessonTitle)}</div>` : ''}
                          </td>
                          <td>${escapeHTML(b.teacherName || 'Unassigned')}</td>
                          <td style="font-variant-numeric:tabular-nums;">${stuCount} student${stuCount === 1 ? '' : 's'}</td>
                          <td style="font-variant-numeric:tabular-nums;">${slotCount} slot${slotCount === 1 ? '' : 's'}</td>
                          <td style="font-variant-numeric:tabular-nums;">${escapeHTML(upd)}</td>
                          <td>
                            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                              <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-edit-batch="${escapeHTML(b.batchId)}">Edit</button>
                              <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-del-batch="${escapeHTML(b.batchId)}">Delete</button>
                            </div>
                          </td>
                        </tr>
                      `;
                      })
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    const refBtn = document.getElementById('btnRefreshClasses');
    if (refBtn) refBtn.onclick = () => void loadAdminClassesData(true);
    const addBtn = document.getElementById('btnCreateClassBatch');
    if (addBtn) addBtn.onclick = () => openClassBatchModal(null);

    viewport.querySelectorAll('[data-edit-batch]').forEach((btn) => {
      btn.onclick = () => {
        const b = (state.classesData.batches || []).find((x) => x.batchId === btn.getAttribute('data-edit-batch'));
        if (b) openClassBatchModal(b);
      };
    });

    viewport.querySelectorAll('[data-del-batch]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.getAttribute('data-del-batch');
        const b = (state.classesData.batches || []).find((x) => x.batchId === id);
        if (!id || !b) return;
        if (btn.dataset.confirmDelete !== '1') {
          btn.dataset.confirmDelete = '1';
          btn.textContent = 'Confirm?';
          setTimeout(() => {
            if (btn.isConnected && btn.dataset.confirmDelete === '1') {
              btn.dataset.confirmDelete = '';
              btn.textContent = 'Delete';
            }
          }, 3000);
          return;
        }
        try {
          await window.LinguaAuth.adminDeleteClassBatch(id);
          state.classesData.batches = (state.classesData.batches || []).filter((x) => x.batchId !== id);
          updateNavCounts();
          toast(`Deleted batch "${b.name}".`, 'success');
          renderActiveTab();
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Failed to delete batch.', 'error');
        }
      };
    });
  }

  // --- Tab Routing & Auth Gate ---
  function renderActiveTab() {
    const viewport = document.getElementById('adminViewport');
    const breadcrumb = document.getElementById('adminBreadcrumbLabel');
    if (!viewport) return;

    if (breadcrumb) {
      breadcrumb.textContent = TAB_LABELS[state.activeTab] || 'Admin Portal';
    }

    document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-admin-tab') === state.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    refreshLocalDraftBanner();

    if (state.activeTab === 'home') renderHomeTab(viewport);
    else if (state.activeTab === 'stories') renderStoriesTab(viewport);
    else if (state.activeTab === 'reels') renderReelsTab(viewport);
    else if (state.activeTab === 'lessons') renderLessonsTab(viewport);
    else if (state.activeTab === 'games') renderGamesTab(viewport);
    else if (state.activeTab === 'users') renderUsersTab(viewport);
    else if (state.activeTab === 'classes') renderClassesTab(viewport);
    else if (state.activeTab === 'connection') renderConnectionTab(viewport);
  }

  function updateAuthGateUI(s) {
    state.authState = s;
    const gate = document.getElementById('adminAuthGate');
    const workspace = document.getElementById('adminWorkspace');
    const gateTitle = document.getElementById('adminGateTitle');
    const gateMsg = document.getElementById('adminGateMessage');
    const gateActions = document.getElementById('adminGateActions');

    if (!gate || !workspace) return;

    if (!s || !s.ready) {
      gate.hidden = false;
      workspace.hidden = true;
      return;
    }

    const userEmail = s.user && s.user.email ? String(s.user.email).toLowerCase() : '';
    const accStatus = normalizeAccountStatusAdmin(s.profile?.accountStatus ?? s.user?.accountStatus, userEmail);
    const isUserAdmin = accStatus !== 'inactive' && Boolean(s.isAdmin || userEmail === 'syndkyaw@gmail.com');

    if (s.user && isUserAdmin) {
      gate.hidden = true;
      workspace.hidden = false;
      if (s.siteConfig && !state.siteConfig) {
        state.siteConfig = s.siteConfig;
      }
      updateNavCounts();
      if (!state.loadedOnce) {
        loadAllContentData(false);
      } else {
        if (!state.classesData.loaded && !state.classesData.loading) {
          void loadAdminClassesData(false, { silent: state.activeTab !== 'classes' });
        }
        if (state.activeTab === 'users') {
          renderActiveTab();
        }
      }
      return;
    }

    classesLoadPromise = null;
    state.classesData = { batches: [], teachers: [], students: [], loaded: false, loading: false };
    gate.hidden = false;
    workspace.hidden = true;

    if (!s.user || accStatus === 'inactive') {
      const unclaimed = !s.adminClaimed;
      if (gateTitle) {
        gateTitle.textContent = accStatus === 'inactive'
          ? 'Account Deactivated'
          : unclaimed
          ? 'First-Time Admin Setup'
          : 'Administrator Sign-In Required';
      }
      if (gateMsg) {
        gateMsg.textContent = accStatus === 'inactive'
          ? 'Your account has been deactivated by an administrator. Please contact support for assistance.'
          : unclaimed
          ? 'No administrator account exists yet. Create your Admin account with syndkyaw@gmail.com to claim the CMS Portal.'
          : 'Sign in with your administrator email and password (verified against data/users.xlsx) to manage users, memberships, and site settings.';
      }
      if (gateActions) {
        gateActions.innerHTML = unclaimed && accStatus !== 'inactive'
          ? `
            <div style="display:flex; justify-content:center; gap:10px; flex-wrap:wrap; width:100%;">
              <button type="button" class="admin-btn admin-btn-primary" id="adminGateRegisterBtn">Create Admin Account (syndkyaw@gmail.com)</button>
              <button type="button" class="admin-btn admin-btn-secondary" id="adminGateSignInBtn">Sign In</button>
              <a href="index.html" class="admin-btn admin-btn-secondary">Back to Home</a>
            </div>
          `
          : `
            <div style="display:flex; justify-content:center; gap:10px; flex-wrap:wrap; width:100%;">
              <button type="button" class="admin-btn admin-btn-primary" id="adminGateSignInBtn">Sign In as Admin</button>
              <a href="index.html" class="admin-btn admin-btn-secondary">Back to Home</a>
            </div>
          `;
        const regBtn = document.getElementById('adminGateRegisterBtn');
        if (regBtn) {
          regBtn.onclick = () => {
            if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openAuthModal === 'function') {
              window.LinguaAuthUI.openAuthModal('register');
            }
          };
        }
        const signInBtn = document.getElementById('adminGateSignInBtn');
        if (signInBtn) {
          signInBtn.onclick = () => {
            if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openAuthModal === 'function') {
              window.LinguaAuthUI.openAuthModal('signin');
            }
          };
        }
      }
    } else {
      const roleLabel = s.user?.role === 'teacher' || s.profile?.role === 'teacher' ? 'Teacher' : 'Student';
      const canTeacherPortal = roleLabel === 'Teacher';
      if (gateTitle) {
        gateTitle.textContent = 'Access Restricted';
      }
      if (gateMsg) {
        gateMsg.textContent = `Signed in as ${s.user.email} (${roleLabel}). Admin Portal is restricted to Administrator accounts.`;
      }
      if (gateActions) {
        gateActions.innerHTML = `
          <div style="display:flex; justify-content:center; gap:10px; flex-wrap:wrap; width:100%;">
            <a href="index.html" class="admin-btn admin-btn-primary">Back to Home</a>
            ${canTeacherPortal ? '<a href="teacher.html" class="admin-btn admin-btn-secondary">Open Teacher Portal</a>' : ''}
            <button type="button" class="admin-btn admin-btn-secondary" id="adminGateSignOutBtn">Sign Out</button>
          </div>
        `;
        document.getElementById('adminGateSignOutBtn').onclick = () => {
          if (window.LinguaAuth && typeof window.LinguaAuth.logout === 'function') {
            window.LinguaAuth.logout();
          }
        };
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const hashTab = (window.location.hash || '').replace('#', '').trim();
    if (hashTab && TAB_LABELS[hashTab]) {
      state.activeTab = hashTab;
    }

    document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
      btn.onclick = () => {
        state.activeTab = btn.getAttribute('data-admin-tab');
        window.history.replaceState(null, '', `#${state.activeTab}`);
        renderActiveTab();
      };
    });

    const refreshBtn = document.getElementById('adminRefreshBtn');
    if (refreshBtn) {
      refreshBtn.onclick = () => loadAllContentData(true);
    }

    const backendBadgeBtn = document.getElementById('adminBackendBadge');
    if (backendBadgeBtn) {
      backendBadgeBtn.onclick = () => {
        state.activeTab = 'users';
        window.history.replaceState(null, '', '#users');
        renderActiveTab();
      };
    }

    const alertSyncBtn = document.getElementById('btnAdminAlertSyncNow');
    if (alertSyncBtn) {
      alertSyncBtn.onclick = () => {
        if (state.activeTab !== 'connection') {
          state.activeTab = 'connection';
          window.history.replaceState(null, '', '#connection');
          renderActiveTab();
        }
        setTimeout(() => {
          const masterBtn = document.getElementById('btnMasterConnectionSync');
          if (masterBtn && !masterBtn.disabled) {
            masterBtn.click();
          }
        }, 80);
      };
    }
    const alertOpenConnBtn = document.getElementById('btnAdminAlertOpenConn');
    if (alertOpenConnBtn) {
      alertOpenConnBtn.onclick = () => {
        state.activeTab = 'connection';
        window.history.replaceState(null, '', '#connection');
        renderActiveTab();
      };
    }
    const alertDismissBtn = document.getElementById('btnAdminAlertDismiss');
    if (alertDismissBtn) {
      alertDismissBtn.onclick = () => clearAdminGithubSyncAlert();
    }

    const topUploadLocalDraftBtn = document.getElementById('btnAdminTopUploadDraft');
    if (topUploadLocalDraftBtn) {
      topUploadLocalDraftBtn.onclick = () => {
        void uploadAllLocalDrafts(topUploadLocalDraftBtn);
      };
    }
    const uploadLocalDraftBtn = document.getElementById('btnAdminUploadLocalDraft');
    if (uploadLocalDraftBtn) {
      uploadLocalDraftBtn.onclick = () => {
        void uploadAllLocalDrafts(uploadLocalDraftBtn);
      };
    }
    refreshLocalDraftBanner();

    updateBackendBadge();

    const modalBackdrop = document.getElementById('adminModalBackdrop');
    if (modalBackdrop) {
      modalBackdrop.onclick = (e) => {
        if (e.target === modalBackdrop) requestCloseModal();
      };
    }

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const subBackdrop = document.getElementById('adminSubModalBackdrop');
      if (subBackdrop && subBackdrop.classList.contains('is-open')) {
        if (modalDirtyGuard.warningOpen) {
          dismissUnsavedWarningSubModal();
        } else {
          closeSubModal();
        }
        return;
      }
      if (modalBackdrop && modalBackdrop.classList.contains('is-open')) {
        requestCloseModal();
      }
    });

    if (window.LinguaAuth && typeof window.LinguaAuth.subscribe === 'function') {
      window.LinguaAuth.subscribe((s) => updateAuthGateUI(s));
    }

    window.addEventListener('lingua-site-config-change', (e) => {
      if (e.detail) {
        state.siteConfig = e.detail;
        refreshFeaturedCountBadges();
        hydrateUntouchedHomepageFormFields(e.detail);
      }
    });

    window.addEventListener('linguapath-admin-verified', (e) => {
      const detail = (e && e.detail) || {};
      updateBackendBadge();
      if (!state.classesData.loaded && !state.classesData.loading && state.authState?.user) {
        void loadAdminClassesData(false, { silent: state.activeTab !== 'classes' });
      }
      if (detail.fromRedirect && detail.resumeKey === 'upload_drafts') {
        toast('Google Admin verified (syndkyaw@gmail.com) — uploading pending drafts to Firebase Cloud…', 'info');
        setTimeout(() => {
          void uploadAllLocalDrafts(document.getElementById('btnAdminTopUploadDraft'));
        }, 450);
      }
    });

    window.addEventListener('linguapath-content-change', (e) => {
      const detail = e && e.detail;
      if (!detail || !detail.sheets || !state.loadedOnce) return;
      const domKey = String(detail.domain || '');
      const incomingMs = Date.parse(String(detail.updatedAt || ''));
      state.lastAppliedDomainUpdatedMs = state.lastAppliedDomainUpdatedMs || {};
      const prevMs = Number(state.lastAppliedDomainUpdatedMs[domKey] || 0);
      if (domKey && prevMs > 0 && Number.isFinite(incomingMs) && incomingMs > 0 && incomingMs < prevMs) {
        return;
      }
      if (domKey && Number.isFinite(incomingMs) && incomingMs > prevMs) {
        state.lastAppliedDomainUpdatedMs[domKey] = incomingMs;
      }
      if (detail.domain === 'stories') {
        state.storiesData = {
          Lessons: Array.isArray(detail.sheets.Lessons) ? detail.sheets.Lessons : [],
          Story: Array.isArray(detail.sheets.Story) ? detail.sheets.Story : [],
          Vocabulary: Array.isArray(detail.sheets.Vocabulary) ? detail.sheets.Vocabulary : [],
          Exercises: Array.isArray(detail.sheets.Exercises) ? detail.sheets.Exercises : []
        };
      } else if (detail.domain === 'reels') {
        state.reelsData = {
          Videos: Array.isArray(detail.sheets.Videos) ? detail.sheets.Videos : []
        };
      } else if (detail.domain === 'lessons') {
        state.lessonsData = {
          Lessons: Array.isArray(detail.sheets.Lessons) ? detail.sheets.Lessons : [],
          Vocabulary: Array.isArray(detail.sheets.Vocabulary) ? detail.sheets.Vocabulary : [],
          Writing: Array.isArray(detail.sheets.Writing) ? detail.sheets.Writing : [],
          Exercises: Array.isArray(detail.sheets.Exercises) ? detail.sheets.Exercises : [],
          Games: Array.isArray(detail.sheets.Games) ? detail.sheets.Games : [],
          Pronunciation: Array.isArray(detail.sheets.Pronunciation) ? detail.sheets.Pronunciation : [],
          Bonus: Array.isArray(detail.sheets.Bonus) ? detail.sheets.Bonus : []
        };
      }
      updateNavCounts();
      const modalOpen = Boolean(modalBackdrop && modalBackdrop.classList.contains('is-open'));
      if (!modalOpen) {
        renderActiveTab();
      }
    });
  });
})();
