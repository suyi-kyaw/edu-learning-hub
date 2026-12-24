/**
 * JiedeEdu Admin CMS — Pricing Chart, Live Class Group Margins & Voucher Manager
 * Renders inside the "Pricing & Margins" tab of admin.html.
 *
 * Security boundary:
 * - Public student-facing pricingChart saves to siteConfig (/api/admin/site-config).
 * - Teacher salaries, Jiede profit matrix, and voucher directory save strictly to
 *   Admin-only /api/admin/pricing-margins and /api/admin/vouchers.
 */
(function () {
  'use strict';

  const PE = window.JiedePricingEngine;

  let ctx = null;
  let localChart = null;
  let teacherMargins = {};
  let vouchers = [];
  let dirty = false;
  let loadingPrivate = false;
  let privateLoadError = '';
  let saving = false;
  let voucherFilter = 'all'; // 'all' | 'friend' | 'family' | 'active' | 'paused'
  let voucherSearch = '';
  let editingVoucherId = '';
  // Independent subject sub-menu selections for each panel
  let activePriceChartSubject = '';
  let activeLiveMatrixSubject = '';
  let activeVoucherSubject = 'all';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function canPerm(actionKey) {
    if (ctx && typeof ctx.can === 'function') {
      return Boolean(ctx.can('pricing', actionKey));
    }
    return true;
  }

  function canEditPrices() {
    return canPerm('edit');
  }

  function canViewMargins() {
    return canPerm('viewMargins') || canPerm('editMargins');
  }

  function canEditMargins() {
    return canPerm('editMargins');
  }

  function canManageVouchers() {
    return canPerm('manageVouchers');
  }

  function canViewVouchers() {
    return canManageVouchers() || canPerm('view');
  }

  function fmtNum(n) {
    const val = Math.round(Number(n) || 0);
    return val.toLocaleString('en-US');
  }

  function parseNumInput(val, fallback) {
    const cleaned = String(val ?? '').replace(/,/g, '').trim();
    if (!cleaned) return fallback;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
  }

  function getApiBase() {
    if (window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function') {
      return window.LinguaBackend.getApiBase();
    }
    return '';
  }

  async function resolveAuthHeaders(opts) {
    const options = opts || {};
    if (ctx && typeof ctx.getAuthHeaders === 'function' && !options.forceRefresh) {
      try {
        const fromCtx = await ctx.getAuthHeaders(options);
        if (fromCtx && typeof fromCtx === 'object' && fromCtx.Authorization) {
          return Object.assign({}, fromCtx);
        }
      } catch (_) {}
    }
    if (options.forceRefresh && ctx && typeof ctx.refreshAuthHeaders === 'function') {
      try {
        const refreshed = await ctx.refreshAuthHeaders(undefined, false);
        if (refreshed && typeof refreshed === 'object' && refreshed.Authorization) {
          return Object.assign({}, refreshed);
        }
      } catch (_) {}
    }
    let token = '';
    if (!options.forceRefresh) {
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
          token =
            localStorage.getItem('linguapath_api_token') ||
            sessionStorage.getItem('linguapath_api_token') ||
            '';
        } catch (_) {}
      }
    }
    if (!token && window.LinguaAuth && typeof window.LinguaAuth.ensureWorkerAuthToken === 'function') {
      try {
        token = (await window.LinguaAuth.ensureWorkerAuthToken({ forceRefresh: Boolean(options.forceRefresh) })) || '';
      } catch (_) {}
    }
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const currentUser =
        window.LinguaAuth && typeof window.LinguaAuth.getState === 'function' ? window.LinguaAuth.getState().user : null;
      if (currentUser && currentUser.uid) {
        headers['X-Admin-Uid'] = currentUser.uid;
        headers['X-User-Uid'] = currentUser.uid;
      }
    } catch (_) {}
    return headers;
  }

  async function executeApiFetch(path, fetchOpts) {
    if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
      const attempt = await window.LinguaBackend.fetchApiWithFailover(path, fetchOpts, { retries: 0, timeoutMs: 12000 });
      if (attempt && attempt.res) {
        const parsed = attempt.parsed || {};
        const data = parsed.data && typeof parsed.data === 'object' ? parsed.data : {};
        return { res: attempt.res, data, parsedError: String(parsed.error || '') };
      }
    }
    const res = await fetch(`${getApiBase()}${path}`, fetchOpts);
    const data = await res.json().catch(() => ({}));
    return { res, data: data && typeof data === 'object' ? data : {}, parsedError: '' };
  }

  async function apiRequest(path, options) {
    const opts = options || {};
    const authHeaders = await resolveAuthHeaders({ forceRefresh: Boolean(opts.forceRefresh) });
    const headers = Object.assign({ 'Content-Type': 'application/json' }, authHeaders, opts.headers || {});
    const fetchOpts = {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    };
    let result = await executeApiFetch(path, fetchOpts);
    if (result.res.status === 401 && !opts._retried) {
      const refreshedHeaders = await resolveAuthHeaders({ forceRefresh: true });
      if (refreshedHeaders.Authorization) {
        const retryHeaders = Object.assign({ 'Content-Type': 'application/json' }, refreshedHeaders, opts.headers || {});
        result = await executeApiFetch(path, {
          method: opts.method || 'GET',
          headers: retryHeaders,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          cache: 'no-store'
        });
      }
    }
    if (!result.res.ok) {
      const msg =
        (result.data && (result.data.error || result.data.message)) ||
        result.parsedError ||
        `Request failed (${result.res.status})`;
      throw new Error(msg);
    }
    return result.data;
  }

  function notify(msg, tone) {
    if (ctx && typeof ctx.toast === 'function') {
      ctx.toast(msg, tone || 'info');
    }
  }

  function ensureTeacherMargin(courseName) {
    if (!teacherMargins[courseName]) {
      const matchStarter = PE.findCourseRowKey(PE.DEFAULT_STARTER_TEACHER_MARGINS, courseName);
      if (matchStarter) {
        teacherMargins[courseName] = Object.assign({}, PE.DEFAULT_STARTER_TEACHER_MARGINS[matchStarter]);
      } else {
        teacherMargins[courseName] = { teacherGroupA: 0, teacherGroupB: 0, teacherGroupC: 0, note: '' };
      }
    }
    return teacherMargins[courseName];
  }

  function getCourseSubjectsMap() {
    if (ctx && typeof ctx.getCourseSubjects === 'function') {
      const m = ctx.getCourseSubjects();
      if (m && typeof m === 'object') return m;
    }
    const siteCfg = (ctx && typeof ctx.getSiteConfig === 'function' ? ctx.getSiteConfig() : null) || {};
    return siteCfg.courseSubjects && typeof siteCfg.courseSubjects === 'object' ? siteCfg.courseSubjects : {};
  }

  function getCourseSubjectId(courseName) {
    const csMap = getCourseSubjectsMap();
    const rowObj = localChart && localChart.rows ? localChart.rows[courseName] : null;
    const fallback = rowObj && rowObj.subjectId ? rowObj.subjectId : '';
    return PE.resolveCourseSubjectId(courseName, csMap, fallback);
  }

  function getSubjectsList() {
    const map = new Map();
    const addSubj = (id, name) => {
      const sid = PE.normalizeSubjectId(id);
      if (!sid) return;
      if (!map.has(sid)) {
        map.set(sid, { id: sid, name: String(name || sid.charAt(0).toUpperCase() + sid.slice(1)).trim() });
      }
    };
    const configured = ctx && typeof ctx.getSubjects === 'function' ? ctx.getSubjects() : [];
    if (Array.isArray(configured)) {
      configured.forEach((s) => {
        if (s && s.id) addSubj(s.id, s.name || s.label || s.id);
      });
    }
    if (map.size === 0) {
      addSubj('chinese', 'Chinese');
    }
    if (localChart && localChart.rows) {
      Object.keys(localChart.rows).forEach((name) => {
        const sid = getCourseSubjectId(name);
        if (sid && !map.has(sid)) addSubj(sid, sid.charAt(0).toUpperCase() + sid.slice(1));
      });
    }
    return Array.from(map.values());
  }

  function ensureActiveSubjects() {
    const list = getSubjectsList();
    const ids = list.map((s) => s.id);
    const first = ids[0] || 'chinese';
    if (!activePriceChartSubject || !ids.includes(activePriceChartSubject)) {
      activePriceChartSubject = first;
    }
    if (!activeLiveMatrixSubject || !ids.includes(activeLiveMatrixSubject)) {
      activeLiveMatrixSubject = first;
    }
    if (activeVoucherSubject !== 'all' && !ids.includes(activeVoucherSubject)) {
      activeVoucherSubject = 'all';
    }
    return list;
  }

  function getSubjectSettings(sid) {
    return PE.getEffectiveSettingsForSubject(localChart, sid);
  }

  function ensureWritableSubjectSettings(sid) {
    const cleanId = PE.normalizeSubjectId(sid) || 'chinese';
    if (!localChart.subjectSettings || typeof localChart.subjectSettings !== 'object') {
      localChart.subjectSettings = {};
    }
    if (!localChart.subjectSettings[cleanId]) {
      const eff = PE.getEffectiveSettingsForSubject(localChart, cleanId);
      localChart.subjectSettings[cleanId] = {
        defaultLessons: eff.defaultLessons,
        defaultBillingMonths: eff.defaultBillingMonths,
        lessonsPerMonth: eff.lessonsPerMonth || 4,
        roundingStep: eff.roundingStep,
        estimatePct: Object.assign({}, eff.estimatePct),
        livePct: Object.assign({}, eff.livePct)
      };
    }
    return localChart.subjectSettings[cleanId];
  }

  function getSubjectNameById(sid) {
    const list = getSubjectsList();
    const found = list.find((s) => s.id === sid);
    return found ? found.name : sid;
  }

  function buildSubjectSubmenuHtml(targetPanel, activeId, includeAll) {
    const subjects = getSubjectsList();
    const tabs = [];
    if (includeAll) {
      tabs.push(`<button type="button" role="tab" aria-selected="${activeId === 'all'}" class="pc-subject-tab ${activeId === 'all' ? 'is-active' : ''}" data-pc-subj-panel="${targetPanel}" data-pc-subj-id="all">All Subjects</button>`);
    }
    subjects.forEach((s) => {
      const isAct = activeId === s.id;
      tabs.push(`<button type="button" role="tab" aria-selected="${isAct}" class="pc-subject-tab ${isAct ? 'is-active' : ''}" data-pc-subj-panel="${targetPanel}" data-pc-subj-id="${esc(s.id)}">${esc(s.name)}</button>`);
    });
    return `<div class="pc-subject-tabs" role="tablist" aria-label="Select subject">${tabs.join('')}</div>`;
  }

  function buildStickySubmenuBarHtml(targetPanel, activeId, saveBtnId) {
    const canSaveThisPanel =
      targetPanel === 'priceChart'
        ? canEditPrices()
        : canEditPrices() || canEditMargins();
    const saveLabel =
      !canEditPrices() && canEditMargins()
        ? 'Save Teacher Margins'
        : canEditPrices() && !canEditMargins()
        ? 'Save Pricing Chart'
        : 'Save Pricing Chart';
    return `
      <div class="pc-sticky-subbar" data-pc-sticky-bar="${esc(targetPanel)}">
        ${buildSubjectSubmenuHtml(targetPanel, activeId, false)}
        ${
          canSaveThisPanel
            ? `<div class="pc-sticky-subbar-actions">
                <button
                  type="button"
                  class="admin-btn admin-btn-primary admin-btn-sm pc-sticky-save-btn"
                  id="${esc(saveBtnId)}"
                  data-pc-save-all
                  ${saving ? 'disabled' : ''}
                >${saving ? 'Saving…' : saveLabel}</button>
              </div>`
            : ''
        }
      </div>
    `;
  }

  let cleanupStickyListeners = null;

  function setupStickySubbars(viewport) {
    if (typeof cleanupStickyListeners === 'function') {
      cleanupStickyListeners();
      cleanupStickyListeners = null;
    }
    const workspace = viewport ? viewport.querySelector('.pc-workspace') : null;
    const bars = viewport ? Array.from(viewport.querySelectorAll('[data-pc-sticky-bar]')) : [];
    if (!workspace || !bars.length) return;

    const getHeaderOffset = () => {
      const hdr = document.getElementById('sharedHeader') || document.querySelector('.site-header');
      if (!hdr) return 71;
      const rect = hdr.getBoundingClientRect();
      return rect && rect.height > 20 ? Math.round(rect.height) : 71;
    };

    let rafId = 0;
    const updateStickyState = () => {
      rafId = 0;
      if (!viewport.isConnected) {
        if (typeof cleanupStickyListeners === 'function') {
          cleanupStickyListeners();
          cleanupStickyListeners = null;
        }
        return;
      }
      const topOffset = getHeaderOffset();
      workspace.style.setProperty('--pc-sticky-top', `${topOffset}px`);
      bars.forEach((bar) => {
        const rect = bar.getBoundingClientRect();
        const isStuck = rect.top <= topOffset + 1 && rect.bottom > topOffset + 4;
        bar.classList.toggle('is-stuck', isStuck);
      });
    };

    const scheduleUpdate = () => {
      if (!rafId) rafId = window.requestAnimationFrame(updateStickyState);
    };

    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    cleanupStickyListeners = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
    };
    updateStickyState();
  }

  function getCourseNamesForSubject(sid) {
    if (!localChart || !localChart.rows) return [];
    const all = Object.keys(localChart.rows);
    if (!sid || sid === 'all') return all;
    return all.filter((name) => getCourseSubjectId(name) === sid);
  }

  function initStateFromSiteConfig() {
    const siteCfg = (ctx && typeof ctx.getSiteConfig === 'function' ? ctx.getSiteConfig() : null) || {};
    const knownCourses = Array.isArray(siteCfg.courses) ? siteCfg.courses : [];
    const csMap = getCourseSubjectsMap();
    if (!localChart) {
      localChart = PE.normalizePricingChart(siteCfg.pricingChart, knownCourses, csMap);
    } else if (!localChart.subjectSettings || typeof localChart.subjectSettings !== 'object') {
      localChart.subjectSettings = {};
    }
    Object.keys(localChart.rows).forEach((name) => ensureTeacherMargin(name));
    ensureActiveSubjects();
  }

  async function loadPrivateMarginsAndVouchers(viewport, opts) {
    if (loadingPrivate) return;
    loadingPrivate = true;
    privateLoadError = '';
    try {
      const data = await apiRequest('/api/admin/pricing-margins', {
        method: 'GET',
        forceRefresh: Boolean(opts && opts.forceRefresh)
      });
      const serverMargins = data && data.teacherMargins && typeof data.teacherMargins === 'object' ? data.teacherMargins : {};
      Object.keys(serverMargins).forEach((k) => {
        teacherMargins[k] = Object.assign({ teacherGroupA: 0, teacherGroupB: 0, teacherGroupC: 0, note: '' }, serverMargins[k]);
      });
      vouchers = Array.isArray(data && data.vouchers) ? data.vouchers : [];
      if (localChart) {
        Object.keys(localChart.rows).forEach((name) => ensureTeacherMargin(name));
      }
    } catch (err) {
      privateLoadError = String(err && err.message ? err.message : 'Unable to load teacher salary & voucher records.');
    } finally {
      loadingPrivate = false;
      if (viewport && viewport.isConnected) renderMarkup(viewport);
    }
  }

  function buildPriceChartTableHtml(subjectId) {
    const eff = getSubjectSettings(subjectId);
    const est = eff.estimatePct;
    const live = eff.livePct;
    const courseNames = getCourseNamesForSubject(subjectId);
    const subjLabel = getSubjectNameById(subjectId);
    const editable = canEditPrices();
    const roAttr = editable ? '' : 'disabled readonly';

    const makeLiveCell = (name, ov, fieldKey, autoVal, activeVal, extraClass) => {
      const isOv = ov[fieldKey] !== null && ov[fieldKey] !== undefined;
      return `
        <td class="pc-num-cell pc-live-cell ${isOv ? 'is-override' : ''} ${extraClass || ''}">
          <div class="pc-override-wrap">
            <input
              type="text"
              inputmode="numeric"
              class="pc-cell-input pc-num-input"
              data-pc-override="${esc(name)}"
              data-pc-field="${fieldKey}"
              value="${esc(fmtNum(activeVal))}"
              title="${isOv ? `Manual Live override (Formula: ${fmtNum(autoVal)} Kyat)` : `Auto-calculated (${fmtNum(autoVal)} Kyat).${editable ? ' Edit to override.' : ''}`}"
              aria-label="${esc(name)} ${fieldKey}"
              ${roAttr}
            />
            ${
              isOv && editable
                ? `<button type="button" class="pc-reset-btn" data-pc-reset="${esc(name)}" data-pc-field="${fieldKey}" title="Reset to auto formula (${fmtNum(autoVal)})">↺</button>`
                : ''
            }
          </div>
        </td>
      `;
    };

    const makeMonthlyCell = (name, ov, fieldKey, formulaExpr, autoVal, activeVal, extraClass) => {
      const isOv = ov[fieldKey] !== null && ov[fieldKey] !== undefined;
      const formulaText = `${formulaExpr} = ${fmtNum(autoVal)}`;
      return `
        <td class="pc-num-cell pc-live-cell pc-monthly-cell ${isOv ? 'is-override' : ''} ${extraClass || ''}">
          <div class="pc-override-wrap">
            <input
              type="text"
              inputmode="numeric"
              class="pc-cell-input pc-num-input"
              data-pc-override="${esc(name)}"
              data-pc-field="${fieldKey}"
              value="${esc(fmtNum(activeVal))}"
              title="${isOv ? `Manual Monthly override (Formula: ${formulaText} Kyat)` : `Auto-calculated (${formulaText} Kyat).${editable ? ' Edit to override.' : ''}`}"
              aria-label="${esc(name)} ${fieldKey}"
              ${roAttr}
            />
            ${
              isOv && editable
                ? `<button type="button" class="pc-reset-btn" data-pc-reset="${esc(name)}" data-pc-field="${fieldKey}" title="Reset to formula (${formulaText})">↺</button>`
                : ''
            }
          </div>
        </td>
      `;
    };

    const computedRows = courseNames.map((name) => {
      const rawRow = localChart.rows[name];
      const c = PE.computeCourseRow(localChart, rawRow, subjectId);
      const ov = rawRow.overrides || {};
      return { name, c, ov };
    });

    const estRowsHtml = computedRows.length
      ? computedRows
          .map(({ name, c }) => `
            <tr data-pc-row="${esc(name)}">
              <td class="pc-sticky-col pc-course-cell">
                <div class="pc-course-name-wrap">
                  <strong>${esc(name)}</strong>
                  ${editable ? `<button type="button" class="pc-row-del-btn" data-pc-del-row="${esc(name)}" title="Remove row from pricing chart">×</button>` : ''}
                </div>
              </td>
              <td class="pc-num-cell pc-lessons-col">
                <input type="number" min="1" max="200" step="1" class="pc-cell-input pc-num-input pc-sm-input" data-pc-row-field="lessons" data-pc-course="${esc(name)}" value="${c.lessons}" aria-label="${esc(name)} lessons count (Estimate)" ${roAttr} />
              </td>
              <td class="pc-num-cell">
                <input type="text" inputmode="numeric" class="pc-cell-input pc-num-input" data-pc-row-field="originalLessonWhole" data-pc-course="${esc(name)}" value="${esc(fmtNum(c.originalLessonWhole))}" aria-label="${esc(name)} original whole price" ${roAttr} />
              </td>
              <td class="pc-num-cell pc-group-sep-right">
                <input type="text" inputmode="numeric" class="pc-cell-input pc-num-input" data-pc-row-field="originalLessonPractice" data-pc-course="${esc(name)}" value="${esc(fmtNum(c.originalLessonPractice))}" aria-label="${esc(name)} original practice price" ${roAttr} />
              </td>
              <td class="pc-num-cell pc-calc-cell" data-pc-out="${esc(name)}:estCourseW">${fmtNum(c.estimate.courseNormalWhole)}</td>
              <td class="pc-num-cell pc-calc-cell pc-group-sep-right" data-pc-out="${esc(name)}:estCourseP">${fmtNum(c.estimate.courseNormalPractice)}</td>
              <td class="pc-num-cell pc-calc-cell" data-pc-out="${esc(name)}:estFriendW">${fmtNum(c.estimate.courseFriendWhole)}</td>
              <td class="pc-num-cell pc-calc-cell pc-group-sep-right" data-pc-out="${esc(name)}:estFriendP">${fmtNum(c.estimate.courseFriendPractice)}</td>
              <td class="pc-num-cell pc-calc-cell" data-pc-out="${esc(name)}:estFamilyW">${fmtNum(c.estimate.courseFamilyWhole)}</td>
              <td class="pc-num-cell pc-calc-cell" data-pc-out="${esc(name)}:estFamilyP">${fmtNum(c.estimate.courseFamilyPractice)}</td>
            </tr>
          `)
          .join('')
      : `<tr><td colspan="10" class="pc-empty-cell">No ${esc(subjLabel)} course rows yet.${editable ? ` Click <strong>Add Course Row</strong> to add one under ${esc(subjLabel)}.` : ''}</td></tr>`;

    const liveRowsHtml = computedRows.length
      ? computedRows
          .map(({ name, c, ov }) => `
            <tr data-pc-row-live="${esc(name)}">
              <td class="pc-sticky-col pc-course-cell"><strong>${esc(name)}</strong></td>
              <td class="pc-num-cell pc-lessons-col">
                <input type="number" min="1" max="200" step="1" class="pc-cell-input pc-num-input pc-sm-input" data-pc-row-field="lessons" data-pc-course="${esc(name)}" value="${c.lessons}" aria-label="${esc(name)} lessons count (Live)" ${roAttr} />
              </td>
              ${makeLiveCell(name, ov, 'liveLessonWhole', c.autoLive.liveLessonWhole, c.live.lessonWhole, '')}
              ${makeLiveCell(name, ov, 'liveLessonPractice', c.autoLive.liveLessonPractice, c.live.lessonPractice, 'pc-group-sep-right')}
              ${makeLiveCell(name, ov, 'liveCourseWhole', c.autoLive.liveCourseWhole, c.live.courseWhole, '')}
              ${makeLiveCell(name, ov, 'liveCoursePractice', c.autoLive.liveCoursePractice, c.live.coursePractice, 'pc-group-sep-right')}
              ${makeLiveCell(name, ov, 'liveFriendLessonWhole', c.autoLive.liveFriendLessonWhole, c.live.friendLessonWhole, '')}
              ${makeLiveCell(name, ov, 'liveFriendLessonPractice', c.autoLive.liveFriendLessonPractice, c.live.friendLessonPractice, 'pc-group-sep-right')}
              ${makeLiveCell(name, ov, 'liveFamilyLessonWhole', c.autoLive.liveFamilyLessonWhole, c.live.familyLessonWhole, '')}
              ${makeLiveCell(name, ov, 'liveFamilyLessonPractice', c.autoLive.liveFamilyLessonPractice, c.live.familyLessonPractice, '')}
            </tr>
          `)
          .join('')
      : `<tr><td colspan="10" class="pc-empty-cell">No ${esc(subjLabel)} course rows yet.</td></tr>`;

    const lpmVal = eff.lessonsPerMonth || 4;

    const monthlyRowsHtml = computedRows.length
      ? computedRows
          .map(({ name, c, ov }) => `
            <tr data-pc-row-monthly="${esc(name)}">
              <td class="pc-sticky-col pc-course-cell"><strong>${esc(name)}</strong></td>
              <td class="pc-num-cell pc-lessons-col">
                <input type="number" min="1" max="200" step="1" class="pc-cell-input pc-num-input pc-sm-input" data-pc-row-field="lessons" data-pc-course="${esc(name)}" value="${c.lessons}" aria-label="${esc(name)} lessons count (Monthly)" ${roAttr} />
              </td>
              ${makeMonthlyCell(name, ov, 'monthlyOriginalWhole', `${fmtNum(c.live.lessonWhole)} × ${c.lessonsPerMonth}`, c.autoMonthly.monthlyOriginalWhole, c.monthly.originalWhole, '')}
              ${makeMonthlyCell(name, ov, 'monthlyOriginalPractice', `${fmtNum(c.live.lessonPractice)} × ${c.lessonsPerMonth}`, c.autoMonthly.monthlyOriginalPractice, c.monthly.originalPractice, 'pc-group-sep-right')}
              ${makeMonthlyCell(name, ov, 'monthlyFriendWhole', `${fmtNum(c.monthly.originalWhole)} − ${live.friend}%`, c.autoMonthly.monthlyFriendWhole, c.monthly.friendWhole, '')}
              ${makeMonthlyCell(name, ov, 'monthlyFriendPractice', `${fmtNum(c.monthly.originalPractice)} − ${live.friend}%`, c.autoMonthly.monthlyFriendPractice, c.monthly.friendPractice, 'pc-group-sep-right')}
              ${makeMonthlyCell(name, ov, 'monthlyFamilyWhole', `${fmtNum(c.monthly.originalWhole)} − ${live.family}%`, c.autoMonthly.monthlyFamilyWhole, c.monthly.familyWhole, '')}
              ${makeMonthlyCell(name, ov, 'monthlyFamilyPractice', `${fmtNum(c.monthly.originalPractice)} − ${live.family}%`, c.autoMonthly.monthlyFamilyPractice, c.monthly.familyPractice, '')}
            </tr>
          `)
          .join('')
      : `<tr><td colspan="8" class="pc-empty-cell">No ${esc(subjLabel)} course rows yet.</td></tr>`;

    return `
      <div class="pc-stacked-tables">
        <section class="pc-subtable-wrap" aria-label="Estimate Price (Formula)">
          <div class="pc-table-scroll">
            <table class="pc-sheet-table pc-sheet-table-stacked">
              <thead>
                <tr>
                  <th rowspan="3" class="pc-sticky-col pc-th-class">Class</th>
                  <th rowspan="3" class="pc-th-lessons">Lessons</th>
                  <th colspan="8" class="pc-band-est">Estimate Price (Formula)</th>
                </tr>
                <tr>
                  <th colspan="2" class="pc-subhead pc-group-sep-right">Original (By Lesson)</th>
                  <th colspan="2" class="pc-subhead pc-group-sep-right">Normal % (Course)</th>
                  <th colspan="2" class="pc-subhead pc-group-sep-right">Friend % (Course)</th>
                  <th colspan="2" class="pc-subhead">Family % (Course)</th>
                </tr>
                <tr class="pc-pct-row">
                  <th colspan="2" class="pc-pct-cell pc-group-sep-right">0%</th>
                  <th colspan="2" class="pc-pct-cell pc-group-sep-right">
                    <input type="number" step="0.01" min="0" max="100" class="pc-pct-input" data-pc-pct="estimatePct.normalCourse" value="${est.normalCourse}" ${roAttr} />%
                  </th>
                  <th colspan="2" class="pc-pct-cell pc-group-sep-right">
                    <input type="number" step="0.01" min="0" max="100" class="pc-pct-input" data-pc-pct="estimatePct.friend" value="${est.friend}" ${roAttr} />%
                  </th>
                  <th colspan="2" class="pc-pct-cell">
                    <input type="number" step="0.01" min="0" max="100" class="pc-pct-input" data-pc-pct="estimatePct.family" value="${est.family}" ${roAttr} />%
                  </th>
                </tr>
                <tr class="pc-wp-row">
                  <th class="pc-sticky-col"></th>
                  <th></th>
                  <th>Whole</th><th class="pc-group-sep-right">Practice</th>
                  <th>Whole</th><th class="pc-group-sep-right">Practice</th>
                  <th>Whole</th><th class="pc-group-sep-right">Practice</th>
                  <th>Whole</th><th>Practice</th>
                </tr>
              </thead>
              <tbody>
                ${estRowsHtml}
              </tbody>
            </table>
          </div>
        </section>

        <section class="pc-subtable-wrap" aria-label="Live Price (Auto-Rounded + Manual Override)">
          <div class="pc-table-scroll">
            <table class="pc-sheet-table pc-sheet-table-stacked">
              <thead>
                <tr>
                  <th rowspan="3" class="pc-sticky-col pc-th-class">Class</th>
                  <th rowspan="3" class="pc-th-lessons">Lessons</th>
                  <th colspan="8" class="pc-band-live">Live Price (Auto-Rounded + Manual Override)</th>
                </tr>
                <tr>
                  <th colspan="2" class="pc-subhead pc-group-sep-right">Original (By Lesson)</th>
                  <th colspan="2" class="pc-subhead pc-group-sep-right">Normal % (Course)</th>
                  <th colspan="2" class="pc-subhead pc-group-sep-right">Friend % (By Lesson)</th>
                  <th colspan="2" class="pc-subhead">Family % (By Lesson)</th>
                </tr>
                <tr class="pc-pct-row">
                  <th colspan="2" class="pc-pct-cell pc-group-sep-right">0%</th>
                  <th colspan="2" class="pc-pct-cell pc-group-sep-right">
                    <input type="number" step="0.01" min="0" max="100" class="pc-pct-input" data-pc-pct="livePct.normalCourse" value="${live.normalCourse}" ${roAttr} />%
                  </th>
                  <th colspan="2" class="pc-pct-cell pc-group-sep-right">
                    <input type="number" step="0.01" min="0" max="100" class="pc-pct-input" data-pc-pct="livePct.friend" value="${live.friend}" ${roAttr} />%
                  </th>
                  <th colspan="2" class="pc-pct-cell">
                    <input type="number" step="0.01" min="0" max="100" class="pc-pct-input" data-pc-pct="livePct.family" value="${live.family}" ${roAttr} />%
                  </th>
                </tr>
                <tr class="pc-wp-row">
                  <th class="pc-sticky-col"></th>
                  <th></th>
                  <th>Whole</th><th class="pc-group-sep-right">Practice</th>
                  <th>Whole</th><th class="pc-group-sep-right">Practice</th>
                  <th>Whole</th><th class="pc-group-sep-right">Practice</th>
                  <th>Whole</th><th>Practice</th>
                </tr>
              </thead>
              <tbody>
                ${liveRowsHtml}
              </tbody>
            </table>
          </div>
        </section>

        <section class="pc-subtable-wrap" aria-label="Monthly (By Lesson)">
          <div class="pc-table-scroll">
            <table class="pc-sheet-table pc-sheet-table-stacked">
              <thead>
                <tr>
                  <th rowspan="3" class="pc-sticky-col pc-th-class">Class</th>
                  <th rowspan="3" class="pc-th-lessons">Lessons</th>
                  <th colspan="6" class="pc-band-monthly" data-pc-monthly-band-label>Monthly (By Lesson · ×${lpmVal})</th>
                </tr>
                <tr>
                  <th colspan="2" class="pc-subhead pc-group-sep-right">Original (Monthly)</th>
                  <th colspan="2" class="pc-subhead pc-group-sep-right">Friend % (Monthly)</th>
                  <th colspan="2" class="pc-subhead">Family % (Monthly)</th>
                </tr>
                <tr class="pc-pct-row">
                  <th colspan="2" class="pc-pct-cell pc-group-sep-right" data-pc-monthly-mult>×${lpmVal}</th>
                  <th colspan="2" class="pc-pct-cell pc-group-sep-right" data-pc-monthly-friend-pct>−${live.friend}%</th>
                  <th colspan="2" class="pc-pct-cell" data-pc-monthly-family-pct>−${live.family}%</th>
                </tr>
                <tr class="pc-wp-row">
                  <th class="pc-sticky-col"></th>
                  <th></th>
                  <th>Whole</th><th class="pc-group-sep-right">Practice</th>
                  <th>Whole</th><th class="pc-group-sep-right">Practice</th>
                  <th>Whole</th><th>Practice</th>
                </tr>
              </thead>
              <tbody>
                ${monthlyRowsHtml}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    `;
  }

  function formatProfitHtml(amount) {
    const n = Math.round(Number(amount) || 0);
    if (n > 0) return `<span class="pc-profit-pos">+${fmtNum(n)}</span>`;
    if (n < 0) return `<span class="pc-profit-neg">−${fmtNum(Math.abs(n))} ⚠</span>`;
    return `<span class="pc-profit-zero">0</span>`;
  }

  function buildLiveClassMatrixHtml(subjectId) {
    const courseNames = getCourseNamesForSubject(subjectId);
    const subjLabel = getSubjectNameById(subjectId);
    const editablePrices = canEditPrices();
    const showMargins = canViewMargins();
    const editableMargins = canEditMargins();
    const priceRoAttr = editablePrices ? '' : 'disabled readonly';
    const marginRoAttr = editableMargins ? '' : 'disabled readonly';
    const colCount = showMargins ? 15 : 5;
    const rowsHtml = courseNames.length
      ? courseNames
          .map((name) => {
            const rawRow = localChart.rows[name];
            const tm = ensureTeacherMargin(name);
            const m = PE.computeLiveClassMatrix(rawRow, tm);
            const marginCells = showMargins
              ? `
                <!-- Teacher total salary (Admin only) -->
                <td class="pc-num-cell"><input type="text" inputmode="numeric" class="pc-cell-input pc-num-input" data-lc-teacher="${esc(name)}" data-tier="teacherGroupA" value="${fmtNum(m.teacherSalaries.A)}" aria-label="${esc(name)} teacher group A" ${marginRoAttr} /></td>
                <td class="pc-num-cell"><input type="text" inputmode="numeric" class="pc-cell-input pc-num-input" data-lc-teacher="${esc(name)}" data-tier="teacherGroupB" value="${fmtNum(m.teacherSalaries.B)}" aria-label="${esc(name)} teacher group B" ${marginRoAttr} /></td>
                <td class="pc-num-cell pc-section-divider"><input type="text" inputmode="numeric" class="pc-cell-input pc-num-input" data-lc-teacher="${esc(name)}" data-tier="teacherGroupC" value="${fmtNum(m.teacherSalaries.C)}" aria-label="${esc(name)} teacher group C" ${marginRoAttr} /></td>
                <!-- Jiede profit (auto) -->
                ${[4, 5, 6, 7, 8, 9, 10]
                  .map((n) => {
                    const cell = m.byHeadcount[n];
                    return `<td class="pc-num-cell pc-calc-cell" data-lc-profit="${esc(name)}:${n}" title="${n} × ${fmtNum(cell.studentMonthlyFee)} × ${m.billingMonths}mo − ${fmtNum(cell.teacherSalary)} teacher pay = ${fmtNum(cell.jiedeEarnings)} Kyat">${formatProfitHtml(cell.jiedeEarnings)}</td>`;
                  })
                  .join('')}
              `
              : '';

            return `
              <tr data-lc-row="${esc(name)}">
                <td class="pc-sticky-col pc-course-cell"><strong>${esc(name)}</strong></td>
                <td class="pc-num-cell">
                  <input type="number" min="1" max="36" step="1" class="pc-cell-input pc-num-input pc-sm-input" data-lc-months="${esc(name)}" value="${m.billingMonths}" aria-label="${esc(name)} billing months" ${priceRoAttr} />
                </td>
                <!-- Student monthly fee -->
                <td class="pc-num-cell"><input type="text" inputmode="numeric" class="pc-cell-input pc-num-input" data-lc-student="${esc(name)}" data-tier="groupA" value="${fmtNum(m.studentRates.A)}" aria-label="${esc(name)} student group A" ${priceRoAttr} /></td>
                <td class="pc-num-cell"><input type="text" inputmode="numeric" class="pc-cell-input pc-num-input" data-lc-student="${esc(name)}" data-tier="groupB" value="${fmtNum(m.studentRates.B)}" aria-label="${esc(name)} student group B" ${priceRoAttr} /></td>
                <td class="pc-num-cell ${showMargins ? 'pc-section-divider' : ''}"><input type="text" inputmode="numeric" class="pc-cell-input pc-num-input" data-lc-student="${esc(name)}" data-tier="groupC" value="${fmtNum(m.studentRates.C)}" aria-label="${esc(name)} student group C" ${priceRoAttr} /></td>
                ${marginCells}
              </tr>
            `;
          })
          .join('')
      : `<tr><td colspan="${colCount}" class="pc-empty-cell">No ${esc(subjLabel)} courses configured for live classes yet.</td></tr>`;

    return `
      <div class="pc-table-scroll">
        <table class="pc-sheet-table">
          <thead>
            <tr>
              <th rowspan="2" class="pc-sticky-col pc-th-class">Class</th>
              <th rowspan="2" class="pc-th-lessons">Months</th>
              <th colspan="3" class="pc-band-student ${showMargins ? 'pc-section-divider' : ''}">For Students (Monthly / Person)</th>
              ${
                showMargins
                  ? `<th colspan="3" class="pc-band-teacher pc-section-divider">For Teacher (Admin Only)</th>
                     <th colspan="7" class="pc-band-jiede">For Jiede (Auto Profit · Admin Only)</th>`
                  : ''
              }
            </tr>
            <tr class="pc-subhead-row">
              <th>Group A<br><small>(4, 5, 6)</small></th>
              <th>Group B<br><small>(7, 8)</small></th>
              <th class="${showMargins ? 'pc-section-divider' : ''}">Group C<br><small>(9, 10)</small></th>
              ${
                showMargins
                  ? `<th>Group A<br><small>(4, 5)</small></th>
                     <th>Group B<br><small>(6, 7, 8)</small></th>
                     <th class="pc-section-divider">Group C<br><small>(9, 10)</small></th>
                     <th>4<br><small>people</small></th>
                     <th>5<br><small>people</small></th>
                     <th>6<br><small>people</small></th>
                     <th>7<br><small>people</small></th>
                     <th>8<br><small>people</small></th>
                     <th>9<br><small>people</small></th>
                     <th>10<br><small>people</small></th>`
                  : ''
              }
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }

  function buildVouchersSectionHtml(subjectId) {
    const scopeCourses = getCourseNamesForSubject(subjectId);
    const activeEff = subjectId === 'all' ? getSubjectSettings(activePriceChartSubject) : getSubjectSettings(subjectId);
    const friendPct = activeEff.livePct.friend;
    const familyPct = activeEff.livePct.family;
    const editObj = editingVoucherId ? vouchers.find((v) => v.id === editingVoucherId) : null;

    const filtered = vouchers.filter((v) => {
      if (subjectId && subjectId !== 'all') {
        const vCourse = String(v.courseScope || '').trim();
        if (vCourse && getCourseSubjectId(vCourse) !== subjectId) return false;
      }
      if (voucherFilter === 'friend' && v.discountType !== 'friend') return false;
      if (voucherFilter === 'family' && v.discountType !== 'family') return false;
      if (voucherFilter === 'active' && v.active === false) return false;
      if (voucherFilter === 'paused' && v.active !== false) return false;
      if (voucherSearch) {
        const hay = `${v.code} ${v.note || ''} ${v.courseScope || ''}`.toLowerCase();
        if (!hay.includes(voucherSearch.toLowerCase())) return false;
      }
      return true;
    });

    const listHtml = loadingPrivate
      ? `<p class="pc-muted-line">Loading voucher registry…</p>`
      : filtered.length === 0
      ? `<div class="pc-empty-vouchers">No voucher codes match this view. Create a Friend or Family voucher above to share privately with eligible students.</div>`
      : `
        <div class="pc-table-scroll">
          <table class="pc-voucher-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Linked Discount</th>
                <th>Course Scope</th>
                <th>Usage</th>
                <th>Expires</th>
                <th>Note</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map((v) => {
                  const vCourse = String(v.courseScope || '').trim();
                  const rowEff = vCourse
                    ? getSubjectSettings(getCourseSubjectId(vCourse))
                    : activeEff;
                  const pct = v.discountType === 'family' ? rowEff.livePct.family : rowEff.livePct.friend;
                  const scopeLabel = vCourse
                    ? `${vCourse} (${getSubjectNameById(getCourseSubjectId(vCourse))})`
                    : 'All courses';
                  const expText = v.expiresAt || 'No expiry';
                  const isExpired = v.expiresAt && Date.now() > Date.parse(v.expiresAt + 'T23:59:59.999Z');
                  const maxed = v.maxUses > 0 && v.usedCount >= v.maxUses;
                  const statusText = v.active === false ? 'Paused' : isExpired ? 'Expired' : maxed ? 'Limit reached' : 'Active';
                  const statusCls = v.active === false || isExpired || maxed ? 'pc-vstat-muted' : 'pc-vstat-ok';
                  return `
                    <tr>
                      <td><code class="pc-voucher-code">${esc(v.code)}</code></td>
                      <td>${v.discountType === 'family' ? 'Family' : 'Friend'} · <span class="pc-tabular">${pct}% off Original</span></td>
                      <td>${esc(scopeLabel)}</td>
                      <td class="pc-tabular">${v.usedCount || 0} / ${v.maxUses > 0 ? v.maxUses : '∞'}</td>
                      <td class="pc-tabular">${esc(expText)}</td>
                      <td>${esc(v.note || '—')}</td>
                      <td><span class="${statusCls}">${statusText}</span></td>
                      <td>
                        <div class="pc-vch-actions">
                          <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-vch-copy="${esc(v.code)}">Copy</button>
                          ${
                            canManageVouchers()
                              ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-vch-toggle="${esc(v.id)}">${v.active === false ? 'Enable' : 'Pause'}</button>
                                 <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-vch-edit="${esc(v.id)}">Edit</button>
                                 <button type="button" class="admin-btn admin-btn-danger admin-btn-sm" data-vch-del="${esc(v.id)}">Delete</button>`
                              : ''
                          }
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;

    const voucherFormHtml = canManageVouchers()
      ? `
      <form id="pcVoucherForm" class="pc-voucher-form">
        <div class="pc-voucher-grid">
          <div class="admin-field" style="margin:0;">
            <label for="pcVchCode">Voucher Code *</label>
            <input type="text" id="pcVchCode" class="admin-input pc-mono-input" maxlength="40" placeholder="e.g. FRIEND10" value="${esc(editObj ? editObj.code : '')}" required />
          </div>
          <div class="admin-field" style="margin:0;">
            <label for="pcVchType">Attached Discount *</label>
            <select id="pcVchType" class="admin-select">
              <option value="friend" ${!editObj || editObj.discountType === 'friend' ? 'selected' : ''}>Friend (${friendPct}% off Original${subjectId !== 'all' ? ` · ${esc(getSubjectNameById(subjectId))}` : ''})</option>
              <option value="family" ${editObj && editObj.discountType === 'family' ? 'selected' : ''}>Family (${familyPct}% off Original${subjectId !== 'all' ? ` · ${esc(getSubjectNameById(subjectId))}` : ''})</option>
            </select>
          </div>
          <div class="admin-field" style="margin:0;">
            <label for="pcVchScope">Course Scope</label>
            <select id="pcVchScope" class="admin-select">
              <option value="">All Courses</option>
              ${scopeCourses.map((n) => `<option value="${esc(n)}" ${editObj && editObj.courseScope === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}
            </select>
          </div>
          <div class="admin-field" style="margin:0;">
            <label for="pcVchMaxUses">Max Uses (0 = Unlimited)</label>
            <input type="number" id="pcVchMaxUses" min="0" max="10000" class="admin-input" value="${editObj ? Number(editObj.maxUses || 0) : 0}" />
          </div>
          <div class="admin-field" style="margin:0;">
            <label for="pcVchExpires">Expiry Date (Optional)</label>
            <input type="date" id="pcVchExpires" class="admin-input" value="${esc(editObj ? editObj.expiresAt || '' : '')}" />
          </div>
          <div class="admin-field" style="margin:0;">
            <label for="pcVchNote">Label / Note (Optional)</label>
            <input type="text" id="pcVchNote" class="admin-input" maxlength="200" placeholder="e.g. For referrer group" value="${esc(editObj ? editObj.note || '' : '')}" />
          </div>
        </div>
        <div class="pc-voucher-submit-row">
          ${editObj ? `<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="pcVchCancelEdit">Cancel Edit</button>` : '<span></span>'}
          <button type="submit" class="admin-btn admin-btn-primary admin-btn-sm">${editObj ? 'Update Voucher' : 'Add Voucher Code'}</button>
        </div>
      </form>
      `
      : '';

    return `
      ${voucherFormHtml}

      <div class="pc-voucher-toolbar">
        <div class="pc-filter-group" role="tablist" aria-label="Filter vouchers">
          ${[
            ['all', 'All'],
            ['friend', 'Friend'],
            ['family', 'Family'],
            ['active', 'Active'],
            ['paused', 'Paused']
          ]
            .map(([k, lbl]) => `<button type="button" class="pc-filter-btn ${voucherFilter === k ? 'is-active' : ''}" data-vch-filter="${k}">${lbl}</button>`)
            .join('')}
        </div>
        <input type="search" id="pcVchSearch" class="admin-input pc-vch-search" placeholder="Search code or note…" value="${esc(voucherSearch)}" />
      </div>

      ${listHtml}
    `;
  }

  function renderMarkup(viewport) {
    ensureActiveSubjects();
    const chartEff = getSubjectSettings(activePriceChartSubject);
    const liveEff = getSubjectSettings(activeLiveMatrixSubject);
    const chartSubjName = getSubjectNameById(activePriceChartSubject);
    const liveSubjName = getSubjectNameById(activeLiveMatrixSubject);
    const editablePrices = canEditPrices();
    const showMargins = canViewMargins();
    const showVouchers = canViewVouchers();
    const priceRoAttr = editablePrices ? '' : 'disabled readonly';

    viewport.innerHTML = `
      <div class="pc-workspace">
        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>Pricing Chart &amp; Discounts</h2>
              <p>Stacked full-width tables for Estimate formula, Live Price (auto-rounded with manual override), and Monthly pricing. Each subject/language keeps its own discount % rates, lesson defaults, and rounding.</p>
            </div>
            ${
              editablePrices
                ? `<div class="pc-head-actions">
                    <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="pcAddCourseRowBtn">Add ${esc(chartSubjName)} Row</button>
                    <button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="pcSyncCoursesBtn">Sync Course List</button>
                  </div>`
                : ''
            }
          </div>

          ${buildStickySubmenuBarHtml('priceChart', activePriceChartSubject, 'pcSaveAllBtn')}

          ${
            dirty && (editablePrices || canEditMargins())
              ? `<div class="pc-dirty-bar" role="status">Unsaved changes — click <strong>Save</strong> to publish permitted updates.</div>`
              : ''
          }
          ${
            privateLoadError && (showMargins || showVouchers)
              ? `<div class="pc-error-bar" role="alert"><span>Private pricing load warning: ${esc(privateLoadError)}</span><button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" id="pcRetryPrivateBtn" ${loadingPrivate ? 'disabled' : ''}>${loadingPrivate ? 'Retrying…' : 'Retry'}</button></div>`
              : ''
          }

          <div class="pc-defaults-strip">
            <label class="pc-inline-ctrl">
              <span>${esc(chartSubjName)} Lessons / Course</span>
              <input type="number" min="1" max="200" step="1" class="admin-input pc-sm-num" id="pcDefaultLessons" value="${chartEff.defaultLessons}" ${priceRoAttr} />
            </label>
            <label class="pc-inline-ctrl">
              <span>Lessons / Month (Monthly Calc)</span>
              <input type="number" min="1" max="31" step="1" class="admin-input pc-sm-num" id="pcLessonsPerMonth" value="${chartEff.lessonsPerMonth || 4}" ${priceRoAttr} />
            </label>
            <label class="pc-inline-ctrl">
              <span>Live Rounding Step</span>
              <select class="admin-select pc-sm-sel" id="pcRoundingStep" ${editablePrices ? '' : 'disabled'}>
                ${[1, 10, 50, 100, 500, 1000]
                  .map((s) => `<option value="${s}" ${chartEff.roundingStep === s ? 'selected' : ''}>${s === 1 ? 'Exact (1 Kyat)' : `Nearest ${fmtNum(s)} Kyat`}</option>`)
                  .join('')}
              </select>
            </label>
            <span class="pc-defaults-note">${editablePrices ? 'Amber underline marks manual override · click ↺ to reset to formula' : 'View-only pricing access'}</span>
          </div>

          ${buildPriceChartTableHtml(activePriceChartSubject)}
        </div>

        <div class="admin-panel-card">
          <div class="admin-panel-head">
            <div>
              <h2>${showMargins ? 'Live Class Group Matrix (Students · Teacher · Jiede)' : 'Live Class Group Matrix (Students)'}</h2>
              <p>${
                showMargins
                  ? 'Teacher salaries and Jiede earnings are strictly Admin-only and never exposed to students. Student brackets: A (4–6), B (7–8), C (9–10). Teacher brackets: A (4–5), B (6–8), C (9–10).'
                  : 'Monthly student group fee brackets: A (4–6), B (7–8), C (9–10). Teacher salary and Jiede profit columns require Margins permission.'
              }</p>
            </div>
          </div>

          ${buildStickySubmenuBarHtml('liveMatrix', activeLiveMatrixSubject, 'pcSaveAllBtnLive')}

          <div class="pc-defaults-strip">
            <label class="pc-inline-ctrl">
              <span>Default ${esc(liveSubjName)} Live Months</span>
              <input type="number" min="1" max="36" step="1" class="admin-input pc-sm-num" id="pcDefaultMonths" value="${liveEff.defaultBillingMonths}" ${priceRoAttr} />
            </label>
            <span class="pc-defaults-note">Applies to new ${esc(liveSubjName)} classes; each class row can still override months individually</span>
          </div>

          ${buildLiveClassMatrixHtml(activeLiveMatrixSubject)}
        </div>

        ${
          showVouchers
            ? `<div class="admin-panel-card">
                <div class="admin-panel-head">
                  <div>
                    <h2>Friend &amp; Family Voucher Codes</h2>
                    <p>Share codes privately with eligible students. Valid voucher discounts apply each subject's Friend/Family % directly to the <strong>Original (0%) base amount</strong>.</p>
                  </div>
                </div>

                ${buildSubjectSubmenuHtml('vouchers', activeVoucherSubject, true)}

                ${buildVouchersSectionHtml(activeVoucherSubject)}
              </div>`
            : ''
        }
      </div>
    `;

    bindEvents(viewport);
    setupStickySubbars(viewport);
  }

  function refreshCalculatedCells(viewport) {
    Object.keys(localChart.rows).forEach((name) => {
      const rawRow = localChart.rows[name];
      const c = PE.computeCourseRow(localChart, rawRow, getCourseSubjectId(name));
      const setTxt = (key, val) => {
        const el = viewport.querySelector(`[data-pc-out="${CSS.escape(name)}:${key}"]`);
        if (el) el.textContent = fmtNum(val);
      };
      setTxt('estCourseW', c.estimate.courseNormalWhole);
      setTxt('estCourseP', c.estimate.courseNormalPractice);
      setTxt('estFriendW', c.estimate.courseFriendWhole);
      setTxt('estFriendP', c.estimate.courseFriendPractice);
      setTxt('estFamilyW', c.estimate.courseFamilyWhole);
      setTxt('estFamilyP', c.estimate.courseFamilyPractice);

      const rowEff = getSubjectSettings(getCourseSubjectId(name));
      // Update non-overridden live & monthly inputs in place
      const map = {
        liveLessonWhole: [c.autoLive.liveLessonWhole, c.live.lessonWhole, ''],
        liveLessonPractice: [c.autoLive.liveLessonPractice, c.live.lessonPractice, ''],
        liveCourseWhole: [c.autoLive.liveCourseWhole, c.live.courseWhole, ''],
        liveCoursePractice: [c.autoLive.liveCoursePractice, c.live.coursePractice, ''],
        liveFriendLessonWhole: [c.autoLive.liveFriendLessonWhole, c.live.friendLessonWhole, ''],
        liveFriendLessonPractice: [c.autoLive.liveFriendLessonPractice, c.live.friendLessonPractice, ''],
        liveFamilyLessonWhole: [c.autoLive.liveFamilyLessonWhole, c.live.familyLessonWhole, ''],
        liveFamilyLessonPractice: [c.autoLive.liveFamilyLessonPractice, c.live.familyLessonPractice, ''],
        monthlyOriginalWhole: [c.autoMonthly.monthlyOriginalWhole, c.monthly.originalWhole, `${fmtNum(c.live.lessonWhole)} × ${c.lessonsPerMonth} = `],
        monthlyOriginalPractice: [c.autoMonthly.monthlyOriginalPractice, c.monthly.originalPractice, `${fmtNum(c.live.lessonPractice)} × ${c.lessonsPerMonth} = `],
        monthlyFriendWhole: [c.autoMonthly.monthlyFriendWhole, c.monthly.friendWhole, `${fmtNum(c.monthly.originalWhole)} − ${rowEff.livePct.friend}% = `],
        monthlyFriendPractice: [c.autoMonthly.monthlyFriendPractice, c.monthly.friendPractice, `${fmtNum(c.monthly.originalPractice)} − ${rowEff.livePct.friend}% = `],
        monthlyFamilyWhole: [c.autoMonthly.monthlyFamilyWhole, c.monthly.familyWhole, `${fmtNum(c.monthly.originalWhole)} − ${rowEff.livePct.family}% = `],
        monthlyFamilyPractice: [c.autoMonthly.monthlyFamilyPractice, c.monthly.familyPractice, `${fmtNum(c.monthly.originalPractice)} − ${rowEff.livePct.family}% = `]
      };
      Object.keys(map).forEach((field) => {
        const [autoVal, activeVal, formulaPrefix] = map[field];
        const isOv = rawRow.overrides && rawRow.overrides[field] !== null && rawRow.overrides[field] !== undefined;
        const inp = viewport.querySelector(`input[data-pc-override="${CSS.escape(name)}"][data-pc-field="${field}"]`);
        if (inp && document.activeElement !== inp && !isOv) {
          inp.value = fmtNum(activeVal);
          inp.title = `Auto-calculated (${formulaPrefix}${fmtNum(autoVal)} Kyat). Edit to override.`;
        }
      });

      const activeEff = getSubjectSettings(activePriceChartSubject);
      const lpmNow = activeEff.lessonsPerMonth || 4;
      const bandLbl = viewport.querySelector('[data-pc-monthly-band-label]');
      if (bandLbl) bandLbl.textContent = `Monthly (By Lesson · ×${lpmNow})`;
      viewport.querySelectorAll('[data-pc-monthly-mult]').forEach((th) => {
        th.textContent = `×${lpmNow}`;
      });
      const friendPctTh = viewport.querySelector('[data-pc-monthly-friend-pct]');
      if (friendPctTh) friendPctTh.textContent = `−${activeEff.livePct.friend}%`;
      const familyPctTh = viewport.querySelector('[data-pc-monthly-family-pct]');
      if (familyPctTh) familyPctTh.textContent = `−${activeEff.livePct.family}%`;

      const m = PE.computeLiveClassMatrix(rawRow, ensureTeacherMargin(name));
      [4, 5, 6, 7, 8, 9, 10].forEach((n) => {
        const cell = m.byHeadcount[n];
        const td = viewport.querySelector(`[data-lc-profit="${CSS.escape(name)}:${n}"]`);
        if (td) {
          td.innerHTML = formatProfitHtml(cell.jiedeEarnings);
          td.title = `${n} × ${fmtNum(cell.studentMonthlyFee)} × ${m.billingMonths}mo − ${fmtNum(cell.teacherSalary)} teacher pay = ${fmtNum(cell.jiedeEarnings)} Kyat`;
        }
      });
    });

    // Show dirty banner without losing input focus
    if (dirty && !viewport.querySelector('.pc-dirty-bar')) {
      const anchor = viewport.querySelector('[data-pc-sticky-bar="priceChart"]') || viewport.querySelector('.admin-panel-head');
      if (anchor) {
        const bar = document.createElement('div');
        bar.className = 'pc-dirty-bar';
        bar.setAttribute('role', 'status');
        bar.innerHTML = 'Unsaved changes — click <strong>Save Pricing Chart</strong> to publish student prices and store private margins.';
        anchor.insertAdjacentElement('afterend', bar);
      }
    }
  }

  function bindEvents(viewport) {
    viewport.querySelectorAll('[data-pc-subj-panel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const panel = btn.getAttribute('data-pc-subj-panel');
        const sid = btn.getAttribute('data-pc-subj-id') || 'chinese';
        if (panel === 'priceChart') activePriceChartSubject = sid;
        else if (panel === 'liveMatrix') activeLiveMatrixSubject = sid;
        else if (panel === 'vouchers') activeVoucherSubject = sid;
        renderMarkup(viewport);
      });
    });

    const retryPrivBtn = viewport.querySelector('#pcRetryPrivateBtn');
    if (retryPrivBtn) {
      retryPrivBtn.addEventListener('click', () => {
        void loadPrivateMarginsAndVouchers(viewport, { forceRefresh: true });
      });
    }
    const defLessons = viewport.querySelector('#pcDefaultLessons');
    if (defLessons) {
      defLessons.addEventListener('change', () => {
        const ss = ensureWritableSubjectSettings(activePriceChartSubject);
        ss.defaultLessons = Math.max(1, Math.min(200, Math.round(parseNumInput(defLessons.value, 15))));
        dirty = true;
        refreshCalculatedCells(viewport);
      });
    }
    const lpmInp = viewport.querySelector('#pcLessonsPerMonth');
    if (lpmInp) {
      const applyLpm = () => {
        const ss = ensureWritableSubjectSettings(activePriceChartSubject);
        ss.lessonsPerMonth = Math.max(1, Math.min(31, Math.round(parseNumInput(lpmInp.value, 4))));
        dirty = true;
        refreshCalculatedCells(viewport);
      };
      lpmInp.addEventListener('input', applyLpm);
      lpmInp.addEventListener('change', () => {
        applyLpm();
        lpmInp.value = String(ensureWritableSubjectSettings(activePriceChartSubject).lessonsPerMonth);
      });
    }
    const roundSel = viewport.querySelector('#pcRoundingStep');
    if (roundSel) {
      roundSel.addEventListener('change', () => {
        const ss = ensureWritableSubjectSettings(activePriceChartSubject);
        ss.roundingStep = PE.normalizeRoundingStep(roundSel.value);
        dirty = true;
        refreshCalculatedCells(viewport);
      });
    }
    const defMonths = viewport.querySelector('#pcDefaultMonths');
    if (defMonths) {
      defMonths.addEventListener('change', () => {
        const ss = ensureWritableSubjectSettings(activeLiveMatrixSubject);
        ss.defaultBillingMonths = Math.max(1, Math.min(36, Math.round(parseNumInput(defMonths.value, 4))));
        dirty = true;
        refreshCalculatedCells(viewport);
      });
    }

    viewport.querySelectorAll('[data-pc-pct]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [group, key] = inp.getAttribute('data-pc-pct').split('.');
        const val = Math.max(0, Math.min(100, parseNumInput(inp.value, 0)));
        const ss = ensureWritableSubjectSettings(activePriceChartSubject);
        if (ss[group]) ss[group][key] = val;
        dirty = true;
        refreshCalculatedCells(viewport);
      });
    });

    viewport.querySelectorAll('[data-pc-row-field]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const course = inp.getAttribute('data-pc-course');
        const field = inp.getAttribute('data-pc-row-field');
        if (!localChart.rows[course]) return;
        const val = Math.max(0, Math.round(parseNumInput(inp.value, field === 'lessons' ? 15 : 0)));
        const nextVal = field === 'lessons' ? Math.max(1, Math.min(200, val)) : val;
        localChart.rows[course][field] = nextVal;
        if (field === 'lessons') {
          viewport
            .querySelectorAll(`input[data-pc-row-field="lessons"][data-pc-course="${CSS.escape(course)}"]`)
            .forEach((otherInp) => {
              if (otherInp !== inp && document.activeElement !== otherInp) {
                otherInp.value = String(nextVal);
              }
            });
        }
        dirty = true;
        refreshCalculatedCells(viewport);
      });
      if (inp.getAttribute('data-pc-row-field') !== 'lessons') {
        inp.addEventListener('blur', () => {
          const course = inp.getAttribute('data-pc-course');
          const field = inp.getAttribute('data-pc-row-field');
          if (localChart.rows[course]) inp.value = fmtNum(localChart.rows[course][field]);
        });
      }
    });

    viewport.querySelectorAll('[data-pc-override]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const course = inp.getAttribute('data-pc-override');
        const field = inp.getAttribute('data-pc-field');
        if (!localChart.rows[course]) return;
        const raw = String(inp.value || '').trim();
        if (!raw) {
          localChart.rows[course].overrides[field] = null;
        } else {
          localChart.rows[course].overrides[field] = Math.max(0, Math.round(parseNumInput(raw, 0)));
        }
        dirty = true;
        renderMarkup(viewport);
      });
    });

    viewport.querySelectorAll('[data-pc-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const course = btn.getAttribute('data-pc-reset');
        const field = btn.getAttribute('data-pc-field');
        if (!localChart.rows[course]) return;
        localChart.rows[course].overrides[field] = null;
        dirty = true;
        renderMarkup(viewport);
      });
    });

    viewport.querySelectorAll('[data-pc-del-row]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const course = btn.getAttribute('data-pc-del-row');
        if (!course || !localChart.rows[course]) return;
        delete localChart.rows[course];
        delete teacherMargins[course];
        dirty = true;
        renderMarkup(viewport);
      });
    });

    viewport.querySelectorAll('[data-lc-months]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const course = inp.getAttribute('data-lc-months');
        if (!localChart.rows[course]) return;
        localChart.rows[course].billingMonths = Math.max(1, Math.min(36, Math.round(parseNumInput(inp.value, 4))));
        dirty = true;
        refreshCalculatedCells(viewport);
      });
    });

    viewport.querySelectorAll('[data-lc-student]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const course = inp.getAttribute('data-lc-student');
        const tier = inp.getAttribute('data-tier');
        if (!localChart.rows[course]) return;
        localChart.rows[course].liveStudent[tier] = Math.max(0, Math.round(parseNumInput(inp.value, 0)));
        dirty = true;
        refreshCalculatedCells(viewport);
      });
      inp.addEventListener('blur', () => {
        const course = inp.getAttribute('data-lc-student');
        const tier = inp.getAttribute('data-tier');
        if (localChart.rows[course]) inp.value = fmtNum(localChart.rows[course].liveStudent[tier]);
      });
    });

    viewport.querySelectorAll('[data-lc-teacher]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const course = inp.getAttribute('data-lc-teacher');
        const tier = inp.getAttribute('data-tier');
        const tm = ensureTeacherMargin(course);
        tm[tier] = Math.max(0, Math.round(parseNumInput(inp.value, 0)));
        dirty = true;
        refreshCalculatedCells(viewport);
      });
      inp.addEventListener('blur', () => {
        const course = inp.getAttribute('data-lc-teacher');
        const tier = inp.getAttribute('data-tier');
        inp.value = fmtNum(ensureTeacherMargin(course)[tier]);
      });
    });

    const addBtn = viewport.querySelector('#pcAddCourseRowBtn');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        const subjName = getSubjectNameById(activePriceChartSubject);
        const name = window.prompt(`Enter ${subjName} class/course name for the pricing row (e.g., HSK 3 or JLPT N5):`);
        const clean = String(name || '').trim().slice(0, 60);
        if (!clean) return;
        if (localChart.rows[clean]) {
          notify(`"${clean}" already has a row.`, 'info');
          return;
        }
        const eff = getSubjectSettings(activePriceChartSubject);
        localChart.rows[clean] = {
          subjectId: activePriceChartSubject,
          lessons: eff.defaultLessons,
          billingMonths: eff.defaultBillingMonths,
          originalLessonWhole: 0,
          originalLessonPractice: 0,
          overrides: {
            liveLessonWhole: null,
            liveLessonPractice: null,
            liveCourseWhole: null,
            liveCoursePractice: null,
            liveFriendLessonWhole: null,
            liveFriendLessonPractice: null,
            liveFamilyLessonWhole: null,
            liveFamilyLessonPractice: null,
            monthlyOriginalWhole: null,
            monthlyOriginalPractice: null,
            monthlyFriendWhole: null,
            monthlyFriendPractice: null,
            monthlyFamilyWhole: null,
            monthlyFamilyPractice: null
          },
          liveStudent: { groupA: 0, groupB: 0, groupC: 0 }
        };
        ensureTeacherMargin(clean);
        dirty = true;
        renderMarkup(viewport);
      });
    }

    const syncBtn = viewport.querySelector('#pcSyncCoursesBtn');
    if (syncBtn) {
      syncBtn.addEventListener('click', () => {
        const siteCfg = (ctx && typeof ctx.getSiteConfig === 'function' ? ctx.getSiteConfig() : null) || {};
        const courses = Array.isArray(siteCfg.courses) ? siteCfg.courses : [];
        const csMap = getCourseSubjectsMap();
        let added = 0;
        courses.forEach((cName) => {
          const clean = String(cName || '').trim();
          if (clean && !PE.findCourseRowKey(localChart.rows, clean)) {
            const sid = PE.resolveCourseSubjectId(clean, csMap, '');
            const eff = getSubjectSettings(sid);
            localChart.rows[clean] = {
              subjectId: sid,
              lessons: eff.defaultLessons,
              billingMonths: eff.defaultBillingMonths,
              originalLessonWhole: 0,
              originalLessonPractice: 0,
              overrides: {
                liveLessonWhole: null,
                liveLessonPractice: null,
                liveCourseWhole: null,
                liveCoursePractice: null,
                liveFriendLessonWhole: null,
                liveFriendLessonPractice: null,
                liveFamilyLessonWhole: null,
                liveFamilyLessonPractice: null,
                monthlyOriginalWhole: null,
                monthlyOriginalPractice: null,
                monthlyFriendWhole: null,
                monthlyFriendPractice: null,
                monthlyFamilyWhole: null,
                monthlyFamilyPractice: null
              },
              liveStudent: { groupA: 0, groupB: 0, groupC: 0 }
            };
            ensureTeacherMargin(clean);
            added++;
          }
        });
        if (added > 0) {
          dirty = true;
          renderMarkup(viewport);
          notify(`Added ${added} missing course row${added === 1 ? '' : 's'}.`, 'success');
        } else {
          notify('All courses are already listed in the pricing chart.', 'info');
        }
      });
    }

    const handleSaveAll = async () => {
      if (saving) return;
      const allowPrices = canEditPrices();
      const allowMargins = canEditMargins();
      if (!allowPrices && !allowMargins) {
        notify('Your role has view-only access to Pricing & Margins.', 'error');
        return;
      }
      // Flush any in-progress numeric/override input values before building save payload
      if (allowPrices) {
        viewport.querySelectorAll('[data-pc-row-field]').forEach((inp) => {
          const course = inp.getAttribute('data-pc-course');
          const field = inp.getAttribute('data-pc-row-field');
          if (!localChart.rows[course]) return;
          if (String(inp.value || '').trim() === String(inp.defaultValue || '').trim()) return;
          const val = Math.max(0, Math.round(parseNumInput(inp.value, field === 'lessons' ? 15 : 0)));
          localChart.rows[course][field] = field === 'lessons' ? Math.max(1, Math.min(200, val)) : val;
        });
        viewport.querySelectorAll('[data-pc-override]').forEach((inp) => {
          const course = inp.getAttribute('data-pc-override');
          const field = inp.getAttribute('data-pc-field');
          if (!localChart.rows[course] || !localChart.rows[course].overrides) return;
          const raw = String(inp.value || '').trim();
          const defRaw = String(inp.defaultValue || '').trim();
          if (raw === defRaw) return;
          if (!raw) {
            localChart.rows[course].overrides[field] = null;
          } else {
            localChart.rows[course].overrides[field] = Math.max(0, Math.round(parseNumInput(raw, 0)));
          }
        });
        viewport.querySelectorAll('[data-lc-months]').forEach((inp) => {
          const course = inp.getAttribute('data-lc-months');
          if (!localChart.rows[course]) return;
          if (String(inp.value || '').trim() === String(inp.defaultValue || '').trim()) return;
          localChart.rows[course].billingMonths = Math.max(1, Math.min(36, Math.round(parseNumInput(inp.value, 4))));
        });
        viewport.querySelectorAll('[data-lc-student]').forEach((inp) => {
          const course = inp.getAttribute('data-lc-student');
          const tier = inp.getAttribute('data-tier');
          if (!localChart.rows[course] || !localChart.rows[course].liveStudent) return;
          if (String(inp.value || '').trim() === String(inp.defaultValue || '').trim()) return;
          localChart.rows[course].liveStudent[tier] = Math.max(0, Math.round(parseNumInput(inp.value, 0)));
        });
        const lpmEl = viewport.querySelector('#pcLessonsPerMonth');
        if (lpmEl && String(lpmEl.value || '').trim() !== String(lpmEl.defaultValue || '').trim()) {
          const ss = ensureWritableSubjectSettings(activePriceChartSubject);
          ss.lessonsPerMonth = Math.max(1, Math.min(31, Math.round(parseNumInput(lpmEl.value, ss.lessonsPerMonth || 4))));
        }
        const defMonthsEl = viewport.querySelector('#pcDefaultMonths');
        if (defMonthsEl && String(defMonthsEl.value || '').trim() !== String(defMonthsEl.defaultValue || '').trim()) {
          const ss = ensureWritableSubjectSettings(activeLiveMatrixSubject);
          ss.defaultBillingMonths = Math.max(1, Math.min(36, Math.round(parseNumInput(defMonthsEl.value, ss.defaultBillingMonths || 4))));
        }
      }
      if (allowMargins) {
        viewport.querySelectorAll('[data-lc-teacher]').forEach((inp) => {
          const course = inp.getAttribute('data-lc-teacher');
          const tier = inp.getAttribute('data-tier');
          if (!course || !tier) return;
          if (String(inp.value || '').trim() === String(inp.defaultValue || '').trim()) return;
          const tm = ensureTeacherMargin(course);
          tm[tier] = Math.max(0, Math.round(parseNumInput(inp.value, 0)));
        });
      }

      saving = true;
      renderMarkup(viewport);
      try {
        if (allowPrices) {
          const existingCfg = (ctx && typeof ctx.getSiteConfig === 'function' ? ctx.getSiteConfig() : null) || {};
          const legacyMaps = PE.syncLegacyPriceMaps(localChart, existingCfg);
          const nextSiteCfg = Object.assign({}, existingCfg, {
            pricingChart: localChart,
            coursePrices: legacyMaps.coursePrices,
            coursePracticePrices: legacyMaps.coursePracticePrices,
            lessonPrice: legacyMaps.lessonPrice,
            practicePrice: legacyMaps.practicePrice
          });
          let savedCfg = null;
          if (ctx && typeof ctx.saveSiteConfig === 'function') {
            savedCfg = await ctx.saveSiteConfig(nextSiteCfg);
          } else {
            const res = await apiRequest('/api/admin/site-config', { method: 'PUT', body: nextSiteCfg });
            savedCfg = res && res.config ? res.config : null;
          }
          if (savedCfg && savedCfg.pricingChart && typeof savedCfg.pricingChart === 'object') {
            const knownCourses = Array.isArray(savedCfg.courses) ? savedCfg.courses : [];
            localChart = PE.normalizePricingChart(savedCfg.pricingChart, knownCourses, savedCfg.courseSubjects || getCourseSubjectsMap());
          }
        }
        if (allowMargins) {
          await apiRequest('/api/admin/pricing-margins', { method: 'PUT', body: { teacherMargins } });
        }
        dirty = false;
        const msg =
          allowPrices && allowMargins
            ? 'Pricing chart and private teacher margins saved.'
            : allowMargins
            ? 'Private teacher margins saved.'
            : 'Pricing chart saved.';
        notify(msg, 'success');
      } catch (err) {
        notify(`Save failed: ${err && err.message ? err.message : 'Unknown error'}`, 'error');
      } finally {
        saving = false;
        renderMarkup(viewport);
      }
    };

    viewport.querySelectorAll('[data-pc-save-all]').forEach((btn) => {
      btn.addEventListener('click', handleSaveAll);
    });

    // Voucher CRUD events
    const vForm = viewport.querySelector('#pcVoucherForm');
    if (vForm) {
      vForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const code = PE.normalizeVoucherCode(viewport.querySelector('#pcVchCode')?.value || '');
        const discountType = viewport.querySelector('#pcVchType')?.value === 'family' ? 'family' : 'friend';
        const courseScope = String(viewport.querySelector('#pcVchScope')?.value || '').trim();
        const maxUses = Math.max(0, Math.round(parseNumInput(viewport.querySelector('#pcVchMaxUses')?.value, 0)));
        const expiresAt = String(viewport.querySelector('#pcVchExpires')?.value || '').trim();
        const note = String(viewport.querySelector('#pcVchNote')?.value || '').trim();
        if (!code) {
          notify('Enter a valid voucher code (letters, numbers, dash, underscore).', 'error');
          return;
        }
        try {
          if (editingVoucherId) {
            const res = await apiRequest(`/api/admin/vouchers/${encodeURIComponent(editingVoucherId)}`, {
              method: 'PUT',
              body: { code, discountType, courseScope, maxUses, expiresAt, note }
            });
            vouchers = Array.isArray(res.vouchers) ? res.vouchers : vouchers;
            editingVoucherId = '';
            notify(`Updated voucher ${code}.`, 'success');
          } else {
            const res = await apiRequest('/api/admin/vouchers', {
              method: 'POST',
              body: { code, discountType, courseScope, maxUses, expiresAt, note, active: true }
            });
            vouchers = Array.isArray(res.vouchers) ? res.vouchers : vouchers;
            notify(`Created voucher ${code}.`, 'success');
          }
          renderMarkup(viewport);
        } catch (err) {
          notify(err && err.message ? err.message : 'Could not save voucher.', 'error');
        }
      });
    }

    const cancelEditBtn = viewport.querySelector('#pcVchCancelEdit');
    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', () => {
        editingVoucherId = '';
        renderMarkup(viewport);
      });
    }

    viewport.querySelectorAll('[data-vch-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        voucherFilter = btn.getAttribute('data-vch-filter') || 'all';
        renderMarkup(viewport);
      });
    });

    const searchInp = viewport.querySelector('#pcVchSearch');
    if (searchInp) {
      searchInp.addEventListener('input', () => {
        voucherSearch = searchInp.value || '';
        const listWrap = viewport.querySelector('.pc-voucher-table')?.closest('.pc-table-scroll') || viewport.querySelector('.pc-empty-vouchers');
        if (listWrap) {
          // Re-render and restore focus cleanly
          const pos = searchInp.selectionStart || 0;
          renderMarkup(viewport);
          const nextSearch = viewport.querySelector('#pcVchSearch');
          if (nextSearch) {
            nextSearch.focus();
            nextSearch.setSelectionRange(pos, pos);
          }
        }
      });
    }

    viewport.querySelectorAll('[data-vch-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const code = btn.getAttribute('data-vch-copy') || '';
        try {
          await navigator.clipboard.writeText(code);
          notify(`Copied ${code} to clipboard.`, 'success');
        } catch (_) {
          notify(`Voucher code: ${code}`, 'info');
        }
      });
    });

    viewport.querySelectorAll('[data-vch-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-vch-toggle') || '';
        const target = vouchers.find((v) => v.id === id);
        if (!target) return;
        try {
          const res = await apiRequest(`/api/admin/vouchers/${encodeURIComponent(id)}`, {
            method: 'PUT',
            body: { active: target.active === false }
          });
          vouchers = Array.isArray(res.vouchers) ? res.vouchers : vouchers;
          renderMarkup(viewport);
          notify(`${target.code} ${target.active === false ? 'enabled' : 'paused'}.`, 'success');
        } catch (err) {
          notify(err && err.message ? err.message : 'Failed to update voucher.', 'error');
        }
      });
    });

    viewport.querySelectorAll('[data-vch-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingVoucherId = btn.getAttribute('data-vch-edit') || '';
        renderMarkup(viewport);
      });
    });

    viewport.querySelectorAll('[data-vch-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-vch-del') || '';
        const target = vouchers.find((v) => v.id === id);
        if (!target) return;
        if (!window.confirm(`Delete voucher code ${target.code}?`)) return;
        try {
          const res = await apiRequest(`/api/admin/vouchers/${encodeURIComponent(id)}`, { method: 'DELETE' });
          vouchers = Array.isArray(res.vouchers) ? res.vouchers : vouchers;
          if (editingVoucherId === id) editingVoucherId = '';
          renderMarkup(viewport);
          notify(`Deleted voucher ${target.code}.`, 'success');
        } catch (err) {
          notify(err && err.message ? err.message : 'Failed to delete voucher.', 'error');
        }
      });
    });
  }

  function render(viewport, context) {
    if (!PE) {
      viewport.innerHTML = `<div class="admin-panel-card"><p>Pricing engine script failed to load. Please refresh the page.</p></div>`;
      return;
    }
    ctx = context || ctx;
    initStateFromSiteConfig();
    renderMarkup(viewport);
    if (canViewMargins() || canViewVouchers()) {
      loadPrivateMarginsAndVouchers(viewport);
    }
  }

  window.JiedeAdminPricing = {
    render,
    resetCache() {
      localChart = null;
      dirty = false;
    }
  };
})();
