/**
 * Shared Pricing Chart, Live Class Group Matrix & Voucher Calculation Engine
 * Used identically across Admin Portal, Student Purchase Request Modal,
 * Express local server, and Cloudflare Worker validation.
 *
 * Security note: This file contains pure math/defaults ONLY.
 * Teacher salaries, Jiede earnings, and voucher definitions are NEVER stored here.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.JiedePricingEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_LESSONS = 15;
  const DEFAULT_BILLING_MONTHS = 4;
  const DEFAULT_LESSONS_PER_MONTH = 4;
  const DEFAULT_ROUNDING_STEP = 100;

  const DEFAULT_CONFIG = Object.freeze({
    defaultLessons: DEFAULT_LESSONS,
    defaultBillingMonths: DEFAULT_BILLING_MONTHS,
    lessonsPerMonth: DEFAULT_LESSONS_PER_MONTH,
    roundingStep: DEFAULT_ROUNDING_STEP,
    estimatePct: {
      normalCourse: 6.67,
      friend: 10,
      family: 15
    },
    livePct: {
      normalCourse: 6.67,
      friend: 8,
      family: 10
    }
  });

  // Starter rows reflecting the Jiede spreadsheets (student-facing defaults only)
  const DEFAULT_STARTER_ROWS = Object.freeze({
    'HSK 2': {
      lessons: 15,
      billingMonths: 4,
      originalLessonWhole: 20000,
      originalLessonPractice: 14000,
      overrides: {
        liveLessonWhole: 20000,
        liveLessonPractice: 20000,
        liveCourseWhole: 280000,
        liveCoursePractice: 200000,
        liveFriendLessonWhole: 18000,
        liveFriendLessonPractice: 13000,
        liveFamilyLessonWhole: 17000,
        liveFamilyLessonPractice: 12000
      },
      liveStudent: {
        groupA: 50000,
        groupB: 45000,
        groupC: 40000
      }
    },
    'HSK 1': {
      lessons: 15,
      billingMonths: 4,
      originalLessonWhole: 19500,
      originalLessonPractice: 13600,
      overrides: {
        liveLessonWhole: 19500,
        liveLessonPractice: 13600,
        liveCourseWhole: 273000,
        liveCoursePractice: 191000,
        liveFriendLessonWhole: 17600,
        liveFriendLessonPractice: 12300,
        liveFamilyLessonWhole: 16600,
        liveFamilyLessonPractice: 11600
      },
      liveStudent: {
        groupA: 50000,
        groupB: 45000,
        groupC: 40000
      }
    }
  });

  // Admin-only starter teacher salaries (used strictly inside admin/server margin init)
  const DEFAULT_STARTER_TEACHER_MARGINS = Object.freeze({
    'HSK 1': {
      teacherGroupA: 800000,
      teacherGroupB: 1100000,
      teacherGroupC: 1300000,
      note: 'Group A (4-5), Group B (6-8), Group C (9-10)'
    },
    'HSK 2': {
      teacherGroupA: 800000,
      teacherGroupB: 1100000,
      teacherGroupC: 1300000,
      note: 'Group A (4-5), Group B (6-8), Group C (9-10)'
    }
  });

  function courseSlug(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/\(.*?\)/g, '')
      .replace(/\s+/g, '');
  }

  function exactCourseKey(raw) {
    return String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function normalizeSubjectId(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }

  function inferSubjectFromCourseName(courseName) {
    const raw = String(courseName || '').trim().toLowerCase();
    if (/jlpt|n[1-5]\b|japanese|hiragana|katakana/.test(raw)) return 'japanese';
    if (/topik|korean|hangul/.test(raw)) return 'korean';
    if (/ielts|toefl|english/.test(raw)) return 'english';
    return 'chinese';
  }

  function resolveCourseSubjectId(courseName, courseSubjectsMap, fallbackSubjectId) {
    const clean = String(courseName || '').trim();
    if (courseSubjectsMap && typeof courseSubjectsMap === 'object' && clean) {
      if (courseSubjectsMap[clean]) return normalizeSubjectId(courseSubjectsMap[clean]) || 'chinese';
      const exact = exactCourseKey(clean);
      const slug = courseSlug(clean);
      const keys = Object.keys(courseSubjectsMap);
      for (let i = 0; i < keys.length; i++) {
        if (exactCourseKey(keys[i]) === exact && courseSubjectsMap[keys[i]]) {
          return normalizeSubjectId(courseSubjectsMap[keys[i]]) || 'chinese';
        }
      }
      if (slug) {
        for (let i = 0; i < keys.length; i++) {
          if (courseSlug(keys[i]) === slug && courseSubjectsMap[keys[i]]) {
            return normalizeSubjectId(courseSubjectsMap[keys[i]]) || 'chinese';
          }
        }
      }
    }
    if (fallbackSubjectId) return normalizeSubjectId(fallbackSubjectId) || 'chinese';
    return inferSubjectFromCourseName(clean);
  }

  function toNum(v, fallback) {
    if (v === null || v === undefined || v === '') return fallback;
    const cleaned = typeof v === 'string' ? v.replace(/,/g, '').trim() : v;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
  }

  function toNonNegNum(v, fallback) {
    const n = toNum(v, fallback);
    return n < 0 ? 0 : n;
  }

  function clampPct(v, fallback) {
    const n = toNum(v, fallback);
    if (!Number.isFinite(n)) return fallback;
    if (n < 0) return 0;
    if (n > 100) return 100;
    return Math.round(n * 100) / 100;
  }

  function toOptionalOverride(v) {
    if (v === null || v === undefined || v === '') return null;
    const cleaned = typeof v === 'string' ? v.replace(/,/g, '').trim() : v;
    if (!cleaned) return null;
    const n = Number(cleaned);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n);
  }

  function roundToStep(value, step) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const s = Number(step);
    if (!Number.isFinite(s) || s <= 1) return Math.round(n);
    return Math.round(n / s) * s;
  }

  function formatKyat(amount) {
    const n = Math.round(Number(amount) || 0);
    return n.toLocaleString('en-US') + ' Kyat';
  }

  function normalizeRoundingStep(step) {
    const s = Math.round(toNum(step, DEFAULT_ROUNDING_STEP));
    if ([1, 10, 50, 100, 500, 1000].includes(s)) return s;
    return DEFAULT_ROUNDING_STEP;
  }

  function sanitizeSubjectSettings(raw, fallback) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const fb = fallback || DEFAULT_CONFIG;
    const est = src.estimatePct && typeof src.estimatePct === 'object' ? src.estimatePct : {};
    const live = src.livePct && typeof src.livePct === 'object' ? src.livePct : {};
    const fbEst = fb.estimatePct || DEFAULT_CONFIG.estimatePct;
    const fbLive = fb.livePct || DEFAULT_CONFIG.livePct;
    return {
      defaultLessons: Math.max(1, Math.min(200, Math.round(toNum(src.defaultLessons, fb.defaultLessons || DEFAULT_LESSONS)))),
      defaultBillingMonths: Math.max(1, Math.min(36, Math.round(toNum(src.defaultBillingMonths, fb.defaultBillingMonths || DEFAULT_BILLING_MONTHS)))),
      lessonsPerMonth: Math.max(1, Math.min(31, Math.round(toNum(src.lessonsPerMonth, fb.lessonsPerMonth || DEFAULT_LESSONS_PER_MONTH)))),
      roundingStep: normalizeRoundingStep(src.roundingStep !== undefined ? src.roundingStep : fb.roundingStep),
      estimatePct: {
        normalCourse: clampPct(est.normalCourse, fbEst.normalCourse),
        friend: clampPct(est.friend, fbEst.friend),
        family: clampPct(est.family, fbEst.family)
      },
      livePct: {
        normalCourse: clampPct(live.normalCourse, fbLive.normalCourse),
        friend: clampPct(live.friend, fbLive.friend),
        family: clampPct(live.family, fbLive.family)
      }
    };
  }

  function sanitizeRow(rawRow, defaults, explicitSubjectId) {
    const src = rawRow && typeof rawRow === 'object' ? rawRow : {};
    const ov = src.overrides && typeof src.overrides === 'object' ? src.overrides : {};
    const ls = src.liveStudent && typeof src.liveStudent === 'object' ? src.liveStudent : {};
    const lessons = Math.max(1, Math.min(200, Math.round(toNum(src.lessons, defaults.defaultLessons))));
    const billingMonths = Math.max(1, Math.min(36, Math.round(toNum(src.billingMonths, defaults.defaultBillingMonths))));
    const cleanSubj = normalizeSubjectId(explicitSubjectId || src.subjectId || '');
    const row = {
      lessons,
      billingMonths,
      originalLessonWhole: Math.round(toNonNegNum(src.originalLessonWhole, 0)),
      originalLessonPractice: Math.round(toNonNegNum(src.originalLessonPractice, 0)),
      overrides: {
        liveLessonWhole: toOptionalOverride(ov.liveLessonWhole),
        liveLessonPractice: toOptionalOverride(ov.liveLessonPractice),
        liveCourseWhole: toOptionalOverride(ov.liveCourseWhole),
        liveCoursePractice: toOptionalOverride(ov.liveCoursePractice),
        liveFriendLessonWhole: toOptionalOverride(ov.liveFriendLessonWhole),
        liveFriendLessonPractice: toOptionalOverride(ov.liveFriendLessonPractice),
        liveFamilyLessonWhole: toOptionalOverride(ov.liveFamilyLessonWhole),
        liveFamilyLessonPractice: toOptionalOverride(ov.liveFamilyLessonPractice),
        monthlyOriginalWhole: toOptionalOverride(ov.monthlyOriginalWhole),
        monthlyOriginalPractice: toOptionalOverride(ov.monthlyOriginalPractice),
        monthlyFriendWhole: toOptionalOverride(ov.monthlyFriendWhole),
        monthlyFriendPractice: toOptionalOverride(ov.monthlyFriendPractice),
        monthlyFamilyWhole: toOptionalOverride(ov.monthlyFamilyWhole),
        monthlyFamilyPractice: toOptionalOverride(ov.monthlyFamilyPractice)
      },
      liveStudent: {
        groupA: Math.round(toNonNegNum(ls.groupA, 0)),
        groupB: Math.round(toNonNegNum(ls.groupB, 0)),
        groupC: Math.round(toNonNegNum(ls.groupC, 0))
      }
    };
    if (cleanSubj) row.subjectId = cleanSubj;
    return row;
  }

  function getEffectiveSettingsForSubject(chart, subjectId) {
    const cfg = chart || DEFAULT_CONFIG;
    const base = {
      defaultLessons: cfg.defaultLessons || DEFAULT_LESSONS,
      defaultBillingMonths: cfg.defaultBillingMonths || DEFAULT_BILLING_MONTHS,
      lessonsPerMonth: Math.max(1, Math.min(31, Math.round(toNum(cfg.lessonsPerMonth, DEFAULT_LESSONS_PER_MONTH)))),
      roundingStep: normalizeRoundingStep(cfg.roundingStep),
      estimatePct: cfg.estimatePct || DEFAULT_CONFIG.estimatePct,
      livePct: cfg.livePct || DEFAULT_CONFIG.livePct
    };
    const sid = normalizeSubjectId(subjectId);
    if (sid && cfg.subjectSettings && typeof cfg.subjectSettings === 'object' && cfg.subjectSettings[sid]) {
      return sanitizeSubjectSettings(cfg.subjectSettings[sid], base);
    }
    return sanitizeSubjectSettings(base, DEFAULT_CONFIG);
  }

  function getEffectiveSettingsForCourse(chart, courseName, courseSubjectsMap) {
    const cfg = chart || DEFAULT_CONFIG;
    const rowKey = findCourseRowKey(cfg.rows, courseName);
    const rowObj = rowKey && cfg.rows ? cfg.rows[rowKey] : null;
    const sid = resolveCourseSubjectId(
      courseName || rowKey,
      courseSubjectsMap,
      rowObj && rowObj.subjectId ? rowObj.subjectId : ''
    );
    return Object.assign({ subjectId: sid }, getEffectiveSettingsForSubject(cfg, sid));
  }

  function normalizePricingChart(rawChart, knownCourses, courseSubjectsMap) {
    const src = rawChart && typeof rawChart === 'object' ? rawChart : {};
    const est = src.estimatePct && typeof src.estimatePct === 'object' ? src.estimatePct : {};
    const live = src.livePct && typeof src.livePct === 'object' ? src.livePct : {};

    const chart = {
      defaultLessons: Math.max(1, Math.min(200, Math.round(toNum(src.defaultLessons, DEFAULT_LESSONS)))),
      defaultBillingMonths: Math.max(1, Math.min(36, Math.round(toNum(src.defaultBillingMonths, DEFAULT_BILLING_MONTHS)))),
      lessonsPerMonth: Math.max(1, Math.min(31, Math.round(toNum(src.lessonsPerMonth, DEFAULT_LESSONS_PER_MONTH)))),
      roundingStep: normalizeRoundingStep(src.roundingStep),
      estimatePct: {
        normalCourse: clampPct(est.normalCourse, DEFAULT_CONFIG.estimatePct.normalCourse),
        friend: clampPct(est.friend, DEFAULT_CONFIG.estimatePct.friend),
        family: clampPct(est.family, DEFAULT_CONFIG.estimatePct.family)
      },
      livePct: {
        normalCourse: clampPct(live.normalCourse, DEFAULT_CONFIG.livePct.normalCourse),
        friend: clampPct(live.friend, DEFAULT_CONFIG.livePct.friend),
        family: clampPct(live.family, DEFAULT_CONFIG.livePct.family)
      },
      subjectSettings: {},
      rows: {}
    };

    const incomingSubjSettings = src.subjectSettings && typeof src.subjectSettings === 'object' ? src.subjectSettings : {};
    Object.keys(incomingSubjSettings).forEach(function (rawSid) {
      const sid = normalizeSubjectId(rawSid);
      if (!sid) return;
      chart.subjectSettings[sid] = sanitizeSubjectSettings(incomingSubjSettings[rawSid], chart);
    });

    const incomingRows = src.rows && typeof src.rows === 'object' ? src.rows : {};
    const hasIncomingRows = Object.keys(incomingRows).length > 0;

    if (hasIncomingRows) {
      Object.keys(incomingRows).forEach(function (name) {
        const cleanName = String(name || '').trim();
        if (!cleanName) return;
        const rawRow = incomingRows[name];
        const sid = resolveCourseSubjectId(cleanName, courseSubjectsMap, rawRow && rawRow.subjectId);
        const eff = getEffectiveSettingsForSubject(chart, sid);
        chart.rows[cleanName] = sanitizeRow(rawRow, eff, sid);
      });
    } else {
      Object.keys(DEFAULT_STARTER_ROWS).forEach(function (name) {
        const sid = resolveCourseSubjectId(name, courseSubjectsMap, 'chinese');
        const eff = getEffectiveSettingsForSubject(chart, sid);
        chart.rows[name] = sanitizeRow(DEFAULT_STARTER_ROWS[name], eff, sid);
      });
    }

    // Ensure every known course has a row available (matching fuzzy HSK slug if needed)
    if (Array.isArray(knownCourses)) {
      knownCourses.forEach(function (rawName) {
        const cleanName = String(rawName || '').trim();
        if (!cleanName || chart.rows[cleanName]) return;
        const matchKey = findCourseRowKey(chart.rows, cleanName);
        if (!matchKey) {
          const sid = resolveCourseSubjectId(cleanName, courseSubjectsMap, '');
          const eff = getEffectiveSettingsForSubject(chart, sid);
          const starterKey = findCourseRowKey(DEFAULT_STARTER_ROWS, cleanName);
          if (!hasIncomingRows && starterKey) {
            chart.rows[cleanName] = sanitizeRow(DEFAULT_STARTER_ROWS[starterKey], eff, sid);
          } else {
            chart.rows[cleanName] = sanitizeRow({}, eff, sid);
          }
        }
      });
    }

    return chart;
  }

  function findCourseRowKey(rowsMap, courseName) {
    if (!rowsMap || typeof rowsMap !== 'object' || !courseName) return '';
    const keys = Object.keys(rowsMap);
    if (rowsMap[courseName]) return courseName;
    const exact = exactCourseKey(courseName);
    for (let i = 0; i < keys.length; i++) {
      if (exactCourseKey(keys[i]) === exact) return keys[i];
    }
    const slug = courseSlug(courseName);
    if (slug) {
      for (let i = 0; i < keys.length; i++) {
        if (courseSlug(keys[i]) === slug) return keys[i];
      }
    }
    return '';
  }

  function computeCourseRow(chart, rawRow, subjectId) {
    const resolvedSubj = normalizeSubjectId(subjectId || (rawRow && rawRow.subjectId) || '');
    const cfg = resolvedSubj ? getEffectiveSettingsForSubject(chart, resolvedSubj) : (chart || DEFAULT_CONFIG);
    const row = sanitizeRow(rawRow, {
      defaultLessons: cfg.defaultLessons || DEFAULT_LESSONS,
      defaultBillingMonths: cfg.defaultBillingMonths || DEFAULT_BILLING_MONTHS
    }, resolvedSubj);
    const step = normalizeRoundingStep(cfg.roundingStep);
    const estPct = cfg.estimatePct || DEFAULT_CONFIG.estimatePct;
    const livePct = cfg.livePct || DEFAULT_CONFIG.livePct;

    const W = row.originalLessonWhole;
    const P = row.originalLessonPractice;
    const L = row.lessons;
    const origCourseW = W * L;
    const origCourseP = P * L;

    // Sheet 1 Left: Estimate Price (exact integer rounding, matches spreadsheet formula)
    const estimate = {
      lessonWhole: W,
      lessonPractice: P,
      courseOriginalWhole: origCourseW,
      courseOriginalPractice: origCourseP,
      courseNormalWhole: Math.round(origCourseW * (1 - estPct.normalCourse / 100)),
      courseNormalPractice: Math.round(origCourseP * (1 - estPct.normalCourse / 100)),
      courseFriendWhole: Math.round(origCourseW * (1 - estPct.friend / 100)),
      courseFriendPractice: Math.round(origCourseP * (1 - estPct.friend / 100)),
      courseFamilyWhole: Math.round(origCourseW * (1 - estPct.family / 100)),
      courseFamilyPractice: Math.round(origCourseP * (1 - estPct.family / 100)),
      lessonFriendWhole: Math.round(W * (1 - estPct.friend / 100)),
      lessonFriendPractice: Math.round(P * (1 - estPct.friend / 100)),
      lessonFamilyWhole: Math.round(W * (1 - estPct.family / 100)),
      lessonFamilyPractice: Math.round(P * (1 - estPct.family / 100))
    };

    // Sheet 1 Right: Live Price (auto-calculated with configurable rounding + manual override)
    const autoLive = {
      liveLessonWhole: W,
      liveLessonPractice: P,
      liveCourseWhole: roundToStep(origCourseW * (1 - livePct.normalCourse / 100), step),
      liveCoursePractice: roundToStep(origCourseP * (1 - livePct.normalCourse / 100), step),
      liveFriendLessonWhole: roundToStep(W * (1 - livePct.friend / 100), step),
      liveFriendLessonPractice: roundToStep(P * (1 - livePct.friend / 100), step),
      liveFamilyLessonWhole: roundToStep(W * (1 - livePct.family / 100), step),
      liveFamilyLessonPractice: roundToStep(P * (1 - livePct.family / 100), step)
    };

    const ov = row.overrides;
    const live = {
      lessonWhole: ov.liveLessonWhole !== null ? ov.liveLessonWhole : autoLive.liveLessonWhole,
      lessonPractice: ov.liveLessonPractice !== null ? ov.liveLessonPractice : autoLive.liveLessonPractice,
      courseWhole: ov.liveCourseWhole !== null ? ov.liveCourseWhole : autoLive.liveCourseWhole,
      coursePractice: ov.liveCoursePractice !== null ? ov.liveCoursePractice : autoLive.liveCoursePractice,
      friendLessonWhole: ov.liveFriendLessonWhole !== null ? ov.liveFriendLessonWhole : autoLive.liveFriendLessonWhole,
      friendLessonPractice: ov.liveFriendLessonPractice !== null ? ov.liveFriendLessonPractice : autoLive.liveFriendLessonPractice,
      familyLessonWhole: ov.liveFamilyLessonWhole !== null ? ov.liveFamilyLessonWhole : autoLive.liveFamilyLessonWhole,
      familyLessonPractice: ov.liveFamilyLessonPractice !== null ? ov.liveFamilyLessonPractice : autoLive.liveFamilyLessonPractice,
      // Voucher course totals apply directly to Original (0%) base course amount
      friendCourseWhole: roundToStep(origCourseW * (1 - livePct.friend / 100), step),
      friendCoursePractice: roundToStep(origCourseP * (1 - livePct.friend / 100), step),
      familyCourseWhole: roundToStep(origCourseW * (1 - livePct.family / 100), step),
      familyCoursePractice: roundToStep(origCourseP * (1 - livePct.family / 100), step)
    };

    // Monthly Amount: Original = Live By Lesson × lessonsPerMonth (default ×4).
    // Friend & Family Monthly apply Live Price % directly to the active Original (Monthly) amount.
    const lpm = Math.max(1, Math.min(31, Math.round(toNum(cfg.lessonsPerMonth, DEFAULT_LESSONS_PER_MONTH))));
    const autoMonthlyOriginalWhole = roundToStep(live.lessonWhole * lpm, step);
    const autoMonthlyOriginalPractice = roundToStep(live.lessonPractice * lpm, step);
    const activeMonthlyOriginalWhole = ov.monthlyOriginalWhole !== null ? ov.monthlyOriginalWhole : autoMonthlyOriginalWhole;
    const activeMonthlyOriginalPractice = ov.monthlyOriginalPractice !== null ? ov.monthlyOriginalPractice : autoMonthlyOriginalPractice;
    const autoMonthly = {
      monthlyOriginalWhole: autoMonthlyOriginalWhole,
      monthlyOriginalPractice: autoMonthlyOriginalPractice,
      monthlyFriendWhole: roundToStep(activeMonthlyOriginalWhole * (1 - livePct.friend / 100), step),
      monthlyFriendPractice: roundToStep(activeMonthlyOriginalPractice * (1 - livePct.friend / 100), step),
      monthlyFamilyWhole: roundToStep(activeMonthlyOriginalWhole * (1 - livePct.family / 100), step),
      monthlyFamilyPractice: roundToStep(activeMonthlyOriginalPractice * (1 - livePct.family / 100), step)
    };
    const monthly = {
      originalWhole: activeMonthlyOriginalWhole,
      originalPractice: activeMonthlyOriginalPractice,
      friendWhole: ov.monthlyFriendWhole !== null ? ov.monthlyFriendWhole : autoMonthly.monthlyFriendWhole,
      friendPractice: ov.monthlyFriendPractice !== null ? ov.monthlyFriendPractice : autoMonthly.monthlyFriendPractice,
      familyWhole: ov.monthlyFamilyWhole !== null ? ov.monthlyFamilyWhole : autoMonthly.monthlyFamilyWhole,
      familyPractice: ov.monthlyFamilyPractice !== null ? ov.monthlyFamilyPractice : autoMonthly.monthlyFamilyPractice
    };

    return {
      lessons: L,
      billingMonths: row.billingMonths,
      lessonsPerMonth: lpm,
      originalLessonWhole: W,
      originalLessonPractice: P,
      estimate,
      autoLive,
      live,
      autoMonthly,
      monthly,
      overrides: ov,
      liveStudent: row.liveStudent
    };
  }

  function getStudentTierForCount(headcount) {
    const n = Number(headcount) || 4;
    if (n <= 6) return 'A';
    if (n <= 8) return 'B';
    return 'C';
  }

  function getTeacherTierForCount(headcount) {
    const n = Number(headcount) || 4;
    if (n <= 5) return 'A';
    if (n <= 8) return 'B';
    return 'C';
  }

  function getLiveGroupMeta(tier) {
    const t = String(tier || 'A').toUpperCase();
    if (t === 'B') return { tier: 'B', label: 'Group B (7–8 people)', shortLabel: 'Group B (7–8)' };
    if (t === 'C') return { tier: 'C', label: 'Group C (9–10 people)', shortLabel: 'Group C (9–10)' };
    return { tier: 'A', label: 'Group A (4–6 people)', shortLabel: 'Group A (4–6)' };
  }

  /**
   * Sheet 2 calculation (Admin-only for teacher salary & Jiede earnings).
   * Matches exact asymmetric brackets:
   * - Student pays Group A (4,5,6), Group B (7,8), Group C (9,10)
   * - Teacher gets Group A (4,5), Group B (6,7,8), Group C (9,10)
   * - Jiede Profit(n) = n * studentMonthlyFee(n) * billingMonths - teacherSalary(n)
   */
  function computeLiveClassMatrix(row, teacherMargin) {
    const ls = (row && row.liveStudent) || { groupA: 0, groupB: 0, groupC: 0 };
    const tm = teacherMargin && typeof teacherMargin === 'object' ? teacherMargin : {};
    const months = Math.max(1, Math.min(36, Math.round(toNum(row && row.billingMonths, DEFAULT_BILLING_MONTHS))));
    const studentRates = {
      A: Math.round(toNonNegNum(ls.groupA, 0)),
      B: Math.round(toNonNegNum(ls.groupB, 0)),
      C: Math.round(toNonNegNum(ls.groupC, 0))
    };
    const teacherSalaries = {
      A: Math.round(toNonNegNum(tm.teacherGroupA, 0)),
      B: Math.round(toNonNegNum(tm.teacherGroupB, 0)),
      C: Math.round(toNonNegNum(tm.teacherGroupC, 0))
    };

    const byHeadcount = {};
    for (let n = 4; n <= 10; n++) {
      const sTier = getStudentTierForCount(n);
      const tTier = getTeacherTierForCount(n);
      const sFee = studentRates[sTier];
      const gross = n * sFee * months;
      const tPay = teacherSalaries[tTier];
      const jiede = gross - tPay;
      byHeadcount[n] = {
        people: n,
        studentTier: sTier,
        teacherTier: tTier,
        studentMonthlyFee: sFee,
        grossRevenue: gross,
        teacherSalary: tPay,
        jiedeEarnings: jiede
      };
    }

    return {
      billingMonths: months,
      studentRates,
      teacherSalaries,
      byHeadcount
    };
  }

  /**
   * Student checkout / server verification calculator.
   *
   * @param {Object} params
   * @param {Object} params.chart - normalized public pricingChart
   * @param {string} params.courseName
   * @param {'per_lesson'|'practice_lesson'|'course'|'practice_course'|'live_class'} params.planType
   * @param {Object|null} [params.appliedVoucher] - { code, discountType: 'friend'|'family', discountPct? }
   * @param {boolean} [params.includeLiveClass]
   * @param {'A'|'B'|'C'} [params.liveGroupTier]
   * @param {number} [params.lessonPriceOverride] - optional per-lesson price from lesson record
   * @param {number} [params.lessonPracticePriceOverride] - optional per-lesson practice price from lesson record
   */
  function calculateCheckoutPrice(params) {
    const p = params && typeof params === 'object' ? params : {};
    const chart = normalizePricingChart(p.chart || {}, p.courseName ? [p.courseName] : [], p.courseSubjects);
    const rowKey = findCourseRowKey(chart.rows, p.courseName || '');
    const rawRow = rowKey ? chart.rows[rowKey] : sanitizeRow({}, chart);
    const effSettings = getEffectiveSettingsForCourse(chart, p.courseName || rowKey, p.courseSubjects);
    const computed = computeCourseRow(chart, rawRow, effSettings.subjectId);
    const step = normalizeRoundingStep(effSettings.roundingStep);

    const planType = ['per_lesson', 'practice_lesson', 'course', 'practice_course', 'live_class'].includes(p.planType)
      ? p.planType
      : 'course';

    const isPractice = planType === 'practice_lesson' || planType === 'practice_course';
    const isLesson = planType === 'per_lesson' || planType === 'practice_lesson';
    const isLiveOnly = planType === 'live_class';

    let tuitionOriginal = 0;
    let tuitionNormal = 0;
    let tuitionFinal = 0;
    let discountType = 'normal';
    let discountPct = 0;
    let voucherCode = '';
    let discountLabel = 'Normal Rate';

    if (!isLiveOnly) {
      if (isLesson) {
        const overrideVal = isPractice
          ? toNonNegNum(p.lessonPracticePriceOverride, 0)
          : toNonNegNum(p.lessonPriceOverride, 0);
        const baseOrig = isPractice
          ? (overrideVal > 0 ? Math.round(overrideVal) : computed.originalLessonPractice)
          : (overrideVal > 0 ? Math.round(overrideVal) : computed.originalLessonWhole);
        tuitionOriginal = baseOrig;
        tuitionNormal = isPractice
          ? (overrideVal > 0 ? Math.round(overrideVal) : computed.live.lessonPractice)
          : (overrideVal > 0 ? Math.round(overrideVal) : computed.live.lessonWhole);
      } else {
        tuitionOriginal = isPractice ? computed.estimate.courseOriginalPractice : computed.estimate.courseOriginalWhole;
        tuitionNormal = isPractice ? computed.live.coursePractice : computed.live.courseWhole;
      }

      const v = p.appliedVoucher && typeof p.appliedVoucher === 'object' ? p.appliedVoucher : null;
      const vType = v && (v.discountType === 'friend' || v.discountType === 'family') ? v.discountType : '';
      if (v && vType) {
        voucherCode = String(v.code || '').trim().toUpperCase();
        discountType = vType;
        const chartPct = vType === 'family' ? effSettings.livePct.family : effSettings.livePct.friend;
        discountPct = v.discountPct !== undefined && v.discountPct !== null && Number.isFinite(Number(v.discountPct))
          ? clampPct(v.discountPct, chartPct)
          : chartPct;

        if (isLesson && !p.lessonPriceOverride && !p.lessonPracticePriceOverride) {
          // Use manual Live Friend/Family per-lesson override if explicitly configured and pct matches chart
          const matchesChartPct = Math.abs(discountPct - chartPct) < 0.001;
          if (matchesChartPct) {
            if (vType === 'friend') {
              tuitionFinal = isPractice ? computed.live.friendLessonPractice : computed.live.friendLessonWhole;
            } else {
              tuitionFinal = isPractice ? computed.live.familyLessonPractice : computed.live.familyLessonWhole;
            }
          } else {
            tuitionFinal = roundToStep(tuitionOriginal * (1 - discountPct / 100), step);
          }
        } else {
          // Always apply Friend/Family voucher directly to Original (0%) base amount
          tuitionFinal = roundToStep(tuitionOriginal * (1 - discountPct / 100), step);
        }
        discountLabel = (vType === 'family' ? 'Family' : 'Friend') + ' Voucher (' + voucherCode + ' · ' + discountPct + '% off Original)';
      } else {
        tuitionFinal = tuitionNormal;
        if (!isLesson && effSettings.livePct.normalCourse > 0) {
          discountPct = effSettings.livePct.normalCourse;
          discountLabel = 'Course Rate (' + effSettings.livePct.normalCourse + '% off Original)';
        } else {
          discountPct = 0;
          discountLabel = 'Original Price (0%)';
        }
      }
    }

    const tuitionSavings = Math.max(0, tuitionOriginal - tuitionFinal);

    // Live Class group add-on or standalone (not discounted by lesson/course voucher)
    const liveIncluded = Boolean(isLiveOnly || p.includeLiveClass);
    const liveMeta = getLiveGroupMeta(p.liveGroupTier || 'A');
    const liveMonthlyFee =
      liveMeta.tier === 'B'
        ? computed.liveStudent.groupB
        : liveMeta.tier === 'C'
        ? computed.liveStudent.groupC
        : computed.liveStudent.groupA;
    const liveMonths = computed.billingMonths;
    const liveTotalFee = liveIncluded ? liveMonthlyFee * liveMonths : 0;

    const totalAmount = tuitionFinal + liveTotalFee;

    return {
      courseName: rowKey || String(p.courseName || ''),
      planType,
      lessonsCount: computed.lessons,
      isLesson,
      isPractice,
      isLiveOnly,
      tuitionOriginal,
      tuitionNormal,
      tuitionFinal,
      tuitionSavings,
      discountType,
      discountPct,
      voucherCode,
      discountLabel,
      liveIncluded,
      liveGroupTier: liveIncluded ? liveMeta.tier : '',
      liveGroupLabel: liveIncluded ? liveMeta.label : '',
      liveMonthlyFee: liveIncluded ? liveMonthlyFee : 0,
      liveMonths: liveIncluded ? liveMonths : 0,
      liveTotalFee,
      totalAmount,
      totalAmountLabel: formatKyat(totalAmount),
      roundingStep: step
    };
  }

  /**
   * Build legacy siteConfig price maps from Live Prices so existing pages stay in sync.
   */
  function syncLegacyPriceMaps(chart, existingConfig) {
    const prev = existingConfig && typeof existingConfig === 'object' ? existingConfig : {};
    const norm = normalizePricingChart(chart, undefined, prev.courseSubjects);
    const coursePrices = Object.assign({}, prev.coursePrices || {});
    const coursePracticePrices = Object.assign({}, prev.coursePracticePrices || {});

    const rowKeys = Object.keys(norm.rows);
    let defaultLessonPrice = toNonNegNum(prev.lessonPrice, 0);
    let defaultPracticePrice = toNonNegNum(prev.practicePrice, 0);

    rowKeys.forEach(function (name, idx) {
      const rowObj = norm.rows[name];
      const sid = resolveCourseSubjectId(name, prev.courseSubjects, rowObj && rowObj.subjectId);
      const c = computeCourseRow(norm, rowObj, sid);
      if (c.live.courseWhole > 0) {
        coursePrices[name] = c.live.courseWhole;
      }
      if (c.live.coursePractice > 0) {
        coursePracticePrices[name] = c.live.coursePractice;
      }
      if (idx === 0) {
        if (c.live.lessonWhole > 0) defaultLessonPrice = c.live.lessonWhole;
        if (c.live.lessonPractice > 0) defaultPracticePrice = c.live.lessonPractice;
      }
    });

    return {
      coursePrices,
      coursePracticePrices,
      lessonPrice: defaultLessonPrice,
      practicePrice: defaultPracticePrice
    };
  }

  function normalizeVoucherCode(raw) {
    return String(raw || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 40);
  }

  function validateVoucherRecord(voucher, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const code = normalizeVoucherCode(options.code || (voucher && voucher.code) || '');
    if (!code) {
      return { valid: false, message: 'Please enter a voucher code.' };
    }
    if (!voucher || typeof voucher !== 'object') {
      return { valid: false, message: 'Voucher code not found.' };
    }
    if (voucher.active === false) {
      return { valid: false, message: 'This voucher code is currently paused.' };
    }
    const expiresAt = String(voucher.expiresAt || '').trim();
    if (expiresAt) {
      const expTime = Date.parse(expiresAt.length === 10 ? expiresAt + 'T23:59:59.999Z' : expiresAt);
      if (Number.isFinite(expTime) && Date.now() > expTime) {
        return { valid: false, message: 'This voucher code has expired.' };
      }
    }
    const maxUses = Number(voucher.maxUses || 0);
    const usedCount = Number(voucher.usedCount || 0);
    if (maxUses > 0 && usedCount >= maxUses) {
      return { valid: false, message: 'This voucher code has reached its usage limit.' };
    }
    const scope = String(voucher.courseScope || '').trim();
    const targetCourse = String(options.courseName || '').trim();
    if (scope && targetCourse) {
      const scopeSlug = courseSlug(scope);
      const targetSlug = courseSlug(targetCourse);
      if (exactCourseKey(scope) !== exactCourseKey(targetCourse) && (!scopeSlug || scopeSlug !== targetSlug)) {
        return { valid: false, message: 'This voucher applies only to ' + scope + '.' };
      }
    }
    if (options.planType === 'live_class') {
      return { valid: false, message: 'Friend/Family vouchers apply to lesson or course tuition, not standalone Live Class fees.' };
    }
    const discountType = voucher.discountType === 'family' ? 'family' : 'friend';
    const chart = normalizePricingChart(options.chart || {}, targetCourse ? [targetCourse] : [], options.courseSubjects);
    const eff = getEffectiveSettingsForCourse(chart, targetCourse || scope, options.courseSubjects);
    const discountPct = discountType === 'family' ? eff.livePct.family : eff.livePct.friend;
    return {
      valid: true,
      code: normalizeVoucherCode(voucher.code),
      discountType,
      discountPct,
      courseScope: scope,
      subjectId: eff.subjectId,
      message: (discountType === 'family' ? 'Family' : 'Friend') + ' discount (' + discountPct + '% off Original amount) applied.'
    };
  }

  return {
    DEFAULT_CONFIG,
    DEFAULT_STARTER_ROWS,
    DEFAULT_STARTER_TEACHER_MARGINS,
    courseSlug,
    exactCourseKey,
    normalizeSubjectId,
    resolveCourseSubjectId,
    getEffectiveSettingsForSubject,
    getEffectiveSettingsForCourse,
    roundToStep,
    formatKyat,
    normalizeRoundingStep,
    normalizePricingChart,
    findCourseRowKey,
    computeCourseRow,
    getStudentTierForCount,
    getTeacherTierForCount,
    getLiveGroupMeta,
    computeLiveClassMatrix,
    calculateCheckoutPrice,
    syncLegacyPriceMaps,
    normalizeVoucherCode,
    validateVoucherRecord
  };
});
