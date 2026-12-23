/**
 * =========================================================
 * JIEDEEDU - AUTHENTICATION, PROFILE & SUBSCRIPTION UI
 * Handles Account Modal (Email & Password Auth),
 * Profile + DOB/Age + Change Password, Membership Plans,
 * Email/Telegram QR Payment Request Flow, and Admin Approvals.
 * =========================================================
 */

(function () {
  'use strict';

  const PLAN_CATALOG = {
    per_lesson: {
      id: 'per_lesson',
      title: 'Single Lesson · Full Access',
      defaultAmount: '75,000 Kyat',
      subtitle: 'Video, Exercises, Writing & Pronunciation for one lesson'
    },
    practice_lesson: {
      id: 'practice_lesson',
      title: 'Single Lesson · Practice Only',
      defaultAmount: 'Practice Rate',
      subtitle: 'Exercises, Writing & Pronunciation for one lesson (No Video)'
    },
    course: {
      id: 'course',
      title: 'Full Course Pass',
      defaultAmount: '280,000 Kyat',
      subtitle: 'Video & Practice for every lesson inside a selected course (e.g., HSK 1, HSK 2)'
    },
    practice_course: {
      id: 'practice_course',
      title: 'Course · Practice Only',
      defaultAmount: 'Practice Rate',
      subtitle: 'Exercises, Writing & Pronunciation for every lesson in a course (No Video)'
    },
    live_class: {
      id: 'live_class',
      title: 'Live Group Class Only',
      defaultAmount: 'Live Rate',
      subtitle: 'Scheduled live teacher sessions in small groups (4–10 students)'
    }
  };

  const KYAT_UNLOCK_DRAFT_KEY = 'lp_kyat_unlock_draft_v1';
  const KYAT_UNLOCK_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

  let modalMode = 'closed'; // 'closed' | 'auth' | 'registering' | 'account' | 'subscribe'
  let authTab = 'signin'; // 'signin' | 'register' | 'reset'
  let resetPrefillEmail = '';
  let accountTab = 'profile'; // 'profile' | 'plans' | 'admin'
  let subscribeContext = {
    planType: 'course',
    lessonId: '',
    lessonTitle: '',
    courseName: 'HSK 2',
    amountLabel: '280,000 Kyat',
    contactChannel: 'telegram',
    contactHandle: '',
    note: '',
    includeLiveClass: false,
    liveGroupTier: 'A',
    voucherInput: '',
    appliedVoucher: null, // { code, discountType, discountPct, message }
    voucherError: '',
    voucherChecking: false
  };
  let pendingPostAuthSubscribe = null;
  let feedbackBanner = null; // { type: 'success' | 'error' | 'info', text: string }
  let lastAuthUserUid = null;
  let lastAutoUnlockSyncMs = 0;
  let lastKnownUnlockSig = '';
  let verifyResendTimer = null;
  let verifyAutoRedirectTimer = null;
  let registrationState = {
    phase: 'idle', // 'idle' | 'pending' | 'awaiting_verification' | 'verifying_code' | 'success' | 'error'
    step: 'validate', // 'validate' | 'saving' | 'verifying' | 'done'
    detail: '',
    errorMessage: '',
    isDuplicateEmail: false,
    isDuplicatePhone: false,
    pendingCreds: null, // In-memory only during active registration/retry; cleared on success/cancel
    pendingUid: '',
    pendingEmail: '',
    pendingUsername: '',
    verificationEmailSent: false,
    verificationNotice: '',
    verificationError: '',
    verificationCodeDraft: '',
    resendCooldownSec: 0,
    fromSignIn: false,
    fromEmailLink: false,
    welcomeEmailSent: false,
    draftMeta: { username: '', email: '', phoneNumber: '', dob: '' }
  };

  function normalizeKyatCourseSlug(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '');
  }

  function dispatchKyatStateChanged(detail = {}) {
    try {
      window.dispatchEvent(new CustomEvent('lp-kyat-state-changed', { detail }));
    } catch (_) {}
  }

  function getKyatUnlockDraft() {
    try {
      const raw = localStorage.getItem(KYAT_UNLOCK_DRAFT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      const updatedAt = Number(parsed.updatedAt || 0);
      if (!updatedAt || Date.now() - updatedAt > KYAT_UNLOCK_DRAFT_TTL_MS) {
        localStorage.removeItem(KYAT_UNLOCK_DRAFT_KEY);
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function saveKyatUnlockDraft(patch = {}, opts = {}) {
    try {
      const existing = getKyatUnlockDraft() || {};
      const next = {
        planType: patch.planType !== undefined ? patch.planType : subscribeContext.planType || existing.planType || 'course',
        lessonId: patch.lessonId !== undefined ? patch.lessonId : subscribeContext.lessonId || '',
        lessonTitle: patch.lessonTitle !== undefined ? patch.lessonTitle : subscribeContext.lessonTitle || '',
        courseName: patch.courseName !== undefined ? patch.courseName : subscribeContext.courseName || 'HSK 2',
        lessonPrice: patch.lessonPrice !== undefined ? patch.lessonPrice : subscribeContext.lessonPrice || 0,
        lessonPracticePrice:
          patch.lessonPracticePrice !== undefined ? patch.lessonPracticePrice : subscribeContext.lessonPracticePrice || 0,
        amountLabel: patch.amountLabel !== undefined ? patch.amountLabel : subscribeContext.amountLabel || '',
        contactChannel:
          patch.contactChannel !== undefined ? patch.contactChannel : subscribeContext.contactChannel || 'telegram',
        contactHandle:
          patch.contactHandle !== undefined
            ? String(patch.contactHandle)
            : String(subscribeContext.contactHandle || ''),
        note: patch.note !== undefined ? String(patch.note) : String(subscribeContext.note || ''),
        awaitingAuth:
          patch.awaitingAuth !== undefined ? Boolean(patch.awaitingAuth) : Boolean(existing.awaitingAuth),
        updatedAt: Date.now()
      };
      localStorage.setItem(KYAT_UNLOCK_DRAFT_KEY, JSON.stringify(next));
      if (!opts.silent) {
        dispatchKyatStateChanged({ reason: 'draft_saved', draft: next });
      }
      return next;
    } catch (_) {
      return null;
    }
  }

  function clearKyatUnlockDraft(opts = {}) {
    try {
      localStorage.removeItem(KYAT_UNLOCK_DRAFT_KEY);
    } catch (_) {}
    pendingPostAuthSubscribe = null;
    subscribeContext.contactHandle = '';
    subscribeContext.note = '';
    if (!opts.silent) {
      dispatchKyatStateChanged({ reason: 'draft_cleared' });
    }
  }

  function parseMirroredPendingUnlocks(profile) {
    const raw = profile && profile.pendingUnlockRequestsJson;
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
    return arr.filter((r) => r && r.requestId && String(r.status || 'pending').toLowerCase() === 'pending');
  }

  function getActivePendingRequestsList(state) {
    const list = Array.isArray(state?.myRequests) ? state.myRequests : [];
    const finalizedIds = new Set();
    const out = [];
    const seen = new Set();
    for (const r of list) {
      if (!r?.requestId) continue;
      const st = String(r.status || '').toLowerCase();
      if (st === 'approved' || st === 'rejected' || st === 'cancelled') {
        finalizedIds.add(String(r.requestId));
        continue;
      }
      if (st === 'pending' && !seen.has(String(r.requestId))) {
        seen.add(String(r.requestId));
        out.push(r);
      }
    }
    for (const m of parseMirroredPendingUnlocks(state?.profile)) {
      const rid = String(m.requestId || '');
      if (!rid || finalizedIds.has(rid) || seen.has(rid)) continue;
      seen.add(rid);
      out.push(m);
    }
    return out;
  }

  function getPendingRequestForTarget(target = {}, stateOverride = null) {
    const api = getAuthApi();
    const state = stateOverride || (api ? api.getState() : null);
    const pending = getActivePendingRequestsList(state);
    if (!pending.length) return null;

    const targetLessonId = String(target.lessonId || '').trim().toLowerCase();
    const targetCourseSlug = normalizeKyatCourseSlug(target.courseName || '');

    if (targetLessonId) {
      const exactLesson = pending.find(
        (r) => String(r.lessonId || '').trim().toLowerCase() === targetLessonId
      );
      if (exactLesson) return exactLesson;
    }

    if (targetCourseSlug) {
      const matchingCoursePass = pending.find((r) => {
        const pt = String(r.planType || '').toLowerCase();
        if (pt !== 'course' && pt !== 'practice_course') return false;
        const reqCourseSlug = normalizeKyatCourseSlug(r.courseName || r.lessonTitle || '');
        return reqCourseSlug === targetCourseSlug || (reqCourseSlug && reqCourseSlug.includes(targetCourseSlug));
      });
      if (matchingCoursePass) return matchingCoursePass;
    }

    return null;
  }

  function isTargetAlreadyUnlocked(state, ctx) {
    if (!state || !state.user || !ctx) return false;
    if (state.isAdmin) return true;
    const api = getAuthApi();
    if (!api) return false;
    const plan = String(ctx.planType || 'course');
    const cName = ctx.courseName || 'HSK 2';
    const lessonId = String(ctx.lessonId || '').trim();

    if (plan === 'per_lesson' && lessonId && typeof api.getLessonAccessTier === 'function') {
      return api.getLessonAccessTier({ id: lessonId, course: cName, accessType: 'paid' }) === 'full';
    }
    if (plan === 'practice_lesson' && lessonId && typeof api.getLessonAccessTier === 'function') {
      const tier = api.getLessonAccessTier({ id: lessonId, course: cName, accessType: 'paid' });
      return tier === 'full' || tier === 'practice';
    }
    if (plan === 'course' && typeof api.hasCourseAccess === 'function') {
      return Boolean(api.hasCourseAccess(cName));
    }
    if (plan === 'practice_course') {
      if (typeof api.hasCourseAccess === 'function' && api.hasCourseAccess(cName)) return true;
      if (typeof api.isCoursePracticeOnly === 'function' && api.isCoursePracticeOnly(cName)) return true;
    }
    return false;
  }

  function computeUnlockSignature(state) {
    const profile = state?.profile;
    if (!state?.user || !profile) return '';
    const ul = Array.isArray(profile.unlockedLessons) ? [...profile.unlockedLessons].sort().join(',') : '';
    const uc = Array.isArray(profile.unlockedCourses) ? [...profile.unlockedCourses].sort().join(',') : '';
    const pl = Array.isArray(profile.practiceUnlockedLessons)
      ? [...profile.practiceUnlockedLessons].sort().join(',')
      : '';
    const pc = Array.isArray(profile.practiceUnlockedCourses)
      ? [...profile.practiceUnlockedCourses].sort().join(',')
      : '';
    const ms = String(profile.membershipStatus || '');
    return `${state.user.uid}|${ms}|${ul}|${uc}|${pl}|${pc}`;
  }

  // Hydrate post-auth intent if a guest refreshed mid-sign-in during a Kyat unlock flow
  (function hydratePendingDraftOnBoot() {
    const draft = getKyatUnlockDraft();
    if (draft && draft.awaitingAuth) {
      pendingPostAuthSubscribe = { ...draft };
    }
  })();

  function clearTransientRegistrationCreds() {
    if (registrationState.pendingCreds) {
      registrationState.pendingCreds = null;
    }
  }

  function stopVerifyResendTimer() {
    if (verifyResendTimer) {
      clearInterval(verifyResendTimer);
      verifyResendTimer = null;
    }
  }

  function stopVerifyAutoRedirectTimer() {
    if (verifyAutoRedirectTimer) {
      clearTimeout(verifyAutoRedirectTimer);
      verifyAutoRedirectTimer = null;
    }
  }

  function startVerifyResendCooldown(seconds = 60) {
    stopVerifyResendTimer();
    const initial = Math.max(0, Math.ceil(Number(seconds) || 0));
    registrationState.resendCooldownSec = initial;
    if (initial <= 0) return;
    verifyResendTimer = setInterval(() => {
      registrationState.resendCooldownSec = Math.max(0, Number(registrationState.resendCooldownSec || 0) - 1);
      const btn = document.getElementById('lpVerifyEmailResendBtn');
      if (btn) {
        if (registrationState.resendCooldownSec > 0) {
          btn.disabled = true;
          btn.textContent = `Resend Verification Email (${registrationState.resendCooldownSec}s)`;
        } else {
          btn.disabled = false;
          btn.textContent = 'Resend Verification Email';
        }
      }
      if (registrationState.resendCooldownSec <= 0) {
        stopVerifyResendTimer();
      }
    }, 1000);
  }

  function resetRegistrationState(clearDraft = false) {
    clearTransientRegistrationCreds();
    stopVerifyResendTimer();
    stopVerifyAutoRedirectTimer();
    registrationState.phase = 'idle';
    registrationState.step = 'validate';
    registrationState.detail = '';
    registrationState.errorMessage = '';
    registrationState.isDuplicateEmail = false;
    registrationState.isDuplicatePhone = false;
    registrationState.pendingUid = '';
    registrationState.pendingEmail = '';
    registrationState.pendingUsername = '';
    registrationState.verificationEmailSent = false;
    registrationState.verificationNotice = '';
    registrationState.verificationError = '';
    registrationState.verificationCodeDraft = '';
    registrationState.resendCooldownSec = 0;
    registrationState.fromSignIn = false;
    registrationState.fromEmailLink = false;
    registrationState.welcomeEmailSent = false;
    if (clearDraft) {
      registrationState.draftMeta = { username: '', email: '', phoneNumber: '', dob: '' };
    }
  }

  function openEmailVerificationView({
    uid = '',
    email = '',
    username = '',
    verificationEmailSent = false,
    notice = '',
    error = '',
    fromSignIn = false,
    fromEmailLink = false,
    startCooldownSec = 0
  } = {}) {
    stopVerifyAutoRedirectTimer();
    clearTransientRegistrationCreds();
    modalMode = 'registering';
    registrationState.phase = 'awaiting_verification';
    registrationState.step = 'verifying';
    registrationState.errorMessage = '';
    registrationState.isDuplicateEmail = false;
    registrationState.isDuplicatePhone = false;
    registrationState.pendingUid = String(uid || '').trim();
    registrationState.pendingEmail = String(email || '').trim().toLowerCase();
    registrationState.pendingUsername = String(username || '').trim();
    registrationState.verificationEmailSent = Boolean(verificationEmailSent);
    registrationState.verificationNotice = String(notice || '').trim();
    registrationState.verificationError = String(error || '').trim();
    registrationState.verificationCodeDraft = '';
    registrationState.fromSignIn = Boolean(fromSignIn);
    registrationState.fromEmailLink = Boolean(fromEmailLink);
    registrationState.welcomeEmailSent = false;
    if (!registrationState.draftMeta?.email && registrationState.pendingEmail) {
      registrationState.draftMeta = {
        username: registrationState.pendingUsername || registrationState.draftMeta?.username || '',
        email: registrationState.pendingEmail,
        phoneNumber: registrationState.draftMeta?.phoneNumber || '',
        dob: registrationState.draftMeta?.dob || ''
      };
    }
    if (startCooldownSec > 0) {
      startVerifyResendCooldown(startCooldownSec);
    } else {
      stopVerifyResendTimer();
      registrationState.resendCooldownSec = 0;
    }
    renderModal();
  }

  const VERIFIED_REDIRECT_BANNER_KEY = 'linguapath_email_verified_banner_v1';

  function isHomepageLocation() {
    const p = String(window.location.pathname || '/').toLowerCase();
    return p === '/' || p === '' || p.endsWith('/index.html');
  }

  function openVerifiedSignInOnHomepage({ email = '', alreadyVerified = false } = {}) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const bannerText = alreadyVerified
      ? 'Your email address is already verified. Please sign in below.'
      : 'Your email address has been verified and your Welcome Email has been sent! Please sign in below.';

    resetRegistrationState(true);
    if (cleanEmail) {
      resetPrefillEmail = cleanEmail;
    }

    if (!isHomepageLocation()) {
      try {
        sessionStorage.setItem(
          VERIFIED_REDIRECT_BANNER_KEY,
          JSON.stringify({ email: cleanEmail, alreadyVerified: Boolean(alreadyVerified), ts: Date.now() })
        );
      } catch (_) {}
      closeModal();
      window.location.href = 'index.html';
      return;
    }

    modalMode = 'auth';
    authTab = 'signin';
    feedbackBanner = {
      type: 'success',
      text: bannerText
    };
    showToast(alreadyVerified ? 'Email already verified — please sign in.' : 'Email verified! Welcome Email sent — please sign in.', 'success');
    renderModal();
  }

  function navigatePostVerificationDestination(stateOverride = null) {
    const verifiedEmail =
      registrationState.pendingEmail ||
      registrationState.draftMeta?.email ||
      stateOverride?.user?.email ||
      '';
    openVerifiedSignInOnHomepage({ email: verifiedEmail, alreadyVerified: false });
  }

  function completePostVerificationRedirect(verifyResult = {}) {
    stopVerifyResendTimer();
    stopVerifyAutoRedirectTimer();
    clearTransientRegistrationCreds();
    const verifiedEmail = String(
      verifyResult?.email ||
        registrationState.pendingEmail ||
        registrationState.draftMeta?.email ||
        ''
    )
      .trim()
      .toLowerCase();
    openVerifiedSignInOnHomepage({
      email: verifiedEmail,
      alreadyVerified: Boolean(verifyResult?.alreadyVerified)
    });
  }

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getAuthApi() {
    return window.LinguaAuth || null;
  }

  function buildTelegramHref(raw) {
    const val = String(raw || '').trim();
    if (!val) return 'https://t.me/+959773914087';
    if (/^https?:\/\//i.test(val)) return val;
    if (/^(?:t\.me|telegram\.me)\//i.test(val)) return 'https://' + val.replace(/^\/+/, '');
    if (val.startsWith('@')) {
      const handle = val.slice(1).trim();
      return handle ? 'https://t.me/' + encodeURIComponent(handle) : 'https://t.me/+959773914087';
    }
    if (/[a-zA-Z]/.test(val)) {
      return 'https://t.me/' + encodeURIComponent(val.replace(/^@+/, ''));
    }
    const digits = val.replace(/\D/g, '');
    if (digits.length >= 6) {
      return 'https://t.me/+' + digits;
    }
    return 'https://t.me/+959773914087';
  }

  function getSiteContact() {
    const api = getAuthApi();
    const cfg = api && typeof api.getSiteConfig === 'function' ? api.getSiteConfig() : null;
    const contactEmail = (cfg && cfg.contactEmail) || 'jiedeedu@gmail.com';
    const contactPhone = (cfg && cfg.contactPhone) || '+95 9 773 914 087';
    const contactTelegram = (cfg && cfg.contactTelegram) || contactPhone || (cfg && cfg.contactViber) || '+95 9 773 914 087';
    const telegramHref = buildTelegramHref(contactTelegram);
    return { contactEmail, contactPhone, contactTelegram, telegramHref };
  }

  function getAgeLabel(dob) {
    const api = getAuthApi();
    if (!api || !dob) return '';
    const age = api.calculateAge(dob);
    return age !== null ? `${age} yrs` : '';
  }

  function normalizeLessonKeyUI(raw) {
    return String(raw || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-').toLowerCase();
  }

  function getValidatedEntitlements(state, profile) {
    const api = getAuthApi();
    const accStatusRaw = String(profile?.accountStatus ?? state?.user?.accountStatus ?? 'active').trim().toLowerCase();
    const isInactiveAcc = accStatusRaw === 'inactive' || accStatusRaw === 'disabled' || accStatusRaw === 'suspended';
    const memLifecycle =
      api && typeof api.evaluateMembershipLifecycle === 'function'
        ? api.evaluateMembershipLifecycle(profile?.membershipStatus, profile?.membershipExpiresAt)
        : (() => {
            const raw = String(profile?.membershipStatus || 'free').trim().toLowerCase().replace(/[\s-]+/g, '_');
            const norm = raw === 'expired' ? 'inactive' : raw;
            return { status: norm || 'free', daysRemaining: null };
          })();
    const memStatus = memLifecycle.status;
    const isMembershipInactive = memStatus === 'inactive';

    let validIds = api && typeof api.getValidLessonIds === 'function' ? api.getValidLessonIds() : null;
    if (!validIds && window.LinguaLessons && typeof window.LinguaLessons.getAllLessonIds === 'function') {
      const fromPage = window.LinguaLessons.getAllLessonIds();
      if (Array.isArray(fromPage) && fromPage.length > 0) validIds = fromPage;
    }
    const validSet = Array.isArray(validIds)
      ? new Set(validIds.map(normalizeLessonKeyUI).filter(Boolean))
      : null;

    const filterLessons = (arr) => {
      if (!Array.isArray(arr)) return [];
      const out = [];
      const seen = new Set();
      for (const id of arr) {
        const key = normalizeLessonKeyUI(id);
        if (!key || seen.has(key)) continue;
        if (validSet !== null && !validSet.has(key)) continue;
        seen.add(key);
        out.push(String(id).trim());
      }
      return out;
    };

    const unlockedCourses = Array.isArray(profile?.subscribedCourses) ? profile.subscribedCourses.filter(Boolean) : [];
    const practiceCourses = Array.isArray(profile?.practiceCourses) ? profile.practiceCourses.filter(Boolean) : [];
    const unlockedLessons = filterLessons(profile?.subscribedLessonIds);
    const practiceLessons = filterLessons(profile?.practiceLessonIds);

    const hasTimePass =
      !isInactiveAcc &&
      !isMembershipInactive &&
      Boolean(api && typeof api.hasActiveMembership === 'function' && api.hasActiveMembership()) &&
      (profile?.membershipPlan === 'monthly' || profile?.membershipPlan === 'annual');

    const hasAnyEntitlement =
      !isInactiveAcc &&
      !isMembershipInactive &&
      (unlockedCourses.length > 0 ||
        practiceCourses.length > 0 ||
        unlockedLessons.length > 0 ||
        practiceLessons.length > 0 ||
        hasTimePass);

    return {
      unlockedCourses,
      practiceCourses,
      unlockedLessons,
      practiceLessons,
      hasTimePass,
      membershipStatus: memStatus,
      daysRemaining: memLifecycle.daysRemaining,
      isGracePeriod: memStatus === 'grace_period',
      isMembershipExpired: memStatus === 'inactive',
      isEffectivelyActive: Boolean(!isInactiveAcc && (state?.isAdmin || hasAnyEntitlement))
    };
  }

  function formatLessonLabelUI(lessonId) {
    const api = getAuthApi();
    const title = api && typeof api.getLessonTitle === 'function' ? api.getLessonTitle(lessonId) : '';
    if (title && title.trim() && title.trim() !== String(lessonId).trim()) {
      return `${title.trim()} (${lessonId})`;
    }
    return String(lessonId);
  }

  function formatMembershipBadge(state) {
    const profile = state?.profile;
    if (!state?.user) return '';
    if (state.isAdmin) return 'Admin';
    if (state.isTeacher || state.user?.role === 'teacher' || profile?.role === 'teacher') return 'Teacher';
    if (!profile) return 'Free';
    const ent = getValidatedEntitlements(state, profile);
    if (ent.isGracePeriod) return 'Grace Period';
    if (ent.isMembershipExpired) return 'Expired';
    const hasCourses = ent.unlockedCourses.length > 0;
    const hasPracticeCourses = ent.practiceCourses.length > 0;
    const hasLessons = ent.unlockedLessons.length > 0;
    const hasPracticeLessons = ent.practiceLessons.length > 0;
    if (ent.isEffectivelyActive) {
      if ((hasCourses && profile.membershipPlan !== 'practice_course') || (profile.membershipPlan === 'course' && hasCourses)) return 'Course Active';
      if (hasPracticeCourses) return 'Practice Course';
      if ((hasLessons && profile.membershipPlan !== 'practice_lesson') || (profile.membershipPlan === 'per_lesson' && hasLessons)) return 'Lesson Pass';
      if (hasPracticeLessons) return 'Practice Pass';
      return 'Active';
    }
    if ((state.myRequests || []).some((r) => r.status === 'pending')) {
      return 'Pending QR';
    }
    return 'Free';
  }

  // --- Header Account Button Synchronization ---
  function updateHeaderAccountUI(state) {
    const api = getAuthApi();
    const s = state || (api ? api.getState() : { ready: false, user: null, profile: null, myRequests: [] });

    const btn = document.getElementById('headerAccountBtn');
    const dropAvatar = document.getElementById('accountDropAvatar');
    const dropName = document.getElementById('accountDropName');
    const dropMeta = document.getElementById('accountDropMeta');
    const mobileBtn = document.getElementById('mobileAccountBtn');
    const mobileAvatar = document.getElementById('mobileAccountAvatar');
    const mobileName = document.getElementById('mobileAccountName');
    const mobileSub = document.getElementById('mobileAccountSubtext');
    const mobileSignOut = document.getElementById('mobileSignOutBtn');

    if (s.user) {
      const rawName =
        s.profile?.username ||
        s.user.displayName ||
        (s.isAdmin ? 'Admin' : '') ||
        (s.user.email ? s.user.email.split('@')[0] : 'Account');
      const displayName =
        s.isAdmin && (!rawName || rawName.trim().toLowerCase() === 'admin')
          ? 'Admin'
          : rawName;
      const shortName = displayName.length > 14 ? displayName.slice(0, 13) + '…' : displayName;
      const initial = (displayName.trim()[0] || 'L').toUpperCase();
      const statusText = formatMembershipBadge(s);
      const roleSummary = s.isAdmin ? 'Administrator' : (s.isTeacher || s.profile?.role === 'teacher' || s.user?.role === 'teacher') ? 'Teacher' : statusText;
      const metaLine = s.user.email ? `${roleSummary} · ${s.user.email}` : roleSummary;
      const mobileSubtitle =
        s.isAdmin
          ? (displayName.trim().toLowerCase() === 'admin' ? 'Admin Account · Manage profile' : 'Admin · Manage profile')
          : `${statusText} · Manage account`;

      if (btn) {
        btn.classList.add('is-signed-in');
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-label', `Account menu: ${displayName} (${roleSummary})`);
        btn.innerHTML = `
          <span class="account-avatar-badge" aria-hidden="true">${escapeHTML(initial)}</span>
          <span class="account-btn-text-wrap">
            <span class="account-btn-name">${escapeHTML(shortName)}</span>
            <span class="account-btn-status">${escapeHTML(roleSummary)}</span>
          </span>
          <span class="account-btn-caret" aria-hidden="true">▾</span>
        `;
      }
      if (dropAvatar) {
        dropAvatar.classList.remove('account-avatar-guest');
        dropAvatar.textContent = initial;
      }
      if (dropName) {
        dropName.textContent = displayName;
      }
      if (dropMeta) {
        dropMeta.textContent = metaLine;
      }
      if (mobileBtn) {
        mobileBtn.classList.add('is-signed-in');
        mobileBtn.setAttribute('aria-label', `Account: ${displayName} (${statusText})`);
      }
      if (mobileAvatar) {
        mobileAvatar.classList.remove('account-avatar-guest');
        mobileAvatar.textContent = initial;
      }
      if (mobileName) {
        mobileName.textContent = displayName;
      }
      if (mobileSub) {
        mobileSub.textContent = mobileSubtitle;
      }
      if (mobileSignOut) {
        mobileSignOut.hidden = false;
      }
      if (typeof syncNotifMenuVisibility === 'function') {
        syncNotifMenuVisibility(s);
      }
    } else {
      if (btn) {
        btn.classList.remove('is-signed-in');
        btn.setAttribute('aria-haspopup', 'dialog');
        btn.setAttribute('aria-expanded', 'false');
        btn.setAttribute('aria-label', 'Sign in or register account');
        btn.innerHTML = `
          <span class="account-avatar-badge account-avatar-guest" aria-hidden="true">👤</span>
          <span class="account-btn-label">Sign In</span>
        `;
      }
      if (typeof window.closeLinguaAccountMenu === 'function') {
        window.closeLinguaAccountMenu();
      }
      if (typeof window.closeLinguaNotifMenu === 'function') {
        window.closeLinguaNotifMenu();
      }
      if (typeof syncNotifMenuVisibility === 'function') {
        syncNotifMenuVisibility(s);
      }
      if (mobileBtn) {
        mobileBtn.classList.remove('is-signed-in');
        mobileBtn.setAttribute('aria-label', 'Sign in or register account');
      }
      if (mobileAvatar) {
        mobileAvatar.classList.add('account-avatar-guest');
        mobileAvatar.textContent = '👤';
      }
      if (mobileName) {
        mobileName.textContent = 'Sign In';
      }
      if (mobileSub) {
        mobileSub.textContent = 'Sign in, register & manage membership';
      }
      if (mobileSignOut) {
        mobileSignOut.hidden = true;
      }
    }

    if (typeof window.syncLinguaResponsiveHeader === 'function') {
      window.syncLinguaResponsiveHeader();
    }
  }

  // --- Modal Lifecycle ---
  function ensureModalRoot() {
    let backdrop = document.getElementById('linguaAuthModal');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'linguaAuthModal';
      backdrop.className = 'lp-auth-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');
      backdrop.setAttribute('aria-hidden', 'true');
      backdrop.setAttribute('aria-labelledby', 'lpAuthModalTitle');
      document.body.appendChild(backdrop);

      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          if (
            modalMode === 'registering' &&
            (registrationState.phase === 'pending' ||
              registrationState.phase === 'awaiting_verification' ||
              registrationState.phase === 'verifying_link')
          ) {
            return;
          }
          closeModal();
        }
      });
    }
    return backdrop;
  }

  function closeModal(force = false) {
    if (
      !force &&
      modalMode === 'registering' &&
      (registrationState.phase === 'pending' ||
        registrationState.phase === 'awaiting_verification' ||
        registrationState.phase === 'verifying_link')
    ) {
      return;
    }
    modalMode = 'closed';
    feedbackBanner = null;
    resetRegistrationState(true);
    const backdrop = document.getElementById('linguaAuthModal');
    if (backdrop) {
      backdrop.classList.remove('is-open', 'is-fullscreen');
      backdrop.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('lp-modal-open');
  }

  function openSignOutConfirmModal({ triggerEl = null, onConfirm = null } = {}) {
    const existing = document.getElementById('lpSignOutConfirmBackdrop');
    if (existing) {
      existing.remove();
    }

    const backdrop = document.createElement('div');
    backdrop.id = 'lpSignOutConfirmBackdrop';
    backdrop.className = 'ah-confirm-backdrop';
    backdrop.setAttribute('role', 'presentation');
    backdrop.innerHTML = `
      <div
        class="ah-confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="lpSignOutConfirmTitle"
        aria-describedby="lpSignOutConfirmDesc"
      >
        <h2 class="ah-confirm-title" id="lpSignOutConfirmTitle">Sign out of JiedeEdu?</h2>
        <p class="ah-confirm-desc" id="lpSignOutConfirmDesc">
          You can sign back in anytime to access your lessons, progress, and account settings.
        </p>
        <div class="ah-confirm-actions">
          <button type="button" class="ah-btn ah-btn-secondary" id="lpSignOutCancelBtn">Cancel</button>
          <button type="button" class="ah-btn ah-btn-danger-solid" id="lpSignOutConfirmBtn">Sign Out</button>
        </div>
      </div>
    `;

    let signingOut = false;

    const cleanup = (restoreFocus = true) => {
      document.removeEventListener('keydown', onKeyDown);
      if (backdrop.parentNode) {
        backdrop.parentNode.removeChild(backdrop);
      }
      if (restoreFocus && triggerEl && typeof triggerEl.focus === 'function' && document.contains(triggerEl)) {
        triggerEl.focus();
      }
    };

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape' && !signingOut) {
        ev.preventDefault();
        cleanup(true);
      }
    };

    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop && !signingOut) {
        cleanup(true);
      }
    });

    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKeyDown);

    const cancelBtn = document.getElementById('lpSignOutCancelBtn');
    const confirmBtn = document.getElementById('lpSignOutConfirmBtn');

    if (cancelBtn) {
      cancelBtn.onclick = () => {
        if (!signingOut) cleanup(true);
      };
      cancelBtn.focus();
    }

    if (confirmBtn) {
      confirmBtn.onclick = async () => {
        if (signingOut) return;
        signingOut = true;
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Signing out...';
        if (cancelBtn) cancelBtn.disabled = true;
        try {
          if (typeof onConfirm === 'function') {
            await onConfirm();
          }
          cleanup(false);
        } catch (err) {
          signingOut = false;
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Sign Out';
          if (cancelBtn) cancelBtn.disabled = false;
          showToast(err?.message || 'Could not sign out. Please try again.', 'error');
        }
      };
    }
  }

  function formatSessionTimestamp(isoStr) {
    const raw = String(isoStr || '').trim();
    if (!raw) return 'Recently';
    const ts = Date.parse(raw);
    if (!Number.isFinite(ts)) return raw;
    const date = new Date(ts);
    const formatted = date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return `${formatted} (just now)`;
    if (diffSec < 3600) {
      const mins = Math.floor(diffSec / 60);
      return `${formatted} (${mins} min${mins === 1 ? '' : 's'} ago)`;
    }
    if (diffSec < 86400) {
      const hrs = Math.floor(diffSec / 3600);
      return `${formatted} (${hrs} hr${hrs === 1 ? '' : 's'} ago)`;
    }
    return formatted;
  }

  function openSessionTakeoverModal({ existingSession = {}, onConfirm = null, onCancel = null } = {}) {
    const existing = document.getElementById('lpSessionTakeoverBackdrop');
    if (existing) existing.remove();

    const deviceName = String(existingSession?.deviceName || 'Another device').trim() || 'Another device';
    const browserName = String(existingSession?.browserName || 'Another browser').trim() || 'Another browser';
    const loggedInText = formatSessionTimestamp(existingSession?.loggedInAt);

    const backdrop = document.createElement('div');
    backdrop.id = 'lpSessionTakeoverBackdrop';
    backdrop.className = 'ah-confirm-backdrop ah-confirm-backdrop-top';
    backdrop.setAttribute('role', 'presentation');
    backdrop.innerHTML = `
      <div
        class="ah-confirm-dialog ah-session-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="lpTakeoverTitle"
        aria-describedby="lpTakeoverDesc"
      >
        <h2 class="ah-confirm-title" id="lpTakeoverTitle">Already Signed In Elsewhere</h2>
        <p class="ah-confirm-desc" id="lpTakeoverDesc">
          This account is already signed in on another browser or device.
        </p>
        <div class="ah-session-info-box">
          <div class="ah-session-info-row">
            <span class="ah-session-info-label">Device</span>
            <strong class="ah-session-info-val">${escapeHTML(deviceName)}</strong>
          </div>
          <div class="ah-session-info-row">
            <span class="ah-session-info-label">Browser</span>
            <strong class="ah-session-info-val">${escapeHTML(browserName)}</strong>
          </div>
          <div class="ah-session-info-row">
            <span class="ah-session-info-label">Signed in</span>
            <strong class="ah-session-info-val">${escapeHTML(loggedInText)}</strong>
          </div>
        </div>
        <p class="ah-confirm-desc">
          Do you want to continue signing in here? If you continue, the other browser or device will be automatically signed out.
        </p>
        <div class="ah-confirm-actions">
          <button type="button" class="ah-btn ah-btn-secondary" id="lpTakeoverCancelBtn">Cancel</button>
          <button type="button" class="ah-btn ah-btn-primary" id="lpTakeoverContinueBtn">Continue &amp; Sign In Here</button>
        </div>
      </div>
    `;

    let busy = false;
    const closeDialog = (cancelled = false) => {
      document.removeEventListener('keydown', onKeyDown);
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
      if (cancelled && typeof onCancel === 'function') onCancel();
    };
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape' && !busy) {
        ev.preventDefault();
        closeDialog(true);
      }
    };
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop && !busy) {
        closeDialog(true);
      }
    });

    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKeyDown);

    const cancelBtn = document.getElementById('lpTakeoverCancelBtn');
    const continueBtn = document.getElementById('lpTakeoverContinueBtn');

    if (cancelBtn) {
      cancelBtn.onclick = () => {
        if (!busy) closeDialog(true);
      };
    }
    if (continueBtn) {
      continueBtn.focus();
      continueBtn.onclick = async () => {
        if (busy) return;
        busy = true;
        continueBtn.disabled = true;
        continueBtn.textContent = 'Signing in…';
        if (cancelBtn) cancelBtn.disabled = true;
        try {
          if (typeof onConfirm === 'function') {
            await onConfirm();
          }
          closeDialog(false);
        } catch (err) {
          busy = false;
          closeDialog(false);
          throw err;
        }
      };
    }
  }

  function openSessionSupersededNoticeModal(sessionInfo = {}) {
    const existing = document.getElementById('lpSessionKickedBackdrop');
    if (existing) existing.remove();

    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('linguapath_kicked_notice_v1');
      }
    } catch (_) {}

    const deviceName = String(sessionInfo?.deviceName || 'Another device').trim() || 'Another device';
    const browserName = String(sessionInfo?.browserName || 'Another browser').trim() || 'Another browser';
    const loggedInText = formatSessionTimestamp(sessionInfo?.loggedInAt);

    const backdrop = document.createElement('div');
    backdrop.id = 'lpSessionKickedBackdrop';
    backdrop.className = 'ah-confirm-backdrop ah-confirm-backdrop-top';
    backdrop.setAttribute('role', 'presentation');
    backdrop.innerHTML = `
      <div
        class="ah-confirm-dialog ah-session-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="lpKickedTitle"
        aria-describedby="lpKickedDesc"
      >
        <h2 class="ah-confirm-title" id="lpKickedTitle">You Were Signed Out</h2>
        <p class="ah-confirm-desc" id="lpKickedDesc">
          Your account was signed in on another browser or device, so this session was automatically logged out.
        </p>
        <div class="ah-session-info-box">
          <div class="ah-session-info-row">
            <span class="ah-session-info-label">Device</span>
            <strong class="ah-session-info-val">${escapeHTML(deviceName)}</strong>
          </div>
          <div class="ah-session-info-row">
            <span class="ah-session-info-label">Browser</span>
            <strong class="ah-session-info-val">${escapeHTML(browserName)}</strong>
          </div>
          <div class="ah-session-info-row">
            <span class="ah-session-info-label">Signed in</span>
            <strong class="ah-session-info-val">${escapeHTML(loggedInText)}</strong>
          </div>
        </div>
        <div class="ah-confirm-actions">
          <button type="button" class="ah-btn ah-btn-secondary" id="lpKickedOkBtn">OK</button>
          <button type="button" class="ah-btn ah-btn-primary" id="lpKickedSignInBtn">Sign In Again</button>
        </div>
      </div>
    `;

    const closeDialog = () => {
      document.removeEventListener('keydown', onKeyDown);
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    };
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        closeDialog();
      }
    };
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeDialog();
    });

    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKeyDown);

    const okBtn = document.getElementById('lpKickedOkBtn');
    const signInAgainBtn = document.getElementById('lpKickedSignInBtn');
    if (okBtn) {
      okBtn.onclick = closeDialog;
      okBtn.focus();
    }
    if (signInAgainBtn) {
      signInAgainBtn.onclick = () => {
        closeDialog();
        openAuthModal('signin');
      };
    }
  }

  const ACCOUNT_HUB_VALID_TABS = ['profile', 'membership', 'progress', 'classes', 'settings'];
  let accountHubTab = 'profile';
  let accountHubMembershipMode = 'plans';
  let accountHubClassesState = {
    loading: false,
    loadedUid: '',
    error: '',
    batches: []
  };
  let accountHubNotifState = {
    loading: false,
    loadedUid: '',
    notifications: [],
    unreadCount: 0,
    emailNotificationsEnabled: false,
    savingEmailPref: false
  };
  let preClassCheckTimerId = null;
  const triggeredNotifKeysSession = new Set();

  function normalizeAccountHubTab(rawTab) {
    const clean = String(rawTab || '').replace(/^#/, '').trim().toLowerCase();
    if (ACCOUNT_HUB_VALID_TABS.includes(clean)) return clean;
    if (clean === 'plans' || clean === 'subscribe' || clean === 'admin' || clean === 'billing') return 'membership';
    if (clean === 'streak' || clean === 'rank' || clean === 'stats') return 'progress';
    if (clean === 'class' || clean === 'schedule') return 'classes';
    if (clean === 'reminder' || clean === 'preferences' || clean === 'appearance') return 'settings';
    return 'profile';
  }

  function isAccountPageMounted() {
    return Boolean(document.getElementById('accountHubRoot'));
  }

  function resolveAccountPageUrl(section) {
    const tab = normalizeAccountHubTab(section);
    const relative = `account.html#${tab}`;
    if (window.LinguaBackend && typeof window.LinguaBackend.appUrl === 'function') {
      return window.LinguaBackend.appUrl(relative);
    }
    return relative;
  }

  function navigateToAccountPage(section = 'profile') {
    const raw = String(section || '').replace(/^#/, '').trim().toLowerCase();
    const tab = normalizeAccountHubTab(raw);
    if (raw === 'admin') {
      accountHubMembershipMode = 'admin';
    } else if (raw === 'plans' || raw === 'subscribe') {
      accountHubMembershipMode = 'plans';
    }
    if (isAccountPageMounted()) {
      if (modalMode !== 'closed') {
        closeModal();
      }
      accountHubTab = tab;
      feedbackBanner = null;
      if (window.location.hash !== `#${tab}`) {
        try {
          window.history.replaceState(null, '', `#${tab}`);
        } catch (_) {
          window.location.hash = tab;
        }
      }
      renderAccountPage();
      return;
    }
    window.location.href = resolveAccountPageUrl(tab);
  }

  function openAuthModal(initialTab = 'signin') {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    feedbackBanner = null;
    resetRegistrationState(true);
    if (state && state.user) {
      navigateToAccountPage('profile');
      return;
    }
    modalMode = 'auth';
    authTab = initialTab === 'register' ? 'register' : 'signin';
    renderModal();
  }

  function openAccountModal(tab = 'profile') {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    feedbackBanner = null;
    resetRegistrationState(true);
    if (!state || !state.user) {
      openAuthModal('signin');
      return;
    }
    navigateToAccountPage(tab);
  }

  function getAvailableCoursesList() {
    const api = getAuthApi();
    const set = new Set();
    if (window.LinguaLessons && typeof window.LinguaLessons.getAllCourses === 'function') {
      (window.LinguaLessons.getAllCourses() || []).forEach((c) => {
        if (c && String(c).trim()) set.add(String(c).trim());
      });
    } else {
      const cfg = api && typeof api.getSiteConfig === 'function' ? api.getSiteConfig() : null;
      if (cfg && Array.isArray(cfg.courses)) {
        cfg.courses.forEach((c) => {
          if (c && String(c).trim()) set.add(String(c).trim());
        });
      }
      if (cfg && cfg.coursePrices && typeof cfg.coursePrices === 'object') {
        Object.keys(cfg.coursePrices).forEach((k) => {
          if (k && String(k).trim()) set.add(String(k).trim());
        });
      }
    }
    if (set.size === 0) set.add('HSK 2');
    return Array.from(set);
  }

  function resolveCoursePriceKyat(courseName) {
    const api = getAuthApi();
    if (api && typeof api.getCoursePrice === 'function') {
      const p = api.getCoursePrice(courseName);
      if (p !== undefined && p !== null && Number.isFinite(Number(p)) && Number(p) >= 0) {
        return Math.round(Number(p));
      }
    }
    const target = String(courseName || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const toMs = (v) => {
      if (!v) return 0;
      if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
      if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
      const p = Date.parse(String(v));
      return Number.isFinite(p) ? p : 0;
    };
    const readCachedConfigsByNewest = () => {
      const list = [];
      try {
        if (window.__INITIAL_SITE_CONFIG_CACHE__ && typeof window.__INITIAL_SITE_CONFIG_CACHE__ === 'object') {
          list.push(window.__INITIAL_SITE_CONFIG_CACHE__);
        }
        const pubRaw = localStorage.getItem('linguapath_pub_cache_site_config_v1');
        if (pubRaw) {
          const p = JSON.parse(pubRaw);
          if (p?.config && typeof p.config === 'object') list.push(p.config);
        }
        const rawCfg = localStorage.getItem('linguapath_site_config_v1');
        if (rawCfg) {
          const c = JSON.parse(rawCfg);
          if (c && typeof c === 'object') list.push(c);
        }
        const rawOverlay = localStorage.getItem('linguapath_excel_overlay_v1');
        if (rawOverlay) {
          const ov = JSON.parse(rawOverlay);
          if (ov?.siteConfig && typeof ov.siteConfig === 'object') list.push(ov.siteConfig);
        }
      } catch (_) {}
      return list.sort((a, b) => toMs(b?.updatedAt) - toMs(a?.updatedAt));
    };
    const readMap = (map, positiveOnly = false) => {
      if (!map || typeof map !== 'object') return null;
      for (const [c, p] of Object.entries(map)) {
        if (String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, '') === target) {
          const parsed = typeof p === 'string' ? Number(p.replace(/,/g, '').trim()) : Number(p);
          if (p !== undefined && p !== null && Number.isFinite(parsed) && (positiveOnly ? parsed > 0 : parsed >= 0)) {
            return Math.round(parsed);
          }
        }
      }
      return null;
    };
    for (const cfg of readCachedConfigsByNewest()) {
      const found = readMap(cfg?.coursePrices, false);
      if (found !== null) return found;
    }
    return target.includes('hsk2') ? 280000 : 100;
  }

  function readAllCachedSiteConfigsByNewest() {
    const toMs = (v) => {
      if (!v) return 0;
      if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
      if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
      const p = Date.parse(String(v));
      return Number.isFinite(p) ? p : 0;
    };
    const list = [];
    try {
      if (window.__INITIAL_SITE_CONFIG_CACHE__ && typeof window.__INITIAL_SITE_CONFIG_CACHE__ === 'object') {
        list.push(window.__INITIAL_SITE_CONFIG_CACHE__);
      }
      const pubRaw = localStorage.getItem('linguapath_pub_cache_site_config_v1');
      if (pubRaw) {
        const p = JSON.parse(pubRaw);
        if (p?.config && typeof p.config === 'object') list.push(p.config);
      }
      const rawCfg = localStorage.getItem('linguapath_site_config_v1');
      if (rawCfg) {
        const c = JSON.parse(rawCfg);
        if (c && typeof c === 'object') list.push(c);
      }
      const rawOverlay = localStorage.getItem('linguapath_excel_overlay_v1');
      if (rawOverlay) {
        const ov = JSON.parse(rawOverlay);
        if (ov?.siteConfig && typeof ov.siteConfig === 'object') list.push(ov.siteConfig);
      }
    } catch (_) {}
    return list.sort((a, b) => toMs(b?.updatedAt) - toMs(a?.updatedAt));
  }

  function resolveDefaultLessonPriceKyat() {
    const api = getAuthApi();
    if (api && typeof api.getDefaultLessonPrice === 'function') {
      const p = api.getDefaultLessonPrice();
      if (p !== undefined && p !== null && Number.isFinite(Number(p)) && Number(p) >= 0) {
        return Math.round(Number(p));
      }
    }
    for (const cfg of readAllCachedSiteConfigsByNewest()) {
      const n = Number(String(cfg?.lessonPrice ?? '').replace(/,/g, '').trim());
      if (cfg?.lessonPrice !== undefined && Number.isFinite(n) && n >= 0) return Math.round(n);
    }
    return 75000;
  }

  function resolveDefaultPracticePriceKyat() {
    const api = getAuthApi();
    if (api && typeof api.getDefaultPracticePrice === 'function') {
      const p = api.getDefaultPracticePrice();
      if (p !== undefined && p !== null && Number.isFinite(Number(p)) && Number(p) >= 0) {
        return Math.round(Number(p));
      }
    }
    for (const cfg of readAllCachedSiteConfigsByNewest()) {
      const n = Number(String(cfg?.practicePrice ?? '').replace(/,/g, '').trim());
      if (cfg?.practicePrice !== undefined && Number.isFinite(n) && n >= 0) return Math.round(n);
    }
    return 55000;
  }

  function resolveCoursePracticePriceKyat(courseName) {
    const api = getAuthApi();
    if (courseName && api && typeof api.getCoursePracticePrice === 'function') {
      const p = api.getCoursePracticePrice(courseName);
      if (p !== undefined && p !== null && Number.isFinite(Number(p)) && Number(p) >= 0) {
        return Math.round(Number(p));
      }
    }
    const target = String(courseName || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const readMap = (map) => {
      if (!map || typeof map !== 'object' || !target) return null;
      for (const [c, p] of Object.entries(map)) {
        if (String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, '') === target) {
          const parsed = typeof p === 'string' ? Number(p.replace(/,/g, '').trim()) : Number(p);
          if (p !== undefined && p !== null && Number.isFinite(parsed) && parsed >= 0) {
            return Math.round(parsed);
          }
        }
      }
      return null;
    };
    for (const cfg of readAllCachedSiteConfigsByNewest()) {
      const found = readMap(cfg?.coursePracticePrices);
      if (found !== null) return found;
    }
    return target.includes('hsk2') ? 200000 : resolveDefaultPracticePriceKyat();
  }

  function resolveLessonPracticePriceKyat(lessonOrOpts, courseName) {
    const api = getAuthApi();
    const fallbackCourse =
      courseName ||
      (api && typeof api.getLessonCourseName === 'function'
        ? api.getLessonCourseName(lessonOrOpts || {})
        : lessonOrOpts?.course || lessonOrOpts?.category || 'HSK 2');
    const id = String(lessonOrOpts?.id || lessonOrOpts?.lessonId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_\-]+/g, '-');
    const legacyCutoff = Date.parse('2026-11-30T00:00:00.000Z');
    const defaultLessonPrac = resolveDefaultPracticePriceKyat();

    // 1. Check local lesson pricing overrides if present
    try {
      const rawLocal = localStorage.getItem('linguapath_local_lesson_pricing');
      if (rawLocal && id) {
        const map = JSON.parse(rawLocal);
        if (map && map[id] && map[id].practicePrice !== undefined && map[id].practicePrice !== null) {
          const lp = Number(String(map[id].practicePrice).replace(/,/g, '').trim());
          if (Number.isFinite(lp) && lp >= 0) return Math.round(lp);
        }
      }
    } catch (_) {}

    // 2. Check LinguaAuth lessonCatalog / getLessonPricing when catalog entry or explicit practicePrice exists
    const st = api && typeof api.getState === 'function' ? api.getState() : null;
    const catEntry = id && st && st.lessonCatalog ? (st.lessonCatalog[id] || st.lessonCatalog[String(lessonOrOpts?.id || '')]) : null;
    if (catEntry && catEntry.practicePrice !== undefined && catEntry.practicePrice !== null) {
      const cp = Number(String(catEntry.practicePrice).replace(/,/g, '').trim());
      if (Number.isFinite(cp) && cp >= 0) {
        const catMs = catEntry.updatedAt ? Date.parse(catEntry.updatedAt) : 0;
        if (cp === 0 && catMs > 0 && catMs < legacyCutoff) {
          return defaultLessonPrac;
        }
        return Math.round(cp);
      }
    }

    // 3. Check explicit practicePrice passed on lessonOrOpts
    if (lessonOrOpts && lessonOrOpts.practicePrice !== undefined && lessonOrOpts.practicePrice !== null && String(lessonOrOpts.practicePrice).trim() !== '') {
      const dp = Number(String(lessonOrOpts.practicePrice).replace(/,/g, '').trim());
      if (Number.isFinite(dp) && dp >= 0) {
        const lesMs = (lessonOrOpts.updatedAt || lessonOrOpts.updated_at) ? Date.parse(lessonOrOpts.updatedAt || lessonOrOpts.updated_at) : 0;
        if (dp === 0 && lesMs > 0 && lesMs < legacyCutoff) {
          return defaultLessonPrac;
        }
        return Math.round(dp);
      }
    }

    // 4. Check published or draft lessons cache in localStorage for this lesson ID
    if (id) {
      try {
        const cacheKeys = ['linguapath_cms_lessons_v2', 'linguapath_pub_cache_lessons_v2'];
        for (const ck of cacheKeys) {
          const rawC = localStorage.getItem(ck);
          if (!rawC) continue;
          const parsedC = JSON.parse(rawC);
          const rows = parsedC?.sheets?.Lessons;
          if (!Array.isArray(rows)) continue;
          const found = rows.find((r) => String(r?.id || r?.lessonId || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-') === id);
          if (found && (found.practicePrice !== undefined || found.practice_price !== undefined)) {
            const fp = Number(String(found.practicePrice ?? found.practice_price ?? '').replace(/,/g, '').trim());
            if (Number.isFinite(fp) && fp >= 0) {
              const rowMs = Date.parse(found.updatedAt || found.updated_at || parsedC.updatedAt || '') || 0;
              if (fp === 0 && rowMs > 0 && rowMs < legacyCutoff) {
                return defaultLessonPrac;
              }
              return Math.round(fp);
            }
          }
        }
      } catch (_) {}
    }

    // 5. Delegate to LinguaAuth.getLessonPricing
    if (api && typeof api.getLessonPricing === 'function') {
      const p = api.getLessonPricing({
        ...(typeof lessonOrOpts === 'object' ? lessonOrOpts : {}),
        id,
        course: fallbackCourse
      });
      if (p && typeof p.practicePrice === 'number' && Number.isFinite(p.practicePrice) && p.practicePrice >= 0) {
        const val = Math.round(p.practicePrice);
        return val >= 100000 ? defaultLessonPrac : val;
      }
    }
    return defaultLessonPrac;
  }

  function resolvePracticePriceKyat(lessonOrCourse) {
    if (typeof lessonOrCourse === 'string') return resolveCoursePracticePriceKyat(lessonOrCourse);
    if (lessonOrCourse && typeof lessonOrCourse === 'object') return resolveLessonPracticePriceKyat(lessonOrCourse);
    return resolveDefaultPracticePriceKyat();
  }

  function lessonHasExercisesUI(lessonOrId) {
    if (!lessonOrId) return false;
    const api = getAuthApi();
    if (api && typeof api.lessonHasExercises === 'function') {
      return Boolean(api.lessonHasExercises(lessonOrId));
    }
    if (typeof lessonOrId === 'object') {
      if (typeof lessonOrId.exerciseCount === 'number') return lessonOrId.exerciseCount > 0;
      if (typeof lessonOrId.hasExercises === 'boolean') return lessonOrId.hasExercises;
    }
    return true;
  }

  function courseHasExercisesUI(courseName) {
    const api = getAuthApi();
    if (api && typeof api.courseHasExercises === 'function') {
      return Boolean(api.courseHasExercises(courseName));
    }
    return true;
  }

  function openSubscribeModal(lessonOrOpts) {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    feedbackBanner = null;
    const existingDraft = getKyatUnlockDraft();

    if (lessonOrOpts && lessonOrOpts.mode === 'course') {
      const cName = api && api.normalizeCourseName
        ? api.normalizeCourseName(lessonOrOpts.courseName || 'HSK 2')
        : (lessonOrOpts.courseName || 'HSK 2');
      const hasCourseEx = courseHasExercisesUI(cName);
      const isPracticeCourse = lessonOrOpts.planType === 'practice_course' && hasCourseEx;
      const cPrice = isPracticeCourse ? resolveCoursePracticePriceKyat(cName) : resolveCoursePriceKyat(cName);
      const sameDraft =
        existingDraft &&
        !existingDraft.lessonId &&
        normalizeKyatCourseSlug(existingDraft.courseName) === normalizeKyatCourseSlug(cName);
      subscribeContext = {
        planType: isPracticeCourse ? 'practice_course' : 'course',
        lessonId: '',
        lessonTitle: isPracticeCourse ? `${cName} Course (Practice Only)` : `${cName} Full Course`,
        courseName: cName,
        amountLabel: `${Number(cPrice).toLocaleString('en-US')} Kyat`,
        contactChannel: (sameDraft && existingDraft.contactChannel) || subscribeContext.contactChannel || 'telegram',
        contactHandle: (sameDraft && existingDraft.contactHandle) || '',
        note: (sameDraft && existingDraft.note) || ''
      };
    } else if (lessonOrOpts && (lessonOrOpts.id || lessonOrOpts.lessonId)) {
      const defFull = resolveDefaultLessonPriceKyat();
      const pricing = api ? api.getLessonPricing(lessonOrOpts) : { accessType: 'paid', price: defFull };
      const lessonId = String(lessonOrOpts.id || lessonOrOpts.lessonId);
      const baseTitle = String(lessonOrOpts.title || lessonOrOpts.lessonTitle || lessonId);
      const cName = api && api.getLessonCourseName
        ? api.getLessonCourseName(lessonOrOpts)
        : (lessonOrOpts.course || lessonOrOpts.courseName || lessonOrOpts.category || 'HSK 2');
      const hasLessonEx = lessonHasExercisesUI({
        id: lessonId,
        hasExercises: lessonOrOpts.hasExercises,
        exerciseCount: lessonOrOpts.exerciseCount
      });
      const isPracticeLesson = lessonOrOpts.planType === 'practice_lesson' && hasLessonEx;
      const fullPriceNum = Number(pricing.price) > 0 ? Math.round(Number(pricing.price)) : (Number(lessonOrOpts.price) > 0 ? Math.round(Number(lessonOrOpts.price)) : defFull);
      const pracPriceNum = resolveLessonPracticePriceKyat(lessonOrOpts, cName);
      const amtNum = isPracticeLesson ? pracPriceNum : fullPriceNum;
      const sameDraft =
        existingDraft &&
        String(existingDraft.lessonId || '').trim().toLowerCase() === lessonId.trim().toLowerCase();
      subscribeContext = {
        planType: isPracticeLesson ? 'practice_lesson' : 'per_lesson',
        lessonId,
        lessonTitle: baseTitle,
        courseName: cName,
        lessonPrice: fullPriceNum,
        lessonPracticePrice: pracPriceNum,
        amountLabel: `${Number(amtNum).toLocaleString('en-US')} Kyat`,
        contactChannel: (sameDraft && existingDraft.contactChannel) || subscribeContext.contactChannel || 'telegram',
        contactHandle: (sameDraft && existingDraft.contactHandle) || '',
        note: (sameDraft && existingDraft.note) || ''
      };
    } else {
      const firstCourse = getAvailableCoursesList()[0] || 'HSK 2';
      const cPrice = resolveCoursePriceKyat(firstCourse);
      const sameDraft =
        existingDraft &&
        !existingDraft.lessonId &&
        normalizeKyatCourseSlug(existingDraft.courseName) === normalizeKyatCourseSlug(firstCourse);
      subscribeContext = {
        planType: 'course',
        lessonId: '',
        lessonTitle: `${firstCourse} Full Course`,
        courseName: firstCourse,
        amountLabel: `${Number(cPrice).toLocaleString('en-US')} Kyat`,
        contactChannel: (sameDraft && existingDraft.contactChannel) || subscribeContext.contactChannel || 'telegram',
        contactHandle: (sameDraft && existingDraft.contactHandle) || '',
        note: (sameDraft && existingDraft.note) || ''
      };
    }

    const isGuest = !state || !state.user;
    if (isGuest) {
      pendingPostAuthSubscribe = { ...subscribeContext };
    }
    if (!isTargetAlreadyUnlocked(state, subscribeContext)) {
      saveKyatUnlockDraft({ ...subscribeContext, awaitingAuth: isGuest });
    }
    modalMode = 'subscribe';
    renderModal();
  }

  function resumeKyatUnlockDraft() {
    const draft = getKyatUnlockDraft();
    if (!draft) {
      openSubscribeModal();
      return false;
    }
    if (draft.lessonId) {
      openSubscribeModal({
        id: draft.lessonId,
        lessonId: draft.lessonId,
        title: draft.lessonTitle,
        course: draft.courseName,
        price: draft.lessonPrice,
        planType: draft.planType
      });
    } else {
      openSubscribeModal({
        mode: 'course',
        courseName: draft.courseName || 'HSK 2',
        planType: draft.planType === 'practice_course' ? 'practice_course' : 'course'
      });
    }
    subscribeContext.contactChannel = draft.contactChannel || subscribeContext.contactChannel || 'telegram';
    subscribeContext.contactHandle = draft.contactHandle || '';
    subscribeContext.note = draft.note || '';
    renderModal();
    return true;
  }

  function openSubscribeCourseModal(courseName, planType) {
    openSubscribeModal({ mode: 'course', courseName: courseName || 'HSK 2', planType: planType || 'course' });
  }

  const TOAST_ICONS = {
    success: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    error: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
    warning: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
  };

  function getToastContainer() {
    let container = document.getElementById('lpToastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'lpToastContainer';
      container.className = 'lp-toast-container';
      container.setAttribute('aria-live', 'polite');

      const bulkBar = document.createElement('div');
      bulkBar.className = 'lp-toast-bulk-bar';
      bulkBar.hidden = true;

      const countSpan = document.createElement('span');
      countSpan.className = 'lp-toast-count';
      countSpan.textContent = '0 notifications';

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'lp-toast-clear-all';
      clearBtn.setAttribute('aria-label', 'Clear all notifications');
      clearBtn.textContent = 'Clear all';
      clearBtn.addEventListener('click', () => {
        clearAllToasts();
      });

      bulkBar.appendChild(countSpan);
      bulkBar.appendChild(clearBtn);

      const list = document.createElement('div');
      list.id = 'lpToastList';
      list.className = 'lp-toast-list';

      container.appendChild(bulkBar);
      container.appendChild(list);
      document.body.appendChild(container);
    }
    return container;
  }

  function syncToastBulkBar(container) {
    if (!container) return;
    const bulkBar = container.querySelector('.lp-toast-bulk-bar');
    const countSpan = container.querySelector('.lp-toast-count');
    const activeToasts = container.querySelectorAll('.lp-toast:not([data-closing="1"])');
    const count = activeToasts.length;
    if (countSpan) {
      countSpan.textContent = `${count} notification${count === 1 ? '' : 's'}`;
    }
    if (bulkBar) {
      bulkBar.hidden = count < 2;
    }
  }

  function dismissToast(toast) {
    if (!toast || toast.dataset.closing === '1') return;
    toast.dataset.closing = '1';
    const container = document.getElementById('lpToastContainer');
    syncToastBulkBar(container);
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    toast.classList.add('is-hiding');
    setTimeout(() => {
      toast.remove();
      syncToastBulkBar(container);
    }, reducedMotion ? 0 : 210);
  }

  function clearAllToasts() {
    const container = document.getElementById('lpToastContainer');
    if (!container) return;
    const activeToasts = container.querySelectorAll('.lp-toast:not([data-closing="1"])');
    activeToasts.forEach((toast) => dismissToast(toast));
  }

  function showToast(message, type = 'success') {
    const text = message === undefined || message === null ? '' : String(message).trim();
    if (!text) return;

    const normalizedType = ['success', 'error', 'warning', 'info'].includes(type) ? type : 'info';
    const container = getToastContainer();
    const list = container.querySelector('.lp-toast-list') || container;

    const toast = document.createElement('div');
    toast.className = `lp-toast lp-toast-${normalizedType}`;
    toast.setAttribute('role', normalizedType === 'error' || normalizedType === 'warning' ? 'alert' : 'status');

    const iconSpan = document.createElement('span');
    iconSpan.className = 'lp-toast-icon';
    iconSpan.setAttribute('aria-hidden', 'true');
    iconSpan.innerHTML = TOAST_ICONS[normalizedType] || TOAST_ICONS.info;

    const msgSpan = document.createElement('span');
    msgSpan.className = 'lp-toast-message';
    msgSpan.textContent = text;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lp-toast-close';
    closeBtn.setAttribute('aria-label', 'Close notification');
    closeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    closeBtn.addEventListener('click', () => {
      dismissToast(toast);
    });

    toast.appendChild(iconSpan);
    toast.appendChild(msgSpan);
    toast.appendChild(closeBtn);

    list.prepend(toast);
    syncToastBulkBar(container);
  }

  function copyToClipboard(text, buttonEl) {
    const originalText = buttonEl ? buttonEl.textContent : '';
    const onDone = () => {
      if (buttonEl) {
        buttonEl.textContent = 'Copied';
        setTimeout(() => {
          buttonEl.textContent = originalText;
        }, 1800);
      }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone).catch(onDone);
    } else {
      onDone();
    }
  }

  // --- Modal Rendering ---
  async function handleExpiredSessionForSubscribe(api, reasonText) {
    pendingPostAuthSubscribe = { ...subscribeContext };
    saveKyatUnlockDraft(subscribeContext, { silent: true });
    if (api && typeof api.logout === 'function') {
      await api.logout().catch(() => {});
    }
    modalMode = 'auth';
    authTab = 'signin';
    feedbackBanner = {
      type: 'info',
      text:
        reasonText ||
        'Your sign-in session expired. Please sign in once — your details are saved and your session will stay active for 30 days on every visit.'
    };
    showToast('Please sign in once to continue.', 'info');
    renderModal();
  }

  function renderFeedbackHTML() {
    if (!feedbackBanner || !feedbackBanner.text) return '';
    return `
      <div class="lp-feedback lp-feedback-${escapeHTML(feedbackBanner.type || 'info')}" role="alert">
        <div>${escapeHTML(feedbackBanner.text)}</div>
      </div>
    `;
  }

  function renderAuthView(state) {
    const todayIso = new Date().toISOString().slice(0, 10);
    const pendingHint = pendingPostAuthSubscribe
      ? `<div class="lp-context-callout">Sign in or create an account to subscribe to <strong>${escapeHTML(
          pendingPostAuthSubscribe.lessonTitle || PLAN_CATALOG[pendingPostAuthSubscribe.planType]?.title || 'Membership'
        )}</strong>.</div>`
      : '';
    const adminSetupHint =
      authTab === 'register' && state && state.ready && !state.adminClaimed
        ? `<div class="lp-context-callout"><strong>First-Time Admin Setup:</strong> Register with <strong>syndkyaw@gmail.com</strong> to claim Administrator access for the CMS Portal.</div>`
        : '';

    return `
      <div class="lp-modal-header">
        <div>
          <span class="lp-modal-eyebrow">JiedeEdu Account</span>
          <h2 id="lpAuthModalTitle">${
            authTab === 'register'
              ? 'Create Your Learner Profile'
              : authTab === 'reset'
              ? 'Reset Forgotten Password'
              : 'Welcome Back'
          }</h2>
        </div>
        <button type="button" class="lp-modal-close" id="lpCloseAuthModalBtn" aria-label="Close modal">✕</button>
      </div>

      ${pendingHint}
      ${adminSetupHint}

      ${
        authTab === 'reset'
          ? ''
          : `
        <div class="lp-tabs-bar" role="tablist">
          <button type="button" class="lp-tab-btn ${authTab === 'signin' ? 'active' : ''}" data-auth-tab="signin" role="tab" aria-selected="${authTab === 'signin'}">Sign In</button>
          <button type="button" class="lp-tab-btn ${authTab === 'register' ? 'active' : ''}" data-auth-tab="register" role="tab" aria-selected="${authTab === 'register'}">Register</button>
        </div>
      `
      }

      ${renderFeedbackHTML()}

      ${
        authTab === 'reset'
          ? `
        <div class="lp-context-callout" style="margin-bottom:14px;">
          Verify your registered <strong>Date of Birth</strong> and <strong>Phone / Telegram Number</strong> to set a new password right away, or ask the site Admin to update it in <code>users.xlsx</code>.
        </div>
        <form id="lpVerifyResetForm" class="lp-form" novalidate>
          <div class="lp-field">
            <label for="lpResetEmail">Email Address *</label>
            <input type="email" id="lpResetEmail" autocomplete="email" value="${escapeHTML(
              resetPrefillEmail
            )}" placeholder="you@example.com" required />
          </div>
          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpResetDob">Registered Date of Birth *</label>
              <input type="date" id="lpResetDob" max="${todayIso}" required />
            </div>
            <div class="lp-field">
              <label for="lpResetPhone">Registered Phone / Telegram *</label>
              <input type="tel" id="lpResetPhone" maxlength="32" placeholder="+95 9 xxx xxx xxx" required />
            </div>
          </div>
          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpResetNewPassword">New Password *</label>
              <input type="password" id="lpResetNewPassword" minlength="6" autocomplete="new-password" placeholder="Min. 6 characters" required />
            </div>
            <div class="lp-field">
              <label for="lpResetConfirmPassword">Confirm New Password *</label>
              <input type="password" id="lpResetConfirmPassword" minlength="6" autocomplete="new-password" placeholder="Repeat password" required />
            </div>
          </div>
          <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:4px;">
            <button type="button" class="lp-btn lp-btn-secondary" id="lpResetBackToSignInBtn">← Back to Sign In</button>
            <button type="submit" class="lp-btn lp-btn-primary" style="flex:1;" id="lpResetSubmitBtn">Verify &amp; Set New Password</button>
          </div>
        </form>
      `
          : authTab === 'signin'
          ? `
        <form id="lpSignInForm" class="lp-form" novalidate>
          <div class="lp-field">
            <label for="lpLoginEmail">Email Address</label>
            <input type="email" id="lpLoginEmail" autocomplete="email" value="${escapeHTML(
              resetPrefillEmail
            )}" placeholder="you@example.com" required />
          </div>
          <div class="lp-field">
            <div class="lp-field-label-row">
              <label for="lpLoginPassword">Password</label>
              <button type="button" class="lp-link-btn" id="lpForgotPasswordBtn">Forgot password?</button>
            </div>
            <input type="password" id="lpLoginPassword" autocomplete="current-password" placeholder="Enter your password" required />
          </div>
          <button type="submit" class="lp-btn lp-btn-primary lp-btn-full" id="lpSignInSubmitBtn">Sign In</button>
        </form>
        <div class="lp-auth-theme-row">
          <div class="lp-auth-theme-copy">
            <span>Display Theme</span>
            <strong id="authModalThemeStatus">${document.documentElement.getAttribute('data-theme') === 'dark' ? 'Dark Mode' : 'Light Mode'}</strong>
          </div>
          <button
            type="button"
            class="theme-toggle-btn lp-auth-theme-btn"
            id="authModalThemeBtn"
            role="switch"
            aria-checked="${document.documentElement.getAttribute('data-theme') === 'dark' ? 'true' : 'false'}"
            aria-label="${document.documentElement.getAttribute('data-theme') === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}"
            title="Switch Light / Dark mode"
          >
            <span class="theme-icon theme-icon-moon" aria-hidden="true">🌙</span>
            <span class="theme-icon theme-icon-sun" aria-hidden="true">☀️</span>
            <span class="sr-only">${document.documentElement.getAttribute('data-theme') === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}</span>
          </button>
        </div>
      `
          : `
        <form id="lpRegisterForm" class="lp-form" novalidate>
          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpRegUsername">User Name *</label>
              <input type="text" id="lpRegUsername" maxlength="60" autocomplete="username" value="${escapeHTML(registrationState.draftMeta?.username || '')}" placeholder="e.g. Mei Lin" required />
            </div>
            <div class="lp-field">
              <label for="lpRegEmail">Email Address *</label>
              <input type="email" id="lpRegEmail" maxlength="160" autocomplete="email" value="${escapeHTML(registrationState.draftMeta?.email || '')}" placeholder="you@example.com" required />
            </div>
          </div>

          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpRegPhone">Phone / Telegram Number *</label>
              <input type="tel" id="lpRegPhone" maxlength="32" autocomplete="tel" value="${escapeHTML(registrationState.draftMeta?.phoneNumber || '')}" placeholder="+95 9 xxx xxx xxx" required />
            </div>
            <div class="lp-field">
              <div class="lp-field-label-row">
                <label for="lpRegDob">Date of Birth *</label>
                <span class="lp-age-readout" id="lpRegAgePreview">${registrationState.draftMeta?.dob && getAgeLabel(registrationState.draftMeta.dob) ? `Age: ${escapeHTML(getAgeLabel(registrationState.draftMeta.dob))}` : 'Age: --'}</span>
              </div>
              <input type="date" id="lpRegDob" max="${todayIso}" value="${escapeHTML(registrationState.draftMeta?.dob || '')}" required />
            </div>
          </div>

          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpRegPassword">Password *</label>
              <input type="password" id="lpRegPassword" minlength="6" autocomplete="new-password" placeholder="Min. 6 characters" required />
            </div>
            <div class="lp-field">
              <label for="lpRegPasswordConfirm">Confirm Password *</label>
              <input type="password" id="lpRegPasswordConfirm" minlength="6" autocomplete="new-password" placeholder="Repeat password" required />
            </div>
          </div>

          <button type="submit" class="lp-btn lp-btn-primary lp-btn-full" id="lpRegisterSubmitBtn">Create Account</button>
        </form>
      `
      }
    `;
  }

  function renderRegisteringView(state) {
    const phase = registrationState.phase;
    const step = registrationState.step;
    const draft = registrationState.draftMeta || {};
    const displayEmail = registrationState.pendingEmail || draft.email || '';
    const displayName = registrationState.pendingUsername || draft.username || 'Learner';
    const isBusy = phase === 'pending' || phase === 'verifying_link';
    const isAwaitingVerification = phase === 'awaiting_verification' || phase === 'verifying_link';
    const isDuplicate = Boolean(registrationState.isDuplicateEmail || registrationState.isDuplicatePhone);

    const stepOrder = { validate: 0, saving: 1, verifying: 2, done: 4 };
    const currentIdx = phase === 'success' ? 4 : isAwaitingVerification ? 2 : stepOrder[step] ?? 0;

    const steps = [
      {
        id: 'validate',
        label: 'Check email availability',
        desc: 'Verify that your email address is not already registered'
      },
      {
        id: 'saving',
        label: 'Save account to Database & Excel',
        desc: 'Store your profile and encrypted password persistently'
      },
      {
        id: 'verifying',
        label: 'Verify your email address',
        desc: 'Open your inbox and click the verification link sent to your email'
      },
      {
        id: 'done',
        label: 'Send Welcome Email & unlock Sign In',
        desc: 'Confirm your link, receive your Welcome Email, and sign in on the homepage'
      }
    ];

    const heading =
      phase === 'success'
        ? 'Email Verified & Welcome!'
        : phase === 'verifying_link'
        ? 'Verifying Your Email Address…'
        : isAwaitingVerification
        ? 'Check Your Email to Verify'
        : phase === 'error'
        ? isDuplicate
          ? 'Account Already Registered'
          : 'Account Not Saved Yet'
        : 'Creating Your Account…';

    const statusBannerClass =
      phase === 'success'
        ? 'lp-reg-notice-success'
        : phase === 'error'
        ? 'lp-reg-notice-error'
        : 'lp-reg-notice-pending';

    const statusNoticeTitle =
      phase === 'success'
        ? 'Email Verified — Welcome Email Sent'
        : phase === 'verifying_link'
        ? 'Confirming Your Verification Link…'
        : isAwaitingVerification
        ? 'Verification Link Sent — Check Your Inbox'
        : phase === 'error'
        ? isDuplicate
          ? 'Email Already Registered'
          : 'Storage Failed — Account Locked Until Saved'
        : 'Still Registering — Please Do Not Close This Window';

    const statusNotice =
      phase === 'success'
        ? registrationState.detail ||
          'Your email address has been verified and your Welcome Email has been sent. Opening Sign In…'
        : phase === 'verifying_link'
        ? 'Please wait while we verify your email link and send your Welcome Email…'
        : isAwaitingVerification
        ? registrationState.verificationNotice ||
          `We sent a verification link to ${displayEmail || 'your email address'}. Please click the link in your email to verify your account before signing in.`
        : phase === 'error'
        ? isDuplicate
          ? registrationState.errorMessage || 'An account with this email already exists. Please sign in instead.'
          : `${registrationState.errorMessage || 'Unable to store your account right now.'} Your account cannot sign in until it finishes saving to the Database & Excel store.`
        : registrationState.detail ||
          'Please wait while we check your details and save your registration to the Database & Excel store.';

    const continueLabel = 'Go to Sign In →';

    const cooldownSec = Math.max(0, Number(registrationState.resendCooldownSec || 0));
    const resendLabel =
      cooldownSec > 0 ? `Resend Verification Email (${cooldownSec}s)` : 'Resend Verification Email';
    const needsManualEmailInput = !registrationState.pendingUid && !displayEmail;

    const verifyPanelHtml = isAwaitingVerification
      ? `
        <div class="lp-verify-box" aria-label="Email verification link instructions">
          <h3 class="lp-verify-box-title">${
            phase === 'verifying_link' ? 'Verifying Your Link…' : 'Click the Link in Your Email'
          }</h3>
          <p class="lp-verify-box-desc">
            ${
              phase === 'verifying_link'
                ? 'Confirming your email verification link with the server. You will be redirected to Sign In automatically.'
                : `Open the verification email sent to <strong>${escapeHTML(displayEmail || 'your email address')}</strong> (check your Spam/Junk folder if needed) and click the <strong>Verify Email Address</strong> button. Once verified, the homepage will open so you can sign in.`
            }
          </p>
          ${
            needsManualEmailInput
              ? `
                <div class="lp-field" style="margin-bottom:12px;">
                  <label for="lpVerifyEmailAddressInput">Registered Email Address</label>
                  <input
                    type="email"
                    id="lpVerifyEmailAddressInput"
                    placeholder="you@example.com"
                    value="${escapeHTML(registrationState.pendingEmail || '')}"
                    ${phase === 'verifying_link' ? 'disabled' : ''}
                    required
                  />
                </div>
              `
              : ''
          }
          ${
            registrationState.verificationError
              ? `<div class="lp-verify-inline-alert lp-verify-inline-alert-error" role="alert">${escapeHTML(registrationState.verificationError)}</div>`
              : ''
          }
          <div class="lp-verify-footer-row">
            <button
              type="button"
              class="lp-btn lp-btn-primary lp-btn-full"
              id="lpVerifyEmailResendBtn"
              ${cooldownSec > 0 || phase === 'verifying_link' ? 'disabled' : ''}
            >
              ${escapeHTML(resendLabel)}
            </button>
          </div>
        </div>
      `
      : '';

    return `
      <div class="lp-reg-fullscreen-shell">
        <div class="lp-modal-header">
          <div>
            <span class="lp-modal-eyebrow">${isAwaitingVerification ? 'Email Verification' : 'Account Registration Progress'}</span>
            <h2 id="lpAuthModalTitle">${escapeHTML(heading)}</h2>
          </div>
          ${
            isBusy || isAwaitingVerification
              ? ''
              : '<button type="button" class="lp-modal-close" id="lpCloseAuthModalBtn" aria-label="Close modal">✕</button>'
          }
        </div>

        <div class="lp-reg-identity-line">
          <strong>${escapeHTML(displayName)}</strong>
          ${displayEmail ? `<span aria-hidden="true">·</span><span>${escapeHTML(displayEmail)}</span>` : ''}
          ${draft.phoneNumber ? `<span aria-hidden="true">·</span><span>${escapeHTML(draft.phoneNumber)}</span>` : ''}
        </div>

        <div class="lp-reg-notice ${statusBannerClass}" role="status" aria-live="polite">
          <div class="lp-reg-notice-title">${escapeHTML(statusNoticeTitle)}</div>
          <p class="lp-reg-notice-text">${escapeHTML(statusNotice)}</p>
        </div>

        ${verifyPanelHtml}

        <ol class="lp-reg-steps" aria-label="Registration steps">
          ${steps
            .map((s, idx) => {
              let itemState = 'waiting';
              let stateText = 'Waiting';
              let marker = String(idx + 1);
              if (phase === 'success' || idx < currentIdx) {
                itemState = 'done';
                stateText = 'Done';
                marker = '✓';
              } else if (idx === currentIdx) {
                if (phase === 'error') {
                  itemState = 'error';
                  stateText = 'Failed';
                  marker = '!';
                } else if (phase === 'awaiting_verification') {
                  itemState = 'active';
                  stateText = 'Action needed';
                  marker = '✉';
                } else {
                  itemState = 'active';
                  stateText = 'In progress';
                  marker = '…';
                }
              }
              return `
                <li class="lp-reg-step lp-reg-step-${itemState}">
                  <span class="lp-reg-step-marker" aria-hidden="true">${marker}</span>
                  <div class="lp-reg-step-body">
                    <div class="lp-reg-step-title">${escapeHTML(s.label)}</div>
                    <div class="lp-reg-step-desc">${escapeHTML(s.desc)}</div>
                  </div>
                  <span class="lp-reg-step-status">${escapeHTML(stateText)}</span>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${
          isAwaitingVerification
            ? ''
            : `
        <div class="lp-reg-actions">
          ${
            phase === 'pending'
              ? `<button type="button" class="lp-btn lp-btn-primary lp-btn-full" disabled>Saving Account &amp; Sending Verification Email…</button>`
              : phase === 'error'
              ? `
                ${
                  isDuplicate
                    ? `<button type="button" class="lp-btn lp-btn-primary" id="lpRegGoSignInBtn">Go to Sign In</button>`
                    : registrationState.pendingCreds
                    ? `<button type="button" class="lp-btn lp-btn-primary" id="lpRegRetryBtn">Retry Saving Account</button>`
                    : ''
                }
                <button type="button" class="lp-btn lp-btn-secondary" id="lpRegEditBtn">Edit Details</button>
              `
              : `<button type="button" class="lp-btn lp-btn-primary lp-btn-full" id="lpRegContinueBtn">${escapeHTML(continueLabel)}</button>`
          }
        </div>`
        }
      </div>
    `;
  }

  function renderPlanSelectionAndQrStep(state) {
    const isSignedIn = Boolean(state && state.user);
    const profile = state?.profile;
    const isLessonContext = Boolean(subscribeContext.lessonId);

    const coursesList = getAvailableCoursesList();
    const activeCourse = coursesList.includes(subscribeContext.courseName)
      ? subscribeContext.courseName
      : coursesList[0] || 'HSK 2';
    subscribeContext.courseName = activeCourse;

    const practiceEligibleCourses = coursesList.filter((c) => courseHasExercisesUI(c));
    const activeCourseHasEx = courseHasExercisesUI(activeCourse);
    const showPracticeCourseCard =
      practiceEligibleCourses.length > 0 && (isLessonContext ? activeCourseHasEx : true);
    const practiceDisplayCourse = activeCourseHasEx
      ? activeCourse
      : practiceEligibleCourses[0] || activeCourse;

    const perLessonBaseTitle = String(subscribeContext.lessonTitle || 'Selected Paid Lesson').replace(/\s*\(Practice Only\)$/i, '');
    const api = getAuthApi();
    const matchedLessonPricing =
      isLessonContext && api && typeof api.getLessonPricing === 'function'
        ? api.getLessonPricing({
            id: subscribeContext.lessonId,
            course: activeCourse,
            ...(subscribeContext.lessonPrice !== undefined ? { price: subscribeContext.lessonPrice } : {}),
            ...(subscribeContext.lessonPracticePrice !== undefined ? { practicePrice: subscribeContext.lessonPracticePrice } : {})
          })
        : null;
    const lessonHasEx = isLessonContext ? lessonHasExercisesUI({ id: subscribeContext.lessonId }) : false;

    const perLessonPriceNum =
      (matchedLessonPricing && matchedLessonPricing.price > 0 ? matchedLessonPricing.price : 0) ||
      (typeof subscribeContext.lessonPrice === 'number' && subscribeContext.lessonPrice > 0 ? subscribeContext.lessonPrice : 0) ||
      resolveDefaultLessonPriceKyat();
    const perLessonPrice = `${Number(perLessonPriceNum).toLocaleString('en-US')} Kyat`;

    const lessonPracticePriceKyat = isLessonContext
      ? resolveLessonPracticePriceKyat(
          {
            id: subscribeContext.lessonId,
            ...(subscribeContext.lessonPracticePrice !== undefined ? { practicePrice: subscribeContext.lessonPracticePrice } : {})
          },
          activeCourse
        )
      : resolveCoursePracticePriceKyat(activeCourse);
    const lessonPracticePriceLabel = `${Number(lessonPracticePriceKyat).toLocaleString('en-US')} Kyat`;

    const coursePracticePriceKyat = resolveCoursePracticePriceKyat(practiceDisplayCourse);
    const coursePracticePriceLabel = `${Number(coursePracticePriceKyat).toLocaleString('en-US')} Kyat`;

    const coursePriceKyat = resolveCoursePriceKyat(activeCourse);
    const coursePriceLabel = `${Number(coursePriceKyat).toLocaleString('en-US')} Kyat`;

    const allowedPlans = [];
    if (isLessonContext) {
      allowedPlans.push('per_lesson');
      if (lessonHasEx) allowedPlans.push('practice_lesson');
    }
    allowedPlans.push('course');
    if (activeCourseHasEx) {
      allowedPlans.push('practice_course');
    }
    allowedPlans.push('live_class');

    const selectedPlan = allowedPlans.includes(subscribeContext.planType)
      ? subscribeContext.planType
      : isLessonContext
      ? 'per_lesson'
      : 'course';
    subscribeContext.planType = selectedPlan;

    const pe = typeof window !== 'undefined' ? window.JiedePricingEngine : null;
    const siteCfgForCalc = (api && typeof api.getSiteConfig === 'function' ? api.getSiteConfig() : null) || {};
    const calcChart = pe ? pe.normalizePricingChart(siteCfgForCalc.pricingChart, coursesList, siteCfgForCalc.courseSubjects) : null;
    const activeCalc = pe
      ? pe.calculateCheckoutPrice({
          chart: calcChart,
          courseName: activeCourse,
          courseSubjects: siteCfgForCalc.courseSubjects,
          planType: selectedPlan,
          appliedVoucher: subscribeContext.appliedVoucher,
          includeLiveClass: Boolean(selectedPlan === 'live_class' || subscribeContext.includeLiveClass),
          liveGroupTier: subscribeContext.liveGroupTier || 'A',
          lessonPriceOverride: isLessonContext && selectedPlan === 'per_lesson' && matchedLessonPricing?.price > 0 ? matchedLessonPricing.price : 0,
          lessonPracticePriceOverride: isLessonContext && selectedPlan === 'practice_lesson' && matchedLessonPricing?.practicePrice > 0 ? matchedLessonPricing.practicePrice : 0
        })
      : null;

    const liveGroupRatesRow = pe && calcChart
      ? pe.computeCourseRow(
          calcChart,
          calcChart.rows[pe.findCourseRowKey(calcChart.rows, activeCourse)] || {}
        )
      : null;
    const liveHasRates = Boolean(
      liveGroupRatesRow &&
      (liveGroupRatesRow.liveStudent.groupA > 0 || liveGroupRatesRow.liveStudent.groupB > 0 || liveGroupRatesRow.liveStudent.groupC > 0)
    );

    let selectedRequestTitle = `${activeCourse} Full Course`;
    let selectedAmount = coursePriceLabel;
    let selectedLabel = `${activeCourse} Full Course (${coursePriceLabel})`;

    if (selectedPlan === 'per_lesson') {
      selectedRequestTitle = perLessonBaseTitle;
      selectedAmount = activeCalc && activeCalc.totalAmount > 0 ? activeCalc.totalAmountLabel : perLessonPrice;
      selectedLabel = `${perLessonBaseTitle} — Full Access (${selectedAmount})`;
    } else if (selectedPlan === 'practice_lesson') {
      selectedRequestTitle = `${perLessonBaseTitle} (Practice Only)`;
      selectedAmount = activeCalc && activeCalc.totalAmount > 0 ? activeCalc.totalAmountLabel : lessonPracticePriceLabel;
      selectedLabel = `${perLessonBaseTitle} — Practice Only (${selectedAmount})`;
    } else if (selectedPlan === 'practice_course') {
      const selectedPracAmt = activeCalc && activeCalc.totalAmount > 0
        ? activeCalc.totalAmountLabel
        : `${Number(resolveCoursePracticePriceKyat(activeCourse)).toLocaleString('en-US')} Kyat`;
      selectedRequestTitle = `${activeCourse} Course (Practice Only)`;
      selectedAmount = selectedPracAmt;
      selectedLabel = `${activeCourse} Course — Practice Only (${selectedPracAmt})`;
    } else if (selectedPlan === 'live_class') {
      selectedRequestTitle = `${activeCourse} Live Class (${activeCalc?.liveGroupLabel || 'Group A'})`;
      selectedAmount = activeCalc && activeCalc.totalAmount > 0 ? activeCalc.totalAmountLabel : 'Live Rate';
      selectedLabel = `${selectedRequestTitle} (${selectedAmount})`;
    } else if (activeCalc && activeCalc.totalAmount > 0) {
      selectedAmount = activeCalc.totalAmountLabel;
      selectedLabel = `${activeCourse} Full Course${activeCalc.liveIncluded ? ` + Live ${activeCalc.liveGroupTier}` : ''} (${selectedAmount})`;
    }

    subscribeContext.amountLabel = selectedAmount;

    const { contactEmail, contactTelegram, telegramHref } = getSiteContact();
    const channel = subscribeContext.contactChannel === 'email' ? 'email' : 'telegram';
    const defaultHandle =
      channel === 'telegram'
        ? profile?.phoneNumber || ''
        : profile?.email || state?.user?.email || '';
    const prefilledHandle = String(subscribeContext.contactHandle || '').trim() || defaultHandle;
    const prefilledNote = String(subscribeContext.note || '');

    const subject = encodeURIComponent(`JiedeEdu QR Subscription Request: ${selectedLabel}`);
    const body = encodeURIComponent(
      `Hello JiedeEdu Team,\n\nI would like to subscribe to: ${selectedLabel}\nUsername: ${
        profile?.username || ''
      }\nEmail: ${profile?.email || state?.user?.email || ''}\nPhone/Telegram: ${
        profile?.phoneNumber || ''
      }\n\nPlease share the QR code for payment so my access can be activated.\n\nThank you!`
    );
    const mailtoHref = `mailto:${encodeURIComponent(contactEmail)}?subject=${subject}&body=${body}`;

    const alreadyUnlocked = isSignedIn && isTargetAlreadyUnlocked(state, subscribeContext);
    if (alreadyUnlocked) {
      const currentDraft = getKyatUnlockDraft();
      if (
        currentDraft &&
        ((subscribeContext.lessonId &&
          String(currentDraft.lessonId || '').toLowerCase() === String(subscribeContext.lessonId).toLowerCase()) ||
          (!currentDraft.lessonId &&
            normalizeKyatCourseSlug(currentDraft.courseName) === normalizeKyatCourseSlug(activeCourse)))
      ) {
        clearKyatUnlockDraft({ silent: true });
      }
    }

    const matchingPendingReq = getPendingRequestForTarget(
      { lessonId: subscribeContext.lessonId, courseName: activeCourse },
      state
    );
    const pendingReq = matchingPendingReq || (state?.myRequests || []).find((r) => r.status === 'pending');

    return `
      ${
        isLessonContext
          ? `<div class="lp-context-callout">
               <strong>Lesson Access Options:</strong> ${escapeHTML(perLessonBaseTitle)} (${escapeHTML(activeCourse)})
               <span>· ${
                 lessonHasEx
                   ? `Choose Full Access (with Video) or Practice Only (${escapeHTML(lessonPracticePriceLabel)} — Exercises, Writing &amp; Pronunciation).`
                   : `Choose Full Access for this lesson (${escapeHTML(perLessonPrice)}) or the full ${escapeHTML(activeCourse)} course${
                       activeCourseHasEx ? ` (or ${escapeHTML(coursePracticePriceLabel)} Practice-Only for ${escapeHTML(activeCourse)} exercises)` : ''
                     }.`
               }</span>
             </div>`
          : `<div class="lp-context-callout">
               <strong>Course Access:</strong> ${
                 showPracticeCourseCard
                   ? `Choose Full Course Access (Video + Practice) or Practice Only (${escapeHTML(coursePracticePriceLabel)} for ${escapeHTML(practiceDisplayCourse)} Exercises, Writing &amp; Pronunciation without Video).`
                   : `Choose Full Course Access (Video, Writing &amp; Pronunciation) for any course (${escapeHTML(coursesList.join(', '))}).`
               }
             </div>`
      }

      <div class="lp-plan-grid">
        ${
          isLessonContext
            ? `
          <button type="button" class="lp-plan-card ${selectedPlan === 'per_lesson' ? 'is-selected' : ''}" data-select-plan="per_lesson">
            <div class="lp-plan-top">
              <strong>Single Lesson · Full Access</strong>
              <span class="lp-plan-price">${escapeHTML(perLessonPrice)}</span>
            </div>
            <p>${escapeHTML(perLessonBaseTitle)} · Video Lesson, ${lessonHasEx ? 'Exercises, ' : ''}Writing &amp; Pronunciation.</p>
          </button>

          ${
            lessonHasEx
              ? `<button type="button" class="lp-plan-card ${selectedPlan === 'practice_lesson' ? 'is-selected' : ''}" data-select-plan="practice_lesson">
                   <div class="lp-plan-top">
                     <strong>Single Lesson · Practice Only</strong>
                     <span class="lp-plan-price">${escapeHTML(lessonPracticePriceLabel)}</span>
                   </div>
                   <p>${escapeHTML(perLessonBaseTitle)} · <strong>Exercises, Writing &amp; Pronunciation only</strong> (No Video).</p>
                 </button>`
              : ''
          }
        `
            : ''
        }

        <div class="lp-plan-card ${selectedPlan === 'course' ? 'is-selected' : ''}" data-select-plan="course" role="button" tabindex="0">
          <div class="lp-plan-top">
            <strong>Full Course (${escapeHTML(activeCourse)})</strong>
            <span class="lp-plan-price">${escapeHTML(coursePriceLabel)}</span>
          </div>
          <p>Video + ${activeCourseHasEx ? 'Exercises + ' : ''}Writing + Pronunciation for all lessons in <strong>${escapeHTML(activeCourse)}</strong>.</p>
          <div style="margin-top: 8px;">
            <label for="lpSubCourseSelect" style="display:block; font-size:0.78rem; font-weight:700; margin-bottom:4px;">Select Course</label>
            <select id="lpSubCourseSelect" data-sub-course-select="course" class="lp-inline-select" style="width:100%;">
              ${coursesList
                .map((c) => {
                  const cp = resolveCoursePriceKyat(c);
                  return `<option value="${escapeHTML(c)}" ${c === activeCourse ? 'selected' : ''}>${escapeHTML(c)} — ${Number(cp).toLocaleString('en-US')} Kyat</option>`;
                })
                .join('')}
            </select>
          </div>
        </div>

        ${
          showPracticeCourseCard
            ? `<div class="lp-plan-card ${selectedPlan === 'practice_course' ? 'is-selected' : ''}" data-select-plan="practice_course" role="button" tabindex="0">
                 <div class="lp-plan-top">
                   <strong>Course · Practice Only (${escapeHTML(practiceDisplayCourse)})</strong>
                   <span class="lp-plan-price">${escapeHTML(coursePracticePriceLabel)}</span>
                 </div>
                 <p><strong>Exercises, Writing &amp; Pronunciation only</strong> (No Video) for all lessons in <strong>${escapeHTML(practiceDisplayCourse)}</strong>.</p>
                 <div style="margin-top: 8px;">
                   <label for="lpSubPracticeCourseSelect" style="display:block; font-size:0.78rem; font-weight:700; margin-bottom:4px;">Select Practice Course</label>
                   <select id="lpSubPracticeCourseSelect" data-sub-course-select="practice_course" class="lp-inline-select" style="width:100%;">
                     ${practiceEligibleCourses
                       .map((c) => {
                         const cpPrac = `${Number(resolveCoursePracticePriceKyat(c)).toLocaleString('en-US')} Kyat`;
                         return `<option value="${escapeHTML(c)}" ${c === practiceDisplayCourse ? 'selected' : ''}>${escapeHTML(c)} — ${escapeHTML(cpPrac)}</option>`;
                       })
                       .join('')}
                   </select>
                 </div>
               </div>`
            : ''
        }

        ${
          liveHasRates
            ? `<button type="button" class="lp-plan-card ${selectedPlan === 'live_class' ? 'is-selected' : ''}" data-select-plan="live_class">
                 <div class="lp-plan-top">
                   <strong>Live Group Class (${escapeHTML(activeCourse)})</strong>
                   <span class="lp-plan-price">${Number(liveGroupRatesRow.liveStudent.groupC || liveGroupRatesRow.liveStudent.groupA).toLocaleString('en-US')}+ / mo</span>
                 </div>
                 <p>Scheduled live teacher classes · ${liveGroupRatesRow.billingMonths} months · Groups A (4–6), B (7–8), C (9–10).</p>
               </button>`
            : ''
        }
      </div>

      ${
        pe && activeCalc
          ? `
        <div class="lp-calc-panel">
          ${
            selectedPlan !== 'live_class'
              ? `
            <div class="lp-calc-row-block">
              <div class="lp-calc-heading">Have a Friend or Family Voucher Code?</div>
              <div class="lp-voucher-bar">
                <input
                  type="text"
                  id="lpSubVoucherInput"
                  class="lp-voucher-input"
                  maxlength="40"
                  placeholder="Enter voucher code (e.g. FRIEND10)"
                  value="${escapeHTML(subscribeContext.appliedVoucher ? subscribeContext.appliedVoucher.code : subscribeContext.voucherInput || '')}"
                  ${subscribeContext.appliedVoucher ? 'disabled' : ''}
                />
                ${
                  subscribeContext.appliedVoucher
                    ? `<button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpRemoveVoucherBtn">Remove</button>`
                    : `<button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpApplyVoucherBtn" ${subscribeContext.voucherChecking ? 'disabled' : ''}>${subscribeContext.voucherChecking ? 'Checking…' : 'Apply'}</button>`
                }
              </div>
              ${
                subscribeContext.appliedVoucher
                  ? `<div class="lp-voucher-msg is-ok">Applied <strong>${escapeHTML(subscribeContext.appliedVoucher.code)}</strong> · ${escapeHTML(subscribeContext.appliedVoucher.discountType === 'family' ? 'Family' : 'Friend')} ${Number(subscribeContext.appliedVoucher.discountPct)}% off Original amount</div>`
                  : subscribeContext.voucherError
                  ? `<div class="lp-voucher-msg is-err">${escapeHTML(subscribeContext.voucherError)}</div>`
                  : `<div class="lp-voucher-hint">Voucher discounts replace the Normal course rate and apply directly to the Original (0%) base amount.</div>`
              }
            </div>
          `
              : ''
          }

          ${
            liveHasRates
              ? `
            <div class="lp-calc-row-block">
              ${
                selectedPlan !== 'live_class'
                  ? `<label class="lp-live-toggle-label">
                       <input type="checkbox" id="lpSubIncludeLiveChk" ${subscribeContext.includeLiveClass ? 'checked' : ''} />
                       <span>Add Live Group Class with a Teacher (${liveGroupRatesRow.billingMonths} months)</span>
                     </label>`
                  : `<div class="lp-calc-heading">Select Preferred Live Class Group Size</div>`
              }
              ${
                selectedPlan === 'live_class' || subscribeContext.includeLiveClass
                  ? `<div class="lp-tier-grid" role="radiogroup" aria-label="Live class group tier">
                       ${[
                         ['A', 'Group A · 4–6 people', liveGroupRatesRow.liveStudent.groupA],
                         ['B', 'Group B · 7–8 people', liveGroupRatesRow.liveStudent.groupB],
                         ['C', 'Group C · 9–10 people', liveGroupRatesRow.liveStudent.groupC]
                       ]
                         .map(([tier, label, monthly]) => {
                           const activeTier = (subscribeContext.liveGroupTier || 'A') === tier;
                           return `<button type="button" class="lp-tier-btn ${activeTier ? 'is-selected' : ''}" data-select-live-tier="${tier}">
                                     <strong>${escapeHTML(label)}</strong>
                                     <span>${Number(monthly).toLocaleString('en-US')} Kyat / mo</span>
                                   </button>`;
                         })
                         .join('')}
                     </div>`
                  : ''
              }
            </div>
          `
              : ''
          }

          <div class="lp-calc-summary">
            ${
              selectedPlan !== 'live_class'
                ? `<div class="lp-calc-line">
                     <span>Original Amount (0%)</span>
                     <span class="lp-tabular">${Number(activeCalc.tuitionOriginal).toLocaleString('en-US')} Kyat</span>
                   </div>
                   <div class="lp-calc-line ${activeCalc.tuitionSavings > 0 ? 'is-savings' : ''}">
                     <span>${escapeHTML(activeCalc.discountLabel)}</span>
                     <span class="lp-tabular">${activeCalc.tuitionSavings > 0 ? `−${Number(activeCalc.tuitionSavings).toLocaleString('en-US')} Kyat` : '0 Kyat'}</span>
                   </div>`
                : ''
            }
            ${
              activeCalc.liveIncluded
                ? `<div class="lp-calc-line">
                     <span>Live Class · ${escapeHTML(activeCalc.liveGroupLabel)} (${Number(activeCalc.liveMonthlyFee).toLocaleString('en-US')} × ${activeCalc.liveMonths} mo)</span>
                     <span class="lp-tabular">${Number(activeCalc.liveTotalFee).toLocaleString('en-US')} Kyat</span>
                   </div>`
                : ''
            }
            <div class="lp-calc-line is-total">
              <strong>Estimated Total</strong>
              <strong class="lp-tabular">${escapeHTML(activeCalc.totalAmountLabel)}</strong>
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        !isSignedIn
          ? `
        <div class="lp-qr-box">
          <h3>Step 2: Sign In to Request QR Payment</h3>
          <p class="lp-muted">Please sign in or register first so we can link your QR payment and activate your lesson or course access. Your selected plan (${escapeHTML(selectedAmount)}) is saved automatically.</p>
          <div class="lp-btn-row">
            <button type="button" class="lp-btn lp-btn-primary" id="lpSubGoSignInBtn">Sign In</button>
            <button type="button" class="lp-btn lp-btn-secondary" id="lpSubGoRegisterBtn">Create Account</button>
          </div>
        </div>
      `
          : alreadyUnlocked
          ? `
        <div class="lp-unlocked-notice-box" id="lpSubAlreadyUnlockedBox">
          <h3>✓ Already Unlocked on Your Account</h3>
          <p class="lp-muted">
            Your access to <strong>${escapeHTML(selectedRequestTitle)}</strong> is active and synced across devices. You can jump straight into your lesson now.
          </p>
          <div class="lp-btn-row">
            <button type="button" class="lp-btn lp-btn-primary" id="lpSubOpenUnlockedBtn">
              ${subscribeContext.lessonId ? 'Open Lesson Now →' : `Open ${escapeHTML(activeCourse)} Lessons →`}
            </button>
          </div>
        </div>
      `
          : `
        <div class="lp-qr-box">
          <h3>Request QR Code via Email or Telegram</h3>
          <p class="lp-muted">
            Selected: <strong>${escapeHTML(selectedLabel)}</strong> · Contact us via Email or Telegram to receive our payment QR code. After payment is confirmed, access unlocks automatically on your profile.
          </p>

          <div class="lp-contact-cards">
            <div class="lp-contact-card">
              <span class="lp-contact-kicker">Email</span>
              <strong>${escapeHTML(contactEmail)}</strong>
              <div class="lp-contact-actions">
                <a class="lp-link-btn" href="${mailtoHref}">Open Email App</a>
                <button type="button" class="lp-link-btn" data-copy-text="${escapeHTML(contactEmail)}">Copy Email</button>
              </div>
            </div>
            <div class="lp-contact-card">
              <span class="lp-contact-kicker">Telegram (Myanmar)</span>
              <strong>${escapeHTML(contactTelegram)}</strong>
              <div class="lp-contact-actions">
                <a class="lp-link-btn" href="${escapeHTML(telegramHref)}" target="_blank" rel="noopener">Chat on Telegram</a>
                <button type="button" class="lp-link-btn" data-copy-text="${escapeHTML(contactTelegram)}">Copy Number</button>
              </div>
            </div>
          </div>

          <form id="lpSubscribeRequestForm" class="lp-form" style="margin-top: 14px;">
            <div class="lp-form-grid-2">
              <div class="lp-field">
                <label for="lpSubChannel">Preferred QR Contact Channel</label>
                <select id="lpSubChannel">
                  <option value="telegram" ${channel === 'telegram' ? 'selected' : ''}>Telegram (${escapeHTML(contactTelegram)})</option>
                  <option value="email" ${channel === 'email' ? 'selected' : ''}>Email (${escapeHTML(contactEmail)})</option>
                </select>
              </div>
              <div class="lp-field">
                <label for="lpSubHandle">Your ${channel === 'telegram' ? 'Telegram / Phone Number' : 'Email Address'} *</label>
                <input type="text" id="lpSubHandle" maxlength="80" value="${escapeHTML(prefilledHandle)}" placeholder="${
                  channel === 'telegram' ? '+95 9 xxx xxx xxx' : 'you@example.com'
                }" required />
              </div>
            </div>

            <div class="lp-field">
              <label for="lpSubNote">Message or Payment Reference (Optional)</label>
              <input type="text" id="lpSubNote" maxlength="400" value="${escapeHTML(prefilledNote)}" placeholder="e.g. Sent message on Telegram — please share KBZPay/WavePay QR" />
            </div>

            <button type="submit" class="lp-btn lp-btn-primary lp-btn-full" id="lpSubmitSubReqBtn">
              ${matchingPendingReq ? 'Submit Updated Request' : 'Submit Subscription Request'}
            </button>
          </form>

          ${
            pendingReq
              ? (() => {
                  const isUnsentLocal = Boolean(pendingReq._pendingServerSync && pendingReq.deliveredVia !== 'firestore');
                  const pendingDetail = pendingReq.errorDetail ? ` (${escapeHTML(pendingReq.errorDetail)})` : '';
                  const deliveryNote =
                    pendingReq.deliveredVia === 'firestore'
                      ? ' Sent to Admin via Firebase Cloud. Waiting for verification.'
                      : isUnsentLocal
                      ? ` Not synced yet${pendingDetail}. Click Retry below to send now.`
                      : ' Sent to Admin &amp; synced across cloud platforms.';
                  return `<div class="lp-pending-banner" id="lpPendingReqBanner">
                   <div>
                     <strong>Pending Request:</strong> ${escapeHTML(pendingReq.lessonTitle)} (${escapeHTML(
                    pendingReq.amountLabel
                  )}) via ${escapeHTML(String(pendingReq.contactChannel || 'telegram').toUpperCase())}. Waiting for admin QR payment verification.${deliveryNote}
                   </div>
                   <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap;">
                     <button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpSubRefreshAccessBtn">Check Approval Status</button>
                     ${
                       isUnsentLocal
                         ? `<button type="button" class="lp-btn lp-btn-primary lp-btn-sm" id="lpSubRetrySyncBtn">↻ Retry</button>`
                         : ''
                     }
                   </div>
                 </div>`;
                })()
              : ''
          }
        </div>
      `
      }
    `;
  }

  function renderProfileTab(state) {
    const api = getAuthApi();
    const user = state.user;
    const profile = state.profile;
    const todayIso = new Date().toISOString().slice(0, 10);
    const age = profile?.dob && api ? api.calculateAge(profile.dob) : null;
    const mustChangePw = Boolean(profile?.mustChangePassword || user?.mustChangePassword);

    const myRequests = (state.myRequests || []).filter((r) => state.isAdmin || String(r?.status || '').toLowerCase() !== 'rejected');
    const pendingReq = getActivePendingRequestsList(state)[0] || null;

    const ent = getValidatedEntitlements(state, profile);
    const unlockedCourses = ent.unlockedCourses;
    const practiceCourses = ent.practiceCourses;
    const unlockedLessons = ent.unlockedLessons;
    const practiceLessons = ent.practiceLessons;
    const unlockedLessonLabels = unlockedLessons.map(formatLessonLabelUI);
    const practiceLessonLabels = practiceLessons.map(formatLessonLabelUI);

    let membershipHeadline = 'Free Learner Plan';
    let membershipSub = 'Access free starter lessons. Subscribe to individual lessons, courses, or Practice-Only tiers anytime.';
    let membershipTone = 'free';

    const isTeacherAccount = Boolean(
      state.isTeacher || state.user?.role === 'teacher' || profile?.role === 'teacher'
    );

    if (state.isAdmin) {
      membershipHeadline = 'Administrator · Full Access';
      membershipSub = 'You have full access to all courses, lessons, Teacher Presentation Studio, pricing settings, and member approvals.';
      membershipTone = 'active';
    } else if (ent.isMembershipExpired) {
      membershipTone = 'expired';
      membershipHeadline = 'Membership Inactive (Expired)';
      membershipSub = profile?.membershipExpiresAt
        ? `Your subscription expired on ${profile.membershipExpiresAt}. Renew a Lesson, Practice-Only, or Full Course pass to restore paid access.`
        : 'Your subscription has expired. Renew a Lesson, Practice-Only, or Full Course pass to restore paid access.';
    } else if (isTeacherAccount && !unlockedCourses.length && !unlockedLessons.length && !ent.isGracePeriod) {
      membershipHeadline = 'Teacher · Presentation Studio Access';
      membershipSub = 'Create HSK-Basic / HSK01-HSK06 or custom Mandarin slides, present fullscreen, and save live pen & typed notes.';
      membershipTone = 'active';
    } else if (unlockedCourses.length > 0 && (profile?.membershipPlan !== 'practice_course' || practiceCourses.length === 0)) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = `${ent.isGracePeriod ? 'Grace Period · ' : 'Active '}Course Access · ${unlockedCourses.join(', ')}`;
      membershipSub = `All lessons inside ${unlockedCourses.join(', ')} remain unlocked (Video + Practice).`;
    } else if (practiceCourses.length > 0) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = `${ent.isGracePeriod ? 'Grace Period · ' : ''}Practice-Only Course · ${practiceCourses.join(', ')}`;
      membershipSub = `Exercises, Writing & Pronunciation unlocked for ${practiceCourses.join(', ')} (No Video). Upgrade anytime for Video Lessons.`;
    } else if (unlockedLessons.length > 0) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = `${ent.isGracePeriod ? 'Grace Period · ' : 'Active · '}${unlockedLessons.length} Lesson${unlockedLessons.length > 1 ? 's' : ''} Unlocked`;
      membershipSub = `Unlocked Lessons: ${unlockedLessonLabels.join(', ')}`;
    } else if (practiceLessons.length > 0) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = `${ent.isGracePeriod ? 'Grace Period · ' : ''}Practice-Only · ${practiceLessons.length} Lesson${practiceLessons.length > 1 ? 's' : ''} Unlocked`;
      membershipSub = `Exercises, Writing & Pronunciation unlocked (No Video) for: ${practiceLessonLabels.join(', ')}`;
    } else if (ent.hasTimePass) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = ent.isGracePeriod ? 'Grace Period · All-Access Pass Ending Soon' : 'Active All-Access Pass';
      membershipSub = profile?.membershipExpiresAt
        ? `All curriculum lessons unlocked through ${profile.membershipExpiresAt}.`
        : 'All curriculum lessons unlocked.';
    } else if (ent.isGracePeriod) {
      membershipTone = 'grace';
      membershipHeadline = 'Membership Ending Soon (Grace Period)';
      membershipSub = profile?.membershipExpiresAt
        ? `Your membership expires on ${profile.membershipExpiresAt}. Please renew soon to keep access uninterrupted.`
        : 'Your membership is ending soon. Please renew soon to avoid interruption.';
    } else if (pendingReq) {
      membershipTone = 'pending';
      membershipHeadline = `Pending QR Verification · ${pendingReq.lessonTitle}`;
      membershipSub = `Requested ${pendingReq.amountLabel} via ${pendingReq.contactChannel.toUpperCase()}. Waiting for admin confirmation.`;
    }

    const canUpgradeMore =
      !state.isAdmin &&
      (membershipTone !== 'active' ||
        (unlockedCourses.length === 0 && !ent.hasTimePass) ||
        practiceCourses.length > 0 ||
        practiceLessons.length > 0);

    const graceDaysNote =
      typeof ent.daysRemaining === 'number'
        ? ent.daysRemaining === 0
          ? 'Expires today'
          : `Ends in ${ent.daysRemaining} day${ent.daysRemaining === 1 ? '' : 's'}`
        : 'Ending soon';

    return `
      ${
        mustChangePw
          ? `<div class="lp-context-callout" role="status">
               <strong>Temporary Password Active:</strong> You signed in with a temporary password. Please set your own new password below.
             </div>`
          : ''
      }
      ${
        !state.isAdmin && ent.isGracePeriod
          ? `<div class="lp-grace-renewal-banner" role="alert">
               <div class="lp-grace-renewal-copy">
                 <strong>Grace Period Renewal Notice (${escapeHTML(graceDaysNote)})</strong>
                 <span>Your unlocked lessons and courses remain accessible${
                   profile?.membershipExpiresAt ? ` through ${escapeHTML(profile.membershipExpiresAt)}` : ''
                 }. Please renew soon so your access continues uninterrupted.</span>
               </div>
               <button type="button" class="lp-btn lp-btn-primary lp-btn-sm" id="lpRenewFromGraceBtn">Renew Membership</button>
             </div>`
          : ''
      }
      <div class="lp-membership-card lp-membership-${membershipTone}">
        <div class="lp-membership-row">
          <div>
            <span class="lp-membership-kicker">Membership Status</span>
            <h3>${escapeHTML(membershipHeadline)}</h3>
            <p>${escapeHTML(membershipSub)}</p>
          </div>
          <div class="lp-membership-actions" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            ${
              (() => {
                const portalRestricted = Boolean(
                  (window.LinguaBackend && typeof window.LinguaBackend.isMobilePortalRestricted === 'function' && window.LinguaBackend.isMobilePortalRestricted()) ||
                  window.__JIEDE_MOBILE_APP__ === true ||
                  window.location.protocol === 'capacitor:' ||
                  window.location.protocol === 'ionic:' ||
                  (typeof window.innerWidth === 'number' && window.innerWidth <= 768)
                );
                if (state.isAdmin) {
                  return portalRestricted
                    ? `<button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpProfileRefreshAccessBtn">Check Access / Refresh</button>`
                    : `<a href="admin.html" class="lp-btn lp-btn-primary lp-btn-sm" data-desktop-portal-only="true">Open Admin CMS Portal →</a><a href="teacher.html" class="lp-btn lp-btn-secondary lp-btn-sm" data-desktop-portal-only="true">Teacher Portal →</a>`;
                }
                if (isTeacherAccount) {
                  return `${
                    portalRestricted
                      ? ''
                      : `<a href="teacher.html" class="lp-btn lp-btn-primary lp-btn-sm" data-desktop-portal-only="true">Open Teacher Portal →</a>`
                  }${
                    canUpgradeMore
                      ? `<button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpOpenPlansFromProfileBtn">${ent.isGracePeriod || ent.isMembershipExpired ? 'Renew / Subscribe' : 'Upgrade / Subscribe'}</button>`
                      : ''
                  }`;
                }
                return `${
                  canUpgradeMore
                    ? `<button type="button" class="lp-btn lp-btn-primary lp-btn-sm" id="lpOpenPlansFromProfileBtn">${ent.isGracePeriod || ent.isMembershipExpired ? 'Renew / Subscribe' : 'Upgrade / Subscribe'}</button>`
                    : ''
                }<button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpProfileRefreshAccessBtn">Check Access / Refresh</button>`;
              })()
            }
          </div>
        </div>
        ${
          unlockedLessons.length > 0 && unlockedCourses.length > 0 && !ent.isMembershipExpired
            ? `<div class="lp-membership-extra">Full Lesson Passes: ${escapeHTML(unlockedLessonLabels.join(', '))}</div>`
            : ''
        }
        ${
          practiceCourses.length > 0 && unlockedCourses.length > 0 && !ent.isMembershipExpired
            ? `<div class="lp-membership-extra">Practice-Only Courses (No Video): ${escapeHTML(practiceCourses.join(', '))}</div>`
            : ''
        }
        ${
          practiceLessons.length > 0 && (unlockedLessons.length > 0 || unlockedCourses.length > 0 || practiceCourses.length > 0) && !ent.isMembershipExpired
            ? `<div class="lp-membership-extra">Practice-Only Lessons (No Video): ${escapeHTML(practiceLessonLabels.join(', '))}</div>`
            : ''
        }
      </div>

      <form id="lpProfileForm" class="lp-form" style="margin-top:18px;">
        <div class="lp-form-grid-2">
          <div class="lp-field">
            <label for="lpProfUsername">User Name *</label>
            <input type="text" id="lpProfUsername" maxlength="60" value="${escapeHTML(
              profile?.username || user.displayName || ''
            )}" required />
          </div>
          <div class="lp-field">
            <label for="lpProfEmail">Email Address</label>
            <input type="email" id="lpProfEmail" value="${escapeHTML(profile?.email || user.email || '')}" disabled />
          </div>
        </div>

        <div class="lp-form-grid-2">
          <div class="lp-field">
            <label for="lpProfPhone">Phone / Telegram Number</label>
            <input type="tel" id="lpProfPhone" maxlength="32" value="${escapeHTML(
              profile?.phoneNumber || ''
            )}" placeholder="+95 9 xxx xxx xxx" />
          </div>
          <div class="lp-field">
            <div class="lp-field-label-row">
              <label for="lpProfDob">Date of Birth</label>
              <span class="lp-age-readout" id="lpProfAgePreview">Age: ${age !== null ? `${age} yrs` : '--'}</span>
            </div>
            <input type="date" id="lpProfDob" max="${todayIso}" value="${escapeHTML(profile?.dob || '')}" />
          </div>
        </div>

        <div class="lp-btn-row-between">
          <span></span>
          <button type="submit" class="lp-btn lp-btn-primary" id="lpSaveProfileBtn">Save Profile</button>
        </div>
      </form>

      <div class="lp-providers-box">
        <div class="lp-providers-header">
          <strong>Change Password</strong>
          <span>Update your sign-in password anytime (minimum 6 characters).</span>
        </div>
        <form id="lpChangePasswordForm" class="lp-form" style="margin-top:8px;">
          <div class="lp-field">
            <label for="lpCurrentPassword">Current Password *</label>
            <input type="password" id="lpCurrentPassword" autocomplete="current-password" placeholder="Enter current or temporary password" required />
          </div>
          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpNewPassword">New Password *</label>
              <input type="password" id="lpNewPassword" minlength="6" autocomplete="new-password" placeholder="Min. 6 characters" required />
            </div>
            <div class="lp-field">
              <label for="lpConfirmNewPassword">Confirm New Password *</label>
              <input type="password" id="lpConfirmNewPassword" minlength="6" autocomplete="new-password" placeholder="Repeat new password" required />
            </div>
          </div>
          <div class="lp-btn-row-between">
            <span></span>
            <button type="submit" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpChangePasswordBtn">Update Password</button>
          </div>
        </form>
      </div>

      ${
        myRequests.length > 0
          ? `
        <div class="lp-history-box">
          <strong>Your Subscription Requests</strong>
          <div class="lp-request-list">
            ${myRequests
              .map((req) => {
                const isUnsentLocal = Boolean(req._pendingServerSync && req.deliveredVia !== 'firestore');
                const syncBadge =
                  req.deliveredVia === 'firestore'
                    ? ' · Sent to Admin (Firebase Cloud)'
                    : isUnsentLocal
                    ? ' · Not sent yet (Offline)'
                    : ' · Sent to Admin';
                return `
              <div class="lp-request-item">
                <div>
                  <div class="lp-request-title">${escapeHTML(req.lessonTitle)} · ${escapeHTML(req.amountLabel)}</div>
                  <div class="lp-request-meta">
                    Via ${escapeHTML(req.contactChannel.toUpperCase())} (${escapeHTML(req.contactHandle)})${syncBadge}
                    ${req.adminNote ? ` · Note: ${escapeHTML(req.adminNote)}` : ''}
                  </div>
                </div>
                <div class="lp-request-right">
                  <span class="lp-status-text lp-status-${escapeHTML(req.status)}">${escapeHTML(
                  req.status.toUpperCase()
                )}</span>
                  ${
                    req.status === 'pending' && isUnsentLocal
                      ? `<button type="button" class="lp-link-btn" data-retry-sync-req="${escapeHTML(
                          req.requestId
                        )}">Retry</button>`
                      : ''
                  }
                  ${
                    req.status === 'pending'
                      ? `<button type="button" class="lp-link-btn" data-cancel-req="${escapeHTML(
                          req.requestId
                        )}">Cancel</button>`
                      : ''
                  }
                </div>
              </div>
            `;
              })
              .join('')}
          </div>
        </div>
      `
          : ''
      }

      <div class="lp-account-footer">
        <button type="button" class="lp-btn lp-btn-secondary" id="lpLogoutBtn">Sign Out</button>
      </div>
    `;
  }

  function renderAdminTab(state) {
    const api = getAuthApi();
    const requests = state.allRequests || [];
    const pendingReqs = requests.filter((r) => r.status === 'pending');
    const pastReqs = requests.filter((r) => r.status !== 'pending');
    const users = state.allUsers || [];

    return `
      <div class="lp-admin-toolbar">
        <div>
          <strong>Full Site &amp; Content Backend CMS</strong>
          <p class="lp-muted">Manage Stories, Short Reels, Adult/Kids Lessons, Excel Exercises, Wordwall Games, Homepage Text &amp; Contact Us, and User Memberships.</p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <a href="admin.html" class="lp-btn lp-btn-primary lp-btn-sm">Open Admin Portal →</a>
          <button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpAdminOpenPricingBtn">
            Lesson Pricing
          </button>
        </div>
      </div>

      <div class="lp-admin-section">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
          <h3 style="margin:0;">Pending QR Payment Requests (${pendingReqs.length})</h3>
          <button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" id="lpAdminPullQueueBtn">Pull Cloud Queue</button>
        </div>
        ${
          pendingReqs.length === 0
            ? `<p class="lp-muted">No pending subscription requests right now.</p>`
            : `<div class="lp-request-list">
                ${pendingReqs
                  .map((r) => {
                    const viaTag =
                      r.deliveredVia === 'firestore'
                        ? 'Cloud Queue (No-VPN)'
                        : r.deliveredVia === 'local' || r._pendingServerSync
                        ? 'Local / Imported Code'
                        : 'GitHub & Excel';
                    return `
                  <div class="lp-admin-req-card">
                    <div class="lp-admin-req-info">
                      <strong>${escapeHTML(r.username || r.userEmail)}</strong>
                      <span>${escapeHTML(r.userEmail)}${r.userPhone ? ` · ${escapeHTML(r.userPhone)}` : ''} · <em>${viaTag}</em></span>
                      <div class="lp-admin-req-plan">
                        Plan: <strong>${escapeHTML(r.lessonTitle)}</strong> (${escapeHTML(r.amountLabel)}) · Contact via ${escapeHTML(
                      r.contactChannel.toUpperCase()
                    )}: ${escapeHTML(r.contactHandle)}
                      </div>
                      ${r.note ? `<div class="lp-admin-req-note">"${escapeHTML(r.note)}"</div>` : ''}
                    </div>
                    <div class="lp-admin-req-actions">
                      <button type="button" class="lp-btn lp-btn-primary lp-btn-sm" data-approve-req="${escapeHTML(
                        r.requestId
                      )}">Approve &amp; Activate</button>
                      <button type="button" class="lp-btn lp-btn-secondary lp-btn-sm" data-reject-req="${escapeHTML(
                        r.requestId
                      )}">Reject</button>
                    </div>
                  </div>
                `;
                  })
                  .join('')}
              </div>`
        }
      </div>

      <div class="lp-admin-section">
        <div class="lp-admin-section-head">
          <h3>Registered Users &amp; Membership Status (${users.length})</h3>
          <a class="lp-btn lp-btn-secondary lp-btn-sm" href="admin.html#users">Manage in Admin Portal</a>
        </div>
        ${
          users.length === 0
            ? `<p class="lp-muted">No user profiles loaded yet.</p>`
            : `<div class="lp-users-list">
                ${users
                  .map((u) => {
                    const uAge = api && u.dob ? api.calculateAge(u.dob) : null;
                    const uEmailLower = String(u.email || '').trim().toLowerCase();
                    const uRole = u.role === 'admin' || uEmailLower === 'syndkyaw@gmail.com' ? 'admin' : u.role === 'teacher' ? 'teacher' : 'student';
                    const uRoleLabel = uRole === 'admin' ? 'Admin' : uRole === 'teacher' ? 'Teacher' : 'Student';
                    const uAccStatus = String(u.accountStatus || 'active').trim().toLowerCase() === 'inactive' && uEmailLower !== 'syndkyaw@gmail.com' ? 'inactive' : 'active';
                    const uLife = api && typeof api.evaluateMembershipLifecycle === 'function'
                      ? api.evaluateMembershipLifecycle(u.membershipStatus, u.membershipExpiresAt)
                      : { status: String(u.membershipStatus || 'free').replace('expired', 'inactive') };
                    const uMem = uLife.status || 'free';
                    const uMemLabel =
                      uMem === 'active'
                        ? 'Active'
                        : uMem === 'pending'
                        ? 'Pending'
                        : uMem === 'grace_period'
                        ? 'Grace Period'
                        : uMem === 'inactive'
                        ? 'Inactive (Expired)'
                        : 'Free';
                    const uPlanLabel = String(u.membershipPlan || 'none').trim() || 'none';
                    const unlockedCoursesCount = Array.isArray(u.subscribedCourses) ? u.subscribedCourses.length : 0;
                    const unlockedLessonsCount = Array.isArray(u.subscribedLessonIds) ? u.subscribedLessonIds.length : 0;
                    const pracCoursesCount = Array.isArray(u.practiceCourses) ? u.practiceCourses.length : 0;
                    const pracLessonsCount = Array.isArray(u.practiceLessonIds) ? u.practiceLessonIds.length : 0;
                    return `
                    <div class="lp-admin-user-row" data-admin-uid="${escapeHTML(u.uid)}">
                      <div class="lp-admin-user-meta">
                        <div class="lp-admin-user-name-row">
                          <strong>${escapeHTML(u.username || 'Learner')}${uAccStatus === 'inactive' ? ' (Inactive)' : ''}</strong>
                          <span class="lp-role-inline is-role-${escapeHTML(uRole)}">${escapeHTML(uRoleLabel)}</span>
                        </div>
                        <span>${escapeHTML(u.email)} · ${escapeHTML(u.phoneNumber || 'No phone')}${
                      u.dob ? ` · DOB ${escapeHTML(u.dob)}${uAge !== null ? ` (${uAge} yrs)` : ''}` : ''
                    }</span>
                      </div>
                      <div class="lp-admin-readonly-badges">
                        <span class="lp-readonly-pill is-acc-${escapeHTML(uAccStatus)}">${uAccStatus === 'inactive' ? 'User: Inactive' : 'User: Active'}</span>
                        <span class="lp-readonly-pill is-mem-${escapeHTML(uMem)}">Membership: ${escapeHTML(uMemLabel)}</span>
                        <span class="lp-readonly-pill">Plan: ${escapeHTML(uPlanLabel)}</span>
                        <span class="lp-readonly-pill">Expiry: ${escapeHTML(u.membershipExpiresAt || '—')}</span>
                        <span class="lp-readonly-pill">Full C(${unlockedCoursesCount}) L(${unlockedLessonsCount}) · Prac C(${pracCoursesCount}) L(${pracLessonsCount})</span>
                      </div>
                    </div>
                  `;
                  })
                  .join('')}
              </div>`
        }
      </div>

      ${
        pastReqs.length > 0
          ? `
        <div class="lp-admin-section">
          <h3>Processed Requests (${pastReqs.length})</h3>
          <div class="lp-request-list">
            ${pastReqs
              .slice(0, 10)
              .map(
                (r) => `
              <div class="lp-request-item">
                <div>
                  <div class="lp-request-title">${escapeHTML(r.username || r.userEmail)} · ${escapeHTML(r.lessonTitle)}</div>
                  <div class="lp-request-meta">${escapeHTML(r.amountLabel)} · ${escapeHTML(r.adminNote || '')}</div>
                </div>
                <span class="lp-status-text lp-status-${escapeHTML(r.status)}">${escapeHTML(r.status.toUpperCase())}</span>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `
          : ''
      }
    `;
  }

  function renderAccountView(state) {
    return `
      <div class="lp-modal-header">
        <div>
          <span class="lp-modal-eyebrow">My JiedeEdu Account</span>
          <h2 id="lpAuthModalTitle">${escapeHTML(state.profile?.username || state.user?.displayName || 'Learner Profile')}</h2>
        </div>
        <button type="button" class="lp-modal-close" id="lpCloseAuthModalBtn" aria-label="Close modal">✕</button>
      </div>

      <div class="lp-tabs-bar" role="tablist">
        <button type="button" class="lp-tab-btn ${accountTab === 'profile' ? 'active' : ''}" data-account-tab="profile">Profile &amp; Membership</button>
        <button type="button" class="lp-tab-btn ${accountTab === 'plans' ? 'active' : ''}" data-account-tab="plans">Subscribe &amp; QR</button>
        ${
          state.isAdmin
            ? `<button type="button" class="lp-tab-btn ${accountTab === 'admin' ? 'active' : ''}" data-account-tab="admin">Admin Approvals${
                (state.allRequests || []).filter((r) => r.status === 'pending').length > 0
                  ? ` (${(state.allRequests || []).filter((r) => r.status === 'pending').length})`
                  : ''
              }</button>`
            : ''
        }
      </div>

      ${renderFeedbackHTML()}

      ${
        accountTab === 'profile'
          ? renderProfileTab(state)
          : accountTab === 'plans'
          ? renderPlanSelectionAndQrStep(state)
          : renderAdminTab(state)
      }
    `;
  }

  function renderSubscribeView(state) {
    return `
      <div class="lp-modal-header">
        <div>
          <span class="lp-modal-eyebrow">Membership &amp; Lesson Access</span>
          <h2 id="lpAuthModalTitle">Subscribe to Paid Lessons</h2>
        </div>
        <button type="button" class="lp-modal-close" id="lpCloseAuthModalBtn" aria-label="Close modal">✕</button>
      </div>

      ${renderFeedbackHTML()}

      ${renderPlanSelectionAndQrStep(state)}
    `;
  }

  function renderModal() {
    if (modalMode === 'closed') {
      if (isAccountPageMounted()) {
        renderAccountPage();
      }
      return;
    }
    const backdrop = ensureModalRoot();
    const api = getAuthApi();
    const state = api ? api.getState() : { ready: false, user: null, profile: null, myRequests: [], allRequests: [], allUsers: [] };

    if (modalMode === 'account' && state.user) {
      closeModal();
      navigateToAccountPage(accountTab || 'profile');
      return;
    }

    let inner = '';
    let isFullscreen = false;
    if (modalMode === 'registering') {
      isFullscreen = true;
      inner = renderRegisteringView(state);
    } else if (modalMode === 'subscribe') {
      inner = renderSubscribeView(state);
    } else {
      modalMode = 'auth';
      inner = renderAuthView(state);
    }

    backdrop.classList.toggle('is-fullscreen', isFullscreen);
    backdrop.innerHTML = `<div class="lp-auth-card${isFullscreen ? ' lp-reg-fullscreen-card' : ''}">${inner}</div>`;
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.classList.add('lp-modal-open');
    bindModalEvents(state);
  }

  function bindModalEvents(state) {
    const api = getAuthApi();
    const closeBtn = document.getElementById('lpCloseAuthModalBtn');
    if (closeBtn) closeBtn.onclick = closeModal;

    // Auth tabs
    document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
      btn.onclick = () => {
        authTab = btn.dataset.authTab;
        feedbackBanner = null;
        renderModal();
      };
    });

    // Account tabs
    document.querySelectorAll('[data-account-tab]').forEach((btn) => {
      btn.onclick = () => {
        accountTab = btn.dataset.accountTab;
        feedbackBanner = null;
        renderModal();
      };
    });

    // Live DOB -> Age calculation
    const regDob = document.getElementById('lpRegDob');
    const regAge = document.getElementById('lpRegAgePreview');
    if (regDob && regAge) {
      regDob.addEventListener('input', () => {
        const label = getAgeLabel(regDob.value);
        regAge.textContent = label ? `Age: ${label}` : 'Age: --';
      });
    }

    const profDob = document.getElementById('lpProfDob');
    const profAge = document.getElementById('lpProfAgePreview');
    if (profDob && profAge) {
      profDob.addEventListener('input', () => {
        const label = getAgeLabel(profDob.value);
        profAge.textContent = label ? `Age: ${label}` : 'Age: --';
      });
    }

    // Sign In submit
    const signInForm = document.getElementById('lpSignInForm');
    if (signInForm) {
      signInForm.onsubmit = async (e) => {
        e.preventDefault();
        console.log('[AUTH_UI] === Sign In Form Submitted ===');
        if (!api) {
          console.error('[AUTH_UI] LinguaAuth API instance is missing!');
          return;
        }
        const email = document.getElementById('lpLoginEmail')?.value?.trim() || '';
        const password = document.getElementById('lpLoginPassword')?.value || '';
        const submitBtn = document.getElementById('lpSignInSubmitBtn');
        console.log('[AUTH_UI] Sign In details:', { email, passwordLength: password.length, timestamp: new Date().toISOString() });
        if (!email || !password) {
          console.warn('[AUTH_UI] Validation failed: email or password missing');
          feedbackBanner = { type: 'error', text: 'Please enter both your email and password.' };
          renderModal();
          return;
        }
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Signing In…';
        }

        const handleLoginSuccess = () => {
          feedbackBanner = null;
          const nextState = api.getState();
          const isPortalRestricted = Boolean(
            (window.LinguaBackend && typeof window.LinguaBackend.isMobilePortalRestricted === 'function' && window.LinguaBackend.isMobilePortalRestricted()) ||
            window.__JIEDE_MOBILE_APP__ === true ||
            window.location.protocol === 'capacitor:' ||
            window.location.protocol === 'ionic:' ||
            (typeof window.innerWidth === 'number' && window.innerWidth <= 768)
          );
          if (nextState?.isAdmin && !pendingPostAuthSubscribe && !isPortalRestricted) {
            closeModal();
            if (window.location.pathname.includes('admin.html') || window.location.pathname.includes('teacher.html')) {
              showToast('Signed in as Admin — Portal unlocked.');
            } else {
              showToast('Signed in as Admin — opening Admin Portal…');
              setTimeout(() => {
                window.location.href = 'admin.html';
              }, 300);
            }
            return;
          }
          if (
            (nextState?.isTeacher || nextState?.user?.role === 'teacher' || nextState?.profile?.role === 'teacher') &&
            !pendingPostAuthSubscribe &&
            !isPortalRestricted
          ) {
            closeModal();
            if (window.location.pathname.includes('teacher.html')) {
              showToast('Signed in as Teacher — Teacher Portal unlocked.');
            } else {
              showToast('Signed in as Teacher — opening Teacher Portal…');
              setTimeout(() => {
                window.location.href = 'teacher.html';
              }, 300);
            }
            return;
          }
          showToast('Signed in successfully.');
          const restoredDraft = pendingPostAuthSubscribe || (getKyatUnlockDraft()?.awaitingAuth ? getKyatUnlockDraft() : null);
          if (restoredDraft) {
            subscribeContext = { ...subscribeContext, ...restoredDraft };
            pendingPostAuthSubscribe = null;
            saveKyatUnlockDraft({ ...subscribeContext, awaitingAuth: false }, { silent: true });
            modalMode = 'subscribe';
          } else {
            modalMode = 'account';
            accountTab = 'profile';
          }
          renderModal();
        };

        try {
          console.log('[AUTH_UI] Calling api.loginWithEmail for:', email);
          const userSummary = await api.loginWithEmail(email, password);
          console.log('[AUTH_UI] api.loginWithEmail returned user summary:', userSummary);
          handleLoginSuccess();
        } catch (err) {
          if (err && (err.code === 'email-not-verified' || err.requiresEmailVerification)) {
            openEmailVerificationView({
              uid: err.uid || '',
              email: err.email || email,
              username: err.username || '',
              fromSignIn: true,
              notice:
                err.message ||
                'Your account has not been verified yet. Please click the verification link in your email or click Resend Verification Email below.'
            });
            showToast('Please verify your email via the link in your inbox before signing in.', 'info');
            return;
          }
          if (err && err.code === 'active-session-exists') {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Sign In';
            }
            openSessionTakeoverModal({
              existingSession: err.existingSession || {},
              onCancel: () => {
                showToast('Sign-in cancelled. Your other session remains active.', 'info');
              },
              onConfirm: async () => {
                try {
                  await api.loginWithEmail(email, password, { forceTakeover: true });
                  handleLoginSuccess();
                } catch (takeoverErr) {
                  if (takeoverErr && (takeoverErr.code === 'email-not-verified' || takeoverErr.requiresEmailVerification)) {
                    openEmailVerificationView({
                      uid: takeoverErr.uid || '',
                      email: takeoverErr.email || email,
                      username: takeoverErr.username || '',
                      fromSignIn: true,
                      notice:
                        takeoverErr.message ||
                        'Please verify your email address before signing in.'
                    });
                    return;
                  }
                  resetPrefillEmail = email;
                  feedbackBanner = {
                    type: 'error',
                    text: formatAuthError(takeoverErr, 'Unable to sign in.')
                  };
                  renderModal();
                }
              }
            });
            return;
          }
          console.error('[AUTH_UI] Sign In failed with error:', err);
          console.error('[AUTH_UI] Error stack trace:', err instanceof Error ? err.stack : 'No stack');
          console.log('[AUTH_UI] Current auth state upon error:', api ? api.getState() : null);
          resetPrefillEmail = email;
          feedbackBanner = {
            type: 'error',
            text: formatAuthError(err, 'Unable to sign in.')
          };
          renderModal();
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Sign In';
          }
        }
      };
    }

    function formatAuthError(err, fallback) {
      const rawMsg = err instanceof Error ? err.message : String(err || '');
      const isAbortMsg =
        (err && err.name === 'AbortError') ||
        /fetch is aborted|signal is aborted|operation was aborted/i.test(rawMsg);
      if (isAbortMsg) {
        return 'Connection timed out while contacting the server. Please check your internet connection and try again.';
      }
      return rawMsg || fallback;
    }

    // Forgot password -> switch to identity-verified reset view (no server/SMTP needed)
    const forgotBtn = document.getElementById('lpForgotPasswordBtn');
    if (forgotBtn) {
      forgotBtn.onclick = () => {
        resetPrefillEmail = document.getElementById('lpLoginEmail')?.value?.trim() || '';
        authTab = 'reset';
        feedbackBanner = null;
        renderModal();
      };
    }

    const backToSignInBtn = document.getElementById('lpResetBackToSignInBtn');
    if (backToSignInBtn) {
      backToSignInBtn.onclick = () => {
        authTab = 'signin';
        feedbackBanner = null;
        renderModal();
      };
    }

    const verifyResetForm = document.getElementById('lpVerifyResetForm');
    if (verifyResetForm) {
      verifyResetForm.onsubmit = async (e) => {
        e.preventDefault();
        if (!api || typeof api.resetPasswordWithVerification !== 'function') return;
        const email = document.getElementById('lpResetEmail')?.value?.trim() || '';
        const dob = document.getElementById('lpResetDob')?.value?.trim() || '';
        const phoneNumber = document.getElementById('lpResetPhone')?.value?.trim() || '';
        const newPassword = document.getElementById('lpResetNewPassword')?.value || '';
        const confirmPw = document.getElementById('lpResetConfirmPassword')?.value || '';
        resetPrefillEmail = email;

        if (!email || !dob || !phoneNumber) {
          feedbackBanner = { type: 'error', text: 'Please fill in Email, Date of Birth, and Phone / Telegram Number.' };
          renderModal();
          return;
        }
        if (newPassword.length < 6) {
          feedbackBanner = { type: 'error', text: 'New password must be at least 6 characters long.' };
          renderModal();
          return;
        }
        if (newPassword !== confirmPw) {
          feedbackBanner = { type: 'error', text: 'New passwords do not match.' };
          renderModal();
          return;
        }

        const btn = document.getElementById('lpResetSubmitBtn');
        if (btn) {
          btn.disabled = true;
          btn.textContent = 'Verifying…';
        }
        try {
          const msg = await api.resetPasswordWithVerification({
            email,
            dob,
            phoneNumber,
            newPassword
          });
          authTab = 'signin';
          feedbackBanner = { type: 'success', text: msg };
          showToast('Password updated — you can sign in now.');
          renderModal();
        } catch (err) {
          feedbackBanner = {
            type: 'error',
            text: formatAuthError(err, 'Verification failed.')
          };
          renderModal();
        }
      };
    }

    async function executeRegistrationFlow(creds) {
      if (!api || !creds) return;
      stopVerifyResendTimer();
      stopVerifyAutoRedirectTimer();
      modalMode = 'registering';
      registrationState.phase = 'pending';
      registrationState.step = 'validate';
      registrationState.detail = 'Checking email availability…';
      registrationState.errorMessage = '';
      registrationState.isDuplicateEmail = false;
      registrationState.isDuplicatePhone = false;
      registrationState.verificationError = '';
      registrationState.verificationNotice = '';
      registrationState.fromSignIn = false;
      registrationState.fromEmailLink = false;
      registrationState.pendingCreds = creds;
      registrationState.draftMeta = {
        username: creds.username,
        email: creds.email,
        phoneNumber: creds.phoneNumber,
        dob: creds.dob
      };
      renderModal();

      try {
        const regResult = await api.registerWithEmail(creds, {
          onProgress: (step, detail) => {
            if (modalMode !== 'registering') return;
            registrationState.step = step;
            registrationState.detail = detail || '';
            renderModal();
          }
        });
        clearTransientRegistrationCreds();

        if (regResult && regResult.requiresEmailVerification) {
          const targetEmail = regResult.email || creds.email;
          const sentNow = Boolean(regResult.verificationEmailSent);
          openEmailVerificationView({
            uid: regResult.uid || '',
            email: targetEmail,
            username: regResult.username || creds.username,
            verificationEmailSent: sentNow,
            notice: sentNow
              ? `Account saved to Database & Excel! We sent a verification link to ${targetEmail}. Please open your email and click the link to verify your account before signing in.`
              : `Account saved to Database & Excel! A verification email for ${targetEmail} has been prepared. Check your inbox (and spam folder) and click the link, or click Resend Verification Email below.`,
            startCooldownSec: 60
          });
          showToast('Account saved! Click the verification link in your email to verify.', 'info');
          return;
        }

        registrationState.phase = 'success';
        registrationState.step = 'done';
        registrationState.detail =
          'Your account is saved and verified in the Database & Excel store and is ready to log in.';
        showToast('Account registered & verified in Database & Excel!');
        renderModal();
      } catch (err) {
        if (err && (err.code === 'email-not-verified' || err.requiresEmailVerification)) {
          openEmailVerificationView({
            uid: err.uid || '',
            email: err.email || creds.email,
            username: err.username || creds.username,
            notice:
              err.message ||
              'This email is already registered but has not been verified yet. Please click the verification link in your email or click Resend Verification Email below.'
          });
          showToast('This email is awaiting verification — check your email or resend the link below.', 'info');
          return;
        }
        const msg = formatAuthError(err, 'Unable to save registration to Database & Excel.');
        registrationState.phase = 'error';
        registrationState.errorMessage = msg;
        registrationState.isDuplicateEmail =
          err?.code === 'email-already-in-use' || /email.*already exists|already registered/i.test(msg);
        registrationState.isDuplicatePhone = false;
        if (registrationState.isDuplicateEmail) {
          registrationState.step = 'validate';
          clearTransientRegistrationCreds();
        }
        renderModal();
      }
    }

    // Link-only email verification waiting screen controls (Resend Verification Email only)
    const verifyEmailAddrInput = document.getElementById('lpVerifyEmailAddressInput');
    if (verifyEmailAddrInput) {
      verifyEmailAddrInput.oninput = () => {
        registrationState.pendingEmail = String(verifyEmailAddrInput.value || '').trim().toLowerCase();
      };
    }

    async function waitForAuthMethod(methodName, maxAttempts = 50) {
      let curApi = getAuthApi();
      for (let i = 0; i < maxAttempts && (!curApi || typeof curApi[methodName] !== 'function'); i += 1) {
        await new Promise((r) => setTimeout(r, 80));
        curApi = getAuthApi();
      }
      return curApi && typeof curApi[methodName] === 'function' ? curApi : null;
    }

    const verifyResendBtn = document.getElementById('lpVerifyEmailResendBtn');
    if (verifyResendBtn) {
      verifyResendBtn.onclick = async () => {
        const manualEmail = String(document.getElementById('lpVerifyEmailAddressInput')?.value || '').trim().toLowerCase();
        if (manualEmail) {
          registrationState.pendingEmail = manualEmail;
        }
        const targetEmail = String(registrationState.pendingEmail || registrationState.draftMeta?.email || '').trim().toLowerCase();
        const targetUid = String(registrationState.pendingUid || '').trim();
        if (!targetEmail && !targetUid) {
          registrationState.verificationError = 'Please enter your registered email address first so we can resend your verification link.';
          renderModal();
          return;
        }

        verifyResendBtn.disabled = true;
        verifyResendBtn.textContent = 'Sending…';
        registrationState.verificationError = '';
        try {
          const readyApi = await waitForAuthMethod('resendVerificationEmail', 40);
          let rRes;
          if (readyApi) {
            rRes = await readyApi.resendVerificationEmail({
              uid: targetUid || undefined,
              email: targetEmail || undefined
            });
          } else {
            rRes = await postToVerificationBackend('/api/auth/send-verification', {
              uid: targetUid || undefined,
              email: targetEmail || undefined,
              appOrigin: window.location.origin
            });
          }
          if (rRes && rRes.alreadyVerified) {
            openVerifiedSignInOnHomepage({ email: targetEmail, alreadyVerified: true });
            return;
          }
          registrationState.verificationEmailSent = Boolean(rRes?.verificationEmailSent || rRes?.emailSent);
          registrationState.verificationNotice = registrationState.verificationEmailSent
            ? `A fresh verification link was sent to ${targetEmail || 'your email'}. Open your inbox and click the link to verify your account.`
            : `A fresh verification email for ${targetEmail || 'your email'} has been prepared. Please check your inbox and spam folder.`;
          startVerifyResendCooldown(Number(rRes?.retryAfterSec || 60));
          showToast('Verification email resent!');
          renderModal();
        } catch (err) {
          if (err && err.code === 'already-verified') {
            openVerifiedSignInOnHomepage({ email: targetEmail, alreadyVerified: true });
            return;
          }
          if (err && err.code === 'resend-cooldown' && Number(err.retryAfterSec) > 0) {
            startVerifyResendCooldown(Number(err.retryAfterSec));
          }
          registrationState.verificationError = formatAuthError(
            err,
            'Could not resend verification email right now. Please try again shortly.'
          );
          renderModal();
        }
      };
    }

    // Registration progress screen controls
    const retryRegBtn = document.getElementById('lpRegRetryBtn');
    if (retryRegBtn) {
      retryRegBtn.onclick = () => {
        if (registrationState.pendingCreds) {
          void executeRegistrationFlow(registrationState.pendingCreds);
        }
      };
    }

    const editRegBtn = document.getElementById('lpRegEditBtn');
    if (editRegBtn) {
      editRegBtn.onclick = () => {
        resetRegistrationState(false);
        modalMode = 'auth';
        authTab = 'register';
        feedbackBanner = null;
        renderModal();
      };
    }

    const goSignInRegBtn = document.getElementById('lpRegGoSignInBtn');
    if (goSignInRegBtn) {
      goSignInRegBtn.onclick = () => {
        resetPrefillEmail = registrationState.draftMeta?.email || '';
        resetRegistrationState(true);
        modalMode = 'auth';
        authTab = 'signin';
        feedbackBanner = {
          type: 'info',
          text: 'An account with this email is already registered. Sign in below.'
        };
        renderModal();
      };
    }

    const continueRegBtn = document.getElementById('lpRegContinueBtn');
    if (continueRegBtn) {
      continueRegBtn.onclick = () => {
        navigatePostVerificationDestination(api ? api.getState() : state);
      };
    }

    // Register submit
    const regForm = document.getElementById('lpRegisterForm');
    if (regForm) {
      regForm.onsubmit = async (e) => {
        e.preventDefault();
        if (!api) return;
        const username = document.getElementById('lpRegUsername')?.value?.trim() || '';
        const email = document.getElementById('lpRegEmail')?.value?.trim() || '';
        const phoneNumber = document.getElementById('lpRegPhone')?.value?.trim() || '';
        const dob = document.getElementById('lpRegDob')?.value?.trim() || '';
        const password = document.getElementById('lpRegPassword')?.value || '';
        const confirmPw = document.getElementById('lpRegPasswordConfirm')?.value || '';

        registrationState.draftMeta = { username, email, phoneNumber, dob };

        if (!username || !email || !phoneNumber || !dob) {
          feedbackBanner = { type: 'error', text: 'Please fill in User Name, Email, Phone Number, and Date of Birth.' };
          renderModal();
          return;
        }
        if (password.length < 6) {
          feedbackBanner = { type: 'error', text: 'Password must be at least 6 characters long.' };
          renderModal();
          return;
        }
        if (password !== confirmPw) {
          feedbackBanner = { type: 'error', text: 'Passwords do not match.' };
          renderModal();
          return;
        }

        await executeRegistrationFlow({ username, email, phoneNumber, dob, password });
      };
    }

    // Profile actions
    const openPlansBtn = document.getElementById('lpOpenPlansFromProfileBtn');
    if (openPlansBtn) {
      openPlansBtn.onclick = () => {
        feedbackBanner = null;
        if (isAccountPageMounted()) {
          accountHubTab = 'membership';
          accountHubMembershipMode = 'plans';
          try {
            window.history.replaceState(null, '', '#membership');
          } catch (_) {
            window.location.hash = 'membership';
          }
          renderAccountPage();
          const subEl = document.getElementById('ahSubscribeSection');
          if (subEl) subEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        navigateToAccountPage('membership');
      };
    }

    const renewFromGraceBtn = document.getElementById('lpRenewFromGraceBtn');
    if (renewFromGraceBtn) {
      renewFromGraceBtn.onclick = () => {
        feedbackBanner = null;
        if (isAccountPageMounted()) {
          accountHubTab = 'membership';
          accountHubMembershipMode = 'plans';
          try {
            window.history.replaceState(null, '', '#membership');
          } catch (_) {
            window.location.hash = 'membership';
          }
          renderAccountPage();
          const subEl = document.getElementById('ahSubscribeSection');
          if (subEl) subEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        navigateToAccountPage('membership');
      };
    }

    const handleRefreshStudentAccess = async (btnEl) => {
      if (!api || typeof api.refreshStudentAccessAndRequests !== 'function') return;
      const origText = btnEl ? btnEl.textContent : '';
      const beforeSig = computeUnlockSignature(api.getState());
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = 'Checking…';
      }
      try {
        const res = await api.refreshStudentAccessAndRequests({ force: true });
        const afterState = api.getState();
        const afterSig = computeUnlockSignature(afterState);
        const unlockedChanged = afterSig && afterSig !== beforeSig;
        if (unlockedChanged && isTargetAlreadyUnlocked(afterState, subscribeContext)) {
          clearKyatUnlockDraft({ silent: true });
        }
        if ((res && res.profileUpdated) || unlockedChanged) {
          feedbackBanner = {
            type: 'success',
            text: 'Payment verified! Your membership & lesson unlocks have been updated.'
          };
          showToast('Access unlocked & synced!');
        } else {
          feedbackBanner = {
            type: 'info',
            text: 'Checked GitHub, Excel & Cloud Queue — your request is still awaiting admin confirmation.'
          };
          showToast('Access status checked.', 'info');
        }
        dispatchKyatStateChanged({ reason: 'access_refreshed', unlockedChanged });
        renderModal();
      } catch (err) {
        feedbackBanner = {
          type: 'error',
          text: formatAuthError(err, 'Could not refresh access right now. Check your connection and try again.')
        };
        renderModal();
      } finally {
        if (btnEl && document.body.contains(btnEl)) {
          btnEl.disabled = false;
          btnEl.textContent = origText;
        }
      }
    };

    const profileRefreshAccessBtn = document.getElementById('lpProfileRefreshAccessBtn');
    if (profileRefreshAccessBtn) {
      profileRefreshAccessBtn.onclick = () => handleRefreshStudentAccess(profileRefreshAccessBtn);
    }

    const subRefreshAccessBtn = document.getElementById('lpSubRefreshAccessBtn');
    if (subRefreshAccessBtn) {
      subRefreshAccessBtn.onclick = () => handleRefreshStudentAccess(subRefreshAccessBtn);
    }

    const subRetrySyncBtn = document.getElementById('lpSubRetrySyncBtn');
    if (subRetrySyncBtn) {
      subRetrySyncBtn.onclick = async () => {
        if (!api) return;
        const origText = subRetrySyncBtn.textContent;
        subRetrySyncBtn.disabled = true;
        subRetrySyncBtn.textContent = 'Retrying…';
        try {
          const retryRes =
            typeof api.retryPendingLocalSync === 'function'
              ? await api.retryPendingLocalSync()
              : typeof api.syncPendingLocalActions === 'function'
              ? (await api.syncPendingLocalActions(), null)
              : null;
          if (typeof api.refreshStudentAccessAndRequests === 'function') {
            await api.refreshStudentAccessAndRequests({ force: true }).catch(() => {});
          }
          const latestPending = getPendingRequestForTarget(
            { lessonId: subscribeContext.lessonId, courseName: subscribeContext.courseName },
            api.getState()
          );
          const stillUnsent = Boolean(
            latestPending && latestPending._pendingServerSync && latestPending.deliveredVia !== 'firestore'
          );
          if (retryRes?.authRequired) {
            await handleExpiredSessionForSubscribe(
              api,
              'Your sign-in session expired. Please sign in once — your subscription details are saved and your session will stay active for 30 days on every visit.'
            );
            return;
          } else if (stillUnsent) {
            feedbackBanner = {
              type: 'error',
              text: retryRes?.errorDetail
                ? `Could not submit request: ${retryRes.errorDetail} Click Retry to try again.`
                : 'Still unable to reach the server. Please check your internet connection and click Retry.'
            };
          } else {
            feedbackBanner = {
              type: 'success',
              text: 'Subscription request sent to Admin! Waiting for payment verification.'
            };
            showToast('Subscription request sent to Admin.');
          }
          dispatchKyatStateChanged({ reason: 'retry_sync' });
          renderModal();
        } catch (err) {
          feedbackBanner = {
            type: 'error',
            text: formatAuthError(err, 'Retry failed. Please check your internet connection and try again.')
          };
          renderModal();
        } finally {
          if (subRetrySyncBtn && document.body.contains(subRetrySyncBtn)) {
            subRetrySyncBtn.disabled = false;
            subRetrySyncBtn.textContent = origText;
          }
        }
      };
    }

    const subOpenUnlockedBtn = document.getElementById('lpSubOpenUnlockedBtn');
    if (subOpenUnlockedBtn) {
      subOpenUnlockedBtn.onclick = () => {
        const targetLessonId = subscribeContext.lessonId;
        const targetCourse = subscribeContext.courseName;
        closeModal();
        if (targetLessonId && window.LinguaLessons && typeof window.LinguaLessons.openLessonWorkspace === 'function') {
          window.LinguaLessons.openLessonWorkspace(targetLessonId, true);
        } else if (targetLessonId) {
          window.location.href = `lessons.html?lesson=${encodeURIComponent(targetLessonId)}`;
        } else if (targetCourse && window.LinguaLessons && typeof window.LinguaLessons.switchCourse === 'function') {
          window.LinguaLessons.switchCourse(targetCourse, true);
        } else {
          window.location.href = `lessons.html?course=${encodeURIComponent(targetCourse || 'HSK 2')}`;
        }
      };
    }

    const profileForm = document.getElementById('lpProfileForm');
    if (profileForm) {
      profileForm.onsubmit = async (e) => {
        e.preventDefault();
        if (!api) return;
        const username = document.getElementById('lpProfUsername')?.value?.trim() || '';
        const phoneNumber = document.getElementById('lpProfPhone')?.value?.trim() || '';
        const dob = document.getElementById('lpProfDob')?.value?.trim() || '';
        if (!username) {
          feedbackBanner = { type: 'error', text: 'User Name cannot be empty.' };
          renderModal();
          return;
        }
        try {
          const res = await api.updateProfileDetails({ username, phoneNumber, dob });
          const savedLocal = Boolean(res && res._savedLocallyOnly);
          feedbackBanner = {
            type: 'success',
            text: savedLocal
              ? 'Profile saved locally — will sync automatically when connected to the server.'
              : 'Profile updated successfully.'
          };
          showToast(savedLocal ? 'Profile saved locally.' : 'Profile saved.');
          renderModal();
        } catch (err) {
          feedbackBanner = { type: 'error', text: formatAuthError(err, 'Unable to save profile.') };
          renderModal();
        }
      };
    }

    const changePwForm = document.getElementById('lpChangePasswordForm');
    if (changePwForm) {
      changePwForm.onsubmit = async (e) => {
        e.preventDefault();
        if (!api || typeof api.changePassword !== 'function') return;
        const currentPw = document.getElementById('lpCurrentPassword')?.value || '';
        const newPw = document.getElementById('lpNewPassword')?.value || '';
        const confirmPw = document.getElementById('lpConfirmNewPassword')?.value || '';

        if (!currentPw || !newPw) {
          feedbackBanner = { type: 'error', text: 'Enter your current password and a new password.' };
          renderModal();
          return;
        }
        if (newPw.length < 6) {
          feedbackBanner = { type: 'error', text: 'New password must be at least 6 characters long.' };
          renderModal();
          return;
        }
        if (newPw !== confirmPw) {
          feedbackBanner = { type: 'error', text: 'New passwords do not match.' };
          renderModal();
          return;
        }

        const btn = document.getElementById('lpChangePasswordBtn');
        if (btn) {
          btn.disabled = true;
          btn.textContent = 'Updating…';
        }
        try {
          await api.changePassword(currentPw, newPw);
          feedbackBanner = { type: 'success', text: 'Your password has been updated.' };
          showToast('Password updated.');
          renderModal();
        } catch (err) {
          feedbackBanner = { type: 'error', text: formatAuthError(err, 'Could not update password.') };
          renderModal();
        } finally {
          if (btn) {
            btn.disabled = false;
            btn.textContent = 'Update Password';
          }
        }
      };
    }

    const logoutBtn = document.getElementById('lpLogoutBtn');
    if (logoutBtn) {
      logoutBtn.onclick = () => {
        if (!api) return;
        openSignOutConfirmModal({
          triggerEl: logoutBtn,
          onConfirm: async () => {
            await api.logout();
            showToast('Signed out.', 'info');
            closeModal();
          }
        });
      };
    }

    // Retry unsent subscription request
    document.querySelectorAll('[data-retry-sync-req]').forEach((btn) => {
      btn.onclick = async () => {
        if (!api) return;
        const orig = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Retrying…';
        try {
          const retryRes =
            typeof api.retryPendingLocalSync === 'function'
              ? await api.retryPendingLocalSync()
              : typeof api.syncPendingLocalActions === 'function'
              ? (await api.syncPendingLocalActions(), null)
              : null;
          if (typeof api.refreshStudentAccessAndRequests === 'function') {
            await api.refreshStudentAccessAndRequests({ force: true }).catch(() => {});
          }
          if (retryRes && retryRes.remainingLocalCount === 0) {
            feedbackBanner = {
              type: 'success',
              text: 'Subscription request sent to Admin! Waiting for payment verification.'
            };
            showToast('Subscription request sent to Admin.');
          } else if (retryRes && retryRes.authRequired) {
            await handleExpiredSessionForSubscribe(
              api,
              'Your sign-in session expired. Please sign in once — your subscription details are saved and your session will stay active for 30 days on every visit.'
            );
            return;
          } else {
            feedbackBanner = {
              type: 'error',
              text: retryRes?.errorDetail
                ? `Could not submit request: ${retryRes.errorDetail} Click Retry to try again.`
                : 'Still unable to reach the server. Please check your internet connection and click Retry.'
            };
          }
          dispatchKyatStateChanged({ reason: 'retry_sync' });
          renderModal();
        } catch (err) {
          feedbackBanner = { type: 'error', text: formatAuthError(err, 'Retry failed. Please try again.') };
          renderModal();
        } finally {
          if (btn && document.body.contains(btn)) {
            btn.disabled = false;
            btn.textContent = orig;
          }
        }
      };
    });

    // Cancel pending subscription request
    document.querySelectorAll('[data-cancel-req]').forEach((btn) => {
      btn.onclick = async () => {
        if (!api) return;
        try {
          const res = await api.cancelPendingRequest(btn.dataset.cancelReq);
          const savedLocal = Boolean(res && res._savedLocallyOnly);
          feedbackBanner = {
            type: 'info',
            text: savedLocal
              ? 'Request cancelled locally — will sync cancellation when connected.'
              : 'Pending request cancelled.'
          };
          dispatchKyatStateChanged({ reason: 'request_cancelled' });
          renderModal();
        } catch (err) {
          feedbackBanner = { type: 'error', text: formatAuthError(err, 'Failed to cancel.') };
          renderModal();
        }
      };
    });

    // Subscribe plan cards & QR workflow
    document.querySelectorAll('[data-select-plan]').forEach((card) => {
      card.onclick = (e) => {
        if (e.target && e.target.closest('select[data-sub-course-select]')) return;
        const planId = card.dataset.selectPlan;
        const validPlans = ['per_lesson', 'practice_lesson', 'course', 'practice_course', 'live_class'];
        subscribeContext.planType = validPlans.includes(planId) ? planId : 'course';
        let cName = subscribeContext.courseName || 'HSK 2';
        if (subscribeContext.planType === 'practice_course' && !courseHasExercisesUI(cName)) {
          const eligible = getAvailableCoursesList().filter((c) => courseHasExercisesUI(c));
          if (eligible.length > 0) {
            cName = eligible[0];
            subscribeContext.courseName = cName;
          } else {
            subscribeContext.planType = 'course';
          }
        }
        if (subscribeContext.planType === 'live_class') {
          subscribeContext.appliedVoucher = null;
          subscribeContext.voucherError = '';
        }
        saveKyatUnlockDraft({ ...subscribeContext });
        renderModal();
      };
    });

    document.querySelectorAll('select[data-sub-course-select]').forEach((sel) => {
      sel.onchange = (e) => {
        e.stopPropagation();
        const chosen = sel.value || 'HSK 2';
        const targetPlan = sel.dataset.subCourseSelect === 'practice_course' ? 'practice_course' : 'course';
        subscribeContext.planType = targetPlan;
        subscribeContext.courseName = chosen;
        subscribeContext.appliedVoucher = null;
        subscribeContext.voucherError = '';
        saveKyatUnlockDraft({ ...subscribeContext });
        renderModal();
      };
    });

    const liveChk = document.getElementById('lpSubIncludeLiveChk');
    if (liveChk) {
      liveChk.onchange = () => {
        subscribeContext.includeLiveClass = Boolean(liveChk.checked);
        renderModal();
      };
    }

    document.querySelectorAll('[data-select-live-tier]').forEach((btn) => {
      btn.onclick = () => {
        subscribeContext.liveGroupTier = btn.getAttribute('data-select-live-tier') || 'A';
        renderModal();
      };
    });

    const voucherInp = document.getElementById('lpSubVoucherInput');
    if (voucherInp) {
      voucherInp.addEventListener('input', () => {
        subscribeContext.voucherInput = String(voucherInp.value || '').toUpperCase();
        subscribeContext.voucherError = '';
      });
    }

    const applyVoucherBtn = document.getElementById('lpApplyVoucherBtn');
    if (applyVoucherBtn) {
      applyVoucherBtn.onclick = async () => {
        const rawCode = String(document.getElementById('lpSubVoucherInput')?.value || '').trim().toUpperCase();
        subscribeContext.voucherInput = rawCode;
        if (!rawCode) {
          subscribeContext.voucherError = 'Please enter a voucher code.';
          renderModal();
          return;
        }
        subscribeContext.voucherChecking = true;
        subscribeContext.voucherError = '';
        renderModal();
        try {
          const base = window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
            ? window.LinguaBackend.getApiBase()
            : '';
          const res = await fetch(`${base}/api/pricing/validate-voucher`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: rawCode,
              courseName: subscribeContext.courseName || 'HSK 2',
              planType: subscribeContext.planType || 'course'
            })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.valid) {
            subscribeContext.appliedVoucher = null;
            subscribeContext.voucherError = data.message || data.error || 'Voucher code is not valid.';
          } else {
            subscribeContext.appliedVoucher = {
              code: data.code,
              discountType: data.discountType,
              discountPct: data.discountPct,
              message: data.message
            };
            subscribeContext.voucherError = '';
          }
        } catch (_) {
          subscribeContext.appliedVoucher = null;
          subscribeContext.voucherError = 'Could not verify voucher code. Please try again.';
        } finally {
          subscribeContext.voucherChecking = false;
          renderModal();
        }
      };
    }

    const removeVoucherBtn = document.getElementById('lpRemoveVoucherBtn');
    if (removeVoucherBtn) {
      removeVoucherBtn.onclick = () => {
        subscribeContext.appliedVoucher = null;
        subscribeContext.voucherInput = '';
        subscribeContext.voucherError = '';
        renderModal();
      };
    }

    const subGoSignIn = document.getElementById('lpSubGoSignInBtn');
    if (subGoSignIn) {
      subGoSignIn.onclick = () => {
        pendingPostAuthSubscribe = { ...subscribeContext };
        saveKyatUnlockDraft({ ...subscribeContext, awaitingAuth: true }, { silent: true });
        modalMode = 'auth';
        authTab = 'signin';
        renderModal();
      };
    }

    const subGoRegister = document.getElementById('lpSubGoRegisterBtn');
    if (subGoRegister) {
      subGoRegister.onclick = () => {
        pendingPostAuthSubscribe = { ...subscribeContext };
        saveKyatUnlockDraft({ ...subscribeContext, awaitingAuth: true }, { silent: true });
        modalMode = 'auth';
        authTab = 'register';
        renderModal();
      };
    }

    const subChannelSelect = document.getElementById('lpSubChannel');
    if (subChannelSelect) {
      subChannelSelect.onchange = () => {
        subscribeContext.contactChannel = subChannelSelect.value;
        subscribeContext.contactHandle = '';
        saveKyatUnlockDraft({ ...subscribeContext });
        renderModal();
      };
    }

    const subHandleInput = document.getElementById('lpSubHandle');
    if (subHandleInput) {
      subHandleInput.addEventListener('input', () => {
        subscribeContext.contactHandle = subHandleInput.value;
        saveKyatUnlockDraft({ contactHandle: subHandleInput.value }, { silent: true });
      });
    }

    const subNoteInput = document.getElementById('lpSubNote');
    if (subNoteInput) {
      subNoteInput.addEventListener('input', () => {
        subscribeContext.note = subNoteInput.value;
        saveKyatUnlockDraft({ note: subNoteInput.value }, { silent: true });
      });
    }

    document.querySelectorAll('[data-copy-text]').forEach((btn) => {
      btn.onclick = () => copyToClipboard(btn.dataset.copyText, btn);
    });

    const subForm = document.getElementById('lpSubscribeRequestForm');
    if (subForm) {
      subForm.onsubmit = async (e) => {
        e.preventDefault();
        if (!api) return;
        const contactChannel = document.getElementById('lpSubChannel')?.value || 'telegram';
        const contactHandle = document.getElementById('lpSubHandle')?.value?.trim() || '';
        const note = document.getElementById('lpSubNote')?.value?.trim() || '';
        subscribeContext.contactChannel = contactChannel;
        subscribeContext.contactHandle = contactHandle;
        subscribeContext.note = note;
        saveKyatUnlockDraft({ contactChannel, contactHandle, note }, { silent: true });

        const submitBtn = document.getElementById('lpSubmitSubReqBtn');
        if (!contactHandle) {
          feedbackBanner = { type: 'error', text: 'Please provide your email or Telegram contact handle.' };
          renderModal();
          return;
        }
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Submitting Request…';
        }
        try {
          const baseLessonTitle = String(subscribeContext.lessonTitle || '').replace(/\s*\(Practice Only\)$/i, '').trim();
          const cName = subscribeContext.courseName || 'HSK 2';
          let reqTitle = subscribeContext.lessonTitle;
          let resolvedAmountLabel = subscribeContext.amountLabel;
          const peSubmit = typeof window !== 'undefined' ? window.JiedePricingEngine : null;
          const siteCfgSub = (api && typeof api.getSiteConfig === 'function' ? api.getSiteConfig() : null) || {};
          const calcSub = peSubmit
            ? peSubmit.calculateCheckoutPrice({
                chart: peSubmit.normalizePricingChart(siteCfgSub.pricingChart, [cName], siteCfgSub.courseSubjects),
                courseName: cName,
                courseSubjects: siteCfgSub.courseSubjects,
                planType: subscribeContext.planType,
                appliedVoucher: subscribeContext.appliedVoucher,
                includeLiveClass: Boolean(subscribeContext.planType === 'live_class' || subscribeContext.includeLiveClass),
                liveGroupTier: subscribeContext.liveGroupTier || 'A'
              })
            : null;
          if (subscribeContext.planType === 'live_class') {
            reqTitle = `${cName} Live Class (${calcSub?.liveGroupLabel || 'Group A'})`;
          } else if (subscribeContext.planType === 'course') {
            reqTitle = `${cName} Full Course`;
          } else if (subscribeContext.planType === 'practice_course') {
            reqTitle = `${cName} Course (Practice Only)`;
          } else if (subscribeContext.planType === 'practice_lesson') {
            reqTitle = `${baseLessonTitle || 'Lesson'} (Practice Only)`;
          } else {
            reqTitle = baseLessonTitle || 'Lesson Pass';
          }
          if (calcSub && calcSub.totalAmount > 0) {
            resolvedAmountLabel = calcSub.totalAmountLabel;
          }
          const result = await api.submitSubscriptionRequest({
            planType: subscribeContext.planType,
            lessonId: subscribeContext.lessonId,
            courseName: subscribeContext.courseName,
            lessonTitle: reqTitle,
            amountLabel: resolvedAmountLabel,
            contactChannel,
            contactHandle,
            note,
            voucherCode: subscribeContext.appliedVoucher ? subscribeContext.appliedVoucher.code : '',
            includeLiveClass: Boolean(subscribeContext.planType === 'live_class' || subscribeContext.includeLiveClass),
            liveGroupTier: subscribeContext.planType === 'live_class' || subscribeContext.includeLiveClass ? (subscribeContext.liveGroupTier || 'A') : ''
          });
          subscribeContext.appliedVoucher = null;
          subscribeContext.voucherInput = '';
          subscribeContext.voucherError = '';
          subscribeContext.includeLiveClass = false;
          clearKyatUnlockDraft({ silent: true });
          const via = result?.deliveredVia || (result?._savedLocallyOnly ? 'local' : 'api');
          if (via === 'api') {
            feedbackBanner = {
              type: 'success',
              text: 'Subscription request sent to Admin! Send a message via Email or Telegram above to complete payment verification.'
            };
            showToast('Subscription request sent to Admin.');
          } else if (via === 'firestore') {
            feedbackBanner = {
              type: 'success',
              text: 'Subscription request sent to Admin via Firebase Cloud! Waiting for payment verification.'
            };
            showToast('Subscription request sent to Admin.');
          } else if (result?.authRequired) {
            await handleExpiredSessionForSubscribe(
              api,
              'Your sign-in session expired. Please sign in once — your subscription details are saved and your session will stay active for 30 days on every visit.'
            );
            return;
          } else {
            feedbackBanner = {
              type: 'error',
              text: result?.errorDetail
                ? `Could not submit request: ${result.errorDetail} Click Retry below to try again.`
                : 'Could not reach the server. Please check your internet connection and click Retry below.'
            };
            showToast('Submission failed — click Retry.');
          }
          dispatchKyatStateChanged({ reason: 'request_submitted', result });
          renderModal();
        } catch (err) {
          const rawErrMsg = String((err && err.message) || '');
          if (/please sign in first/i.test(rawErrMsg)) {
            await handleExpiredSessionForSubscribe(
              api,
              'Your sign-in session expired. Please sign in once — your subscription details are saved and your session will stay active for 30 days on every visit.'
            );
            return;
          }
          feedbackBanner = {
            type: 'error',
            text: formatAuthError(err, 'Could not submit request. Your entered details have been preserved — please retry.')
          };
          renderModal();
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Submit Subscription Request';
          }
        }
      };
    }

    // Admin actions
    const adminPricingBtn = document.getElementById('lpAdminOpenPricingBtn');
    if (adminPricingBtn) {
      adminPricingBtn.onclick = () => {
        closeModal();
        if (window.LinguaLessons && typeof window.LinguaLessons.openExcelManagerModal === 'function') {
          window.LinguaLessons.openExcelManagerModal();
        } else {
          window.location.href = 'lessons.html?managePricing=1';
        }
      };
    }

    const adminPullQueueBtn = document.getElementById('lpAdminPullQueueBtn');
    if (adminPullQueueBtn) {
      adminPullQueueBtn.onclick = async () => {
        if (!api || typeof api.pullFirestoreRequestsAndUsersForAdmin !== 'function') return;
        adminPullQueueBtn.disabled = true;
        adminPullQueueBtn.textContent = 'Pulling…';
        try {
          const out = await api.pullFirestoreRequestsAndUsersForAdmin({ force: true });
          if (out?.skipped) {
            feedbackBanner = {
              type: 'info',
              text: 'Open Admin Portal and click "Verify Admin with Google" once to pull Cloud Queue requests from non-VPN students.'
            };
          } else {
            feedbackBanner = {
              type: 'success',
              text: `Pulled ${out?.pulledRequests || 0} request(s) and ${out?.pulledUsers || 0} account(s) from Cloud Queue.`
            };
          }
          renderModal();
        } catch (err) {
          feedbackBanner = { type: 'error', text: formatAuthError(err, 'Failed to pull Cloud Queue.') };
          renderModal();
        } finally {
          if (document.body.contains(adminPullQueueBtn)) {
            adminPullQueueBtn.disabled = false;
            adminPullQueueBtn.textContent = 'Pull Cloud Queue';
          }
        }
      };
    }

    document.querySelectorAll('[data-approve-req]').forEach((btn) => {
      btn.onclick = async () => {
        if (!api) return;
        const reqId = btn.dataset.approveReq;
        const reqDoc = (state.allRequests || []).find((r) => r.requestId === reqId);
        if (!reqDoc) return;
        btn.disabled = true;
        try {
          const res = await api.approveSubscriptionRequest(reqDoc, 'QR payment verified by admin');
          const msg = res?._githubSynced
            ? `Approved ${reqDoc.lessonTitle} for ${reqDoc.username || reqDoc.userEmail} & synced to GitHub + Excel!`
            : res?._firestoreSynced
            ? `Approved ${reqDoc.lessonTitle} via Cloud Queue! Open Admin Portal to Export users.xlsx for GitHub.`
            : `Approved ${reqDoc.lessonTitle} locally! Open Admin Portal to Export users.xlsx for GitHub.`;
          feedbackBanner = { type: 'success', text: msg };
          showToast(res?._githubSynced ? 'Approved & synced to GitHub!' : 'Approved! Export users.xlsx for GitHub.');
          renderModal();
        } catch (err) {
          feedbackBanner = { type: 'error', text: err instanceof Error ? err.message : 'Approval failed.' };
          renderModal();
        }
      };
    });

    document.querySelectorAll('[data-reject-req]').forEach((btn) => {
      btn.onclick = async () => {
        if (!api) return;
        const reqId = btn.dataset.rejectReq;
        btn.disabled = true;
        try {
          const res = await api.rejectSubscriptionRequest(reqId, 'Payment not confirmed yet — please reach out on Telegram/Email');
          feedbackBanner = {
            type: 'info',
            text: res?._githubSynced
              ? 'Request rejected & synced to GitHub/Excel.'
              : 'Request marked rejected (Cloud Queue / local). Export users.xlsx if server is offline.'
          };
          renderModal();
        } catch (err) {
          feedbackBanner = { type: 'error', text: err instanceof Error ? err.message : 'Reject failed.' };
          renderModal();
        }
      };
    });
  }

  // --- Member Menu Gate & Live Badge Sync (Daily Streak, Learning Rank, Daily Reminder) ---
  const RANK_DEFS = [
    { id: 'starter', level: 1, rank: 'Starter', name: 'Starter', chineseRank: '入门者', chineseName: '入门者', xpRequired: 0, icon: '🌱', cls: 'rank-starter', nextRequired: 100 },
    { id: 'beginner', level: 2, rank: 'Beginner', name: 'Beginner', chineseRank: '初学者', chineseName: '初学者', xpRequired: 100, icon: '📘', cls: 'rank-beginner', nextRequired: 300 },
    { id: 'steady-learner', level: 3, rank: 'Steady Learner', name: 'Steady Learner', chineseRank: '稳步学者', chineseName: '稳步学者', xpRequired: 300, icon: '🌿', cls: 'rank-steady', nextRequired: 600 },
    { id: 'rising-speaker', level: 4, rank: 'Rising Speaker', name: 'Rising Speaker', chineseRank: '口语新星', chineseName: '口语新星', xpRequired: 600, icon: '🗣️', cls: 'rank-rising', nextRequired: 1000 },
    { id: 'mandarin-pro', level: 5, rank: 'Mandarin Pro', name: 'Mandarin Pro', chineseRank: '中文达人', chineseName: '中文达人', xpRequired: 1000, icon: '👑', cls: 'rank-pro', nextRequired: null }
  ];

  function localDateStr(date = new Date()) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatTime12h(timeStr) {
    if (!timeStr) return '06:00 PM';
    const [hStr, mStr] = String(timeStr).split(':');
    let h = parseInt(hStr, 10) || 0;
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${String(h).padStart(2, '0')}:${mStr || '00'} ${ampm}`;
  }

  function getUnifiedProgressSummary(api) {
    if (api && typeof api.getProgressSummary === 'function') {
      return api.getProgressSummary();
    }
    const isSignedIn = Boolean(api && typeof api.getState === 'function' && api.getState()?.user);
    const rankInfo = RANK_DEFS[0];
    return {
      isSignedIn,
      totalCompleted: 0,
      completedLessonIds: [],
      totalXp: 0,
      lessonXpBreakdown: [],
      ranks: RANK_DEFS.map((r, idx) => ({
        id: r.id,
        level: idx + 1,
        name: r.name,
        chineseName: r.chineseName,
        xpRequired: r.xpRequired,
        icon: r.icon,
        achieved: idx === 0,
        isCurrent: idx === 0
      })),
      currentStreak: 0,
      bestStreak: 0,
      lastCompletedDate: '',
      completedToday: false,
      reminderEnabled: false,
      reminderTime: '18:00',
      rank: {
        ...rankInfo,
        class: rankInfo.cls,
        totalXp: 0,
        xp: 0,
        count: 0,
        progressPercent: 0,
        progressText: '0 / 100 XP',
        nextRankLabel: 'Beginner',
        nextRankName: 'Next: Beginner',
        neededForNext: 100,
        xpNeeded: 100,
        isMaxRank: false,
        ranks: RANK_DEFS.map((r, idx) => ({
          id: r.id,
          level: idx + 1,
          name: r.name,
          chineseName: r.chineseName,
          xpRequired: r.xpRequired,
          icon: r.icon,
          achieved: idx === 0,
          isCurrent: idx === 0
        }))
      }
    };
  }

  function syncMemberMenuTools(stateOverride) {
    const api = getAuthApi();
    const s = stateOverride || (api ? api.getState() : { user: null, userProgress: null });
    const isSignedIn = Boolean(s && s.user);

    const memberWrap = document.getElementById('hideMenuMemberTools');
    if (memberWrap) {
      memberWrap.hidden = !isSignedIn;
    }

    const countEl = document.getElementById('dailyStreakCount');
    const streakBadge = document.getElementById('dailyStreakBadge');
    const streakTitle = document.getElementById('streakTooltipTitle');
    const streakDesc = document.getElementById('streakTooltipDesc');
    const levelBadge = document.getElementById('userLevelBadge');
    const levelIcon = document.getElementById('userLevelIcon');
    const levelRank = document.getElementById('userLevelRank');
    const levelSub = document.getElementById('userLevelSubtitle');
    const lvlTitle = document.getElementById('levelTooltipTitle');
    const lvlCn = document.getElementById('levelTooltipChinese');
    const lvlDesc = document.getElementById('levelTooltipDesc');
    const lvlBar = document.getElementById('levelProgressBar');
    const lvlProg = document.getElementById('levelProgressText');
    const lvlNext = document.getElementById('levelNextRank');

    if (!isSignedIn) {
      if (countEl) countEl.textContent = '0';
      if (streakBadge) {
        streakBadge.classList.remove('is-active', 'show-tooltip');
        streakBadge.setAttribute('aria-label', 'Daily Streak: 0 days. Sign in to track your streak.');
      }
      if (streakTitle) streakTitle.textContent = '🔥 Start Your Daily Streak';
      if (streakDesc) streakDesc.textContent = 'Sign in and complete any lesson today to ignite your streak!';
      if (levelBadge) {
        levelBadge.classList.remove('rank-novice', 'rank-scholar', 'rank-master', 'rank-starter', 'rank-beginner', 'rank-steady', 'rank-rising', 'rank-pro', 'show-tooltip');
        levelBadge.classList.add('rank-starter');
        levelBadge.setAttribute('aria-label', 'User Level: Starter (Level 1)');
        levelBadge.setAttribute('title', 'User Learning Rank: Starter (入门者)');
      }
      if (levelIcon) levelIcon.textContent = '🌱';
      if (levelRank) levelRank.textContent = 'Starter';
      if (levelSub) levelSub.textContent = 'Lvl 1';
      if (lvlTitle) lvlTitle.textContent = '🌱 Starter (Level 1)';
      if (lvlCn) lvlCn.textContent = '入门者';
      if (lvlDesc) lvlDesc.textContent = 'Earn 100 XP from lessons to reach Beginner rank!';
      if (lvlBar) lvlBar.style.width = '0%';
      if (lvlProg) lvlProg.textContent = '0 / 100 XP';
      if (lvlNext) lvlNext.textContent = 'Next: Beginner';
      const remDot = document.getElementById('reminderStatusDot');
      const remBell = document.getElementById('reminderBellBtn');
      if (remDot) remDot.classList.remove('active');
      if (remBell) remBell.setAttribute('title', 'Daily Study Reminder');
      const remModal = document.getElementById('reminderModal');
      if (remModal) {
        const iconEl = remModal.querySelector('#goalStatusIcon');
        const titleEl = remModal.querySelector('#goalStatusTitle');
        const descEl = remModal.querySelector('#goalStatusDesc');
        if (iconEl) iconEl.textContent = '⏳';
        if (titleEl) titleEl.textContent = 'Daily Goal Pending';
        if (descEl) descEl.textContent = 'Sign in to enable daily study reminders.';
        if (remModal.classList.contains('active')) {
          remModal.classList.remove('active');
          remModal.setAttribute('aria-hidden', 'true');
          document.body.style.overflow = '';
        }
      }
      return;
    }

    const summary = getUnifiedProgressSummary(api);

    // 1. Sync Daily Streak Badge
    const streak = summary.currentStreak;
    if (countEl) countEl.textContent = String(streak);
    if (streakBadge) {
      streakBadge.classList.toggle('is-active', streak > 0);
      streakBadge.setAttribute(
        'aria-label',
        streak > 0
          ? `Daily Streak: ${streak} ${streak === 1 ? 'day' : 'days'}`
          : 'Daily Streak: 0 days. Complete a lesson today to start!'
      );
    }
    if (streakTitle && streakDesc) {
      if (streak > 0) {
        streakTitle.textContent = `🔥 ${streak}-Day Streak!`;
        streakDesc.textContent = summary.completedToday
          ? `You completed a lesson today! Come back tomorrow to keep it going. (Best: ${summary.bestStreak || streak} days)`
          : `Complete a lesson today to extend your streak to ${streak + 1} days!`;
      } else {
        streakTitle.textContent = '🔥 Start Your Daily Streak';
        streakDesc.textContent = 'Complete any lesson today to ignite your streak!';
      }
    }

    // 2. Sync Learning Rank Badge
    const totalXp = Number(summary.totalXp) || 0;
    const rankInfo = summary.rank || RANK_DEFS[0];
    const rankCls = rankInfo.cls || rankInfo.class || 'rank-starter';

    if (levelBadge) {
      levelBadge.classList.remove('rank-novice', 'rank-scholar', 'rank-master', 'rank-starter', 'rank-beginner', 'rank-steady', 'rank-rising', 'rank-pro');
      levelBadge.classList.add(rankCls);
      levelBadge.setAttribute('aria-label', `User Level: ${rankInfo.rank} (Level ${rankInfo.level})`);
      levelBadge.setAttribute('title', `User Learning Rank: ${rankInfo.rank}${rankInfo.chineseRank ? ` (${rankInfo.chineseRank})` : ''} · ${totalXp.toLocaleString()} XP`);
    }
    if (levelIcon) levelIcon.textContent = rankInfo.icon || '🌱';
    if (levelRank) levelRank.textContent = rankInfo.rank;
    if (levelSub) levelSub.textContent = `Lvl ${rankInfo.level} · ${totalXp.toLocaleString()} XP`;
    if (lvlTitle) lvlTitle.textContent = `${rankInfo.icon || '🌱'} ${rankInfo.rank} (Level ${rankInfo.level})`;
    if (lvlCn) lvlCn.textContent = rankInfo.chineseRank || '';

    if (rankInfo.nextRequired !== null && rankInfo.nextRequired !== undefined) {
      const nextName = rankInfo.nextRankLabel || String(rankInfo.nextRankName || 'Next Rank').replace(/^Next:\s*/i, '');
      const neededXp = Math.max(0, Number(rankInfo.xpNeeded ?? rankInfo.neededForNext ?? (Number(rankInfo.nextRequired) - totalXp)));
      if (lvlBar) lvlBar.style.width = `${rankInfo.progressPercent}%`;
      if (lvlProg) lvlProg.textContent = rankInfo.progressText;
      if (lvlNext) lvlNext.textContent = rankInfo.nextRankName;
      if (lvlDesc) lvlDesc.textContent = `Earn ${neededXp.toLocaleString()} more XP to reach ${nextName} rank!`;
    } else {
      if (lvlBar) lvlBar.style.width = '100%';
      if (lvlProg) lvlProg.textContent = `${totalXp.toLocaleString()} XP · Maximum Rank Achieved!`;
      if (lvlNext) lvlNext.textContent = 'Max Rank';
      if (lvlDesc) lvlDesc.textContent = `Congratulations! You have reached ${rankInfo.rank} rank!`;
    }

    // 3. Sync Daily Reminder Bell Dot & Goal Status
    const remDot = document.getElementById('reminderStatusDot');
    const remBell = document.getElementById('reminderBellBtn');
    const remEnabled = summary.reminderEnabled;
    const remTime = summary.reminderTime || '18:00';
    if (remDot) remDot.classList.toggle('active', remEnabled);
    if (remBell) {
      remBell.setAttribute(
        'title',
        remEnabled
          ? `Daily Study Reminder active for ${formatTime12h(remTime)}. Click to change settings.`
          : 'Daily Study Reminder is paused. Click to enable.'
      );
    }

    const remModal = document.getElementById('reminderModal');
    if (remModal) {
      const iconEl = remModal.querySelector('#goalStatusIcon');
      const titleEl = remModal.querySelector('#goalStatusTitle');
      const descEl = remModal.querySelector('#goalStatusDesc');
      if (iconEl) iconEl.textContent = summary.completedToday ? '🎉' : '⏳';
      if (titleEl) titleEl.textContent = summary.completedToday ? 'Daily Goal Completed!' : 'Daily Goal Pending';
      if (descEl) {
        descEl.textContent = summary.completedToday
          ? "Great job! You've already completed a lesson today. Your daily streak is safe!"
          : remEnabled
            ? `You'll be reminded at ${formatTime12h(remTime)} if you haven't finished a lesson today.`
            : 'Enable the reminder above to receive your daily practice alert.';
      }
    }
  }

  // =========================================================
  // UNIFIED DAILY LESSON REMINDER & NOTIFICATION REALITY ENGINE
  // =========================================================
  let runtimeNotificationFailed = false;
  let reminderSchedulerTimerId = null;

  function pad2(n) {
    return String(Math.max(0, Number(n) || 0)).padStart(2, '0');
  }

  function parseReminderTimeParts(timeStr) {
    const clean = /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(timeStr || '').trim())
      ? String(timeStr).trim()
      : '18:00';
    const [hStr, mStr] = clean.split(':');
    return {
      clean,
      hours: parseInt(hStr, 10) || 18,
      minutes: parseInt(mStr, 10) || 0
    };
  }

  function getReminderLessonsUrl() {
    try {
      if (typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol)) {
        return new URL('lessons.html', window.location.href).href;
      }
    } catch (_) {}
    return 'https://jiedeedu.com/lessons.html';
  }

  function formatIcsLocalDateTime(dateObj) {
    return (
      `${dateObj.getFullYear()}${pad2(dateObj.getMonth() + 1)}${pad2(dateObj.getDate())}` +
      `T${pad2(dateObj.getHours())}${pad2(dateObj.getMinutes())}00`
    );
  }

  function formatIcsUtcStamp(dateObj) {
    return (
      `${dateObj.getUTCFullYear()}${pad2(dateObj.getUTCMonth() + 1)}${pad2(dateObj.getUTCDate())}` +
      `T${pad2(dateObj.getUTCHours())}${pad2(dateObj.getUTCMinutes())}${pad2(dateObj.getUTCSeconds())}Z`
    );
  }

  function getNextReminderWindow(timeStr, nowOverride) {
    const { clean, hours, minutes } = parseReminderTimeParts(timeStr);
    const now = nowOverride ? new Date(nowOverride) : new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
    const end = new Date(start.getTime() + 15 * 60 * 1000);
    return { clean, start, end };
  }

  function buildDailyReminderIcs(timeStr, targetUrl, nowOverride) {
    const { clean, start, end } = getNextReminderWindow(timeStr, nowOverride);
    const lessonsUrl = targetUrl || getReminderLessonsUrl();
    const stamp = formatIcsUtcStamp(nowOverride ? new Date(nowOverride) : new Date());
    const safeUrl = String(lessonsUrl).replace(/[\r\n]/g, '');
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//JiedeEdu//Daily Lesson Reminder//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:jiedeedu-daily-reminder-${clean.replace(':', '')}@jiedeedu.com`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${formatIcsLocalDateTime(start)}`,
      `DTEND:${formatIcsLocalDateTime(end)}`,
      'RRULE:FREQ=DAILY',
      'SUMMARY:JiedeEdu Daily Chinese Lesson',
      `DESCRIPTION:Time for your daily Mandarin practice! Complete 1 lesson today to keep your streak burning.\\nOpen JiedeEdu: ${safeUrl}`,
      `URL:${safeUrl}`,
      'BEGIN:VALARM',
      'TRIGGER:PT0M',
      'ACTION:DISPLAY',
      'DESCRIPTION:Time for your daily JiedeEdu Chinese lesson!',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ];
    return lines.join('\r\n') + '\r\n';
  }

  function buildGoogleCalendarUrl(timeStr, targetUrl, nowOverride) {
    const { start, end } = getNextReminderWindow(timeStr, nowOverride);
    const lessonsUrl = targetUrl || getReminderLessonsUrl();
    let tz = '';
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (_) {}
    const params = new URLSearchParams({
      action: 'TEMPLATE',
      text: 'JiedeEdu Daily Chinese Lesson',
      dates: `${formatIcsLocalDateTime(start)}/${formatIcsLocalDateTime(end)}`,
      recur: 'RRULE:FREQ=DAILY',
      details: `Complete 1 Chinese lesson today to keep your daily streak going! Start here: ${lessonsUrl}`
    });
    if (tz) params.set('ctz', tz);
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  function downloadDailyReminderIcs(timeStr, targetUrl) {
    const icsContent = buildDailyReminderIcs(timeStr, targetUrl);
    try {
      const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = 'jiedeedu-daily-reminder.ics';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        try { URL.revokeObjectURL(blobUrl); } catch (_) {}
      }, 250);
      return true;
    } catch (e) {
      console.warn('Could not download .ics reminder:', e);
      return false;
    }
  }

  function detectNotificationCapability(envOverride) {
    const env = envOverride && typeof envOverride === 'object' ? envOverride : null;
    const ua = env && typeof env.userAgent === 'string'
      ? env.userAgent
      : (typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '');
    const maxTouchPoints = env && typeof env.maxTouchPoints === 'number'
      ? env.maxTouchPoints
      : (typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0);

    const isIOS = /iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const isMobile = isIOS || isAndroid || /Mobile|IEMobile|Opera Mini/i.test(ua);

    let isStandalonePwa = false;
    if (env && typeof env.isStandalonePwa === 'boolean') {
      isStandalonePwa = env.isStandalonePwa;
    } else {
      try {
        isStandalonePwa = Boolean(
          (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
          (typeof navigator !== 'undefined' && navigator.standalone === true)
        );
      } catch (_) {}
    }

    const isSecureContext = env && typeof env.isSecureContext === 'boolean'
      ? env.isSecureContext
      : (typeof window === 'undefined' ? true : window.isSecureContext !== false);

    const hasNotificationApi = env && typeof env.hasNotificationApi === 'boolean'
      ? env.hasNotificationApi
      : (typeof window !== 'undefined' && 'Notification' in window && typeof window.Notification === 'function');

    const permission = env && typeof env.permission === 'string'
      ? env.permission
      : (hasNotificationApi ? String(window.Notification.permission || 'default') : 'unsupported');

    const hadRuntimeFailure = env && typeof env.runtimeFailed === 'boolean'
      ? env.runtimeFailed
      : runtimeNotificationFailed;

    const base = {
      isIOS,
      isAndroid,
      isMobile,
      isStandalonePwa,
      isSecureContext,
      hasNotificationApi,
      permission,
      supportsBackgroundWhenClosed: false,
      canRequestPermission: false,
      canSendNative: false,
      buttonLabel: 'Allow Alerts'
    };

    if (isIOS && (!isStandalonePwa || !hasNotificationApi)) {
      return {
        ...base,
        mode: 'ios-browser',
        cardClass: 'reminder-permission-card',
        icon: '📱',
        title: 'In-App Alerts Only on iPhone / iPad',
        description: "iOS Safari tabs can't deliver web alerts when closed. In-app alerts will remind you while studying—add the daily Calendar alarm below for reliable phone reminders."
      };
    }

    if (isAndroid || (isMobile && !isIOS)) {
      return {
        ...base,
        mode: 'android-mobile',
        cardClass: 'reminder-permission-card',
        icon: '📱',
        title: 'In-App Alerts Only on Mobile Browser',
        description: "Mobile browser tabs can't deliver system alerts when closed without background push. You'll see in-app alerts while JiedeEdu is open—use the daily Calendar alarm below for phone reminders."
      };
    }

    if (!isSecureContext) {
      return {
        ...base,
        mode: 'insecure',
        cardClass: 'reminder-permission-card',
        icon: 'ℹ️',
        title: 'In-App Alerts Active',
        description: 'Browser system alerts require HTTPS. In-app banners will remind you while JiedeEdu is open, or add the daily Calendar alarm below.'
      };
    }

    if (!hasNotificationApi) {
      return {
        ...base,
        mode: 'unsupported',
        cardClass: 'reminder-permission-card',
        icon: 'ℹ️',
        title: 'In-App Alerts Only',
        description: "This browser doesn't support system notifications. In-app banners will remind you while JiedeEdu is open—use the daily Calendar alarm below for closed-tab reminders."
      };
    }

    if (hadRuntimeFailure) {
      return {
        ...base,
        mode: 'runtime-blocked',
        cardClass: 'reminder-permission-card is-denied',
        icon: '⚠️',
        title: 'Browser Alerts Restricted Here',
        description: 'Your browser or embedded view blocked native alerts. In-app banners will still appear while JiedeEdu is open—add the daily Calendar alarm below for closed-tab reminders.'
      };
    }

    if (permission === 'denied') {
      return {
        ...base,
        mode: 'denied',
        cardClass: 'reminder-permission-card is-denied',
        icon: '⚠️',
        title: 'Browser Alerts Blocked',
        description: 'Notifications are blocked in your browser settings. In-app banners will remind you while JiedeEdu is open—or add the daily Calendar alarm below.'
      };
    }

    if (permission === 'granted') {
      return {
        ...base,
        mode: 'granted',
        canSendNative: true,
        cardClass: 'reminder-permission-card is-granted',
        icon: '✅',
        title: 'Open-Tab Browser Alerts Active',
        description: "System alerts will pop up while a JiedeEdu tab is open (active or background). Closed tabs won't alert—add the daily Calendar alarm below for closed-tab reminders."
      };
    }

    return {
      ...base,
      mode: 'prompt',
      canRequestPermission: true,
      cardClass: 'reminder-permission-card',
      icon: '🔔',
      title: 'Open-Tab Browser Alerts',
      description: 'Allow browser alerts to get notified while JiedeEdu is open in any tab. For reminders when your browser is closed, add the daily Calendar alarm below.',
      buttonLabel: 'Allow Alerts'
    };
  }

  function ensureReminderToastContainer() {
    let container = document.getElementById('reminderToastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'reminderToastContainer';
      container.className = 'reminder-toast-container';
      container.setAttribute('aria-live', 'polite');
      document.body.appendChild(container);
    }
    return container;
  }

  function showInAppReminderToast(title, message, actionUrl) {
    const container = ensureReminderToastContainer();
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'reminder-toast';
    toast.setAttribute('role', 'alert');
    toast.innerHTML = `
      <div class="reminder-toast-icon">🔔</div>
      <div class="reminder-toast-content">
        <div class="reminder-toast-title">${escapeHTML(title)}</div>
        <div class="reminder-toast-body">${escapeHTML(message)}</div>
        ${actionUrl ? `<a href="${escapeHTML(actionUrl)}" class="reminder-toast-action">Start Lesson →</a>` : ''}
      </div>
      <button type="button" class="reminder-toast-close" aria-label="Dismiss">✕</button>
    `;

    const closeBtn = toast.querySelector('.reminder-toast-close');
    const dismiss = () => {
      toast.classList.add('toast-hiding');
      setTimeout(() => toast.remove(), 260);
    };

    if (closeBtn) closeBtn.onclick = dismiss;
    const actionBtn = toast.querySelector('.reminder-toast-action');
    if (actionBtn) {
      actionBtn.addEventListener('click', dismiss);
    }

    container.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) dismiss();
    }, 7500);
  }

  function updateUnifiedPermissionCardUI(modalEl) {
    const scope = modalEl || document.getElementById('reminderModal') || document;
    const card = scope.querySelector ? scope.querySelector('#reminderPermissionCard') : document.getElementById('reminderPermissionCard');
    if (!card) return detectNotificationCapability();

    const cap = detectNotificationCapability();
    const icon = card.querySelector('#permissionIcon');
    const title = card.querySelector('#permissionTitle');
    const text = card.querySelector('#permissionStatusText');
    const btn = card.querySelector('#requestPermissionBtn');

    card.className = cap.cardClass;
    card.dataset.capabilityMode = cap.mode;
    if (icon) icon.textContent = cap.icon;
    if (title) title.textContent = cap.title;
    if (text) text.textContent = cap.description;
    if (btn) {
      if (cap.canRequestPermission) {
        btn.style.display = 'inline-flex';
        btn.textContent = cap.buttonLabel || 'Allow Alerts';
      } else {
        btn.style.display = 'none';
      }
    }
    return cap;
  }

  function syncCalendarFallbackUI(modalEl, timeStr) {
    const scope = modalEl || document.getElementById('reminderModal');
    if (!scope) return;
    const { clean } = parseReminderTimeParts(timeStr);
    const formatted = formatTime12h(clean);
    const timeBadge = scope.querySelector('#calendarFallbackTimeLabel');
    const gcalLink = scope.querySelector('#reminderGoogleCalLink');
    const icsBtn = scope.querySelector('#downloadIcsReminderBtn');

    if (timeBadge) {
      timeBadge.textContent = formatted;
    }
    if (gcalLink) {
      gcalLink.href = buildGoogleCalendarUrl(clean);
    }
    if (icsBtn) {
      icsBtn.dataset.reminderTime = clean;
    }
  }

  async function requestUnifiedNotificationPermission(onResult) {
    const cap = detectNotificationCapability();
    if (!cap.canRequestPermission) {
      updateUnifiedPermissionCardUI();
      const status = cap.canSendNative ? 'granted' : cap.mode;
      if (typeof onResult === 'function') onResult(status);
      return status;
    }
    try {
      const permission = await window.Notification.requestPermission();
      updateUnifiedPermissionCardUI();
      if (typeof onResult === 'function') onResult(permission);
      return permission;
    } catch (e) {
      console.warn('Notification.requestPermission failed:', e);
      runtimeNotificationFailed = true;
      updateUnifiedPermissionCardUI();
      if (typeof onResult === 'function') onResult('denied');
      return 'denied';
    }
  }

  function sendReminderNotification(title, options = {}) {
    const bodyText = options.body || "Keep your learning streak going! Complete today's Chinese lesson.";
    const notifOptions = {
      body: bodyText,
      icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' rx='25' fill='%23ea580c'/><text x='50' y='68' font-size='50' text-anchor='middle' fill='%23ffffff' font-family='sans-serif'>语</text></svg>",
      badge: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🔔</text></svg>",
      tag: options.tag || 'linguapath-reminder',
      renotify: true
    };

    const cap = detectNotificationCapability();
    let sentNative = false;
    if (cap.canSendNative) {
      try {
        const notif = new window.Notification(title, notifOptions);
        notif.onclick = () => {
          try { window.focus(); } catch (_) {}
          if (options.url) {
            window.location.href = options.url;
          }
          try { notif.close(); } catch (_) {}
        };
        sentNative = true;
      } catch (e) {
        console.warn('Native Notification dispatch failed, falling back to in-app toast:', e);
        runtimeNotificationFailed = true;
        updateUnifiedPermissionCardUI();
      }
    }

    const toastMessage = options.isTest
      ? (sentNative
          ? `Native open-tab alert + in-app banner triggered for ${options.formattedTime || 'your study time'}.`
          : `In-app reminder preview shown! Browser alerts won't fire when closed here—use Calendar (.ics) or Google Calendar for reliable device alarms.`)
      : bodyText;

    showInAppReminderToast(title, toastMessage, options.url || 'lessons.html');
    return {
      sentNative,
      shownInApp: true,
      mode: detectNotificationCapability().mode
    };
  }

  function closeUnifiedReminderModal() {
    const modal = document.getElementById('reminderModal');
    if (!modal) return;
    modal.classList.remove('active');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }

  function openUniversalReminderModal() {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    if (!state || !state.user) {
      openAuthModal('signin');
      return;
    }
    navigateToAccountPage('settings');
  }

  function checkAndTriggerUnifiedDailyReminder() {
    const api = getAuthApi();
    if (!api || typeof api.getState !== 'function') return false;
    const st = api.getState();
    if (!st || !st.user) return false;

    const summary = getUnifiedProgressSummary(api);
    if (!summary.reminderEnabled || summary.completedToday) return false;

    const today = localDateStr();
    const prog = typeof api.getUserProgress === 'function' ? api.getUserProgress() : null;
    if (prog && prog.lastNotifiedDate === today) return false;

    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    const { hours, minutes } = parseReminderTimeParts(summary.reminderTime);
    const targetMinutes = hours * 60 + minutes;

    if (currentMinutes >= targetMinutes) {
      sendReminderNotification('JiedeEdu Daily Lesson Reminder', {
        body: "You haven't completed a lesson yet today. Practice now to keep your streak going.",
        tag: `daily-study-reminder-${today}`,
        url: 'lessons.html'
      });
      void triggerDeduplicatedStudentNotification({
        type: 'daily_reminder',
        dedupeKey: `daily_${today}`,
        title: 'Daily Practice Reminder',
        message: "You haven't completed a lesson yet today. Complete a quick lesson or flashcard session to keep your streak going.",
        actionUrl: 'lessons.html'
      });
      if (typeof api.saveReminderPreferences === 'function') {
        api.saveReminderPreferences({
          enabled: summary.reminderEnabled,
          time: summary.reminderTime,
          lastNotifiedDate: today
        }).catch(() => {});
      }
      syncMemberMenuTools();
      return true;
    }
    return false;
  }

  function matchSlotWeekdayToday(dayRaw, todayIndex) {
    const names = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const full = names[todayIndex] || '';
    const short = full.slice(0, 3);
    const s = String(dayRaw || '').toLowerCase();
    if (!s) return false;
    if (s.includes('daily') || s.includes('every day')) return true;
    return s.includes(full) || new RegExp(`\\b${short}\\b`, 'i').test(s);
  }

  function parseStartMinutesFromSlot(slot) {
    const rawStart = String(slot?.startTime || '').trim();
    const m = rawStart.match(/^(\d{1,2}):(\d{2})$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    const parsed = parseSlotTimeRangeSafe(slot?.timeRange || '');
    if (parsed.startTime) {
      const p = parsed.startTime.match(/^(\d{1,2}):(\d{2})$/);
      if (p) return Number(p[1]) * 60 + Number(p[2]);
    }
    return null;
  }

  async function checkUpcomingLiveClassReminders() {
    const api = getAuthApi();
    const st = api && typeof api.getState === 'function' ? api.getState() : null;
    const uid = String(st?.user?.uid || '').trim();
    if (!uid) return false;

    if (!accountHubClassesState.loading && accountHubClassesState.loadedUid !== uid) {
      await fetchMyClassesData(false);
    }
    const batches = Array.isArray(accountHubClassesState.batches) ? accountHubClassesState.batches : [];
    if (!batches.length) return false;

    const now = new Date();
    const todayIso = localDateStr();
    const todayWeekday = now.getDay();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    let triggeredAny = false;
    for (const batch of batches) {
      const slots = Array.isArray(batch.scheduleSlots) ? batch.scheduleSlots : [];
      for (const slot of slots) {
        if (!matchSlotWeekdayToday(slot.dayOfWeek, todayWeekday)) continue;
        const startDate = String(slot.startDate || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && startDate > todayIso) continue;
        const startMins = parseStartMinutesFromSlot(slot);
        if (startMins === null) continue;
        const minutesUntil = startMins - nowMinutes;
        if (minutesUntil < 0 || minutesUntil > 30) continue;

        const slotId = String(slot.id || slot.slotId || `${slot.dayOfWeek}_${slot.startTime || startMins}`).replace(/\s+/g, '_');
        const dedupeKey = `class_soon_${batch.batchId}_${slotId}_${todayIso}`;
        if (triggeredNotifKeysSession.has(dedupeKey)) continue;
        const alreadyInFeed = (accountHubNotifState.notifications || []).some((n) => n.dedupeKey === dedupeKey);
        if (alreadyInFeed) {
          triggeredNotifKeysSession.add(dedupeKey);
          continue;
        }
        triggeredNotifKeysSession.add(dedupeKey);

        const timeLabel = slot.startTime && slot.endTime
          ? `${slot.startTime} – ${slot.endTime}`
          : (slot.startTime || slot.timeRange || 'Now');
        const whenText = minutesUntil === 0 ? 'starting now' : `starting in ${minutesUntil} min`;
        const meetingUrl = /^https?:\/\//i.test(String(slot.meetingUrl || '').trim())
          ? String(slot.meetingUrl).trim()
          : '';
        await triggerDeduplicatedStudentNotification({
          type: 'class_starting',
          dedupeKey,
          batchId: batch.batchId || '',
          title: `Class Starting Soon: ${batch.name || 'Live Class'}`,
          message: `Your ${slot.platform || 'online'} class (${timeLabel}) is ${whenText}.${slot.topic ? ` Topic: ${slot.topic}.` : ''}`,
          scheduleSummary: `${slot.dayOfWeek || ''} ${timeLabel}`.trim(),
          meetingUrl,
          actionUrl: 'account.html?section=classes',
          startDate
        });
        triggeredAny = true;
      }
    }
    return triggeredAny;
  }

  function startPreClassReminderScheduler() {
    const api = getAuthApi();
    const st = api && typeof api.getState === 'function' ? api.getState() : null;
    if (!st || !st.user) {
      if (preClassCheckTimerId !== null) {
        clearInterval(preClassCheckTimerId);
        preClassCheckTimerId = null;
      }
      return;
    }
    void checkUpcomingLiveClassReminders();
    if (preClassCheckTimerId === null) {
      preClassCheckTimerId = setInterval(() => {
        void checkUpcomingLiveClassReminders();
      }, 60000);
    }
  }

  function stopUnifiedDailyReminderScheduler() {
    if (reminderSchedulerTimerId !== null) {
      clearInterval(reminderSchedulerTimerId);
      reminderSchedulerTimerId = null;
    }
  }

  function startUnifiedDailyReminderScheduler() {
    const api = getAuthApi();
    const st = api && typeof api.getState === 'function' ? api.getState() : null;
    if (!st || !st.user) {
      stopUnifiedDailyReminderScheduler();
      return;
    }
    const summary = getUnifiedProgressSummary(api);
    if (!summary.reminderEnabled) {
      stopUnifiedDailyReminderScheduler();
      return;
    }
    checkAndTriggerUnifiedDailyReminder();
    if (reminderSchedulerTimerId === null) {
      reminderSchedulerTimerId = setInterval(checkAndTriggerUnifiedDailyReminder, 60000);
    }
  }

  // --- Post-Lesson Review Popup Modal (Open to all visitors who finish a lesson) ---
  const RATING_LABELS = {
    1: 'Needs Improvement',
    2: 'Fair',
    3: 'Good',
    4: 'Very Good',
    5: 'Excellent'
  };

  const reviewState = {
    open: false,
    lessonId: '',
    title: 'Mandarin Lesson',
    audience: 'Lesson',
    source: 'lessons',
    rating: 5,
    submitting: false,
    submitted: false,
    savedReview: null,
    isSignedIn: false,
    studentUsername: '',
    errorMsg: ''
  };

  function ensureReviewModalRoot() {
    let backdrop = document.getElementById('linguaReviewModal');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'linguaReviewModal';
      backdrop.className = 'lp-review-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');
      backdrop.setAttribute('aria-hidden', 'true');
      backdrop.setAttribute('aria-labelledby', 'lpReviewModalTitle');
      document.body.appendChild(backdrop);

      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop && !reviewState.submitting) {
          closeLessonReviewModal();
        }
      });
    }
    return backdrop;
  }

  function closeLessonReviewModal() {
    reviewState.open = false;
    reviewState.submitting = false;
    const backdrop = document.getElementById('linguaReviewModal');
    if (backdrop) {
      backdrop.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('lp-modal-open');
  }

  function openLessonReviewModal(lessonInfo = {}) {
    const api = getAuthApi();
    const authState = api ? api.getState() : null;
    const rawId = String(lessonInfo.lessonId || lessonInfo.id || 'lesson').trim();
    const rawTitle = String(lessonInfo.title || rawId || 'Mandarin Lesson').trim();
    const rawAudience = String(lessonInfo.audience || 'Curriculum').trim();
    const rawSource = String(lessonInfo.source || '').trim().toLowerCase();
    const resolvedSource =
      rawSource === 'stories' || rawSource === 'story'
        ? 'stories'
        : rawSource === 'lessons' || rawSource === 'lesson'
        ? 'lessons'
        : /story|stories/i.test(rawAudience)
        ? 'stories'
        : 'lessons';

    const isSignedIn = Boolean(authState && authState.user);
    const emailStr = String(authState?.profile?.email || authState?.user?.email || '').trim();
    const emailPrefix = emailStr.includes('@') ? emailStr.split('@')[0] : '';
    const studentUsername = isSignedIn
      ? String(authState?.profile?.username || authState?.user?.displayName || emailPrefix || 'Student').trim()
      : '';

    reviewState.open = true;
    reviewState.lessonId = rawId;
    reviewState.title = rawTitle;
    reviewState.audience = rawAudience;
    reviewState.source = resolvedSource;
    reviewState.rating = 5;
    reviewState.submitting = false;
    reviewState.submitted = false;
    reviewState.savedReview = null;
    reviewState.isSignedIn = isSignedIn;
    reviewState.studentUsername = studentUsername;
    reviewState.errorMsg = '';

    renderReviewModal('', '');
  }

  function renderReviewModal(prefillGuestName = '', prefillComment = '') {
    if (!reviewState.open) return;
    const backdrop = ensureReviewModalRoot();
    const ratingText = RATING_LABELS[reviewState.rating] || 'Excellent';
    const sourceLabel = reviewState.source === 'stories' ? 'Stories' : 'Lessons';

    if (reviewState.submitted) {
      const saved = reviewState.savedReview || {};
      const displayUser = saved.username || reviewState.studentUsername || prefillGuestName || 'Guest';
      const displayRating = Number(saved.rating) || reviewState.rating;
      const displayRatingText = RATING_LABELS[displayRating] || ratingText;
      backdrop.innerHTML = `
        <div class="lp-review-card">
          <div class="lp-modal-header">
            <div>
              <span class="lp-modal-eyebrow">${escapeHTML(sourceLabel)} · Review Saved</span>
              <h2 id="lpReviewModalTitle">Thank You for Your Review</h2>
            </div>
            <button type="button" class="lp-modal-close" id="lpCloseReviewModalBtn" aria-label="Close review modal">✕</button>
          </div>

          <div class="lp-review-sent-box">
            <div class="lp-review-sent-icon" aria-hidden="true">✓</div>
            <h3>Review submitted for "${escapeHTML(reviewState.title)}"</h3>
            <p class="lp-muted">
              Saved under <strong>${escapeHTML(displayUser)}</strong> (${displayRating}/5 · ${escapeHTML(displayRatingText)}).
              Thank you for helping us improve our Mandarin lessons and stories.
            </p>
            <div class="lp-review-sent-actions">
              <button type="button" class="lp-btn lp-btn-primary" id="lpReviewDoneCloseBtn">Done</button>
            </div>
          </div>
        </div>
      `;
    } else {
      backdrop.innerHTML = `
        <div class="lp-review-card">
          <div class="lp-modal-header">
            <div>
              <span class="lp-modal-eyebrow">${escapeHTML(sourceLabel)} · Share Feedback</span>
              <h2 id="lpReviewModalTitle">Leave a Review</h2>
            </div>
            <button type="button" class="lp-modal-close" id="lpCloseReviewModalBtn" aria-label="Close review modal">✕</button>
          </div>

          <p class="lp-review-lesson-subtitle">
            Reviewing: <strong>${escapeHTML(reviewState.title)}</strong>
          </p>

          ${
            reviewState.errorMsg
              ? `<div class="lp-feedback lp-feedback-error" role="alert">${escapeHTML(reviewState.errorMsg)}</div>`
              : ''
          }

          <form id="lpLessonReviewForm" class="lp-form" novalidate>
            <div class="lp-field">
              <div class="lp-field-label-row">
                <label id="lpReviewRatingLabel">Your Rating *</label>
                <span class="lp-review-rating-text" id="lpReviewRatingValue">${reviewState.rating} / 5 · ${escapeHTML(ratingText)}</span>
              </div>
              <div class="lp-star-group" role="radiogroup" aria-labelledby="lpReviewRatingLabel">
                ${[1, 2, 3, 4, 5]
                  .map(
                    (num) => `
                  <button
                    type="button"
                    class="lp-star-btn ${num <= reviewState.rating ? 'is-active' : ''}"
                    data-review-star="${num}"
                    role="radio"
                    aria-checked="${num === reviewState.rating ? 'true' : 'false'}"
                    aria-label="Rate ${num} out of 5 stars (${RATING_LABELS[num]})"
                  >★</button>
                `
                  )
                  .join('')}
              </div>
            </div>

            ${
              reviewState.isSignedIn
                ? `
                  <div class="lp-review-identity-bar">
                    <span class="lp-review-identity-label">Posting as</span>
                    <strong class="lp-review-identity-name">${escapeHTML(reviewState.studentUsername)}</strong>
                    <span class="lp-review-identity-role">· Student</span>
                  </div>
                `
                : `
                  <div class="lp-field">
                    <label for="lpReviewName">Your Name *</label>
                    <input type="text" id="lpReviewName" maxlength="80" value="${escapeHTML(prefillGuestName)}" placeholder="Enter your name" required />
                  </div>
                `
            }

            <div class="lp-field">
              <label for="lpReviewComment">Your Review *</label>
              <textarea id="lpReviewComment" rows="4" maxlength="1500" placeholder="Share what you liked or what we can improve..." required>${escapeHTML(prefillComment)}</textarea>
            </div>

            <div class="lp-review-footer-actions">
              <button type="button" class="lp-btn lp-btn-secondary" id="lpReviewSkipBtn" ${reviewState.submitting ? 'disabled' : ''}>Maybe Later</button>
              <button type="submit" class="lp-btn lp-btn-primary" id="lpReviewSubmitBtn" ${reviewState.submitting ? 'disabled' : ''}>${reviewState.submitting ? 'Submitting...' : 'Submit Review'}</button>
            </div>
          </form>
        </div>
      `;
    }

    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.classList.add('lp-modal-open');
    bindReviewModalEvents();
  }

  function bindReviewModalEvents() {
    const closeBtn = document.getElementById('lpCloseReviewModalBtn');
    if (closeBtn) closeBtn.onclick = () => { if (!reviewState.submitting) closeLessonReviewModal(); };

    const skipBtn = document.getElementById('lpReviewSkipBtn');
    if (skipBtn) skipBtn.onclick = () => { if (!reviewState.submitting) closeLessonReviewModal(); };

    const doneBtn = document.getElementById('lpReviewDoneCloseBtn');
    if (doneBtn) doneBtn.onclick = closeLessonReviewModal;

    document.querySelectorAll('[data-review-star]').forEach((starBtn) => {
      starBtn.onclick = () => {
        if (reviewState.submitting) return;
        const val = parseInt(starBtn.dataset.reviewStar, 10);
        if (val >= 1 && val <= 5) {
          reviewState.rating = val;
          reviewState.errorMsg = '';
          const ratingValueEl = document.getElementById('lpReviewRatingValue');
          if (ratingValueEl) {
            ratingValueEl.textContent = `${val} / 5 · ${RATING_LABELS[val]}`;
          }
          document.querySelectorAll('[data-review-star]').forEach((b) => {
            const s = parseInt(b.dataset.reviewStar, 10);
            b.classList.toggle('is-active', s <= val);
            b.setAttribute('aria-checked', s === val ? 'true' : 'false');
          });
        }
      };
    });

    const form = document.getElementById('lpLessonReviewForm');
    if (form) {
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (reviewState.submitting) return;

        const guestNameVal = reviewState.isSignedIn
          ? ''
          : (document.getElementById('lpReviewName')?.value?.trim() || '');
        const commentVal = document.getElementById('lpReviewComment')?.value?.trim() || '';

        if (!reviewState.isSignedIn && !guestNameVal) {
          reviewState.errorMsg = 'Please enter your name before submitting your review.';
          renderReviewModal(guestNameVal, commentVal);
          return;
        }
        if (!commentVal || commentVal.length < 2) {
          reviewState.errorMsg = 'Please write a short review before submitting.';
          renderReviewModal(guestNameVal, commentVal);
          return;
        }

        reviewState.submitting = true;
        reviewState.errorMsg = '';
        renderReviewModal(guestNameVal, commentVal);

        try {
          const api = getAuthApi();
          const token =
            reviewState.isSignedIn && api && typeof api.getIdToken === 'function'
              ? await api.getIdToken().catch(() => '')
              : '';
          const headers = { 'Content-Type': 'application/json' };
          if (token) headers.Authorization = `Bearer ${token}`;

          const payload = {
            source: reviewState.source,
            itemId: reviewState.lessonId,
            itemTitle: reviewState.title,
            audience: reviewState.audience,
            rating: reviewState.rating,
            reviewText: commentVal,
            guestName: guestNameVal
          };

          let res = null;
          let data = {};
          if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
            const attempt = await window.LinguaBackend.fetchApiWithFailover('/api/reviews', {
              method: 'POST',
              headers,
              credentials: 'same-origin',
              body: JSON.stringify(payload)
            });
            res = attempt.res;
            data = (attempt.parsed && attempt.parsed.data) || {};
          } else {
            const isNative = Boolean(
              window.__JIEDE_MOBILE_APP__ === true ||
              window.location.protocol === 'capacitor:' ||
              window.location.protocol === 'ionic:'
            );
            const fallbackUrl = isNative
              ? 'https://edu-learning-hub.suyi-huper.workers.dev/api/reviews'
              : '/api/reviews';
            res = await fetch(fallbackUrl, {
              method: 'POST',
              headers,
              credentials: 'same-origin',
              body: JSON.stringify(payload)
            }).catch(() => null);
            if (!res) {
              throw new Error('Could not reach the server. Please check your connection and try again.');
            }
            data = await res.json().catch(() => ({}));
          }

          if (!res) {
            throw new Error('Could not reach the server. Please check your connection and try again.');
          }
          if (!res.ok || !data || data.success === false) {
            throw new Error(data?.error || 'Could not save your review. Please try again.');
          }

          reviewState.submitting = false;
          reviewState.submitted = true;
          reviewState.savedReview = data.review || null;
          reviewState.errorMsg = '';
          showToast('Thank you! Your review has been saved.');
          renderReviewModal(guestNameVal, '');
        } catch (err) {
          reviewState.submitting = false;
          reviewState.errorMsg = err?.message || 'Could not save your review. Please try again.';
          renderReviewModal(guestNameVal, commentVal);
        }
      };
    }
  }

  // Global button delegation for Account & Member Reminder triggers
  document.addEventListener('click', (e) => {
    const headerAccBtn = e.target.closest('#headerAccountBtn');
    if (headerAccBtn) {
      e.preventDefault();
      e.stopPropagation();
      const api = getAuthApi();
      const state = api ? api.getState() : null;
      if (state && state.user) {
        if (typeof window.toggleLinguaAccountMenu === 'function') {
          window.toggleLinguaAccountMenu();
        } else {
          navigateToAccountPage('profile');
        }
      } else {
        if (typeof window.closeLinguaAccountMenu === 'function') {
          window.closeLinguaAccountMenu();
        }
        openAuthModal('signin');
      }
      return;
    }

    const signOutTrigger = e.target.closest('#accountDropSignOutBtn, #mobileSignOutBtn');
    if (signOutTrigger) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.closeLinguaAccountMenu === 'function') {
        window.closeLinguaAccountMenu();
      }
      if (typeof window.closeLinguaMenu === 'function') {
        window.closeLinguaMenu();
      }
      const api = getAuthApi();
      if (!api || typeof api.logout !== 'function') return;
      openSignOutConfirmModal({
        triggerEl: signOutTrigger,
        onConfirm: async () => {
          await api.logout();
          showToast('Signed out.', 'info');
        }
      });
      return;
    }

    const trigger = e.target.closest('#accountDropProfileBtn, #mobileAccountBtn, [data-open-account]');
    if (trigger) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.closeLinguaAccountMenu === 'function') {
        window.closeLinguaAccountMenu();
      }
      if (typeof window.closeLinguaMenu === 'function') {
        window.closeLinguaMenu();
      }
      const api = getAuthApi();
      const state = api ? api.getState() : null;
      if (state && state.user) {
        const targetSection = trigger.getAttribute('data-account-section') || 'profile';
        navigateToAccountPage(targetSection);
      } else {
        openAuthModal('signin');
      }
      return;
    }

    const remTrigger = e.target.closest('#reminderBellBtn');
    if (remTrigger) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.closeLinguaMenu === 'function') {
        window.closeLinguaMenu();
      }
      const api = getAuthApi();
      const state = api ? api.getState() : null;
      if (state && state.user) {
        navigateToAccountPage('settings');
      } else {
        openAuthModal('signin');
      }
      return;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const remModal = document.getElementById('reminderModal');
      if (remModal && remModal.classList.contains('active')) {
        closeUnifiedReminderModal();
        return;
      }
      if (reviewState.open) {
        closeLessonReviewModal();
        return;
      }
      if (modalMode !== 'closed') {
        if (
          modalMode === 'registering' &&
          (registrationState.phase === 'pending' ||
            registrationState.phase === 'awaiting_verification' ||
            registrationState.phase === 'verifying_link')
        ) {
          return;
        }
        closeModal();
      }
    }
  });

  // =========================================================================
  // Session Inactivity Auto-Logout Guard (Student & Teacher Accounts Only)
  // =========================================================================
  const INACTIVITY_STORAGE_KEY = 'linguapath_inactivity_last_ts';
  const INACTIVITY_WARNING_MAX_MS = 60 * 1000;
  let inactivityTickTimer = null;
  let inactivityWarningOpen = false;
  let inactivityLoggingOut = false;
  let inactivityTrackedUid = null;
  let inactivityLastTouchWriteMs = 0;

  function isInactivityMonitoredState(st) {
    if (!st || !st.user || !st.user.uid) return false;
    const emailLower = String(st.user.email || st.profile?.email || '').trim().toLowerCase();
    const roleLower = String(st.profile?.role || st.user?.role || '').trim().toLowerCase();
    // Strictly exempt Admin accounts from inactivity auto-logout
    if (st.isAdmin === true || roleLower === 'admin' || emailLower === 'syndkyaw@gmail.com') {
      return false;
    }
    return roleLower === 'student' || roleLower === 'teacher' || !roleLower;
  }

  function getConfiguredInactivityMinutes() {
    const api = getAuthApi();
    let raw = null;
    try {
      if (api && typeof api.getSiteConfig === 'function') {
        const cfg = api.getSiteConfig();
        if (cfg && cfg.inactivityTimeoutMinutes !== undefined) {
          raw = Number(cfg.inactivityTimeoutMinutes);
        }
      }
    } catch (_) {}
    if (!Number.isFinite(raw)) {
      try {
        const cached = window.__INITIAL_SITE_CONFIG_CACHE__;
        if (cached && cached.inactivityTimeoutMinutes !== undefined) {
          raw = Number(cached.inactivityTimeoutMinutes);
        }
      } catch (_) {}
    }
    if (!Number.isFinite(raw)) return 60;
    return Math.max(5, Math.min(1440, Math.round(raw)));
  }

  function formatInactivityDurationText(mins) {
    const m = Math.max(5, Math.min(1440, Math.round(Number(mins) || 60)));
    if (m % 60 === 0) {
      const h = m / 60;
      return `${h} ${h === 1 ? 'hour' : 'hours'}`;
    }
    return `${m} minutes`;
  }

  function formatCountdownSeconds(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }

  function readStoredActivityTs(uid) {
    if (!uid) return 0;
    try {
      const raw = localStorage.getItem(INACTIVITY_STORAGE_KEY);
      if (!raw) return 0;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.uid === uid && Number.isFinite(Number(parsed.ts))) {
        return Number(parsed.ts);
      }
    } catch (_) {}
    return 0;
  }

  function writeStoredActivityTs(uid, ts) {
    if (!uid) return;
    try {
      localStorage.setItem(INACTIVITY_STORAGE_KEY, JSON.stringify({ uid, ts }));
    } catch (_) {}
  }

  function clearStoredActivityTs() {
    try {
      localStorage.removeItem(INACTIVITY_STORAGE_KEY);
    } catch (_) {}
  }

  function isAnyLessonVideoActivelyPlaying() {
    try {
      const videos = document.querySelectorAll('video');
      for (let i = 0; i < videos.length; i++) {
        const v = videos[i];
        if (v && !v.paused && !v.ended && v.readyState >= 2) {
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function pauseAllActiveMediaOnLogout() {
    try {
      document.querySelectorAll('video, audio').forEach((mediaEl) => {
        try {
          if (mediaEl && !mediaEl.paused && typeof mediaEl.pause === 'function') {
            mediaEl.pause();
          }
        } catch (_) {}
      });
    } catch (_) {}
  }

  function ensureInactivityWarningModal() {
    let el = document.getElementById('lpInactivityWarningBackdrop');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'lpInactivityWarningBackdrop';
    el.className = 'lp-inactivity-backdrop';
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'lpInactivityTitle');
    el.hidden = true;
    el.innerHTML = `
      <div class="lp-inactivity-card">
        <div class="lp-inactivity-icon" aria-hidden="true">⏱</div>
        <h3 id="lpInactivityTitle" class="lp-inactivity-title">Session Expiring Soon</h3>
        <p class="lp-inactivity-copy">
          You have been inactive for a while. For your account security, you will be automatically logged out in:
        </p>
        <div class="lp-inactivity-countdown" id="lpInactivityCountdown">1:00</div>
        <p class="lp-inactivity-sub">
          Click <strong>Stay Signed In</strong> to continue your session, or sign in again anytime.
        </p>
        <div class="lp-inactivity-actions">
          <button type="button" class="lp-btn lp-btn-secondary" id="lpInactivityLogoutBtn">Log Out Now</button>
          <button type="button" class="lp-btn lp-btn-primary" id="lpInactivityStayBtn">Stay Signed In</button>
        </div>
      </div>
    `;
    document.body.appendChild(el);

    const stayBtn = el.querySelector('#lpInactivityStayBtn');
    const logoutBtn = el.querySelector('#lpInactivityLogoutBtn');
    if (stayBtn) {
      stayBtn.onclick = () => {
        recordUserActivity(true);
        hideInactivityWarningModal();
      };
    }
    if (logoutBtn) {
      logoutBtn.onclick = () => {
        void executeInactivityAutoLogout(false);
      };
    }
    return el;
  }

  function showInactivityWarningModal(remainingMs) {
    const el = ensureInactivityWarningModal();
    const countdownEl = el.querySelector('#lpInactivityCountdown');
    if (countdownEl) {
      countdownEl.textContent = formatCountdownSeconds(remainingMs);
    }
    if (!inactivityWarningOpen) {
      inactivityWarningOpen = true;
      el.hidden = false;
      requestAnimationFrame(() => el.classList.add('is-open'));
    }
  }

  function hideInactivityWarningModal() {
    inactivityWarningOpen = false;
    const el = document.getElementById('lpInactivityWarningBackdrop');
    if (el) {
      el.classList.remove('is-open');
      el.hidden = true;
    }
  }

  function recordUserActivity(force = false) {
    if (!inactivityTrackedUid || inactivityLoggingOut) return;
    // While warning modal is open, require explicit Stay Signed In (or video playback) to dismiss
    if (inactivityWarningOpen && !force) return;
    const now = Date.now();
    if (!force && now - inactivityLastTouchWriteMs < 5000) return;
    inactivityLastTouchWriteMs = now;
    writeStoredActivityTs(inactivityTrackedUid, now);
  }

  async function executeInactivityAutoLogout(dueToTimeout = true) {
    if (inactivityLoggingOut) return;
    inactivityLoggingOut = true;
    hideInactivityWarningModal();
    clearStoredActivityTs();
    stopInactivityMonitorLoop();
    pauseAllActiveMediaOnLogout();

    const mins = getConfiguredInactivityMinutes();
    const durationText = formatInactivityDurationText(mins);
    const api = getAuthApi();
    try {
      if (api && typeof api.logout === 'function') {
        await api.logout();
      }
    } catch (_) {}

    inactivityTrackedUid = null;
    inactivityLoggingOut = false;

    const msg = dueToTimeout
      ? `You were automatically logged out after ${durationText} of inactivity. Please sign in again to continue.`
      : 'You have been signed out. Please sign in again to continue.';
    feedbackBanner = { type: dueToTimeout ? 'error' : 'info', text: msg };
    authTab = 'signin';
    modalMode = 'auth';
    showToast(msg, dueToTimeout ? 'error' : 'info');
    renderModal();
  }

  function evaluateInactivityTick() {
    const api = getAuthApi();
    const curState = api && typeof api.getState === 'function' ? api.getState() : null;
    if (!isInactivityMonitoredState(curState)) {
      stopInactivityMonitorLoop();
      hideInactivityWarningModal();
      return;
    }
    const uid = curState.user.uid;
    inactivityTrackedUid = uid;

    // Active lesson video playback counts as user activity
    if (isAnyLessonVideoActivelyPlaying()) {
      recordUserActivity(true);
      if (inactivityWarningOpen) {
        hideInactivityWarningModal();
      }
      return;
    }

    const timeoutMinutes = getConfiguredInactivityMinutes();
    const timeoutMs = timeoutMinutes * 60 * 1000;
    const warningWindowMs = Math.min(INACTIVITY_WARNING_MAX_MS, Math.floor(timeoutMs / 3));

    let lastTs = readStoredActivityTs(uid);
    const now = Date.now();
    if (!lastTs || lastTs > now + 5000) {
      lastTs = now;
      writeStoredActivityTs(uid, now);
    }

    const elapsedMs = now - lastTs;
    const remainingMs = timeoutMs - elapsedMs;

    if (remainingMs <= 0) {
      void executeInactivityAutoLogout(true);
      return;
    }

    if (remainingMs <= warningWindowMs) {
      showInactivityWarningModal(remainingMs);
    } else if (inactivityWarningOpen) {
      hideInactivityWarningModal();
    }
  }

  function startInactivityMonitorLoop() {
    if (inactivityTickTimer) return;
    // Check every 1 second so the countdown popup stays smooth and expiry triggers promptly
    inactivityTickTimer = setInterval(evaluateInactivityTick, 1000);
  }

  function stopInactivityMonitorLoop() {
    if (inactivityTickTimer) {
      clearInterval(inactivityTickTimer);
      inactivityTickTimer = null;
    }
  }

  function syncInactivityMonitorWithAuth(st, userChanged) {
    if (!isInactivityMonitoredState(st)) {
      inactivityTrackedUid = null;
      stopInactivityMonitorLoop();
      hideInactivityWarningModal();
      return;
    }
    const uid = st.user.uid;
    const prevUid = inactivityTrackedUid;
    inactivityTrackedUid = uid;

    // On fresh sign-in or user switch, seed a brand-new activity timestamp
    if (userChanged || prevUid !== uid) {
      const existingTs = readStoredActivityTs(uid);
      const timeoutMs = getConfiguredInactivityMinutes() * 60 * 1000;
      if (!existingTs || userChanged || Date.now() - existingTs >= timeoutMs) {
        writeStoredActivityTs(uid, Date.now());
      }
    }
    startInactivityMonitorLoop();
    evaluateInactivityTick();
  }

  ['mousedown', 'mousemove', 'keydown', 'touchstart', 'scroll', 'click', 'pointerdown'].forEach((evtName) => {
    window.addEventListener(
      evtName,
      () => {
        recordUserActivity(false);
      },
      { passive: true, capture: true }
    );
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      evaluateInactivityTick();
    }
  });

  window.addEventListener('focus', () => {
    evaluateInactivityTick();
  });

  window.addEventListener('storage', (e) => {
    if (e.key === INACTIVITY_STORAGE_KEY && inactivityTrackedUid) {
      evaluateInactivityTick();
    }
  });

  async function syncPendingUnlockStatus(opts = {}) {
    const api = getAuthApi();
    if (!api || typeof api.refreshStudentAccessAndRequests !== 'function') {
      return { synced: false, unlockedChanged: false };
    }
    const state = api.getState ? api.getState() : null;
    if (!state || !state.user || state.isAdmin) {
      return { synced: false, unlockedChanged: false };
    }
    const pendingList = getActivePendingRequestsList(state);
    const beforePendingIds = pendingList.map((r) => String(r.requestId || '')).sort().join(',');
    const hasDraft = Boolean(getKyatUnlockDraft());
    if (!opts.force && pendingList.length === 0 && !hasDraft) {
      return { synced: false, unlockedChanged: false };
    }

    const now = Date.now();
    const minIntervalMs = Number(opts.minIntervalMs || 12000);
    if (!opts.force && now - lastAutoUnlockSyncMs < minIntervalMs) {
      return { synced: false, unlockedChanged: false };
    }
    lastAutoUnlockSyncMs = now;

    const beforeSig = computeUnlockSignature(state);
    try {
      const res = await api.refreshStudentAccessAndRequests({ force: true });
      const nextState = api.getState ? api.getState() : state;
      const afterSig = computeUnlockSignature(nextState);
      const afterPendingList = getActivePendingRequestsList(nextState);
      const afterPendingIds = afterPendingList.map((r) => String(r.requestId || '')).sort().join(',');
      const pendingChanged = beforePendingIds !== afterPendingIds;
      const unlockedChanged = Boolean(beforeSig && afterSig && afterSig !== beforeSig);
      lastKnownUnlockSig = afterSig || lastKnownUnlockSig;

      const draft = getKyatUnlockDraft();
      if (draft && isTargetAlreadyUnlocked(nextState, draft)) {
        clearKyatUnlockDraft({ silent: true });
      }
      if (unlockedChanged) {
        showToast('Payment verified! Your new lesson or course access is now unlocked.');
        if (modalMode === 'subscribe') {
          feedbackBanner = {
            type: 'success',
            text: 'Payment verified! Your access is now unlocked on your account.'
          };
          renderModal();
        }
      } else if (pendingChanged && modalMode === 'subscribe') {
        renderModal();
      }
      dispatchKyatStateChanged({
        reason: unlockedChanged ? 'unlock_approved' : pendingChanged ? 'unlock_status_changed' : 'auto_synced',
        unlockedChanged,
        pendingChanged,
        profileUpdated: Boolean(res?.profileUpdated)
      });
      return { synced: true, unlockedChanged, pendingChanged, profileUpdated: Boolean(res?.profileUpdated) };
    } catch (_) {
      return { synced: false, unlockedChanged: false };
    }
  }

  // React to auth/catalog changes
  function onAuthChange(state) {
    updateHeaderAccountUI(state);
    syncMemberMenuTools(state);

    const newUid = state.user ? state.user.uid : null;
    const authUserChanged = newUid !== lastAuthUserUid;
    lastAuthUserUid = newUid;

    syncInactivityMonitorWithAuth(state, authUserChanged);

    const nextSig = computeUnlockSignature(state);
    if (lastKnownUnlockSig && nextSig && nextSig !== lastKnownUnlockSig && !authUserChanged) {
      const draft = getKyatUnlockDraft();
      if (draft && isTargetAlreadyUnlocked(state, draft)) {
        clearKyatUnlockDraft({ silent: true });
      }
      dispatchKyatStateChanged({ reason: 'unlock_changed' });
    }
    lastKnownUnlockSig = nextSig;

    if (state.ready && state.user && !state.isAdmin) {
      const hasPending = getActivePendingRequestsList(state).length > 0;
      if (hasPending) {
        syncPendingUnlockStatus({ minIntervalMs: 15000 }).catch(() => {});
      }
    }

    if (modalMode === 'registering') {
      return;
    }

    if (authUserChanged) {
      accountHubClassesState = { loading: false, loadedUid: '', error: '', batches: [] };
      accountHubNotifState = {
        loading: false,
        loadedUid: '',
        notifications: [],
        unreadCount: 0,
        emailNotificationsEnabled: false,
        savingEmailPref: false
      };
      triggeredNotifKeysSession.clear();
    }

    if (modalMode !== 'closed') {
      // Avoid blowing away typed input unless the user signed in/out or changed tabs explicitly
      if (authUserChanged || (modalMode === 'account' && accountTab === 'profile')) {
        const activeEl = document.activeElement;
        const isEditingInput = activeEl && activeEl.closest('#linguaAuthModal') && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName);
        if (!isEditingInput || authUserChanged) {
          renderModal();
        }
      }
    } else if (isAccountPageMounted()) {
      const activeEl = document.activeElement;
      const isEditingHubInput =
        activeEl && activeEl.closest('#accountHubRoot') && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName);
      if (!isEditingHubInput || authUserChanged) {
        renderAccountPage();
      }
    }
  }

  // =========================================================================
  // Dedicated Account Hub Page (account.html)
  // 5 Sub-Pages: Profile, Membership, My Progress, My Classes, Settings
  // =========================================================================
  const ACCOUNT_HUB_NAV_ITEMS = [
    {
      id: 'profile',
      label: 'Profile',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="8" r="4"/></svg>'
    },
    {
      id: 'membership',
      label: 'Membership',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>'
    },
    {
      id: 'progress',
      label: 'My Progress',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>'
    },
    {
      id: 'classes',
      label: 'My Classes',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>'
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>'
    }
  ];

  async function fetchMyClassesData(force = false) {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    const uid = String(state?.user?.uid || '').trim();
    if (!uid) return;
    if (accountHubClassesState.loading) return;
    if (!force && accountHubClassesState.loadedUid === uid && !accountHubClassesState.error) return;

    accountHubClassesState = {
      ...accountHubClassesState,
      loading: true,
      error: ''
    };
    if (isAccountPageMounted() && accountHubTab === 'classes') {
      renderAccountPage();
    }

    try {
      const token = api && typeof api.getIdToken === 'function' ? await api.getIdToken() : '';
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      let res = null;
      let data = {};
      if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
        const attempt = await window.LinguaBackend.fetchApiWithFailover('/api/my-classes', {
          method: 'GET',
          headers,
          credentials: 'same-origin'
        });
        res = attempt.res;
        data = (attempt.parsed && attempt.parsed.data) || {};
      } else {
        const isNative = Boolean(
          window.__JIEDE_MOBILE_APP__ === true ||
          window.location.protocol === 'capacitor:' ||
          window.location.protocol === 'ionic:'
        );
        const fallbackUrl = isNative
          ? 'https://edu-learning-hub.suyi-huper.workers.dev/api/my-classes'
          : '/api/my-classes';
        res = await fetch(fallbackUrl, { method: 'GET', headers, credentials: 'same-origin' }).catch(() => null);
        if (!res) {
          throw new Error('Could not reach the classes server. Please check your connection and try again.');
        }
        data = await res.json().catch(() => ({}));
      }
      if (!res) {
        throw new Error('Could not reach the classes server. Please check your connection and try again.');
      }
      if (!res.ok || !data || data.success === false) {
        throw new Error((data && data.error) || `Unable to load your classes (HTTP ${res.status}).`);
      }

      accountHubClassesState = {
        loading: false,
        loadedUid: uid,
        error: '',
        batches: Array.isArray(data.batches) ? data.batches : []
      };
    } catch (err) {
      accountHubClassesState = {
        loading: false,
        loadedUid: uid,
        error: err instanceof Error ? err.message : 'Unable to load your classes right now.',
        batches: accountHubClassesState.batches || []
      };
    }

    if (isAccountPageMounted() && accountHubTab === 'classes') {
      renderAccountPage();
    }
  }

  function parseSlotTimeRangeSafe(raw) {
    const m = String(raw || '').match(/(\d{1,2}):(\d{2})\s*[-–—to]+\s*(\d{1,2}):(\d{2})/i);
    if (!m) return { startTime: '', endTime: '' };
    const padH = (n) => String(Math.min(23, Math.max(0, Number(n) || 0))).padStart(2, '0');
    const padM = (n) => String(Math.min(59, Math.max(0, Number(n) || 0))).padStart(2, '0');
    return {
      startTime: `${padH(m[1])}:${padM(m[2])}`,
      endTime: `${padH(m[3])}:${padM(m[4])}`
    };
  }

  function formatNotifDateShort(dateStr) {
    const clean = String(dateStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
    const d = new Date(`${clean}T00:00:00`);
    if (Number.isNaN(d.getTime())) return clean;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  async function apiFetchNotificationsEndpoint(path, method = 'GET', bodyObj = null) {
    const api = getAuthApi();
    const token = api && typeof api.getIdToken === 'function' ? await api.getIdToken() : '';
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    if (bodyObj !== null) headers['Content-Type'] = 'application/json';
    const reqInit = {
      method,
      headers,
      credentials: 'same-origin'
    };
    if (bodyObj !== null) reqInit.body = JSON.stringify(bodyObj);

    if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
      const attempt = await window.LinguaBackend.fetchApiWithFailover(path, reqInit);
      return { res: attempt.res, data: (attempt.parsed && attempt.parsed.data) || {} };
    }
    const isNative = Boolean(
      window.__JIEDE_MOBILE_APP__ === true ||
      window.location.protocol === 'capacitor:' ||
      window.location.protocol === 'ionic:'
    );
    const url = isNative ? `https://edu-learning-hub.suyi-huper.workers.dev${path}` : path;
    const res = await fetch(url, reqInit).catch(() => null);
    if (!res) return { res: null, data: {} };
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  async function fetchStudentNotifications(force = false) {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    const uid = String(state?.user?.uid || '').trim();
    if (!uid) return;
    if (accountHubNotifState.loading) return;
    if (!force && accountHubNotifState.loadedUid === uid) return;

    accountHubNotifState = { ...accountHubNotifState, loading: true };
    try {
      const { res, data } = await apiFetchNotificationsEndpoint('/api/notifications', 'GET');
      if (res && res.ok && data && data.success !== false) {
        const list = Array.isArray(data.notifications) ? data.notifications : [];
        const unread = Number.isFinite(Number(data.unreadCount))
          ? Number(data.unreadCount)
          : list.filter((n) => !n.readAt).length;
        accountHubNotifState = {
          loading: false,
          loadedUid: uid,
          notifications: list,
          unreadCount: Math.max(0, unread),
          emailNotificationsEnabled:
            typeof data.emailNotificationsEnabled === 'boolean'
              ? data.emailNotificationsEnabled
              : Boolean(accountHubNotifState.emailNotificationsEnabled),
          savingEmailPref: false
        };
      } else {
        accountHubNotifState = {
          ...accountHubNotifState,
          loading: false,
          loadedUid: uid
        };
      }
    } catch (_) {
      accountHubNotifState = {
        ...accountHubNotifState,
        loading: false,
        loadedUid: uid
      };
    }

    renderHeaderNotificationsUI();
    if (isAccountPageMounted() && (accountHubTab === 'classes' || accountHubTab === 'settings')) {
      renderAccountPage();
    }
  }

  async function saveEmailNotificationPreference(enabled) {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    const uid = String(state?.user?.uid || '').trim();
    if (!uid) return false;

    accountHubNotifState = { ...accountHubNotifState, savingEmailPref: true };
    try {
      const { res, data } = await apiFetchNotificationsEndpoint('/api/notifications/preferences', 'PUT', {
        emailNotificationsEnabled: Boolean(enabled)
      });
      if (!res || !res.ok || data.success === false) {
        throw new Error((data && data.error) || 'Could not save email notification preference.');
      }
      accountHubNotifState = {
        ...accountHubNotifState,
        emailNotificationsEnabled: Boolean(data.emailNotificationsEnabled),
        savingEmailPref: false
      };
      showToast(
        accountHubNotifState.emailNotificationsEnabled
          ? 'Email notifications turned ON (bell + email).'
          : 'Email notifications turned OFF (in-site bell only).',
        'success'
      );
      return true;
    } catch (err) {
      accountHubNotifState = { ...accountHubNotifState, savingEmailPref: false };
      showToast(err instanceof Error ? err.message : 'Could not update email preference.', 'error');
      return false;
    } finally {
      if (isAccountPageMounted() && accountHubTab === 'settings') {
        renderAccountPage();
      }
    }
  }

  async function triggerDeduplicatedStudentNotification(payload) {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    const uid = String(state?.user?.uid || '').trim();
    if (!uid || !payload || !payload.type || !payload.dedupeKey) return false;
    try {
      const { res, data } = await apiFetchNotificationsEndpoint('/api/notifications/trigger', 'POST', payload);
      if (res && res.ok && data && data.success !== false) {
        const list = Array.isArray(data.notifications) ? data.notifications : accountHubNotifState.notifications;
        const unread = Number.isFinite(Number(data.unreadCount))
          ? Number(data.unreadCount)
          : list.filter((n) => !n.readAt).length;
        accountHubNotifState = {
          ...accountHubNotifState,
          loadedUid: uid,
          notifications: list,
          unreadCount: Math.max(0, unread)
        };
        renderHeaderNotificationsUI();
        if (isAccountPageMounted() && accountHubTab === 'classes') {
          renderAccountPage();
        }
        return Boolean(data.created);
      }
    } catch (_) {}
    return false;
  }

  async function markStudentNotificationsRead(opts = {}) {
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    const uid = String(state?.user?.uid || '').trim();
    if (!uid) return;

    const payload = {};
    if (opts.markAll) payload.markAll = true;
    else if (opts.batchId) payload.batchId = String(opts.batchId).trim();
    else if (Array.isArray(opts.ids) && opts.ids.length > 0) payload.ids = opts.ids;
    else return;

    try {
      const { res } = await apiFetchNotificationsEndpoint('/api/notifications/read', 'POST', payload);
      if (res && res.ok) {
        const nowIso = new Date().toISOString();
        const nextList = (accountHubNotifState.notifications || []).map((n) => {
          if (opts.markAll) return n.readAt ? n : { ...n, readAt: nowIso };
          if (opts.batchId && n.batchId === opts.batchId) return n.readAt ? n : { ...n, readAt: nowIso };
          if (Array.isArray(opts.ids) && opts.ids.includes(n.id)) return n.readAt ? n : { ...n, readAt: nowIso };
          return n;
        });
        accountHubNotifState = {
          ...accountHubNotifState,
          notifications: nextList,
          unreadCount: nextList.filter((n) => !n.readAt).length
        };
        renderHeaderNotificationsUI();
        if (isAccountPageMounted() && accountHubTab === 'classes') {
          renderAccountPage();
        }
      }
    } catch (_) {}
  }

  function renderHeaderNotificationsUI() {
    const wrap = document.getElementById('notifMenuWrap');
    const badge = document.getElementById('headerNotifBadge');
    const listEl = document.getElementById('notifDropdownList');
    const markAllBtn = document.getElementById('notifMarkAllReadBtn');
    const api = getAuthApi();
    const state = api ? api.getState() : null;
    const uid = String(state?.user?.uid || '').trim();

    if (!wrap) return;
    if (!uid) {
      wrap.hidden = true;
      if (badge) {
        badge.hidden = true;
        badge.textContent = '0';
      }
      return;
    }

    wrap.hidden = false;
    const notifications = Array.isArray(accountHubNotifState.notifications)
      ? accountHubNotifState.notifications
      : [];
    const unreadCount = Math.max(0, Number(accountHubNotifState.unreadCount || 0));

    if (badge) {
      if (unreadCount > 0) {
        badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
        badge.hidden = false;
      } else {
        badge.textContent = '0';
        badge.hidden = true;
      }
    }
    if (markAllBtn) {
      markAllBtn.hidden = unreadCount === 0;
      markAllBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        void markStudentNotificationsRead({ markAll: true });
      };
    }
    const getNotifCategoryMeta = (type) => {
      switch (String(type || '').toLowerCase()) {
        case 'daily_reminder':
          return {
            label: 'Daily Reminder',
            cls: 'is-reminder',
            actionLabel: 'Practice Now',
            defaultUrl: 'lessons.html',
            icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>'
          };
        case 'subscription':
          return {
            label: 'Subscription',
            cls: 'is-subscription',
            actionLabel: 'View Details',
            defaultUrl: 'account.html?section=membership',
            icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>'
          };
        case 'class_starting':
          return {
            label: 'Starting Soon',
            cls: 'is-starting',
            actionLabel: 'Open My Classes',
            defaultUrl: 'account.html?section=classes',
            icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>'
          };
        case 'new_lesson':
          return {
            label: 'New Lesson',
            cls: 'is-new-lesson',
            actionLabel: 'Open Lesson',
            defaultUrl: 'lessons.html',
            icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>'
          };
        default:
          return {
            label: 'Class Schedule',
            cls: 'is-schedule',
            actionLabel: 'My Classes',
            defaultUrl: 'account.html?section=classes',
            icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
          };
      }
    };

    const formatNotifRelativeTime = (isoStr) => {
      const ms = isoStr ? Date.parse(isoStr) : NaN;
      if (Number.isNaN(ms)) return '';
      const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
      if (diffSec < 60) return 'Just now';
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return `${diffMin}m ago`;
      const diffHr = Math.floor(diffMin / 60);
      if (diffHr < 24) return `${diffHr}h ago`;
      const diffDay = Math.floor(diffHr / 24);
      if (diffDay < 7) return `${diffDay}d ago`;
      return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    };

    if (listEl) {
      if (notifications.length === 0) {
        listEl.innerHTML = '<p class="notif-drop-empty">You are all caught up — no notifications yet.</p>';
      } else {
        listEl.innerHTML = notifications
          .slice(0, 16)
          .map((n) => {
            const isUnread = !n.readAt;
            const meta = getNotifCategoryMeta(n.type);
            const messageText = String(n.message || n.body || n.scheduleSummary || '').trim();
            const safeMeetingUrl = /^https?:\/\//i.test(String(n.meetingUrl || '').trim())
              ? String(n.meetingUrl).trim()
              : '';
            const safeActionUrl = String(n.actionUrl || '').trim() || meta.defaultUrl;
            const actionLabel = safeActionUrl === 'lessons.html' && n.type === 'subscription'
              ? 'Open Lessons'
              : meta.actionLabel;
            const timeAgo = formatNotifRelativeTime(n.createdAt);
            const startLabel = formatNotifDateShort(n.startDate);
            return `
              <div class="notif-drop-item${isUnread ? ' is-unread' : ''}" data-notif-item-id="${escapeHTML(n.id || '')}" role="menuitem">
                <div class="notif-drop-row">
                  <span class="notif-cat-icon ${meta.cls}" aria-hidden="true">${meta.icon}</span>
                  <div class="notif-drop-content">
                    <div class="notif-drop-item-head">
                      <strong class="notif-drop-item-title">${escapeHTML(n.title || meta.label)}</strong>
                      ${isUnread ? '<span class="notif-drop-dot" aria-label="Unread"></span>' : ''}
                    </div>
                    <div class="notif-drop-item-meta-line">
                      <span>${escapeHTML(meta.label)}</span>${timeAgo ? ` <span aria-hidden="true">·</span> <span class="ah-tabular">${escapeHTML(timeAgo)}</span>` : ''}${startLabel ? ` <span aria-hidden="true">·</span> <span>Starts ${escapeHTML(startLabel)}</span>` : ''}
                    </div>
                    ${messageText ? `<p class="notif-drop-item-body">${escapeHTML(messageText)}</p>` : ''}
                    <div class="notif-drop-item-actions">
                      ${
                        safeMeetingUrl
                          ? `<a href="${escapeHTML(safeMeetingUrl)}" target="_blank" rel="noopener noreferrer" class="notif-join-link">Join Class</a>`
                          : ''
                      }
                      <a href="${escapeHTML(safeActionUrl)}" class="notif-view-link">${escapeHTML(actionLabel)}</a>
                    </div>
                  </div>
                </div>
              </div>
            `;
          })
          .join('');
        listEl.querySelectorAll('[data-notif-item-id]').forEach((row) => {
          row.onclick = (e) => {
            if (e.target.closest('a')) return;
            const id = row.getAttribute('data-notif-item-id');
            if (id && row.classList.contains('is-unread')) {
              void markStudentNotificationsRead({ ids: [id] });
            }
          };
        });
      }
    }
  }

  function syncNotifMenuVisibility(state) {
    const uid = String(state?.user?.uid || '').trim();
    if (!uid) {
      accountHubNotifState = {
        loading: false,
        loadedUid: '',
        notifications: [],
        unreadCount: 0,
        emailNotificationsEnabled: false,
        savingEmailPref: false
      };
      triggeredNotifKeysSession.clear();
      if (preClassCheckTimerId !== null) {
        clearInterval(preClassCheckTimerId);
        preClassCheckTimerId = null;
      }
      renderHeaderNotificationsUI();
      return;
    }
    renderHeaderNotificationsUI();
    if (!accountHubNotifState.loading && accountHubNotifState.loadedUid !== uid) {
      void fetchStudentNotifications(false);
    }
    startPreClassReminderScheduler();
  }

  function renderHubProfileSection(state) {
    const api = getAuthApi();
    const user = state.user;
    const profile = state.profile;
    const todayIso = new Date().toISOString().slice(0, 10);
    const age = profile?.dob && api ? api.calculateAge(profile.dob) : null;
    const mustChangePw = Boolean(profile?.mustChangePassword || user?.mustChangePassword);
    const isTeacherAccount = Boolean(
      state.isTeacher || state.user?.role === 'teacher' || profile?.role === 'teacher'
    );

    return `
      <header class="ah-section-head">
        <div>
          <h1 class="ah-section-title">Profile</h1>
          <p class="ah-section-subtitle">Manage your personal details and sign-in password.</p>
        </div>
        <div class="ah-section-actions">
          ${state.isAdmin ? '<a href="admin.html" class="ah-btn ah-btn-secondary" data-desktop-portal-only="true">Admin Portal</a>' : ''}
          ${state.isAdmin || isTeacherAccount ? '<a href="teacher.html" class="ah-btn ah-btn-secondary" data-desktop-portal-only="true">Teacher Portal</a>' : ''}
          <button type="button" class="ah-btn ah-btn-danger" id="ahProfileSignOutBtn">Sign Out</button>
        </div>
      </header>

      ${renderFeedbackHTML()}

      ${
        mustChangePw
          ? `<div class="lp-context-callout" role="status">
               <strong>Temporary Password Active:</strong> You signed in with a temporary password. Please set a new personal password below.
             </div>`
          : ''
      }

      <section class="ah-panel">
        <div class="ah-panel-head">
          <h2>Personal Information</h2>
          <p>Keep your learner display name, contact number, and date of birth up to date.</p>
        </div>
        <form id="lpProfileForm" class="lp-form">
          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpProfUsername">User Name *</label>
              <input type="text" id="lpProfUsername" maxlength="60" value="${escapeHTML(
                profile?.username || user.displayName || ''
              )}" required />
            </div>
            <div class="lp-field">
              <label for="lpProfEmail">Email Address</label>
              <input type="email" id="lpProfEmail" value="${escapeHTML(profile?.email || user.email || '')}" disabled />
            </div>
          </div>

          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpProfPhone">Phone / Telegram Number</label>
              <input type="tel" id="lpProfPhone" maxlength="32" value="${escapeHTML(
                profile?.phoneNumber || ''
              )}" placeholder="+95 9 xxx xxx xxx" />
            </div>
            <div class="lp-field">
              <div class="lp-field-label-row">
                <label for="lpProfDob">Date of Birth</label>
                <span class="lp-age-readout ah-tabular" id="lpProfAgePreview">Age: ${age !== null ? `${age} yrs` : '--'}</span>
              </div>
              <input type="date" id="lpProfDob" max="${todayIso}" value="${escapeHTML(profile?.dob || '')}" />
            </div>
          </div>

          <div class="ah-form-actions">
            <button type="submit" class="lp-btn lp-btn-primary" id="lpSaveProfileBtn">Save Profile</button>
          </div>
        </form>
      </section>

      <section class="ah-panel" id="ahPasswordSection">
        <div class="ah-panel-head">
          <h2>Change Password</h2>
          <p>Update your sign-in password anytime (minimum 6 characters).</p>
        </div>
        <form id="lpChangePasswordForm" class="lp-form">
          <div class="lp-field">
            <label for="lpCurrentPassword">Current Password *</label>
            <input type="password" id="lpCurrentPassword" autocomplete="current-password" placeholder="Enter current or temporary password" required />
          </div>
          <div class="lp-form-grid-2">
            <div class="lp-field">
              <label for="lpNewPassword">New Password *</label>
              <input type="password" id="lpNewPassword" minlength="6" autocomplete="new-password" placeholder="Min. 6 characters" required />
            </div>
            <div class="lp-field">
              <label for="lpConfirmNewPassword">Confirm New Password *</label>
              <input type="password" id="lpConfirmNewPassword" minlength="6" autocomplete="new-password" placeholder="Repeat new password" required />
            </div>
          </div>
          <div class="ah-form-actions">
            <button type="submit" class="lp-btn lp-btn-secondary" id="lpChangePasswordBtn">Update Password</button>
          </div>
        </form>
      </section>
    `;
  }

  function renderHubMembershipSection(state) {
    const api = getAuthApi();
    const profile = state.profile;
    const myRequests = (state.myRequests || []).filter((r) => state.isAdmin || String(r?.status || '').toLowerCase() !== 'rejected');
    const pendingReq = getActivePendingRequestsList(state)[0] || null;
    const pendingAdminCount = (state.allRequests || []).filter((r) => r.status === 'pending').length;

    const ent = getValidatedEntitlements(state, profile);
    const unlockedCourses = ent.unlockedCourses;
    const practiceCourses = ent.practiceCourses;
    const unlockedLessons = ent.unlockedLessons;
    const practiceLessons = ent.practiceLessons;
    const unlockedLessonLabels = unlockedLessons.map(formatLessonLabelUI);
    const practiceLessonLabels = practiceLessons.map(formatLessonLabelUI);

    const isTeacherAccount = Boolean(
      state.isTeacher || state.user?.role === 'teacher' || profile?.role === 'teacher'
    );

    let membershipHeadline = 'Free Learner Plan';
    let membershipSub = 'Access free starter lessons. Subscribe to individual lessons, courses, or Practice-Only tiers anytime.';
    let membershipTone = 'free';

    if (state.isAdmin) {
      membershipHeadline = 'Administrator · Full Access';
      membershipSub = 'You have full access to all courses, lessons, Teacher Presentation Studio, pricing settings, and member approvals.';
      membershipTone = 'active';
    } else if (ent.isMembershipExpired) {
      membershipTone = 'expired';
      membershipHeadline = 'Membership Inactive (Expired)';
      membershipSub = profile?.membershipExpiresAt
        ? `Your subscription expired on ${profile.membershipExpiresAt}. Renew a Lesson, Practice-Only, or Full Course pass to restore paid access.`
        : 'Your subscription has expired. Renew a Lesson, Practice-Only, or Full Course pass to restore paid access.';
    } else if (isTeacherAccount && !unlockedCourses.length && !unlockedLessons.length && !ent.isGracePeriod) {
      membershipHeadline = 'Teacher · Presentation Studio Access';
      membershipSub = 'Create HSK-Basic / HSK01–HSK06 or custom Mandarin slides, present fullscreen, and manage assigned classes.';
      membershipTone = 'active';
    } else if (unlockedCourses.length > 0 && (profile?.membershipPlan !== 'practice_course' || practiceCourses.length === 0)) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = `${ent.isGracePeriod ? 'Grace Period · ' : 'Active '}Course Access · ${unlockedCourses.join(', ')}`;
      membershipSub = `All lessons inside ${unlockedCourses.join(', ')} remain unlocked (Video + Practice).`;
    } else if (practiceCourses.length > 0) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = `${ent.isGracePeriod ? 'Grace Period · ' : ''}Practice-Only Course · ${practiceCourses.join(', ')}`;
      membershipSub = `Exercises, Writing & Pronunciation unlocked for ${practiceCourses.join(', ')} (No Video). Upgrade anytime for Video Lessons.`;
    } else if (unlockedLessons.length > 0) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = `${ent.isGracePeriod ? 'Grace Period · ' : 'Active · '}${unlockedLessons.length} Lesson${unlockedLessons.length > 1 ? 's' : ''} Unlocked`;
      membershipSub = `Unlocked Lessons: ${unlockedLessonLabels.join(', ')}`;
    } else if (practiceLessons.length > 0) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = `${ent.isGracePeriod ? 'Grace Period · ' : ''}Practice-Only · ${practiceLessons.length} Lesson${practiceLessons.length > 1 ? 's' : ''} Unlocked`;
      membershipSub = `Exercises, Writing & Pronunciation unlocked (No Video) for: ${practiceLessonLabels.join(', ')}`;
    } else if (ent.hasTimePass) {
      membershipTone = ent.isGracePeriod ? 'grace' : 'active';
      membershipHeadline = ent.isGracePeriod ? 'Grace Period · All-Access Pass Ending Soon' : 'Active All-Access Pass';
      membershipSub = profile?.membershipExpiresAt
        ? `All curriculum lessons unlocked through ${profile.membershipExpiresAt}.`
        : 'All curriculum lessons unlocked.';
    } else if (ent.isGracePeriod) {
      membershipTone = 'grace';
      membershipHeadline = 'Membership Ending Soon (Grace Period)';
      membershipSub = profile?.membershipExpiresAt
        ? `Your membership expires on ${profile.membershipExpiresAt}. Please renew soon to keep access uninterrupted.`
        : 'Your membership is ending soon. Please renew soon to avoid interruption.';
    } else if (pendingReq) {
      membershipTone = 'pending';
      membershipHeadline = `Pending QR Verification · ${pendingReq.lessonTitle}`;
      membershipSub = `Requested ${pendingReq.amountLabel} via ${pendingReq.contactChannel.toUpperCase()}. Waiting for admin confirmation.`;
    }

    const graceDaysNote =
      typeof ent.daysRemaining === 'number'
        ? ent.daysRemaining === 0
          ? 'Expires today'
          : `Ends in ${ent.daysRemaining} day${ent.daysRemaining === 1 ? '' : 's'}`
        : 'Ending soon';

    return `
      <header class="ah-section-head">
        <div>
          <h1 class="ah-section-title">Membership</h1>
          <p class="ah-section-subtitle">View your unlocked access, subscribe via QR, and track payment requests.</p>
        </div>
        <div class="ah-section-actions">
          ${
            !state.isAdmin
              ? '<button type="button" class="ah-btn ah-btn-secondary" id="lpProfileRefreshAccessBtn">Check Access / Refresh</button>'
              : ''
          }
          ${
            state.isAdmin
              ? `<div class="ah-segmented" role="tablist" aria-label="Membership view mode">
                   <button type="button" class="ah-seg-btn ${accountHubMembershipMode !== 'admin' ? 'is-active' : ''}" data-ah-mem-mode="plans">Plans &amp; QR</button>
                   <button type="button" class="ah-seg-btn ${accountHubMembershipMode === 'admin' ? 'is-active' : ''}" data-ah-mem-mode="admin">Approvals${pendingAdminCount > 0 ? ` (${pendingAdminCount})` : ''}</button>
                 </div>`
              : ''
          }
        </div>
      </header>

      ${renderFeedbackHTML()}

      ${
        !state.isAdmin && ent.isGracePeriod
          ? `<div class="lp-grace-renewal-banner" role="alert">
               <div class="lp-grace-renewal-copy">
                 <strong>Grace Period Renewal Notice (${escapeHTML(graceDaysNote)})</strong>
                 <span>Your unlocked lessons and courses remain accessible${
                   profile?.membershipExpiresAt ? ` through ${escapeHTML(profile.membershipExpiresAt)}` : ''
                 }. Please renew soon so your access continues uninterrupted.</span>
               </div>
               <button type="button" class="lp-btn lp-btn-primary lp-btn-sm" id="lpRenewFromGraceBtn">Renew Membership</button>
             </div>`
          : ''
      }

      <section class="ah-panel">
        <div class="lp-membership-card lp-membership-${membershipTone}">
          <div class="lp-membership-row">
            <div>
              <span class="lp-membership-kicker">Current Status${profile?.membershipExpiresAt ? ` · Valid until ${escapeHTML(profile.membershipExpiresAt)}` : ''}</span>
              <h3>${escapeHTML(membershipHeadline)}</h3>
              <p>${escapeHTML(membershipSub)}</p>
            </div>
          </div>
          ${
            unlockedLessons.length > 0 && unlockedCourses.length > 0 && !ent.isMembershipExpired
              ? `<div class="lp-membership-extra">Full Lesson Passes: ${escapeHTML(unlockedLessonLabels.join(', '))}</div>`
              : ''
          }
          ${
            practiceCourses.length > 0 && unlockedCourses.length > 0 && !ent.isMembershipExpired
              ? `<div class="lp-membership-extra">Practice-Only Courses (No Video): ${escapeHTML(practiceCourses.join(', '))}</div>`
              : ''
          }
          ${
            practiceLessons.length > 0 && (unlockedLessons.length > 0 || unlockedCourses.length > 0 || practiceCourses.length > 0) && !ent.isMembershipExpired
              ? `<div class="lp-membership-extra">Practice-Only Lessons (No Video): ${escapeHTML(practiceLessonLabels.join(', '))}</div>`
              : ''
          }
        </div>
      </section>

      ${
        state.isAdmin && accountHubMembershipMode === 'admin'
          ? `<section class="ah-panel">${renderAdminTab(state)}</section>`
          : `<section class="ah-panel" id="ahSubscribeSection">
               <div class="ah-panel-head">
                 <h2>Subscribe &amp; QR Payment</h2>
                 <p>Select a lesson, practice pass, or full course and submit your QR payment confirmation.</p>
               </div>
               ${renderPlanSelectionAndQrStep(state)}
             </section>`
      }

      ${
        myRequests.length > 0
          ? `<section class="ah-panel">
               <div class="ah-panel-head">
                 <h2>Subscription Requests</h2>
                 <p>Track verification status for your course and lesson subscription requests.</p>
               </div>
               <div class="lp-request-list">
                 ${myRequests
                   .map((req) => {
                     const isUnsentLocal = Boolean(req._pendingServerSync && req.deliveredVia !== 'firestore');
                     const syncNote =
                       req.deliveredVia === 'firestore'
                         ? 'Sent to Admin (Firebase Cloud)'
                         : isUnsentLocal
                         ? 'Not sent yet'
                         : 'Sent to Admin';
                     return `
                       <div class="lp-request-item">
                         <div>
                           <div class="lp-request-title">${escapeHTML(req.lessonTitle)} · <span class="ah-tabular">${escapeHTML(req.amountLabel)}</span></div>
                           <div class="lp-request-meta">
                             Via ${escapeHTML(req.contactChannel.toUpperCase())} (${escapeHTML(req.contactHandle)}) · ${escapeHTML(syncNote)}${
                               req.adminNote ? ` · Note: ${escapeHTML(req.adminNote)}` : ''
                             }
                           </div>
                         </div>
                         <div class="lp-request-right">
                           <span class="lp-status-text lp-status-${escapeHTML(req.status)}">${escapeHTML(
                             req.status.toUpperCase()
                           )}</span>
                           ${
                             req.status === 'pending' && isUnsentLocal
                               ? `<button type="button" class="lp-link-btn" data-retry-sync-req="${escapeHTML(req.requestId)}">Retry</button>`
                               : ''
                           }
                           ${
                             req.status === 'pending'
                               ? `<button type="button" class="lp-link-btn" data-cancel-req="${escapeHTML(req.requestId)}">Cancel</button>`
                               : ''
                           }
                         </div>
                       </div>
                     `;
                   })
                   .join('')}
               </div>
             </section>`
          : ''
      }
    `;
  }

  function renderHubProgressSection(state) {
    const api = getAuthApi();
    const summary = getUnifiedProgressSummary(api);
    const rank = summary.rank || RANK_DEFS[0];
    const totalXp = Number(summary.totalXp ?? rank.totalXp ?? 0) || 0;
    const rankLadder = Array.isArray(summary.ranks) && summary.ranks.length > 0
      ? summary.ranks
      : Array.isArray(rank.ranks) && rank.ranks.length > 0
      ? rank.ranks
      : RANK_DEFS;
    const completedIds = Array.isArray(summary.completedLessonIds) ? summary.completedLessonIds : [];
    const userLpMap = api && typeof api.getLessonProgressMap === 'function' ? api.getLessonProgressMap() || {} : {};
    const breakdownMap = new Map();
    if (Array.isArray(summary.lessonXpBreakdown) && summary.lessonXpBreakdown.length > 0) {
      summary.lessonXpBreakdown.forEach((item) => {
        if (item && item.lessonId) breakdownMap.set(String(item.lessonId).trim().toLowerCase(), { ...item });
      });
    } else {
      completedIds.forEach((lessonId) => {
        const norm = String(lessonId || '').trim().toLowerCase();
        if (!norm) return;
        breakdownMap.set(norm, {
          lessonId,
          title: formatLessonLabelUI(lessonId),
          xp: 0,
          progressPct: 100,
          earnedXp: 0,
          isCompleted: true
        });
      });
    }
    Object.entries(userLpMap).forEach(([lid, entry]) => {
      const norm = String(lid || '').trim().toLowerCase();
      if (!norm || !entry || typeof entry !== 'object') return;
      const pct = entry.isCompleted ? 100 : Math.max(0, Math.min(100, Math.round(Number(entry.progressPct) || 0)));
      if (pct <= 0 && !entry.isCompleted) return;
      const existing = breakdownMap.get(norm);
      if (existing) {
        existing.progressPct = Math.max(Number(existing.progressPct) || 0, pct);
        existing.isCompleted = Boolean(existing.isCompleted || entry.isCompleted || existing.progressPct >= 100);
      } else {
        breakdownMap.set(norm, {
          lessonId: lid,
          title: formatLessonLabelUI(lid),
          xp: 0,
          progressPct: pct,
          earnedXp: 0,
          isCompleted: Boolean(entry.isCompleted || pct >= 100)
        });
      }
    });
    const lessonBreakdown = Array.from(breakdownMap.values());
    const inProgressCount = lessonBreakdown.filter((item) => !item.isCompleted && item.progressPct > 0).length;
    const streak = Number(summary.currentStreak) || 0;
    const bestStreak = Math.max(streak, Number(summary.bestStreak) || 0);
    const hasNextRank = rank.nextRequired !== null && rank.nextRequired !== undefined;
    const progressPct = hasNextRank ? Math.min(100, Math.max(0, Number(rank.progressPercent) || 0)) : 100;
    const neededXp = hasNextRank
      ? Math.max(0, Number(rank.xpNeeded ?? rank.neededForNext ?? (Number(rank.nextRequired) - totalXp)))
      : 0;
    const nextRankClean = hasNextRank
      ? String(rank.nextRankLabel || rank.nextRankName || 'Next Rank').replace(/^Next:\s*/i, '')
      : 'Max Rank';

    const rawProg = state.userProgress || (api && typeof api.getState === 'function' ? api.getState()?.userProgress : null) || {};
    const skillObj = rawProg && typeof rawProg.skillProgress === 'object' && rawProg.skillProgress ? rawProg.skillProgress : {};
    const skillRows = Object.entries(skillObj)
      .filter(([k, val]) => {
        if (k === 'lessonProgress' || val === null || val === undefined) return false;
        if (typeof val === 'object' && val.tabProgress) return false;
        return true;
      })
      .map(([k, val]) => {
        const label = k.charAt(0).toUpperCase() + k.slice(1).replace(/[_-]+/g, ' ');
        let pct = 0;
        let detail = '';
        if (typeof val === 'number') {
          pct = Math.max(0, Math.min(100, Math.round(val)));
          detail = `${pct}%`;
        } else if (val && typeof val === 'object') {
          const done = Number(val.completed || val.correct || val.score || 0);
          const total = Number(val.total || val.attempts || 0);
          if (typeof val.percent === 'number') {
            pct = Math.max(0, Math.min(100, Math.round(val.percent)));
            detail = total > 0 ? `${done}/${total} (${pct}%)` : `${pct}%`;
          } else if (total > 0) {
            pct = Math.max(0, Math.min(100, Math.round((done / total) * 100)));
            detail = `${done}/${total} (${pct}%)`;
          } else {
            pct = Math.max(0, Math.min(100, Math.round(done)));
            detail = `${done}`;
          }
        }
        return { label, pct, detail };
      });
    const missedItems = Array.isArray(rawProg.missedItems) ? rawProg.missedItems : [];

    return `
      <header class="ah-section-head">
        <div>
          <h1 class="ah-section-title">My Progress</h1>
          <p class="ah-section-subtitle">Track your earned XP, learning rank, daily streak, and lesson completion in one place.</p>
        </div>
        <div class="ah-section-actions">
          <a href="lessons.html" class="ah-btn ah-btn-primary">Continue Learning</a>
        </div>
      </header>

      <section class="ah-stat-strip" aria-label="Learning summary metrics">
        <div class="ah-stat-cell">
          <span class="ah-stat-label">Total XP</span>
          <strong class="ah-stat-value ah-tabular">${totalXp.toLocaleString()} XP</strong>
          <span class="ah-stat-note ah-tabular">${
            hasNextRank ? `${neededXp.toLocaleString()} XP to ${escapeHTML(nextRankClean)}` : 'Top rank achieved'
          }</span>
        </div>
        <div class="ah-stat-cell">
          <span class="ah-stat-label">Learning Rank</span>
          <strong class="ah-stat-value">${escapeHTML(rank.rank)}${
            rank.chineseRank ? ` <span class="chinese-kaiti ah-rank-cn">${escapeHTML(rank.chineseRank)}</span>` : ''
          }</strong>
          <span class="ah-stat-note ah-tabular">Level ${rank.level || 1} · ${Number(rank.xpRequired || 0).toLocaleString()} XP+</span>
        </div>
        <div class="ah-stat-cell">
          <span class="ah-stat-label">Completed Lessons</span>
          <strong class="ah-stat-value ah-tabular">${summary.totalCompleted || 0}</strong>
          <span class="ah-stat-note">${
            inProgressCount > 0
              ? `${inProgressCount} in progress`
              : completedIds.length > 0
              ? 'Synced to your account'
              : 'Start your first lesson'
          }</span>
        </div>
        <div class="ah-stat-cell">
          <span class="ah-stat-label">Daily Streak</span>
          <strong class="ah-stat-value ah-tabular">${streak} ${streak === 1 ? 'day' : 'days'}</strong>
          <span class="ah-stat-note ah-tabular">${summary.completedToday ? 'Completed today' : 'Pending today'} · Best ${bestStreak}d</span>
        </div>
      </section>

      <div class="ah-two-col-grid">
        <section class="ah-panel ah-stretch-panel">
          <div class="ah-panel-head">
            <h2>Your Daily Streak</h2>
            <p>${
              streak > 0
                ? summary.completedToday
                  ? `You finished a lesson today and protected your ${streak}-day streak.`
                  : `Finish 1 lesson today to extend your streak to ${streak + 1} days.`
                : 'Complete any lesson today to start your daily study streak.'
            }</p>
          </div>
          <div class="ah-streak-showcase">
            <div class="ah-streak-big ah-tabular">
              <span class="ah-streak-emoji" aria-hidden="true">🔥</span>
              <span>${streak}</span>
              <span class="ah-streak-unit">${streak === 1 ? 'Day' : 'Days'}</span>
            </div>
            <div class="ah-meta-line">
              <span>Today's Goal: <strong class="${summary.completedToday ? 'ah-tone-ok' : 'ah-tone-warn'}">${
                summary.completedToday ? 'Completed' : 'Not yet completed'
              }</strong></span>
              <span aria-hidden="true">·</span>
              <span class="ah-tabular">Personal Best: ${bestStreak} ${bestStreak === 1 ? 'day' : 'days'}</span>
            </div>
          </div>
          <div class="ah-panel-foot">
            <a href="lessons.html" class="ah-text-link">Practice a lesson now →</a>
            <a href="#settings" class="ah-text-link" data-ah-jump="settings">Configure daily reminder</a>
          </div>
        </section>

        <section class="ah-panel ah-stretch-panel">
          <div class="ah-panel-head">
            <h2>Your Learning Rank</h2>
            <p>${
              hasNextRank
                ? `Earn ${neededXp.toLocaleString()} more XP across your lessons to reach ${escapeHTML(nextRankClean)} rank.`
                : `You have achieved the highest ${escapeHTML(rank.rank)} learning rank.`
            }</p>
          </div>
          <div class="ah-rank-showcase">
            <div class="ah-rank-row">
              <span class="ah-rank-icon" aria-hidden="true">${escapeHTML(rank.icon || '🌱')}</span>
              <div>
                <div class="ah-rank-title">
                  ${escapeHTML(rank.rank)}
                  ${rank.chineseRank ? `<span class="chinese-kaiti ah-rank-cn">${escapeHTML(rank.chineseRank)}</span>` : ''}
                </div>
                <div class="ah-meta-line ah-tabular">
                  <span>Level ${rank.level || 1}</span>
                  <span aria-hidden="true">·</span>
                  <span>${escapeHTML(rank.progressText || `${totalXp.toLocaleString()} XP`)}</span>
                </div>
              </div>
            </div>
            <div class="ah-progress-track" role="progressbar" aria-valuenow="${progressPct}" aria-valuemin="0" aria-valuemax="100">
              <div class="ah-progress-fill" style="width:${progressPct}%;"></div>
            </div>
            <div class="ah-progress-caption ah-tabular">
              <span>${progressPct}%</span>
              <span>${
                hasNextRank
                  ? `Next: ${escapeHTML(nextRankClean)} (${Number(rank.nextRequired).toLocaleString()} XP)`
                  : 'Maximum Rank Achieved'
              }</span>
            </div>

            <div class="ah-rank-ladder" aria-label="Learning rank tiers">
              ${rankLadder
                .map((tier, idx) => {
                  const isCurrent = Boolean(tier.isCurrent || (tier.id && rank.id && tier.id === rank.id));
                  const achieved = Boolean(tier.achieved || totalXp >= Number(tier.xpRequired || 0));
                  return `
                    <div class="ah-rank-step ${isCurrent ? 'is-current' : achieved ? 'is-achieved' : 'is-upcoming'}">
                      <span class="ah-rank-step-left">
                        <span class="ah-rank-step-lvl ah-tabular">L${tier.level || idx + 1}</span>
                        <span class="ah-rank-step-name">${escapeHTML(tier.name || tier.rank || '')}</span>
                      </span>
                      <span class="ah-rank-step-xp ah-tabular">${Number(tier.xpRequired || 0).toLocaleString()} XP${
                        isCurrent ? ' · Current' : achieved ? ' · Reached' : ''
                      }</span>
                    </div>`;
                })
                .join('')}
            </div>
          </div>
        </section>
      </div>

      ${
        skillRows.length > 0
          ? `<section class="ah-panel">
               <div class="ah-panel-head">
                 <h2>Skill Breakdown</h2>
                 <p>Performance recorded across your completed lesson exercises.</p>
               </div>
               <div class="ah-skill-grid">
                 ${skillRows
                   .map(
                     (sk) => `
                   <div class="ah-skill-row">
                     <div class="ah-skill-top">
                       <span class="ah-skill-name">${escapeHTML(sk.label)}</span>
                       <span class="ah-skill-val ah-tabular">${escapeHTML(sk.detail)}</span>
                     </div>
                     <div class="ah-progress-track">
                       <div class="ah-progress-fill" style="width:${sk.pct}%;"></div>
                     </div>
                   </div>`
                   )
                   .join('')}
               </div>
               ${
                 missedItems.length > 0
                   ? `<p class="ah-meta-note ah-tabular" style="margin-top:12px;">${missedItems.length} item${
                       missedItems.length === 1 ? '' : 's'
                     } flagged for review in your recent exercises.</p>`
                   : ''
               }
             </section>`
          : ''
      }

      <section class="ah-panel">
        <div class="ah-panel-head">
          <h2>Lesson Progress &amp; XP</h2>
          <p>Each lesson contributes XP proportionally to your completion bar.</p>
        </div>
        ${
          lessonBreakdown.length > 0
            ? `<div class="ah-list-table">
                 ${lessonBreakdown
                   .map((item, idx) => {
                     const label = item.title && item.title !== item.lessonId ? item.title : formatLessonLabelUI(item.lessonId);
                     const xpPart =
                       Number(item.xp || 0) > 0
                         ? `${Number(item.earnedXp || 0).toLocaleString()} / ${Number(item.xp).toLocaleString()} XP`
                         : '0 XP';
                     const statusPart = item.isCompleted ? 'Completed' : `${item.progressPct}% complete`;
                     return `
                   <div class="ah-list-row">
                     <div class="ah-list-main">
                       <span class="ah-list-index ah-tabular">${String(idx + 1).padStart(2, '0')}</span>
                       <div style="flex:1; min-width:0;">
                         <div class="ah-list-title">${escapeHTML(label)}</div>
                         <div class="ah-list-sub ah-tabular">${escapeHTML(statusPart)} · ${escapeHTML(xpPart)}</div>
                       </div>
                     </div>
                     <a href="lessons.html?lesson=${encodeURIComponent(item.lessonId)}" class="ah-btn ah-btn-secondary ah-btn-sm">${
                       item.isCompleted ? 'Review Lesson' : 'Continue'
                     }</a>
                   </div>`;
                   })
                   .join('')}
               </div>`
            : `<div class="ah-empty-state">
                 <h3>No lesson progress yet</h3>
                 <p>Start your first Mandarin lesson to earn XP, build your daily streak, and climb toward ${escapeHTML(
                   hasNextRank ? nextRankClean : rank.rank
                 )} rank.</p>
                 <a href="lessons.html" class="ah-btn ah-btn-primary">Browse Lessons</a>
               </div>`
        }
      </section>
    `;
  }

  function renderHubClassesSection(state) {
    const uid = String(state?.user?.uid || '').trim();
    if (uid && !accountHubClassesState.loading && accountHubClassesState.loadedUid !== uid) {
      setTimeout(() => fetchMyClassesData(false), 0);
    }

    const { loading, error, batches } = accountHubClassesState;

    const attendanceToneClass = (status) => {
      const s = String(status || '').toLowerCase();
      if (s === 'present') return 'ah-tone-ok';
      if (s === 'late' || s === 'excused') return 'ah-tone-warn';
      if (s === 'absent') return 'ah-tone-err';
      return 'ah-tone-muted';
    };

    const formatAttendanceDate = (iso) => {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    };

    let bodyHtml = '';
    if (loading) {
      bodyHtml = `
        <div class="ah-panel">
          <div class="ah-skeleton-line ah-skeleton-title"></div>
          <div class="ah-skeleton-line ah-skeleton-sub"></div>
          <div class="ah-skeleton-block"></div>
        </div>
      `;
    } else if (error) {
      bodyHtml = `
        <div class="ah-panel">
          <div class="ah-empty-state">
            <h3>Could not load your classes</h3>
            <p>${escapeHTML(error)}</p>
            <button type="button" class="ah-btn ah-btn-primary" id="ahRetryClassesBtn">Try Again</button>
          </div>
        </div>
      `;
    } else if (!batches || batches.length === 0) {
      bodyHtml = `
        <div class="ah-panel">
          <div class="ah-empty-state">
            <h3>No classes assigned yet</h3>
            <p>Once your teacher or administrator enrolls you in a live class batch, your teacher details, Zoom/Meet links, schedule, and attendance will appear here.</p>
            <a href="lessons.html" class="ah-btn ah-btn-primary">Explore Self-Paced Lessons</a>
          </div>
        </div>
      `;
    } else {
      bodyHtml = batches
        .map((batch) => {
          const att = batch.myAttendance || { status: 'Unmarked', attendedCount: 0, totalCount: 0, updatedAt: '' };
          const slots = Array.isArray(batch.scheduleSlots) ? batch.scheduleSlots : [];
          const attUpdated = formatAttendanceDate(att.updatedAt);
          const roleText = batch.roleInClass === 'teacher' ? 'Instructor' : 'Enrolled Learner';
          const sessionRatio =
            att.totalCount > 0 ? `${att.attendedCount} / ${att.totalCount} sessions attended` : 'Attendance counter starts when sessions are logged';

          const unreadClassNotifs = (accountHubNotifState.notifications || []).filter(
            (n) => !n.readAt && n.batchId === batch.batchId
          );
          const latestNotif = unreadClassNotifs[0] || null;
          const bannerDateLabel = latestNotif ? formatNotifDateShort(latestNotif.startDate) : '';

          return `
            <section class="ah-panel ah-class-card">
              ${
                latestNotif
                  ? `<div class="ah-class-update-banner" role="status">
                       <div class="ah-class-update-copy">
                         <strong>${latestNotif.type === 'class_starting' ? 'Class Starting Soon' : 'Schedule Updated'}</strong>
                         <span>${escapeHTML(latestNotif.message || latestNotif.body || latestNotif.scheduleSummary || latestNotif.title || 'New live class schedule posted.')}${bannerDateLabel ? ` · Starts ${escapeHTML(bannerDateLabel)}` : ''}</span>
                       </div>
                       <button type="button" class="ah-btn ah-btn-secondary ah-btn-sm" data-dismiss-class-notif="${escapeHTML(batch.batchId)}">Dismiss</button>
                     </div>`
                  : ''
              }
              <div class="ah-class-head">
                <div>
                  <h2 class="ah-class-title">${escapeHTML(batch.name)}</h2>
                  <div class="ah-meta-line">
                    <span>${escapeHTML(batch.courseLevel || 'Mandarin Class')}</span>
                    <span aria-hidden="true">·</span>
                    <span>Teacher: <strong>${escapeHTML(batch.teacherName || 'TBA')}</strong></span>
                    <span aria-hidden="true">·</span>
                    <span class="ah-tabular">${batch.studentCount || 0} ${batch.studentCount === 1 ? 'learner' : 'learners'}</span>
                    <span aria-hidden="true">·</span>
                    <span>${escapeHTML(roleText)}</span>
                  </div>
                </div>
                <div class="ah-class-head-actions">
                  ${
                    batch.lessonId
                      ? `<a href="lessons.html?lesson=${encodeURIComponent(batch.lessonId)}" class="ah-btn ah-btn-secondary ah-btn-sm">Open ${escapeHTML(
                          batch.lessonTitle || 'Lesson'
                        )}</a>`
                      : ''
                  }
                  ${
                    batch.roleInClass === 'teacher'
                      ? '<a href="teacher.html" class="ah-btn ah-btn-primary ah-btn-sm" data-desktop-portal-only="true">Manage in Teacher Portal</a>'
                      : ''
                  }
                </div>
              </div>

              ${
                batch.roleInClass !== 'teacher'
                  ? `<div class="ah-attendance-strip">
                       <div class="ah-attendance-item">
                         <span class="ah-stat-label">Latest Attendance</span>
                         <strong class="${attendanceToneClass(att.status)}">${escapeHTML(att.status || 'Unmarked')}</strong>
                       </div>
                       <div class="ah-attendance-item">
                         <span class="ah-stat-label">Sessions</span>
                         <span class="ah-tabular">${escapeHTML(sessionRatio)}</span>
                       </div>
                       ${
                         attUpdated
                           ? `<div class="ah-attendance-item">
                                <span class="ah-stat-label">Updated</span>
                                <span class="ah-tabular">${escapeHTML(attUpdated)}</span>
                              </div>`
                           : ''
                       }
                     </div>`
                  : ''
              }

              <div class="ah-sub-block">
                <h3 class="ah-sub-heading">Live Class Schedule</h3>
                ${
                  slots.length > 0
                    ? `<div class="ah-list-table">
                         ${slots
                           .map((slot) => {
                             const hasLink = /^https?:\/\//i.test(String(slot.meetingUrl || '').trim());
                             const parsedRange = parseSlotTimeRangeSafe(slot.timeRange || '');
                             const startStr = slot.startTime || parsedRange.startTime || '--:--';
                             const endStr = slot.endTime || parsedRange.endTime || '--:--';
                             const startDateLabel = formatNotifDateShort(slot.startDate);
                             return `
                               <div class="ah-list-row">
                                 <div class="ah-list-main">
                                   <div>
                                     <div class="ah-list-title">
                                       ${escapeHTML(slot.dayOfWeek || 'Schedule')} · <span class="ah-tabular">${escapeHTML(
                                         startStr
                                       )} – ${escapeHTML(endStr)}</span>
                                       ${startDateLabel ? `<span class="ah-slot-date-chip">Starts ${escapeHTML(startDateLabel)}</span>` : ''}
                                     </div>
                                     <div class="ah-list-sub">
                                       ${escapeHTML(slot.platform || 'Online Class')}${
                                         slot.topic ? ` · ${escapeHTML(slot.topic)}` : ''
                                       }${slot.roomLabel ? ` · ${escapeHTML(slot.roomLabel)}` : ''}
                                     </div>
                                   </div>
                                 </div>
                                 ${
                                   hasLink
                                     ? `<div class="ah-slot-actions">
                                          <a href="${escapeHTML(slot.meetingUrl)}" target="_blank" rel="noopener noreferrer" class="ah-btn ah-btn-primary ah-btn-sm">Join Live Class</a>
                                          <button type="button" class="ah-btn ah-btn-secondary ah-btn-sm" data-copy-class-url="${escapeHTML(slot.meetingUrl)}">Copy Link</button>
                                        </div>`
                                     : '<span class="ah-meta-note">Link posted before class</span>'
                                 }
                               </div>
                             `;
                           })
                           .join('')}
                       </div>`
                    : '<p class="ah-meta-note">No weekly live schedule slots have been posted for this class yet.</p>'
                }
              </div>

              ${
                batch.sessionNotes
                  ? `<div class="ah-sub-block">
                       <h3 class="ah-sub-heading">Teacher Notes</h3>
                       <p class="ah-notes-copy">${escapeHTML(batch.sessionNotes)}</p>
                     </div>`
                  : ''
              }
            </section>
          `;
        })
        .join('');
    }

    return `
      <header class="ah-section-head">
        <div>
          <h1 class="ah-section-title">My Classes</h1>
          <p class="ah-section-subtitle">Enrolled batches, assigned teacher, weekly live links, and your attendance record.</p>
        </div>
        <div class="ah-section-actions">
          <button type="button" class="ah-btn ah-btn-secondary" id="ahRefreshClassesBtn" ${loading ? 'disabled' : ''}>${
            loading ? 'Refreshing…' : 'Refresh Classes'
          }</button>
        </div>
      </header>

      ${bodyHtml}
    `;
  }

  function renderHubSettingsSection(state) {
    const api = getAuthApi();
    const summary = getUnifiedProgressSummary(api);
    const remEnabled = Boolean(summary.reminderEnabled);
    const remTime = summary.reminderTime || '18:00';
    const doneToday = Boolean(summary.completedToday);
    const cap = detectNotificationCapability();
    const currentTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const presets = [
      { time: '08:00', label: '08:00 AM' },
      { time: '12:00', label: '12:00 PM' },
      { time: '18:00', label: '06:00 PM' },
      { time: '20:30', label: '08:30 PM' },
      { time: '21:30', label: '09:30 PM' }
    ];

    let permTitle = 'Browser alerts unavailable';
    let permDesc = 'Use Calendar reminders below for reliable daily phone alarms.';
    if (cap.permission === 'granted') {
      permTitle = 'Browser notifications enabled';
      permDesc = 'Open tabs can alert you automatically at your scheduled study time.';
    } else if (cap.canRequestPermission) {
      permTitle = 'Browser notifications not enabled yet';
      permDesc = 'Allow notifications so open tabs can prompt you at your chosen practice time.';
    } else if (cap.permission === 'denied') {
      permTitle = 'Browser notifications blocked';
      permDesc = 'Re-enable notifications in your browser site settings, or add the alarm to your calendar.';
    }

    return `
      <header class="ah-section-head">
        <div>
          <h1 class="ah-section-title">Settings</h1>
          <p class="ah-section-subtitle">Configure your daily practice reminder, appearance mode, and account session.</p>
        </div>
      </header>

      <section class="ah-panel">
        <div class="ah-panel-head">
          <h2>Daily Practice Reminder</h2>
          <p>Set a daily time to stay consistent with your Mandarin lessons.</p>
        </div>

        <div class="ah-goal-bar">
          <div>
            <strong>${doneToday ? 'Daily Goal Completed' : 'Daily Goal Pending'}</strong>
            <p>${
              doneToday
                ? 'You have already completed a lesson today — your daily streak is safe.'
                : remEnabled
                ? `Scheduled reminder active for ${escapeHTML(formatTime12h(remTime))}.`
                : 'Enable the reminder below to get prompted for daily practice.'
            }</p>
          </div>
          <span class="${doneToday ? 'ah-tone-ok' : 'ah-tone-warn'} ah-tabular">${doneToday ? 'Done Today' : escapeHTML(formatTime12h(remTime))}</span>
        </div>

        <div class="ah-setting-row">
          <div>
            <label for="ahReminderToggle" class="ah-setting-label">Enable Daily Reminder</label>
            <p class="ah-setting-desc">Prompt me if I have not completed a lesson by my selected time.</p>
          </div>
          <label class="ah-switch">
            <input type="checkbox" id="ahReminderToggle" ${remEnabled ? 'checked' : ''} />
            <span class="ah-switch-track" aria-hidden="true"></span>
          </label>
        </div>

        <div id="ahReminderTimeWrap" class="ah-reminder-controls" style="${remEnabled ? '' : 'opacity:0.55;'}">
          <div class="ah-preset-row" id="ahReminderPresets" role="group" aria-label="Quick reminder times">
            ${presets
              .map(
                (p) =>
                  `<button type="button" class="ah-seg-btn ah-tabular ${remTime === p.time ? 'is-active' : ''}" data-ah-rem-time="${p.time}">${p.label}</button>`
              )
              .join('')}
          </div>

          <div class="ah-time-input-row">
            <label for="ahReminderTime" class="ah-setting-label">Custom Reminder Time</label>
            <input type="time" id="ahReminderTime" class="ah-time-input ah-tabular" value="${escapeHTML(remTime)}" />
          </div>
        </div>

        <div class="ah-form-actions ah-form-actions-wrap">
          <button type="button" class="ah-btn ah-btn-primary" id="ahSaveReminderBtn">Save Reminder</button>
          <button type="button" class="ah-btn ah-btn-secondary" id="ahTestReminderBtn">Send Test Alert</button>
          <button type="button" class="ah-btn ah-btn-secondary" id="ahDownloadIcsBtn">Download .ics Alarm</button>
          <a href="${escapeHTML(buildGoogleCalendarUrl(remTime))}" target="_blank" rel="noopener noreferrer" class="ah-btn ah-btn-secondary" id="ahGoogleCalLink">Add to Google Calendar</a>
        </div>

        <div class="ah-sub-block ah-perm-row">
          <div>
            <strong>${escapeHTML(permTitle)}</strong>
            <p class="ah-meta-note">${escapeHTML(permDesc)}</p>
          </div>
          ${
            cap.canRequestPermission
              ? '<button type="button" class="ah-btn ah-btn-secondary ah-btn-sm" id="ahEnableNotifBtn">Allow Notifications</button>'
              : ''
          }
        </div>
      </section>

      <section class="ah-panel">
        <div class="ah-panel-head">
          <h2>Notification Delivery</h2>
          <p>In-site notifications always appear in the top bell for daily reminders, subscription updates, class reminders, and schedule changes.</p>
        </div>

        <div class="ah-setting-row">
          <div>
            <label for="ahEmailNotifToggle" class="ah-setting-label">Email Notifications</label>
            <p class="ah-setting-desc">${
              accountHubNotifState.emailNotificationsEnabled
                ? 'Active — you receive alerts in both the site bell and your email inbox.'
                : 'Off by default — alerts stay in your site bell only.'
            }</p>
          </div>
          <label class="ah-switch">
            <input type="checkbox" id="ahEmailNotifToggle" ${accountHubNotifState.emailNotificationsEnabled ? 'checked' : ''} ${accountHubNotifState.savingEmailPref ? 'disabled' : ''} />
            <span class="ah-switch-track" aria-hidden="true"></span>
          </label>
        </div>
      </section>

      <section class="ah-panel">
        <div class="ah-panel-head">
          <h2>Appearance</h2>
          <p>Choose how JiedeEdu looks across all pages on this device.</p>
        </div>
        <div class="ah-setting-row">
          <div>
            <span class="ah-setting-label">Theme Mode</span>
            <p class="ah-setting-desc" id="ahThemeDesc">${(() => {
              const pref =
                typeof window.getLinguaThemePreference === 'function'
                  ? window.getLinguaThemePreference()
                  : (() => {
                      try {
                        const s = String(localStorage.getItem('linguapath_theme') || localStorage.getItem('theme') || '').toLowerCase();
                        return s === 'dark' || s === 'light' || s === 'system' ? s : 'system';
                      } catch (_) {
                        return 'system';
                      }
                    })();
              const activeLabel = currentTheme === 'dark' ? 'Dark' : 'Light';
              return pref === 'system'
                ? `Following your browser theme (currently ${activeLabel}).`
                : `${activeLabel} Mode is currently active.`;
            })()}</p>
          </div>
          <div class="ah-segmented" role="group" aria-label="Theme Mode">
            ${(() => {
              const pref =
                typeof window.getLinguaThemePreference === 'function'
                  ? window.getLinguaThemePreference()
                  : (() => {
                      try {
                        const s = String(localStorage.getItem('linguapath_theme') || localStorage.getItem('theme') || '').toLowerCase();
                        return s === 'dark' || s === 'light' || s === 'system' ? s : 'system';
                      } catch (_) {
                        return 'system';
                      }
                    })();
              return `
                <button type="button" class="ah-seg-btn ${pref === 'system' ? 'is-active' : ''}" data-ah-theme="system">System</button>
                <button type="button" class="ah-seg-btn ${pref === 'light' ? 'is-active' : ''}" data-ah-theme="light">Light</button>
                <button type="button" class="ah-seg-btn ${pref === 'dark' ? 'is-active' : ''}" data-ah-theme="dark">Dark</button>
              `;
            })()}
          </div>
        </div>
      </section>

      <section class="ah-panel">
        <div class="ah-panel-head">
          <h2>Account Security &amp; Session</h2>
          <p>Manage your password or sign out from this browser.</p>
        </div>
        <div class="ah-form-actions ah-form-actions-wrap">
          <button type="button" class="ah-btn ah-btn-secondary" id="ahJumpPasswordBtn">Change Password</button>
          <button type="button" class="ah-btn ah-btn-danger" id="lpLogoutBtn">Sign Out</button>
        </div>
      </section>
    `;
  }

  function renderAccountPage() {
    const root = document.getElementById('accountHubRoot');
    if (!root) return;

    const api = getAuthApi();
    const state = api
      ? api.getState()
      : { ready: false, user: null, profile: null, myRequests: [], allRequests: [], allUsers: [], userProgress: null };

    if (!state.ready && !state.user) {
      root.innerHTML = `
        <div class="ah-container">
          <div class="ah-loading-shell">
            <div class="ah-skeleton-line ah-skeleton-title"></div>
            <div class="ah-skeleton-line ah-skeleton-sub"></div>
            <div class="ah-skeleton-block"></div>
          </div>
        </div>
      `;
      return;
    }

    if (!state.user) {
      root.innerHTML = `
        <div class="ah-container">
          <section class="ah-signed-out-card">
            <h1>Sign in to your JiedeEdu account</h1>
            <p>Access your profile, membership status, daily streak, learning rank, enrolled classes, and practice reminder settings in one place.</p>
            <div class="ah-form-actions" style="justify-content:center;">
              <button type="button" class="ah-btn ah-btn-primary" id="ahSignInNowBtn">Sign In</button>
              <button type="button" class="ah-btn ah-btn-secondary" id="ahRegisterNowBtn">Create Account</button>
            </div>
          </section>
        </div>
      `;
      const signInBtn = document.getElementById('ahSignInNowBtn');
      const regBtn = document.getElementById('ahRegisterNowBtn');
      if (signInBtn) signInBtn.onclick = () => openAuthModal('signin');
      if (regBtn) regBtn.onclick = () => openAuthModal('register');
      return;
    }

    const hashTab = window.location.hash ? normalizeAccountHubTab(window.location.hash) : accountHubTab;
    accountHubTab = ACCOUNT_HUB_VALID_TABS.includes(hashTab) ? hashTab : 'profile';

    const displayName =
      state.profile?.username ||
      state.user.displayName ||
      (state.user.email ? state.user.email.split('@')[0] : 'Learner');
    const initial = (displayName.trim()[0] || 'L').toUpperCase();
    const roleLabel = state.isAdmin
      ? 'Administrator'
      : state.isTeacher || state.user?.role === 'teacher' || state.profile?.role === 'teacher'
      ? 'Teacher'
      : 'Learner';
    const emailText = state.profile?.email || state.user.email || '';

    let activeContentHtml = '';
    if (accountHubTab === 'membership') {
      activeContentHtml = renderHubMembershipSection(state);
    } else if (accountHubTab === 'progress') {
      activeContentHtml = renderHubProgressSection(state);
    } else if (accountHubTab === 'classes') {
      activeContentHtml = renderHubClassesSection(state);
    } else if (accountHubTab === 'settings') {
      activeContentHtml = renderHubSettingsSection(state);
    } else {
      activeContentHtml = renderHubProfileSection(state);
    }

    root.innerHTML = `
      <div class="ah-container">
        <div class="ah-layout">
          <aside class="ah-sidebar" aria-label="Account sections">
            <div class="ah-identity-block">
              <span class="ah-avatar" aria-hidden="true">${escapeHTML(initial)}</span>
              <div class="ah-identity-text">
                <strong class="ah-identity-name">${escapeHTML(displayName)}</strong>
                <span class="ah-identity-meta">${escapeHTML(roleLabel)}${emailText ? ` · ${escapeHTML(emailText)}` : ''}</span>
              </div>
            </div>

            <nav class="ah-nav-list" role="tablist" aria-label="Account sub-pages">
              ${ACCOUNT_HUB_NAV_ITEMS.map(
                (item) => `
                <button
                  type="button"
                  role="tab"
                  class="ah-nav-item ${accountHubTab === item.id ? 'is-active' : ''}"
                  aria-selected="${accountHubTab === item.id ? 'true' : 'false'}"
                  data-ah-tab="${item.id}"
                >
                  <span class="ah-nav-icon">${item.icon}</span>
                  <span>${escapeHTML(item.label)}</span>
                </button>`
              ).join('')}
            </nav>

            <div class="ah-sidebar-foot">
              <button type="button" class="ah-sidebar-signout" id="ahSidebarSignOutBtn">Sign Out</button>
            </div>
          </aside>

          <div class="ah-content" role="tabpanel">
            ${activeContentHtml}
          </div>
        </div>
      </div>
    `;

    bindModalEvents(state);
    bindAccountHubEvents(state);
  }

  function bindAccountHubEvents(state) {
    const api = getAuthApi();

    document.querySelectorAll('[data-ah-tab]').forEach((btn) => {
      btn.onclick = () => {
        const nextTab = normalizeAccountHubTab(btn.getAttribute('data-ah-tab'));
        if (nextTab === accountHubTab) return;
        accountHubTab = nextTab;
        feedbackBanner = null;
        try {
          window.history.replaceState(null, '', `#${nextTab}`);
        } catch (_) {
          window.location.hash = nextTab;
        }
        renderAccountPage();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });

    document.querySelectorAll('[data-ah-jump]').forEach((link) => {
      link.onclick = (ev) => {
        ev.preventDefault();
        navigateToAccountPage(link.getAttribute('data-ah-jump') || 'profile');
      };
    });

    document.querySelectorAll('[data-ah-mem-mode]').forEach((btn) => {
      btn.onclick = () => {
        accountHubMembershipMode = btn.getAttribute('data-ah-mem-mode') === 'admin' ? 'admin' : 'plans';
        feedbackBanner = null;
        renderAccountPage();
      };
    });

    const profileSignOut = document.getElementById('ahProfileSignOutBtn');
    if (profileSignOut) {
      profileSignOut.onclick = () => {
        if (!api) return;
        openSignOutConfirmModal({
          triggerEl: profileSignOut,
          onConfirm: async () => {
            await api.logout();
            showToast('Signed out.', 'info');
          }
        });
      };
    }

    const sidebarSignOut = document.getElementById('ahSidebarSignOutBtn');
    if (sidebarSignOut) {
      sidebarSignOut.onclick = () => {
        if (!api) return;
        openSignOutConfirmModal({
          triggerEl: sidebarSignOut,
          onConfirm: async () => {
            await api.logout();
            showToast('Signed out.', 'info');
          }
        });
      };
    }

    const refreshClassesBtn = document.getElementById('ahRefreshClassesBtn');
    if (refreshClassesBtn) {
      refreshClassesBtn.onclick = () => {
        void fetchMyClassesData(true);
        void fetchStudentNotifications(true);
      };
    }
    const retryClassesBtn = document.getElementById('ahRetryClassesBtn');
    if (retryClassesBtn) {
      retryClassesBtn.onclick = () => {
        void fetchMyClassesData(true);
        void fetchStudentNotifications(true);
      };
    }
    document.querySelectorAll('[data-dismiss-class-notif]').forEach((btn) => {
      btn.onclick = () => {
        const batchId = btn.getAttribute('data-dismiss-class-notif');
        if (batchId) void markStudentNotificationsRead({ batchId });
      };
    });
    document.querySelectorAll('[data-copy-class-url]').forEach((btn) => {
      btn.onclick = async () => {
        const url = btn.getAttribute('data-copy-class-url') || '';
        if (!url) return;
        try {
          await navigator.clipboard.writeText(url);
          showToast('Class link copied to clipboard.');
        } catch (_) {}
      };
    });

    // Settings: Daily Practice Reminder controls
    const remToggle = document.getElementById('ahReminderToggle');
    const remTimeWrap = document.getElementById('ahReminderTimeWrap');
    const remTimeInput = document.getElementById('ahReminderTime');
    const remPresets = document.querySelectorAll('[data-ah-rem-time]');
    const remGoogleLink = document.getElementById('ahGoogleCalLink');
    const saveRemBtn = document.getElementById('ahSaveReminderBtn');
    const testRemBtn = document.getElementById('ahTestReminderBtn');
    const icsRemBtn = document.getElementById('ahDownloadIcsBtn');
    const enableNotifBtn = document.getElementById('ahEnableNotifBtn');

    const emailNotifToggle = document.getElementById('ahEmailNotifToggle');
    if (emailNotifToggle) {
      emailNotifToggle.onchange = () => {
        void saveEmailNotificationPreference(emailNotifToggle.checked);
      };
    }

    const syncSettingsCalLink = (timeVal) => {
      if (remGoogleLink) {
        remGoogleLink.href = buildGoogleCalendarUrl(timeVal || '18:00');
      }
    };

    if (remToggle) {
      remToggle.onchange = () => {
        if (remTimeWrap) {
          remTimeWrap.style.opacity = remToggle.checked ? '1' : '0.55';
        }
        const cap = detectNotificationCapability();
        if (remToggle.checked && cap.canRequestPermission) {
          requestUnifiedNotificationPermission().then(() => {
            if (isAccountPageMounted() && accountHubTab === 'settings') renderAccountPage();
          });
        }
      };
    }

    remPresets.forEach((chip) => {
      chip.onclick = () => {
        const t = chip.getAttribute('data-ah-rem-time') || '18:00';
        remPresets.forEach((c) => c.classList.toggle('is-active', c === chip));
        if (remTimeInput) remTimeInput.value = t;
        syncSettingsCalLink(t);
      };
    });

    if (remTimeInput) {
      remTimeInput.oninput = () => {
        const val = remTimeInput.value || '18:00';
        remPresets.forEach((c) => c.classList.toggle('is-active', c.getAttribute('data-ah-rem-time') === val));
        syncSettingsCalLink(val);
      };
    }

    if (saveRemBtn) {
      saveRemBtn.onclick = async () => {
        const enabled = remToggle ? remToggle.checked : true;
        const time = (remTimeInput && remTimeInput.value) || '18:00';
        saveRemBtn.disabled = true;
        saveRemBtn.textContent = 'Saving…';
        try {
          if (api && typeof api.saveReminderPreferences === 'function') {
            await api.saveReminderPreferences({ enabled, time });
          }
          syncMemberMenuTools();
          startUnifiedDailyReminderScheduler();
          showToast(
            enabled
              ? `Daily reminder saved for ${formatTime12h(time)}.`
              : 'Daily reminder paused.',
            'success'
          );
        } catch (err) {
          showToast(formatAuthError(err, 'Could not save reminder settings.'), 'error');
        } finally {
          renderAccountPage();
        }
      };
    }

    if (testRemBtn) {
      testRemBtn.onclick = async () => {
        const cap = detectNotificationCapability();
        if (cap.canRequestPermission) {
          await requestUnifiedNotificationPermission();
        }
        const timeVal = (remTimeInput && remTimeInput.value) || '18:00';
        sendReminderNotification('JiedeEdu Daily Reminder 🔔', {
          isTest: true,
          formattedTime: formatTime12h(timeVal),
          url: 'lessons.html'
        });
      };
    }

    if (icsRemBtn) {
      icsRemBtn.onclick = () => {
        const timeVal = (remTimeInput && remTimeInput.value) || '18:00';
        const ok = downloadDailyReminderIcs(timeVal);
        if (ok) {
          showToast(`Downloaded daily ${formatTime12h(timeVal)} calendar reminder (.ics).`, 'success');
        } else {
          showToast('Could not generate the calendar file on this device.', 'error');
        }
      };
    }

    if (enableNotifBtn) {
      enableNotifBtn.onclick = async () => {
        await requestUnifiedNotificationPermission();
        renderAccountPage();
      };
    }

    // Settings: Theme Mode switch (System / Light / Dark)
    document.querySelectorAll('[data-ah-theme]').forEach((btn) => {
      btn.onclick = () => {
        const rawPref = String(btn.getAttribute('data-ah-theme') || 'system').toLowerCase();
        const nextPref = rawPref === 'dark' || rawPref === 'light' ? rawPref : 'system';
        if (typeof window.setLinguaThemeMode === 'function') {
          window.setLinguaThemeMode(nextPref);
        } else {
          const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
          const nextTheme = nextPref === 'system' ? (prefersDark ? 'dark' : 'light') : nextPref;
          document.documentElement.setAttribute('data-theme', nextTheme);
          try {
            localStorage.setItem('linguapath_theme', nextPref);
            localStorage.setItem('theme', nextPref);
          } catch (_) {}
        }
        renderAccountPage();
      };
    });

    const jumpPwBtn = document.getElementById('ahJumpPasswordBtn');
    if (jumpPwBtn) {
      jumpPwBtn.onclick = () => {
        navigateToAccountPage('profile');
        setTimeout(() => {
          const pwEl = document.getElementById('ahPasswordSection');
          if (pwEl) pwEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 40);
      };
    }
  }

  window.addEventListener('hashchange', () => {
    if (!isAccountPageMounted()) return;
    const nextTab = normalizeAccountHubTab(window.location.hash);
    if (nextTab !== accountHubTab) {
      accountHubTab = nextTab;
      feedbackBanner = null;
      renderAccountPage();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      syncPendingUnlockStatus({ minIntervalMs: 12000 }).catch(() => {});
    }
  });

  window.addEventListener('pageshow', () => {
    syncPendingUnlockStatus({ minIntervalMs: 5000 }).catch(() => {});
  });

  window.addEventListener('lingua-auth-change', (e) => {
    onAuthChange(e.detail);
    startUnifiedDailyReminderScheduler();
  });

  window.addEventListener('lingua-account-disabled', (e) => {
    const msg =
      String(e?.detail?.message || '').trim() ||
      'Your account has been deactivated by an administrator. Please contact support for assistance.';
    feedbackBanner = { type: 'error', text: msg };
    authTab = 'signin';
    modalMode = 'auth';
    showToast(msg, 'error');
    renderModal();
  });

  window.addEventListener('lingua-session-superseded', (e) => {
    closeModal();
    openSessionSupersededNoticeModal(e?.detail || {});
  });

  window.addEventListener('lingua-session-expired', (e) => {
    const msg =
      String(e?.detail?.message || '').trim() ||
      'Your sign-in session expired. Please sign in once to stay signed in for 30 days.';
    if (modalMode === 'subscribe') {
      pendingPostAuthSubscribe = { ...subscribeContext };
      saveKyatUnlockDraft(subscribeContext, { silent: true });
      feedbackBanner = { type: 'info', text: msg };
      authTab = 'signin';
      modalMode = 'auth';
      renderModal();
    }
    showToast('Please sign in once to continue.', 'info');
  });

  // If the user was auto-logged out right before a page navigation, surface the notice cleanly
  try {
    const pendingKickedRaw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('linguapath_kicked_notice_v1') : null;
    if (pendingKickedRaw) {
      const pendingInfo = JSON.parse(pendingKickedRaw);
      const api = getAuthApi();
      const curState = api ? api.getState() : null;
      if (!curState || !curState.user) {
        setTimeout(() => {
          const latestApi = getAuthApi();
          if (!latestApi || !latestApi.getState()?.user) {
            openSessionSupersededNoticeModal(pendingInfo);
          }
        }, 250);
      }
    }
  } catch (_) {}

  function refreshSubscribeModalPreservingInputs() {
    const isHubMem = isAccountPageMounted() && modalMode === 'closed' && accountHubTab === 'membership';
    if (modalMode !== 'subscribe' && !isHubMem) return;
    const handleInput = document.getElementById('lpSubHandle');
    const noteInput = document.getElementById('lpSubNote');
    const savedHandle = handleInput ? handleInput.value : null;
    const savedNote = noteInput ? noteInput.value : null;
    const activeEl = document.activeElement;
    const activeContainer = isHubMem ? '#accountHubRoot' : '#linguaAuthModal';
    const activeId = activeEl && activeEl.closest(activeContainer) ? activeEl.id : '';
    const selStart = activeEl && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
    const selEnd = activeEl && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;

    if (savedHandle !== null) subscribeContext.contactHandle = savedHandle;
    if (savedNote !== null) subscribeContext.note = savedNote;

    if (isHubMem) {
      renderAccountPage();
    } else {
      renderModal();
    }

    const nextHandle = document.getElementById('lpSubHandle');
    if (nextHandle && savedHandle !== null) nextHandle.value = savedHandle;
    const nextNote = document.getElementById('lpSubNote');
    if (nextNote && savedNote !== null) nextNote.value = savedNote;
    if (activeId) {
      const focusTarget = document.getElementById(activeId);
      if (focusTarget && typeof focusTarget.focus === 'function') {
        focusTarget.focus();
        if (selStart !== null && selEnd !== null && typeof focusTarget.setSelectionRange === 'function') {
          try { focusTarget.setSelectionRange(selStart, selEnd); } catch (_) {}
        }
      }
    }
  }

  window.addEventListener('lingua-site-config-change', () => {
    refreshSubscribeModalPreservingInputs();
    evaluateInactivityTick();
  });
  window.addEventListener('linguapath-catalog-synced', refreshSubscribeModalPreservingInputs);

  // Also re-sync header UI after header.js finishes injecting header.html
  window.addEventListener('lingua-header-ready', () => {
    updateHeaderAccountUI();
    syncMemberMenuTools();
  });

  async function postToVerificationBackend(pathSuffix, payload) {
    const lb = window.LinguaBackend || null;
    if (lb && typeof lb.ensureWorkerBaseResolved === 'function') {
      await lb.ensureWorkerBaseResolved(1200).catch(() => {});
    }
    const host = String((window.location && window.location.hostname) || '').toLowerCase();
    const isStaticSite =
      host === 'jiede-edu.com' || host === 'www.jiede-edu.com' || host === 'github.io' || host.endsWith('.github.io');
    let candidates = [];
    if (lb && typeof lb.getApiBaseCandidates === 'function') {
      candidates = lb.getApiBaseCandidates().map((c) => String(c || '').replace(/\/+$/, ''));
    } else if (lb && typeof lb.getApiBase === 'function') {
      candidates = [String(lb.getApiBase() || '').replace(/\/+$/, '')];
    }
    if (isStaticSite) {
      candidates = candidates.filter((c) => Boolean(c));
      if (!candidates.includes('https://edu-learning-hub.suyi-huper.workers.dev')) {
        candidates.push('https://edu-learning-hub.suyi-huper.workers.dev');
      }
    } else if (!candidates.length) {
      candidates = [''];
    }
    candidates = Array.from(new Set(candidates));

    let lastTransportErr = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const base = candidates[i];
      const url = base ? `${base}${pathSuffix}` : pathSuffix;
      try {
        const rawRes = await fetch(url, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload || {})
        });
        const ctype = String((rawRes.headers && rawRes.headers.get('content-type')) || '').toLowerCase();
        const rawText = await rawRes.text().catch(() => '');
        const trimmed = rawText.trim();
        const isHtml = ctype.includes('text/html') || /^<(?:!doctype|html)/i.test(trimmed);
        if (isHtml || rawRes.status === 405) {
          lastTransportErr = new Error(
            'Unable to reach the verification server right now. Please check your connection and try again.'
          );
          lastTransportErr.code = 'network-error';
          lastTransportErr.isNetworkError = true;
          continue;
        }
        let parsed = {};
        if (trimmed) {
          try {
            parsed = JSON.parse(trimmed);
          } catch (_) {
            parsed = {};
          }
        }
        if (rawRes.status >= 500) {
          lastTransportErr = new Error(
            parsed?.error || 'The verification server is temporarily busy. Please try again in a moment.'
          );
          lastTransportErr.code = 'network-error';
          lastTransportErr.isNetworkError = true;
          continue;
        }
        if (!rawRes.ok || !parsed?.success) {
          const e = new Error(
            parsed?.error ||
              (pathSuffix.includes('send-verification')
                ? 'Unable to send verification email right now.'
                : 'This verification link is invalid or has expired. Please click Resend Verification Email for a new link.')
          );
          e.code = parsed?.code || 'verification-failed';
          e.retryAfterSec = Number(parsed?.retryAfterSec) || 0;
          throw e;
        }
        if (base && lb && typeof lb.markReachableApiOrigin === 'function') {
          lb.markReachableApiOrigin(base);
        }
        return parsed;
      } catch (err) {
        if (err && !err.isNetworkError && err.name !== 'TypeError' && err.name !== 'AbortError') {
          throw err;
        }
        lastTransportErr = err;
      }
    }
    const fallbackErr = new Error(
      (lastTransportErr && lastTransportErr.message) ||
        'Unable to reach the verification server right now. Please check your connection and try again.'
    );
    fallbackErr.code = 'network-error';
    fallbackErr.isNetworkError = true;
    throw fallbackErr;
  }

  function peekSignedVerificationTokenMeta(rawToken) {
    try {
      const parts = String(rawToken || '').trim().split('.');
      if (parts.length !== 3 || parts[0] !== 'v2' || !parts[1]) return null;
      let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      const decoded = JSON.parse(atob(b64));
      return {
        uid: String(decoded?.uid || '').trim(),
        email: String(decoded?.email || '').trim().toLowerCase()
      };
    } catch (_) {
      return null;
    }
  }

  let verificationLinkInFlight = false;

  async function handleEmailVerificationLinkFromUrl() {
    if (verificationLinkInFlight) return;
    let params;
    try {
      // Normalize &amp; HTML entities left intact by some email clients in plain-text links
      const normalizedSearch = String(window.location.search || '').replace(/&amp;/gi, '&');
      params = new URLSearchParams(normalizedSearch);
    } catch (_) {
      return;
    }
    const verifyFlag = params.get('verifyEmail') || params.get('amp;verifyEmail');
    if (verifyFlag !== '1') {
      // Check if we just redirected to homepage after verifying an email link from another page
      try {
        const rawBanner = sessionStorage.getItem(VERIFIED_REDIRECT_BANNER_KEY);
        if (rawBanner) {
          sessionStorage.removeItem(VERIFIED_REDIRECT_BANNER_KEY);
          const info = JSON.parse(rawBanner);
          if (info && Date.now() - Number(info.ts || 0) < 5 * 60 * 1000) {
            openVerifiedSignInOnHomepage({
              email: info.email || '',
              alreadyVerified: Boolean(info.alreadyVerified)
            });
          }
        }
      } catch (_) {}
      return;
    }

    verificationLinkInFlight = true;
    const rawToken = String(params.get('token') || params.get('amp;token') || '')
      .trim()
      .replace(/[\s.,;>)]+$/g, '');
    const tokenMeta = peekSignedVerificationTokenMeta(rawToken);
    const uid = String(params.get('uid') || params.get('amp;uid') || tokenMeta?.uid || '').trim();
    const email = String(params.get('email') || params.get('amp;email') || tokenMeta?.email || '')
      .trim()
      .toLowerCase();
    const token = rawToken;

    // Immediately scrub single-use verification token & params from browser URL and history
    try {
      const cleanUrl = new URL(window.location.href);
      ['verifyEmail', 'token', 'uid', 'email', 'amp;verifyEmail', 'amp;token', 'amp;uid', 'amp;email'].forEach((k) =>
        cleanUrl.searchParams.delete(k)
      );
      window.history.replaceState({}, document.title, cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    } catch (_) {}

    if (!token) {
      verificationLinkInFlight = false;
      openEmailVerificationView({
        uid,
        email,
        fromEmailLink: true,
        error: 'This verification link is incomplete or has expired. Click Resend Verification Email below to receive a fresh link.',
        notice: 'We could not verify your email from that link. Click Resend Verification Email below to get a new verification link.'
      });
      return;
    }

    // Show verifying state while confirming link token via POST
    stopVerifyResendTimer();
    stopVerifyAutoRedirectTimer();
    modalMode = 'registering';
    registrationState.phase = 'verifying_link';
    registrationState.step = 'verifying';
    registrationState.pendingUid = uid;
    registrationState.pendingEmail = email;
    registrationState.fromEmailLink = true;
    registrationState.verificationError = '';
    registrationState.verificationNotice = 'Confirming your email verification link…';
    renderModal();

    // Wait briefly for LinguaAuth module initialization if auth-ui loaded first
    let api = getAuthApi();
    for (let i = 0; i < 45 && (!api || typeof api.verifyEmailRegistration !== 'function'); i += 1) {
      await new Promise((r) => setTimeout(r, 80));
      api = getAuthApi();
    }

    try {
      let vRes;
      if (api && typeof api.verifyEmailRegistration === 'function') {
        vRes = await api.verifyEmailRegistration({
          uid: uid || undefined,
          email: email || undefined,
          token
        });
      } else {
        vRes = await postToVerificationBackend('/api/auth/verify-email', {
          uid: uid || undefined,
          email: email || undefined,
          token
        });
      }
      completePostVerificationRedirect(vRes);
    } catch (err) {
      const isNetworkErr = Boolean(err && (err.isNetworkError || err.code === 'network-error'));
      const errMsg =
        err instanceof Error && err.message
          ? err.message
          : 'This verification link is invalid or has expired. Click Resend Verification Email below to receive a fresh link.';
      openEmailVerificationView({
        uid,
        email,
        fromEmailLink: true,
        error: errMsg,
        notice: isNetworkErr
          ? 'Could not reach the verification server just now. Please click the verification link in your email again or request a fresh link below.'
          : 'We could not confirm that verification link (it may have expired after 15 minutes or already been used). Click Resend Verification Email below to get a new link.'
      });
    } finally {
      verificationLinkInFlight = false;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    updateHeaderAccountUI();
    syncMemberMenuTools();
    startUnifiedDailyReminderScheduler();
    if (isAccountPageMounted()) {
      const qsSection = new URLSearchParams(window.location.search).get('section') || new URLSearchParams(window.location.search).get('tab') || '';
      accountHubTab = normalizeAccountHubTab(window.location.hash || qsSection || 'profile');
      renderAccountPage();
    }
    const api = getAuthApi();
    if (api && typeof api.getState === 'function') {
      const initialState = api.getState();
      syncInactivityMonitorWithAuth(initialState, false);
      lastKnownUnlockSig = computeUnlockSignature(initialState);
      if (initialState?.ready && initialState?.user && !initialState.isAdmin) {
        syncPendingUnlockStatus({ minIntervalMs: 12000 }).catch(() => {});
      }
    }
    void handleEmailVerificationLinkFromUrl();
  });

  window.LinguaReminder = {
    detectNotificationCapability,
    buildDailyReminderIcs,
    buildGoogleCalendarUrl,
    downloadDailyReminderIcs,
    updatePermissionCardUI: updateUnifiedPermissionCardUI,
    syncCalendarFallbackUI,
    requestPermission: requestUnifiedNotificationPermission,
    sendNotification: sendReminderNotification,
    showInAppReminderToast,
    openModal: openUniversalReminderModal,
    closeModal: closeUnifiedReminderModal,
    checkAndTrigger: checkAndTriggerUnifiedDailyReminder,
    startScheduler: startUnifiedDailyReminderScheduler,
    stopScheduler: stopUnifiedDailyReminderScheduler
  };

  window.LinguaReview = {
    openLessonReviewModal,
    closeLessonReviewModal
  };

  window.LinguaAuthUI = {
    openAuthModal,
    openAccountModal,
    navigateToAccountPage,
    renderAccountPage,
    openSubscribeModal,
    openSubscribeCourseModal,
    closeModal,
    updateHeaderAccountUI,
    syncMemberMenuTools,
    openReminderModal: openUniversalReminderModal,
    openLessonReviewModal,
    showToast,
    clearAllToasts,
    getKyatUnlockDraft,
    saveKyatUnlockDraft,
    clearKyatUnlockDraft,
    resumeKyatUnlockDraft,
    getPendingRequestForTarget,
    isTargetAlreadyUnlocked,
    syncPendingUnlockStatus
  };
})();

