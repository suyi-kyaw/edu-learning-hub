/**
 * Dedicated Student Course Mock Exams & Timed Exam Runner (mock-exam.js)
 * - Lists all teacher-published mock exam papers per course
 * - Enforces server-verified student eligibility (signed-in / lesson buyer / course buyer)
 * - Supports image & text answer options, Right/Wrong, Shared Top Choice Banks, MCQ,
 *   and HSK Writing formats (Pinyin to Characters, Sentence Ordering with tiles + typing,
 *   Completing Short Sentences, and Free Writing)
 * - Runs timed Listening, Reading, and Writing sections with auto-submit on 00:00
 * - Reveals grades, transcripts, explanations & AI/Teacher feedback ONLY after completion
 */
(function () {
  'use strict';

  function escapeHTML(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function courseSlug(val) {
    return String(val || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  }

  function normalizeOpt(raw) {
    if (raw && typeof raw === 'object') {
      return {
        text: String(raw.text ?? raw.label ?? '').trim(),
        imageUrl: String(raw.imageUrl || '').trim()
      };
    }
    return { text: String(raw || '').trim(), imageUrl: '' };
  }

  function questionTypeBadge(type) {
    const t = String(type || '').toLowerCase();
    if (t === 'true_false') return 'Right / Wrong';
    if (t === 'top_choice_group') return 'Top Choice Bank';
    if (t === 'mcq') return 'Multiple Choice';
    if (t === 'fill_blank') return 'Fill in the Blank';
    if (t === 'pinyin_to_hanzi') return 'Pinyin to Characters';
    if (t === 'sentence_order') return 'Sentence Ordering';
    if (t === 'complete_sentence') return 'Complete the Sentence';
    if (t === 'free_writing') return 'Free Writing';
    if (t === 'auto_short') return 'Short Answer';
    return 'Question';
  }

  function formatPromptWithPinyinHighlight(prompt, targetPinyin) {
    const raw = String(prompt || '');
    const target = String(targetPinyin || '').trim();
    if (!target) return escapeHTML(raw);
    const idx = raw.toLowerCase().indexOf(target.toLowerCase());
    if (idx < 0) return escapeHTML(raw);
    const before = raw.slice(0, idx);
    const match = raw.slice(idx, idx + target.length);
    const after = raw.slice(idx + target.length);
    return `${escapeHTML(before)}<mark class="me-pinyin-mark">${escapeHTML(match)}</mark>${escapeHTML(after)}`;
  }

  function formatPromptWithBlank(prompt) {
    const safe = escapeHTML(prompt || '');
    return safe.replace(/(_{2,}|＿{2,}|（\s*）|\(\s*\))/g, '<span class="me-blank-slot">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>');
  }

  function joinOrderWords(words) {
    const clean = (Array.isArray(words) ? words : []).map((w) => String(w || '').trim()).filter(Boolean);
    if (clean.length === 0) return '';
    let out = clean[0];
    for (let i = 1; i < clean.length; i++) {
      const prev = clean[i - 1];
      const curr = clean[i];
      const needsSpace = /[a-z0-9]$/i.test(prev) && /^[a-z0-9]/i.test(curr);
      out += (needsSpace ? ' ' : '') + curr;
    }
    return out;
  }

  function formatClock(totalSeconds) {
    const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function formatDurationLabel(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}m ${String(r).padStart(2, '0')}s`;
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function accessPolicyBadgeText(policy) {
    const p = String(policy || 'any_signed_in').toLowerCase();
    if (p === 'course_buyers') return 'Full Course Buyers';
    if (p === 'lesson_buyers') return 'Lesson or Course Buyers';
    return 'Any Signed-in Student';
  }

  const urlParams = new URLSearchParams(window.location.search);
  const initialCourseParam = String(urlParams.get('course') || '').trim();
  const initialExamIdParam = String(urlParams.get('examId') || '').trim();

  const state = {
    view: 'catalog', // 'catalog' | 'briefing' | 'taking' | 'report'
    auth: null,
    loading: true,
    submitting: false,
    error: '',
    courses: [],
    activeCourse: initialCourseParam,
    exams: [],
    myAttempts: [],
    selectedExamSummary: null,
    activeExam: null,
    activeSection: 'listening',
    answers: {},
    orderTileSelection: {}, // { [questionId]: number[] }
    flagged: {},
    replays: {},
    startedAtIso: '',
    deadlineMs: 0,
    remainingSeconds: 0,
    confirmSubmitOpen: false,
    activeReport: null,
    autoOpenedPreview: false,
    masterAudio: {
      status: 'idle', // 'idle' | 'ready' | 'playing' | 'needs_resume_tap' | 'finished'
      startedAtMs: 0,
      durationSec: 0,
      currentSec: 0,
      lockWarning: ''
    }
  };

  let timerHandle = null;
  let activeAudioEl = null;
  let masterAudioEl = null;
  let masterAudioTickHandle = null;
  let masterAudioStoppingIntentionally = false;

  function getApiBase() {
    if (window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function') {
      return String(window.LinguaBackend.getApiBase() || '').replace(/\/+$/, '');
    }
    return '';
  }

  function resolveMediaUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^(https?:\/\/|data:|blob:)/i.test(s)) return s;
    if (window.LinguaBackend && typeof window.LinguaBackend.assetUrl === 'function') {
      return window.LinguaBackend.assetUrl(s);
    }
    const base = getApiBase();
    const rel = s.charAt(0) === '/' ? s : `/${s}`;
    return base ? `${base}${rel}` : rel;
  }

  async function apiFetchJson(path, init) {
    const backend = window.LinguaBackend;
    if (backend && typeof backend.ensureWorkerBaseResolved === 'function') {
      await backend.ensureWorkerBaseResolved(1200).catch(() => {});
    }
    if (backend && typeof backend.fetchApiWithFailover === 'function') {
      const attempt = await backend.fetchApiWithFailover(path, init || {}, {
        retries: 0,
        timeoutMs: 25000
      });
      let resp = attempt?.res;
      let data = attempt?.parsed?.data && typeof attempt.parsed.data === 'object' ? attempt.parsed.data : {};
      const isStatic = typeof backend.isStaticGithubHost === 'function' && backend.isStaticGithubHost();
      if (resp && resp.status === 404 && attempt?.base && !isStatic) {
        const localResp = await fetch(path, init || {});
        const localData = await localResp.json().catch(() => ({}));
        if (localResp.status !== 404) {
          resp = localResp;
          data = localData && typeof localData === 'object' ? localData : {};
        }
      }
      return { resp, data, parsedError: attempt?.parsed?.error || '' };
    }
    const resp = await fetch(`${getApiBase()}${path}`, init || {});
    const data = await resp.json().catch(() => ({}));
    return { resp, data, parsedError: '' };
  }

  async function getAuthHeaders(withJson) {
    const headers = {};
    if (withJson) headers['Content-Type'] = 'application/json';
    const api = window.LinguaAuth;
    let tok = '';
    if (api && typeof api.getAuthToken === 'function') {
      tok = api.getAuthToken() || '';
    }
    if (!tok && api && typeof api.ensureWorkerAuthToken === 'function') {
      try {
        tok = (await api.ensureWorkerAuthToken({ forceRefresh: false })) || '';
      } catch (_) {}
    }
    if (tok) headers['Authorization'] = `Bearer ${tok}`;
    const uid = state.auth?.user?.uid || state.auth?.profile?.uid || '';
    if (uid) headers['X-User-Uid'] = uid;
    return headers;
  }

  function draftKeyFor(examId) {
    const uid = state.auth?.user?.uid || 'anon';
    return `jiede_mock_exam_draft_v1_${uid}_${examId}`;
  }

  function readDraft(examId) {
    try {
      const raw = localStorage.getItem(draftKeyFor(examId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.deadlineMs || Date.now() >= Number(parsed.deadlineMs)) {
        localStorage.removeItem(draftKeyFor(examId));
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function saveDraft() {
    if (!state.activeExam || state.view !== 'taking') return;
    try {
      localStorage.setItem(
        draftKeyFor(state.activeExam.id),
        JSON.stringify({
          startedAtIso: state.startedAtIso,
          deadlineMs: state.deadlineMs,
          answers: state.answers,
          orderTileSelection: state.orderTileSelection,
          flagged: state.flagged,
          replays: state.replays,
          masterAudio: {
            startedAtMs: Number(state.masterAudio.startedAtMs) || 0,
            durationSec: Number(state.masterAudio.durationSec) || 0,
            finished: state.masterAudio.status === 'finished'
          }
        })
      );
    } catch (_) {}
  }

  function clearDraft(examId) {
    if (!examId) return;
    try {
      localStorage.removeItem(draftKeyFor(examId));
    } catch (_) {}
  }

  function stopTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function stopMasterAudio(resetState) {
    if (masterAudioTickHandle) {
      clearInterval(masterAudioTickHandle);
      masterAudioTickHandle = null;
    }
    if (masterAudioEl) {
      masterAudioStoppingIntentionally = true;
      try {
        masterAudioEl.pause();
        masterAudioEl.removeAttribute('src');
        masterAudioEl.load();
      } catch (_) {}
      masterAudioEl = null;
      masterAudioStoppingIntentionally = false;
    }
    if (resetState) {
      state.masterAudio = {
        status: 'idle',
        startedAtMs: 0,
        durationSec: 0,
        currentSec: 0,
        lockWarning: ''
      };
    }
  }

  function stopPlayback() {
    if (activeAudioEl) {
      try { activeAudioEl.pause(); } catch (_) {}
      activeAudioEl = null;
    }
    if (typeof window.speechSynthesis !== 'undefined') {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }
  }

  function getMasterListeningAudioUrl(exam) {
    return String(exam?.sections?.listening?.audioUrl || '').trim();
  }

  function hasMasterListeningAudio(exam) {
    return Boolean(getMasterListeningAudioUrl(exam));
  }

  function isSectionSwitchLocked(exam) {
    return hasMasterListeningAudio(exam) && state.masterAudio.status !== 'finished';
  }

  function flattenSectionItems(exam, secKey) {
    const qs = exam?.sections?.[secKey]?.questions || [];
    const out = [];
    for (const q of qs) {
      if (q && q.type === 'top_choice_group' && Array.isArray(q.subQuestions)) {
        for (const sub of q.subQuestions) {
          out.push({ id: sub.id, section: secKey, item: sub, parent: q });
        }
      } else if (q) {
        out.push({ id: q.id, section: secKey, item: q, parent: null });
      }
    }
    return out;
  }

  function getAllExamQuestions(exam) {
    if (!exam || !exam.sections) return [];
    return [
      ...flattenSectionItems(exam, 'listening'),
      ...flattenSectionItems(exam, 'reading'),
      ...flattenSectionItems(exam, 'writing')
    ];
  }

  function getActiveSectionOrder(exam) {
    const order = ['listening', 'reading', 'writing'];
    const active = order.filter((k) => flattenSectionItems(exam, k).length > 0);
    return active.length > 0 ? active : ['listening'];
  }

  function formatMultiline(text) {
    return escapeHTML(text || '').replace(/\n/g, '<br>');
  }

  function isItemIdAnswered(id) {
    const val = state.answers[id];
    if (val === undefined || val === null) return false;
    if (typeof val === 'number') return Number.isFinite(val) && val >= 0;
    return String(val).trim().length > 0;
  }

  function countAnsweredInSection(exam, secKey) {
    const flat = flattenSectionItems(exam, secKey);
    let count = 0;
    for (const entry of flat) {
      if (isItemIdAnswered(entry.id)) count++;
    }
    return { answered: count, total: flat.length };
  }

  function findAudioTargetById(exam, qid) {
    const qs = exam?.sections?.listening?.questions || [];
    for (const q of qs) {
      if (q.id === qid) return q;
      if (q.type === 'top_choice_group' && Array.isArray(q.subQuestions)) {
        const sub = q.subQuestions.find((s) => s.id === qid);
        if (sub) return sub;
      }
    }
    return null;
  }

  function updateClockDom() {
    const el = document.getElementById('meLiveClock');
    if (!el) return;
    el.textContent = formatClock(state.remainingSeconds);
    el.classList.toggle('is-warn', state.remainingSeconds <= 300 && state.remainingSeconds > 60);
    el.classList.toggle('is-critical', state.remainingSeconds <= 60);
  }

  function updateProgressDom() {
    if (!state.activeExam) return;
    const allItems = getAllExamQuestions(state.activeExam);
    const answered = allItems.filter((x) => isItemIdAnswered(x.id)).length;
    const progEl = document.getElementById('meProgressCount');
    if (progEl) progEl.textContent = `${answered} / ${allItems.length} answered`;

    ['listening', 'reading', 'writing'].forEach((secKey) => {
      const c = countAnsweredInSection(state.activeExam, secKey);
      const badge = document.querySelector(`[data-me-sec-count="${secKey}"]`);
      if (badge) badge.textContent = `${c.answered}/${c.total}`;
    });

    allItems.forEach((entry) => {
      const navBtn = document.querySelector(`[data-me-nav-q="${CSS.escape(entry.id)}"]`);
      if (navBtn) {
        navBtn.classList.toggle('is-answered', isItemIdAnswered(entry.id));
        navBtn.classList.toggle('is-flagged', Boolean(state.flagged[entry.id]));
      }
    });
  }

  function startCountdownLoop() {
    stopTimer();
    const tick = () => {
      const rem = Math.max(0, Math.ceil((state.deadlineMs - Date.now()) / 1000));
      state.remainingSeconds = rem;
      updateClockDom();
      if (rem <= 0) {
        stopTimer();
        void submitActiveExam(true);
      }
    };
    tick();
    timerHandle = setInterval(tick, 1000);
  }

  async function loadCatalog() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const headers = await getAuthHeaders(false);
      const { resp, data, parsedError } = await apiFetchJson('/api/mock-exams', { headers, cache: 'no-store' });
      if (!resp || !resp.ok || !data.success) {
        throw new Error(data.error || parsedError || 'Could not load mock exams.');
      }
      state.courses = Array.isArray(data.courses) ? data.courses : [];
      state.exams = Array.isArray(data.exams) ? data.exams : [];

      if (state.activeCourse) {
        const match = state.courses.find((c) => courseSlug(c.name) === courseSlug(state.activeCourse));
        if (match) state.activeCourse = match.name;
      } else if (state.courses.length > 0) {
        state.activeCourse = state.courses[0].name;
      }

      if (state.auth && state.auth.user) {
        const { resp: attResp, data: attData } = await apiFetchJson('/api/my-mock-exam-attempts', {
          headers,
          cache: 'no-store'
        });
        if (attResp && attResp.ok && attData.success && Array.isArray(attData.attempts)) {
          state.myAttempts = attData.attempts;
        }
      } else {
        state.myAttempts = [];
      }

      if (initialExamIdParam && !state.autoOpenedPreview) {
        state.autoOpenedPreview = true;
        const found = state.exams.find((e) => e.id === initialExamIdParam);
        if (found) {
          state.activeCourse = found.course;
          openBriefing(found);
          return;
        } else if (state.auth && state.auth.user) {
          await startExamSession(initialExamIdParam, true);
          return;
        }
      }
    } catch (err) {
      state.error = err.message || 'Failed to load mock exams.';
    } finally {
      state.loading = false;
      render();
    }
  }

  function openBriefing(examSummary) {
    state.selectedExamSummary = examSummary;
    state.error = '';
    state.view = 'briefing';
    render();
  }

  async function startExamSession(examId, skipBriefingFallback) {
    state.loading = true;
    state.error = '';
    render();
    try {
      const headers = await getAuthHeaders(false);
      const { resp, data, parsedError } = await apiFetchJson(
        `/api/mock-exams/${encodeURIComponent(examId)}/take`,
        {
          headers,
          cache: 'no-store'
        }
      );
      if (!resp || !resp.ok || !data.success || !data.exam) {
        throw new Error(data.error || parsedError || 'You do not have access to start this mock exam.');
      }
      const exam = data.exam;
      const existingDraft = readDraft(exam.id);
      const durationSec = Math.max(60, Number(exam.durationMinutes || 45) * 60);

      state.activeExam = exam;
      if (existingDraft) {
        state.startedAtIso = existingDraft.startedAtIso || new Date().toISOString();
        state.deadlineMs = Number(existingDraft.deadlineMs);
        state.answers = existingDraft.answers && typeof existingDraft.answers === 'object' ? existingDraft.answers : {};
        state.orderTileSelection =
          existingDraft.orderTileSelection && typeof existingDraft.orderTileSelection === 'object'
            ? existingDraft.orderTileSelection
            : {};
        state.flagged = existingDraft.flagged && typeof existingDraft.flagged === 'object' ? existingDraft.flagged : {};
        state.replays = existingDraft.replays && typeof existingDraft.replays === 'object' ? existingDraft.replays : {};
      } else {
        const now = Date.now();
        state.startedAtIso = new Date(now).toISOString();
        state.deadlineMs = now + durationSec * 1000;
        state.answers = {};
        state.orderTileSelection = {};
        state.flagged = {};
        state.replays = {};
      }

      stopMasterAudio(true);
      const hasMaster = hasMasterListeningAudio(exam);
      let shouldAutoResumeMaster = false;

      if (hasMaster) {
        const savedMaster = existingDraft?.masterAudio || null;
        if (savedMaster && savedMaster.finished) {
          state.masterAudio = {
            status: 'finished',
            startedAtMs: Number(savedMaster.startedAtMs) || 0,
            durationSec: Number(savedMaster.durationSec) || 0,
            currentSec: Number(savedMaster.durationSec) || 0,
            lockWarning: ''
          };
        } else if (savedMaster && Number(savedMaster.startedAtMs) > 0) {
          const startedMs = Number(savedMaster.startedAtMs);
          const durSec = Number(savedMaster.durationSec) || 0;
          const elapsedSec = Math.max(0, (Date.now() - startedMs) / 1000);
          if (durSec > 0 && elapsedSec >= durSec - 0.5) {
            state.masterAudio = {
              status: 'finished',
              startedAtMs: startedMs,
              durationSec: durSec,
              currentSec: durSec,
              lockWarning: ''
            };
          } else {
            state.masterAudio = {
              status: 'playing',
              startedAtMs: startedMs,
              durationSec: durSec,
              currentSec: elapsedSec,
              lockWarning: ''
            };
            shouldAutoResumeMaster = true;
          }
        } else {
          state.masterAudio = {
            status: 'ready',
            startedAtMs: 0,
            durationSec: 0,
            currentSec: 0,
            lockWarning: ''
          };
        }
      }

      const order = getActiveSectionOrder(exam);
      state.activeSection = hasMaster && state.masterAudio.status !== 'finished' ? 'listening' : order[0] || 'listening';
      state.confirmSubmitOpen = false;
      state.view = 'taking';
      saveDraft();
      render();
      startCountdownLoop();
      if (shouldAutoResumeMaster) {
        void startOrResumeMasterAudio(true);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      state.error = err.message || 'Could not start mock exam.';
      if (skipBriefingFallback) state.view = 'catalog';
      render();
    } finally {
      state.loading = false;
      render();
    }
  }

  async function submitActiveExam(autoSubmitted) {
    if (!state.activeExam || state.submitting) return;
    stopTimer();
    stopPlayback();
    stopMasterAudio(true);
    state.submitting = true;
    state.confirmSubmitOpen = false;
    state.error = '';
    render();

    try {
      const headers = await getAuthHeaders(true);
      const elapsedSeconds = Math.max(
        1,
        Math.round((Date.now() - (Date.parse(state.startedAtIso) || Date.now())) / 1000)
      );
      const { resp, data, parsedError } = await apiFetchJson(
        `/api/mock-exams/${encodeURIComponent(state.activeExam.id)}/submit`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            answers: state.answers,
            startedAt: state.startedAtIso,
            elapsedSeconds,
            autoSubmitted: Boolean(autoSubmitted)
          })
        }
      );
      if (!resp || !resp.ok || !data.success || !data.attempt) {
        throw new Error(data.error || parsedError || 'Could not submit your exam right now.');
      }

      clearDraft(state.activeExam.id);
      state.activeReport = data.attempt;
      state.myAttempts.unshift(data.attempt);
      state.activeExam = null;
      state.view = 'report';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      state.error = err.message || 'Submission failed. Please try submitting again.';
      if (state.deadlineMs > Date.now() && !autoSubmitted) {
        startCountdownLoop();
      }
    } finally {
      state.submitting = false;
      render();
    }
  }

  function playListeningQuestionAudio(q) {
    const maxR = Number(q.maxReplays) || 0;
    const used = Number(state.replays[q.id]) || 0;
    if (maxR > 0 && used >= maxR) return;

    stopPlayback();
    state.replays[q.id] = used + 1;
    saveDraft();

    const counterEl = document.querySelector(`[data-me-replay-info="${CSS.escape(q.id)}"]`);
    const playBtn = document.querySelector(`[data-me-play-audio="${CSS.escape(q.id)}"]`);
    if (counterEl && maxR > 0) {
      const left = Math.max(0, maxR - state.replays[q.id]);
      counterEl.textContent = left > 0 ? `Replays left: ${left} / ${maxR}` : `Replay limit reached (${maxR} / ${maxR})`;
    }
    if (playBtn && maxR > 0 && state.replays[q.id] >= maxR) {
      playBtn.disabled = true;
    }

    if (q.audioUrl) {
      try {
        const audio = new Audio(resolveMediaUrl(q.audioUrl));
        activeAudioEl = audio;
        void audio.play();
      } catch (_) {}
      return;
    }

    if (q.ttsText) {
      if (window.LinguaAudioEngine && typeof window.LinguaAudioEngine.speakChinese === 'function') {
        window.LinguaAudioEngine.speakChinese(q.ttsText);
      } else if (typeof window.speechSynthesis !== 'undefined') {
        try {
          const u = new SpeechSynthesisUtterance(q.ttsText);
          u.lang = 'zh-CN';
          u.rate = 0.9;
          window.speechSynthesis.speak(u);
        } catch (_) {}
      }
    }
  }

  function finishMasterAudio() {
    if (state.masterAudio.status === 'finished') return;
    stopMasterAudio(false);
    state.masterAudio.status = 'finished';
    if (state.masterAudio.durationSec > 0) {
      state.masterAudio.currentSec = state.masterAudio.durationSec;
    }
    state.masterAudio.lockWarning = '';
    saveDraft();
    if (state.view === 'taking') {
      render();
    }
  }

  function updateMasterAudioBarDom() {
    const timeEl = document.getElementById('meMasterAudioTime');
    const fillEl = document.getElementById('meMasterAudioFill');
    const resumeBtn = document.getElementById('meMasterAudioResumeBtn');
    const warnEl = document.getElementById('meMasterAudioWarn');
    const dur = Number(state.masterAudio.durationSec) || 0;
    const cur = state.masterAudio.startedAtMs > 0
      ? Math.max(0, (Date.now() - state.masterAudio.startedAtMs) / 1000)
      : Number(state.masterAudio.currentSec) || 0;
    const clampedCur = dur > 0 ? Math.min(dur, cur) : cur;
    state.masterAudio.currentSec = clampedCur;

    if (timeEl) {
      timeEl.textContent = dur > 0
        ? `${formatClock(clampedCur)} / ${formatClock(dur)}`
        : `${formatClock(clampedCur)}`;
    }
    if (fillEl) {
      const pct = dur > 0 ? Math.max(0, Math.min(100, (clampedCur / dur) * 100)) : 0;
      fillEl.style.width = `${pct.toFixed(2)}%`;
    }
    if (resumeBtn) {
      resumeBtn.textContent = `▶ Resume Listening Audio (${formatClock(clampedCur)})`;
    }
    if (warnEl) {
      warnEl.textContent = state.masterAudio.lockWarning || '';
      warnEl.style.display = state.masterAudio.lockWarning ? '' : 'none';
    }
  }

  function showMasterLockWarning(msg) {
    state.masterAudio.lockWarning = msg || 'Listening audio must finish before switching to Reading or Writing.';
    const warnEl = document.getElementById('meMasterAudioWarn');
    if (warnEl) {
      warnEl.textContent = state.masterAudio.lockWarning;
      warnEl.style.display = '';
    }
    const bar = document.getElementById('meMasterAudioBar');
    if (bar) {
      bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  async function startOrResumeMasterAudio(isAutoResume) {
    const exam = state.activeExam;
    if (!exam || state.view !== 'taking') return;
    const rawUrl = getMasterListeningAudioUrl(exam);
    if (!rawUrl) return;
    if (state.masterAudio.status === 'finished') return;

    stopPlayback();
    if (!state.masterAudio.startedAtMs) {
      state.masterAudio.startedAtMs = Date.now();
    }

    const expectedElapsed = () => Math.max(0, (Date.now() - state.masterAudio.startedAtMs) / 1000);
    if (state.masterAudio.durationSec > 0 && expectedElapsed() >= state.masterAudio.durationSec - 0.5) {
      finishMasterAudio();
      return;
    }

    state.masterAudio.status = 'playing';
    state.masterAudio.lockWarning = '';
    saveDraft();

    let audio = masterAudioEl;
    const resolvedUrl = resolveMediaUrl(rawUrl);
    if (!audio) {
      audio = new Audio(resolvedUrl);
      audio.preload = 'auto';
      audio.controls = false;
      audio.loop = false;
      masterAudioEl = audio;

      const syncToWallClock = () => {
        if (!masterAudioEl || state.masterAudio.status !== 'playing') return;
        const target = expectedElapsed();
        const dur = Number.isFinite(masterAudioEl.duration) && masterAudioEl.duration > 0 ? masterAudioEl.duration : state.masterAudio.durationSec;
        if (dur > 0 && target >= dur - 0.35) {
          finishMasterAudio();
          return;
        }
        try {
          if (Math.abs(masterAudioEl.currentTime - target) > 1.5) {
            masterAudioEl.currentTime = dur > 0 ? Math.min(dur - 0.25, target) : target;
          }
        } catch (_) {}
      };

      audio.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          state.masterAudio.durationSec = audio.duration;
          saveDraft();
        }
        syncToWallClock();
        updateMasterAudioBarDom();
      });

      audio.addEventListener('timeupdate', () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0 && !state.masterAudio.durationSec) {
          state.masterAudio.durationSec = audio.duration;
          saveDraft();
        }
        updateMasterAudioBarDom();
      });

      audio.addEventListener('ratechange', () => {
        if (audio.playbackRate !== 1) {
          audio.playbackRate = 1;
        }
      });

      audio.addEventListener('seeking', () => {
        if (state.masterAudio.status !== 'playing' || masterAudioStoppingIntentionally) return;
        const target = expectedElapsed();
        if (Math.abs(audio.currentTime - target) > 2.2) {
          try {
            audio.currentTime = target;
          } catch (_) {}
        }
      });

      audio.addEventListener('pause', () => {
        if (masterAudioStoppingIntentionally || audio.ended || state.masterAudio.status !== 'playing' || state.view !== 'taking') {
          return;
        }
        const target = expectedElapsed();
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.masterAudio.durationSec;
        if (dur > 0 && target >= dur - 0.5) {
          finishMasterAudio();
          return;
        }
        syncToWallClock();
        audio.play().catch(() => {
          state.masterAudio.status = 'needs_resume_tap';
          render();
        });
      });

      audio.addEventListener('ended', () => {
        finishMasterAudio();
      });
    }

    if (masterAudioTickHandle) clearInterval(masterAudioTickHandle);
    masterAudioTickHandle = setInterval(() => {
      if (state.view !== 'taking' || !state.activeExam) {
        stopMasterAudio(false);
        return;
      }
      if (state.masterAudio.status === 'finished') {
        clearInterval(masterAudioTickHandle);
        masterAudioTickHandle = null;
        return;
      }
      const elapsed = expectedElapsed();
      const dur = Number(state.masterAudio.durationSec) || 0;
      if (dur > 0 && elapsed >= dur + 0.5) {
        finishMasterAudio();
        return;
      }
      updateMasterAudioBarDom();
    }, 500);

    try {
      const target = expectedElapsed();
      if (audio.readyState >= 1 && target > 0.5) {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
        if (dur > 0 && target >= dur - 0.35) {
          finishMasterAudio();
          return;
        }
        audio.currentTime = target;
      }
      await audio.play();
      state.masterAudio.status = 'playing';
      if (!isAutoResume) {
        render();
      } else {
        updateMasterAudioBarDom();
      }
    } catch (_) {
      state.masterAudio.status = 'needs_resume_tap';
      render();
    }
  }

  function renderMasterListeningBar(exam) {
    if (!hasMasterListeningAudio(exam)) return '';
    const st = state.masterAudio.status;
    const dur = Number(state.masterAudio.durationSec) || 0;
    const cur = state.masterAudio.startedAtMs > 0
      ? Math.max(0, (Date.now() - state.masterAudio.startedAtMs) / 1000)
      : Number(state.masterAudio.currentSec) || 0;
    const clampedCur = dur > 0 ? Math.min(dur, cur) : cur;
    const pct = dur > 0 ? Math.max(0, Math.min(100, (clampedCur / dur) * 100)) : 0;

    let statusPill = '';
    let actionBlock = '';
    let noteText = '';

    if (st === 'finished') {
      statusPill = `<span class="me-master-pill is-done">✓ Listening Audio Completed</span>`;
      actionBlock = `<span class="me-master-done-note">Played 1 / 1 · Reading &amp; other sections are now unlocked</span>`;
    } else if (st === 'playing') {
      statusPill = `<span class="me-master-pill is-live"><i class="me-live-dot"></i> Playing Continuous Exam Audio</span>`;
      actionBlock = `<span class="me-master-locked-tag">Locked · Cannot pause, stop, or rewind</span>`;
      noteText = 'Answer the Listening questions below while the recording plays. Next sections unlock automatically when the audio finishes.';
    } else if (st === 'needs_resume_tap') {
      statusPill = `<span class="me-master-pill is-warn">Resume Required After Reload</span>`;
      actionBlock = `<button type="button" class="btn btn-primary" id="meMasterAudioResumeBtn">▶ Resume Listening Audio (${formatClock(clampedCur)})</button>`;
      noteText = 'Your browser paused autoplay after reload. Click Resume to continue live from the current exam timestamp.';
    } else {
      statusPill = `<span class="me-master-pill is-ready">Full Listening Track Ready</span>`;
      actionBlock = `<button type="button" class="btn btn-primary" id="meMasterAudioStartBtn">▶ Start Listening Audio (Plays Once)</button>`;
      noteText = 'Click Start to play the full Listening section straight through. Once started, it cannot be paused or stopped — answer all Listening questions while it plays.';
    }

    return `
      <div class="me-master-audio-bar is-${escapeHTML(st)}" id="meMasterAudioBar" role="region" aria-label="Full Listening Section Audio">
        <div class="me-master-audio-top">
          <div class="me-master-audio-status-group">
            ${statusPill}
            <span class="me-master-audio-clock me-tabular" id="meMasterAudioTime">
              ${dur > 0 ? `${formatClock(clampedCur)} / ${formatClock(dur)}` : st === 'playing' || st === 'needs_resume_tap' ? formatClock(clampedCur) : 'Single continuous track'}
            </span>
          </div>
          <div class="me-master-audio-action">
            ${actionBlock}
          </div>
        </div>
        ${
          st === 'playing' || st === 'needs_resume_tap' || st === 'finished'
            ? `<div class="me-master-progress-track" aria-hidden="true">
                 <div class="me-master-progress-fill" id="meMasterAudioFill" style="width: ${st === 'finished' ? '100' : pct.toFixed(2)}%"></div>
               </div>`
            : ''
        }
        ${noteText ? `<div class="me-master-audio-note">${escapeHTML(noteText)}</div>` : ''}
        <div class="me-master-audio-warn" id="meMasterAudioWarn" style="${state.masterAudio.lockWarning ? '' : 'display:none'}">${escapeHTML(state.masterAudio.lockWarning || '')}</div>
      </div>
    `;
  }

  // --- Views ---
  function renderCatalogView() {
    const activeSlug = courseSlug(state.activeCourse);
    const filteredExams = activeSlug
      ? state.exams.filter((e) => courseSlug(e.course) === activeSlug)
      : state.exams;
    const isSignedIn = Boolean(state.auth && state.auth.user);

    return `
      <div class="me-header-block">
        <a href="lessons.html${state.activeCourse ? `?course=${encodeURIComponent(state.activeCourse)}` : ''}" class="me-back-link">← Back to Lessons</a>
        <div class="me-hero-row">
          <div>
            <div class="me-kicker">Timed Assessment Center</div>
            <h1 class="me-page-title">${state.activeCourse ? `${escapeHTML(state.activeCourse)} Mock Exam Papers` : 'Course Mock Exam Papers'}</h1>
            <p class="me-page-subtitle">Complete Listening, Reading, and Writing sections within the time limit. Your full grading report is revealed once you finish.</p>
          </div>
        </div>
        ${
          state.courses.length > 0
            ? `<div class="me-course-tabs" role="tablist" aria-label="Filter mock exams by course">
                <button type="button" class="me-course-tab ${!activeSlug ? 'is-active' : ''}" data-me-course="">
                  All Courses <span class="me-tabular">(${state.exams.length})</span>
                </button>
                ${state.courses
                  .map(
                    (c) => `
                  <button type="button" class="me-course-tab ${courseSlug(c.name) === activeSlug ? 'is-active' : ''}" data-me-course="${escapeHTML(c.name)}">
                    ${escapeHTML(c.name)} <span class="me-tabular">(${c.count})</span>
                  </button>
                `
                  )
                  .join('')}
              </div>`
            : ''
        }
      </div>

      ${state.error ? `<div class="me-alert me-alert-error" role="alert">${escapeHTML(state.error)}</div>` : ''}

      ${
        state.loading
          ? `<div class="me-empty-card">Loading published mock exam papers...</div>`
          : filteredExams.length === 0
          ? `<div class="me-empty-card">
               <h2>No Mock Exam Papers Available Yet</h2>
               <p>No mock exams are currently published for ${escapeHTML(state.activeCourse || 'this course')}. Check back once your teacher enables a mock paper on the Lessons page.</p>
               <a href="lessons.html" class="btn btn-secondary">Return to Lessons</a>
             </div>`
          : `<div class="me-exam-grid">
              ${filteredExams
                .map((ex) => {
                  const qc = ex.questionCounts || { listening: 0, reading: 0, writing: 0, total: 0 };
                  const elig = ex.eligibility || { eligible: false, reasonCode: 'sign_in_required', reason: 'Sign in to take this exam.' };
                  const draft = isSignedIn ? readDraft(ex.id) : null;
                  const latestFullAttempt = state.myAttempts.find((a) => a.examId === ex.id) || null;

                  return `
                    <article class="me-exam-card">
                      <div class="me-exam-card-top">
                        <div class="me-exam-meta-line me-tabular">
                          <strong>${escapeHTML(ex.course)}</strong>
                          <span>·</span>
                          <span>${ex.durationMinutes} min</span>
                          <span>·</span>
                          <span>${ex.totalPoints} pts</span>
                          <span>·</span>
                          <span>Pass ${ex.passScorePercent}%</span>
                        </div>
                        <h2 class="me-exam-card-title">${escapeHTML(ex.title)}</h2>
                        ${ex.description ? `<p class="me-exam-card-desc">${escapeHTML(ex.description)}</p>` : ''}
                        <div class="me-section-summary me-tabular">
                          ${[
                            qc.listening > 0 ? `<span>Listening (${qc.listening})</span>` : '',
                            qc.reading > 0 ? `<span>Reading (${qc.reading})</span>` : '',
                            qc.writing > 0 ? `<span>Writing (${qc.writing})</span>` : ''
                          ]
                            .filter(Boolean)
                            .join('<span>·</span>')}
                        </div>
                      </div>

                      <div class="me-exam-card-footer">
                        <div class="me-access-note ${elig.eligible ? 'is-ok' : 'is-locked'}">
                          ${
                            elig.eligible
                              ? `Eligible · ${escapeHTML(accessPolicyBadgeText(ex.accessPolicy))}`
                              : escapeHTML(elig.reason)
                          }
                        </div>

                        ${
                          latestFullAttempt
                            ? `<div class="me-past-strip me-tabular">
                                <span>Latest: <strong>${latestFullAttempt.totalScore}/${latestFullAttempt.maxScore} (${latestFullAttempt.percentage}%)</strong> · ${
                                  latestFullAttempt.status === 'pending_teacher_review'
                                    ? 'Awaiting Teacher Grade'
                                    : latestFullAttempt.passed
                                    ? 'Passed'
                                    : 'Not Passed'
                                }</span>
                                <button type="button" class="me-link-btn" data-me-view-report="${escapeHTML(latestFullAttempt.id)}">View Grading Report →</button>
                              </div>`
                            : ''
                        }

                        <div class="me-card-cta-row">
                          ${
                            elig.eligible
                              ? `<button type="button" class="btn btn-primary" data-me-open-exam="${escapeHTML(ex.id)}">
                                  ${draft ? 'Resume Timed Exam →' : ex.attemptCount > 0 ? 'Retake Mock Exam →' : 'Start Mock Exam →'}
                                </button>`
                              : !isSignedIn
                              ? `<button type="button" class="btn btn-primary" data-me-sign-in="1">Sign In to Take Exam</button>`
                              : `<a href="lessons.html?course=${encodeURIComponent(ex.course)}" class="btn btn-secondary">Unlock on Lessons Page →</a>`
                          }
                        </div>
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>`
      }
    `;
  }

  function renderBriefingView() {
    const ex = state.selectedExamSummary;
    if (!ex) return '';
    const qc = ex.questionCounts || { listening: 0, reading: 0, writing: 0, total: 0 };
    const sp = ex.sectionPoints || { listening: 0, reading: 0, writing: 0 };
    const draft = readDraft(ex.id);

    return `
      <div class="me-briefing-wrap">
        <button type="button" class="me-back-link" id="meBriefingBack">← Back to Course Mock Exams</button>

        <div class="me-briefing-card">
          <div class="me-kicker">${escapeHTML(ex.course)} · Timed Mock Exam</div>
          <h1 class="me-page-title">${escapeHTML(ex.title)}</h1>
          ${ex.description ? `<p class="me-page-subtitle">${escapeHTML(ex.description)}</p>` : ''}

          <div class="me-briefing-stats">
            <div class="me-stat-box">
              <div class="me-stat-label">Time Limit</div>
              <div class="me-stat-val me-tabular">${ex.durationMinutes} min</div>
            </div>
            <div class="me-stat-box">
              <div class="me-stat-label">Total Points</div>
              <div class="me-stat-val me-tabular">${ex.totalPoints} pts</div>
            </div>
            <div class="me-stat-box">
              <div class="me-stat-label">Pass Score</div>
              <div class="me-stat-val me-tabular">${ex.passScorePercent}%</div>
            </div>
            <div class="me-stat-box">
              <div class="me-stat-label">Total Questions</div>
              <div class="me-stat-val me-tabular">${qc.total}</div>
            </div>
          </div>

          <div class="me-briefing-sections">
            ${[
              { key: 'listening', label: 'Listening', count: qc.listening, pts: sp.listening },
              { key: 'reading', label: 'Reading', count: qc.reading, pts: sp.reading },
              { key: 'writing', label: 'Writing', count: qc.writing, pts: sp.writing }
            ]
              .filter((s) => s.count > 0)
              .map(
                (s, idx) => `
                  <div class="me-briefing-sec-row">
                    <strong>${idx + 1}. ${s.label}</strong>
                    <span class="me-tabular">${s.count} question${s.count === 1 ? '' : 's'} · ${s.pts} pts</span>
                  </div>
                `
              )
              .join('')}
          </div>

          ${ex.instructions ? `<div class="me-briefing-note"><strong>Exam Instructions:</strong> ${escapeHTML(ex.instructions)}</div>` : ''}

          <div class="me-rules-box">
            <strong>Before You Begin:</strong>
            <ul>
              <li>The countdown timer starts immediately and runs continuously across all exam sections.</li>
              ${
                ex.hasFullListeningAudio
                  ? '<li><strong>Listening Audio:</strong> Plays once continuously from start to finish without pause, stop, or replay. Answer Listening questions while it plays; Reading unlocks automatically once the audio finishes.</li>'
                  : ''
              }
              <li>Grades, correct answers, and feedback are revealed <strong>only after you submit</strong>.</li>
              <li>If the timer reaches <strong>00:00</strong>, your current answers are submitted automatically and graded immediately.</li>
            </ul>
          </div>

          ${state.error ? `<div class="me-alert me-alert-error" role="alert">${escapeHTML(state.error)}</div>` : ''}

          <div class="me-briefing-actions">
            <button type="button" class="btn btn-secondary" id="meBriefingCancel">Cancel</button>
            <button type="button" class="btn btn-primary btn-lg" id="meBriefingStart" ${state.loading ? 'disabled' : ''}>
              ${state.loading ? 'Loading Exam Paper...' : draft ? 'Resume Timed Exam →' : 'Begin Timed Exam →'}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderAudioBox(q) {
    if (hasMasterListeningAudio(state.activeExam)) {
      return '';
    }
    const hasAudio = Boolean(q.audioUrl || q.ttsText);
    if (!hasAudio) {
      return `
        <div class="me-audio-box is-pending">
          <span class="me-audio-pending-note">Audio recording pending teacher upload</span>
        </div>
      `;
    }
    const maxR = Number(q.maxReplays) || 0;
    const used = Number(state.replays[q.id]) || 0;
    const exhausted = maxR > 0 && used >= maxR;
    return `
      <div class="me-audio-box">
        <button type="button" class="btn btn-secondary" data-me-play-audio="${escapeHTML(q.id)}" ${exhausted ? 'disabled' : ''}>
          ▶ Play Listening Audio
        </button>
        <span class="me-replay-info me-tabular" data-me-replay-info="${escapeHTML(q.id)}">
          ${maxR > 0 ? (exhausted ? `Replay limit reached (${maxR} / ${maxR})` : `Replays left: ${maxR - used} / ${maxR}`) : 'Unlimited replays'}
        </span>
      </div>
    `;
  }

  function renderChoiceOptionsHtml(q, ans) {
    const opts = (Array.isArray(q.options) ? q.options : []).map(normalizeOpt);
    if (q.type === 'true_false') {
      return `
        <div class="me-tf-grid" data-me-opt-group="${escapeHTML(q.id)}">
          <label class="me-tf-card ${Number(ans) === 0 ? 'is-selected' : ''}">
            <input type="radio" name="ans_${escapeHTML(q.id)}" value="0" data-me-radio="${escapeHTML(q.id)}" ${Number(ans) === 0 ? 'checked' : ''}>
            <span class="me-tf-symbol is-right">✓</span>
            <span class="me-tf-label">Right</span>
          </label>
          <label class="me-tf-card ${Number(ans) === 1 ? 'is-selected' : ''}">
            <input type="radio" name="ans_${escapeHTML(q.id)}" value="1" data-me-radio="${escapeHTML(q.id)}" ${Number(ans) === 1 ? 'checked' : ''}>
            <span class="me-tf-symbol is-wrong">✗</span>
            <span class="me-tf-label">Wrong</span>
          </label>
        </div>
      `;
    }

    const hasImages = opts.some((o) => Boolean(o.imageUrl));
    if (hasImages) {
      return `
        <div class="me-options-visual-grid" data-me-opt-group="${escapeHTML(q.id)}">
          ${opts
            .map((opt, oIdx) => {
              const letter = String.fromCharCode(65 + oIdx);
              return `
                <label class="me-option-visual-card ${Number(ans) === oIdx ? 'is-selected' : ''}">
                  <input type="radio" name="ans_${escapeHTML(q.id)}" value="${oIdx}" data-me-radio="${escapeHTML(q.id)}" ${Number(ans) === oIdx ? 'checked' : ''}>
                  <div class="me-opt-visual-head">
                    <span class="me-option-letter">${letter}</span>
                    ${opt.text ? `<span class="me-option-text">${escapeHTML(opt.text)}</span>` : `<span class="me-option-text me-muted">Option ${letter}</span>`}
                  </div>
                  ${
                    opt.imageUrl
                      ? `<div class="me-opt-img-frame"><img src="${escapeHTML(resolveMediaUrl(opt.imageUrl))}" alt="Option ${letter}" loading="lazy"></div>`
                      : ''
                  }
                </label>
              `;
            })
            .join('')}
        </div>
      `;
    }

    return `
      <div class="me-options-list" data-me-opt-group="${escapeHTML(q.id)}">
        ${opts
          .map(
            (opt, oIdx) => `
          <label class="me-option-card ${Number(ans) === oIdx ? 'is-selected' : ''}">
            <input type="radio" name="ans_${escapeHTML(q.id)}" value="${oIdx}" data-me-radio="${escapeHTML(q.id)}" ${Number(ans) === oIdx ? 'checked' : ''}>
            <span class="me-option-letter">${String.fromCharCode(65 + oIdx)}</span>
            <span class="me-option-text">${escapeHTML(opt.text)}</span>
          </label>
        `
          )
          .join('')}
      </div>
    `;
  }

  function renderTopChoiceGroupRunner(q, secKey, startNum) {
    const topChoices = (Array.isArray(q.topChoices) ? q.topChoices : []).map(normalizeOpt);
    const subs = Array.isArray(q.subQuestions) ? q.subQuestions : [];
    const hasImages = topChoices.some((c) => Boolean(c.imageUrl));

    return `
      <section class="me-group-container">
        <div class="me-group-header">
          <div class="me-kicker">${escapeHTML(secKey === 'listening' ? 'Listening' : 'Reading')} · Shared Top Choice Bank</div>
          ${q.title ? `<h3 class="me-group-title">${escapeHTML(q.title)}</h3>` : ''}
          ${q.instructions ? `<p class="me-group-instr">${escapeHTML(q.instructions)}</p>` : ''}
        </div>

        <div class="me-bank-showcase ${hasImages ? 'has-images' : 'is-text-only'}">
          ${topChoices
            .map((opt, ci) => {
              const letter = String.fromCharCode(65 + ci);
              return `
                <div class="me-bank-item">
                  <div class="me-bank-item-head">
                    <span class="me-option-letter">${letter}</span>
                    ${opt.text ? `<span class="me-bank-item-text">${escapeHTML(opt.text)}</span>` : ''}
                  </div>
                  ${
                    opt.imageUrl
                      ? `<div class="me-bank-img-frame"><img src="${escapeHTML(resolveMediaUrl(opt.imageUrl))}" alt="Choice ${letter}" loading="lazy"></div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>

        <div class="me-group-sublist">
          ${subs
            .map((sub, sIdx) => {
              const num = startNum + sIdx;
              const ans = state.answers[sub.id];
              const flagged = Boolean(state.flagged[sub.id]);
              return `
                <article class="me-q-card me-sub-q-card" id="me_q_${escapeHTML(sub.id)}">
                  <div class="me-q-card-head">
                    <div class="me-q-num me-tabular">Question ${num} · ${sub.points} pt${sub.points === 1 ? '' : 's'}</div>
                    <button type="button" class="me-flag-btn ${flagged ? 'is-flagged' : ''}" data-me-flag="${escapeHTML(sub.id)}">
                      ${flagged ? '⚑ Flagged' : '⚐ Flag for Review'}
                    </button>
                  </div>
                  ${secKey === 'listening' ? renderAudioBox(sub) : ''}
                  ${sub.passage ? `<div class="me-reading-passage">${escapeHTML(sub.passage).replace(/\n/g, '<br>')}</div>` : ''}
                  ${
                    sub.promptImageUrl
                      ? `<div class="me-prompt-img-frame"><img src="${escapeHTML(resolveMediaUrl(sub.promptImageUrl))}" alt="Question ${num} visual" loading="lazy"></div>`
                      : ''
                  }
                  ${sub.prompt ? `<div class="me-q-prompt">${formatMultiline(sub.prompt)}</div>` : ''}
                  ${sub.promptPinyin ? `<div class="me-q-pinyin">${escapeHTML(sub.promptPinyin)}</div>` : ''}
                  <div class="me-bank-pick-row" data-me-opt-group="${escapeHTML(sub.id)}">
                    <span class="me-bank-pick-label">Choose from top bank:</span>
                    <div class="me-bank-letter-btns">
                      ${topChoices
                        .map((c, ci) => {
                          const letter = String.fromCharCode(65 + ci);
                          const isSelected = Number(ans) === ci;
                          return `
                            <label class="me-bank-letter-btn ${isSelected ? 'is-selected' : ''}" title="Select ${letter}">
                              <input type="radio" name="ans_${escapeHTML(sub.id)}" value="${ci}" data-me-radio="${escapeHTML(sub.id)}" ${isSelected ? 'checked' : ''}>
                              <span>${letter}</span>
                            </label>
                          `;
                        })
                        .join('')}
                    </div>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      </section>
    `;
  }

  function renderWritingQuestionBody(q, ans) {
    const strAns = String(ans || '');
    const charCount = strAns.trim().length;
    const imgBlock = q.promptImageUrl
      ? `<div class="me-prompt-img-frame is-writing"><img src="${escapeHTML(resolveMediaUrl(q.promptImageUrl))}" alt="Writing prompt visual" loading="lazy"></div>`
      : '';

    if (q.type === 'pinyin_to_hanzi') {
      return `
        ${imgBlock}
        <div class="me-writing-type-note">Write the Chinese character(s) for the highlighted Pinyin</div>
        <div class="me-q-prompt me-pinyin-prompt">${formatPromptWithPinyinHighlight(q.prompt, q.targetPinyin)}</div>
        ${q.referenceHint ? `<div class="me-q-hint"><strong>Hint:</strong> ${escapeHTML(q.referenceHint)}</div>` : ''}
        <div class="me-text-answer-wrap">
          <input type="text" class="me-text-input" maxlength="${Number(q.maxChars) || 240}" placeholder="Type the Chinese character(s) or completed sentence..." data-me-text="${escapeHTML(q.id)}" value="${escapeHTML(strAns)}">
        </div>
      `;
    }

    if (q.type === 'sentence_order') {
      const orderItems = Array.isArray(q.orderItems) ? q.orderItems : [];
      const pickedIndices = Array.isArray(state.orderTileSelection[q.id]) ? state.orderTileSelection[q.id] : [];
      const usedSet = new Set(pickedIndices);

      return `
        ${imgBlock}
        <div class="me-writing-type-note">Tap the word tiles in order, or type / edit the sentence directly below</div>
        ${q.prompt ? `<div class="me-q-prompt">${escapeHTML(q.prompt)}</div>` : ''}
        ${
          orderItems.length > 0
            ? `<div class="me-order-workspace" data-me-order-wrap="${escapeHTML(q.id)}">
                <div class="me-order-tray-head">
                  <span>Assembled Sentence (tap a tile to remove)</span>
                  <button type="button" class="me-link-btn" data-me-order-clear="${escapeHTML(q.id)}">Clear</button>
                </div>
                <div class="me-order-tray" data-me-order-tray="${escapeHTML(q.id)}">
                  ${
                    pickedIndices.length === 0
                      ? `<span class="me-order-placeholder">Tap word tiles below or type directly in the box...</span>`
                      : pickedIndices
                          .map((origIdx, posIdx) => {
                            const w = orderItems[origIdx];
                            if (w === undefined) return '';
                            return `<button type="button" class="me-order-tile is-picked" data-me-order-unpick="${escapeHTML(q.id)}:${posIdx}">${escapeHTML(w)}</button>`;
                          })
                          .join('')
                  }
                </div>
                <div class="me-order-bank" data-me-order-bank="${escapeHTML(q.id)}">
                  ${orderItems
                    .map((w, origIdx) => {
                      const isUsed = usedSet.has(origIdx);
                      return `<button type="button" class="me-order-tile ${isUsed ? 'is-used' : ''}" data-me-order-pick="${escapeHTML(q.id)}:${origIdx}" ${isUsed ? 'disabled' : ''}>${escapeHTML(w)}</button>`;
                    })
                    .join('')}
                </div>
              </div>`
            : ''
        }
        ${q.referenceHint ? `<div class="me-q-hint"><strong>Hint:</strong> ${escapeHTML(q.referenceHint)}</div>` : ''}
        <div class="me-text-answer-wrap">
          <input type="text" class="me-text-input" maxlength="${Number(q.maxChars) || 240}" placeholder="Type or edit the ordered Chinese sentence..." data-me-text="${escapeHTML(q.id)}" data-me-order-input="${escapeHTML(q.id)}" value="${escapeHTML(strAns)}">
        </div>
      `;
    }

    if (q.type === 'complete_sentence') {
      return `
        <div class="me-complete-layout ${q.promptImageUrl ? 'has-image' : ''}">
          ${imgBlock}
          <div class="me-complete-body">
            <div class="me-writing-type-note">Complete the short sentence based on the prompt${q.promptImageUrl ? ' and picture' : ''}</div>
            <div class="me-q-prompt me-complete-prompt">${formatPromptWithBlank(q.prompt)}</div>
            ${q.referenceHint ? `<div class="me-q-hint"><strong>Hint:</strong> ${escapeHTML(q.referenceHint)}</div>` : ''}
            <div class="me-text-answer-wrap">
              <input type="text" class="me-text-input" maxlength="${Number(q.maxChars) || 300}" placeholder="Type the missing word(s) or full sentence..." data-me-text="${escapeHTML(q.id)}" value="${escapeHTML(strAns)}">
            </div>
          </div>
        </div>
      `;
    }

    if (q.type === 'auto_short') {
      return `
        ${imgBlock}
        <div class="me-q-prompt">${escapeHTML(q.prompt)}</div>
        ${q.referenceHint ? `<div class="me-q-hint"><strong>Hint / Words:</strong> ${escapeHTML(q.referenceHint)}</div>` : ''}
        <div class="me-text-answer-wrap">
          <input type="text" class="me-text-input" maxlength="${Number(q.maxChars) || 300}" placeholder="Type your Chinese sentence or answer..." data-me-text="${escapeHTML(q.id)}" value="${escapeHTML(strAns)}">
        </div>
      `;
    }

    // free_writing
    return `
      ${imgBlock}
      <div class="me-q-prompt">${escapeHTML(q.prompt)}</div>
      ${q.referenceHint ? `<div class="me-q-hint"><strong>Hint / Words:</strong> ${escapeHTML(q.referenceHint)}</div>` : ''}
      <div class="me-text-answer-wrap">
        <textarea rows="5" class="me-textarea" maxlength="${Number(q.maxChars) || 1200}" placeholder="Write your response in Mandarin Chinese..." data-me-text="${escapeHTML(q.id)}">${escapeHTML(strAns)}</textarea>
        <div class="me-char-counter me-tabular" data-me-char-count="${escapeHTML(q.id)}">
          ${charCount} characters${q.minChars > 0 ? ` · Target at least ${q.minChars}` : ''}
        </div>
      </div>
    `;
  }

  function renderTakingView() {
    const exam = state.activeExam;
    if (!exam) return '';
    const allItems = getAllExamQuestions(exam);
    const answeredCount = allItems.filter((x) => isItemIdAnswered(x.id)).length;
    const unansweredCount = allItems.length - answeredCount;
    const secOrder = getActiveSectionOrder(exam);
    const listeningLocked = isSectionSwitchLocked(exam);
    if (listeningLocked && secOrder.includes('listening')) {
      state.activeSection = 'listening';
    } else if (!secOrder.includes(state.activeSection)) {
      state.activeSection = secOrder[0];
    }
    const activeSec = exam.sections[state.activeSection] || exam.sections[secOrder[0]] || exam.sections.listening;
    const secIdx = secOrder.indexOf(state.activeSection);
    const prevSec = secIdx > 0 ? secOrder[secIdx - 1] : null;
    const nextSec = secIdx < secOrder.length - 1 ? secOrder[secIdx + 1] : null;

    const lCount = flattenSectionItems(exam, 'listening').length;
    const rCount = flattenSectionItems(exam, 'reading').length;
    let runningNum = 1;
    if (state.activeSection === 'reading') runningNum = lCount + 1;
    else if (state.activeSection === 'writing') runningNum = lCount + rCount + 1;

    const renderedQuestionsHtml = (activeSec.questions || [])
      .map((q) => {
        if ((state.activeSection === 'listening' || state.activeSection === 'reading') && q.type === 'top_choice_group') {
          const startNum = runningNum;
          const subLen = Array.isArray(q.subQuestions) ? q.subQuestions.length : 0;
          runningNum += subLen;
          return renderTopChoiceGroupRunner(q, state.activeSection, startNum);
        }

        const globalNum = runningNum++;
        const flagged = Boolean(state.flagged[q.id]);
        const ans = state.answers[q.id];
        let body = '';

        if (state.activeSection === 'listening') {
          body = `
            ${renderAudioBox(q)}
            ${
              q.promptImageUrl
                ? `<div class="me-prompt-img-frame"><img src="${escapeHTML(resolveMediaUrl(q.promptImageUrl))}" alt="Question ${globalNum} visual" loading="lazy"></div>`
                : ''
            }
            ${q.prompt ? `<div class="me-q-prompt">${formatMultiline(q.prompt)}</div>` : ''}
            ${q.promptPinyin ? `<div class="me-q-pinyin">${escapeHTML(q.promptPinyin)}</div>` : ''}
            ${renderChoiceOptionsHtml(q, ans)}
          `;
        } else if (state.activeSection === 'reading') {
          body = `
            ${q.passage ? `<div class="me-reading-passage">${escapeHTML(q.passage).replace(/\n/g, '<br>')}</div>` : ''}
            ${
              q.promptImageUrl
                ? `<div class="me-prompt-img-frame"><img src="${escapeHTML(resolveMediaUrl(q.promptImageUrl))}" alt="Question ${globalNum} visual" loading="lazy"></div>`
                : ''
            }
            ${q.prompt ? `<div class="me-q-prompt">${formatMultiline(q.prompt)}</div>` : ''}
            ${
              q.type === 'fill_blank'
                ? `<div class="me-text-answer-wrap">
                    <input type="text" class="me-text-input" placeholder="Type your answer here..." data-me-text="${escapeHTML(q.id)}" value="${escapeHTML(ans || '')}">
                  </div>`
                : renderChoiceOptionsHtml(q, ans)
            }
          `;
        } else {
          body = renderWritingQuestionBody(q, ans);
        }

        return `
          <article class="me-q-card" id="me_q_${escapeHTML(q.id)}">
            <div class="me-q-card-head">
              <div class="me-q-num me-tabular">Question ${globalNum} · ${escapeHTML(questionTypeBadge(q.type))} · ${q.points} pt${q.points === 1 ? '' : 's'}</div>
              <button type="button" class="me-flag-btn ${flagged ? 'is-flagged' : ''}" data-me-flag="${escapeHTML(q.id)}">
                ${flagged ? '⚑ Flagged' : '⚐ Flag for Review'}
              </button>
            </div>
            ${body}
          </article>
        `;
      })
      .join('');

    return `
      <div class="me-runner-topbar">
        <div class="me-runner-brand">
          <div class="me-runner-course">${escapeHTML(exam.course)}</div>
          <div class="me-runner-title">${escapeHTML(exam.title)}</div>
        </div>
        <div class="me-runner-tabs" role="tablist">
          ${secOrder
            .map((k) => {
              const sec = exam.sections[k];
              const c = countAnsweredInSection(exam, k);
              const isTabLocked = listeningLocked && k !== 'listening';
              return `
                <button type="button" class="me-runner-tab ${state.activeSection === k ? 'is-active' : ''} ${isTabLocked ? 'is-locked' : ''}" data-me-sec="${k}" ${isTabLocked ? 'aria-disabled="true" title="Unlocks automatically when Listening audio finishes"' : ''}>
                  ${isTabLocked ? '🔒 ' : ''}${escapeHTML(sec?.title || k)} <span class="me-tabular" data-me-sec-count="${k}">${c.answered}/${c.total}</span>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="me-runner-right">
          <div class="me-progress-text me-tabular" id="meProgressCount">${answeredCount} / ${allItems.length} answered</div>
          <div class="me-clock me-tabular ${state.remainingSeconds <= 60 ? 'is-critical' : state.remainingSeconds <= 300 ? 'is-warn' : ''}" id="meLiveClock" aria-live="off">
            ${formatClock(state.remainingSeconds)}
          </div>
          <button type="button" class="btn btn-primary" id="meBtnOpenSubmit" ${state.submitting ? 'disabled' : ''}>
            ${state.submitting ? 'Grading...' : 'Submit Exam'}
          </button>
        </div>
      </div>

      ${state.error ? `<div class="me-alert me-alert-error" role="alert">${escapeHTML(state.error)}</div>` : ''}

      <div class="me-runner-layout">
        <div class="me-runner-canvas">
          <div class="me-sec-banner">
            <h2>${escapeHTML(activeSec.title)}</h2>
            ${activeSec.instructions ? `<p>${escapeHTML(activeSec.instructions)}</p>` : ''}
          </div>

          ${state.activeSection === 'listening' ? renderMasterListeningBar(exam) : ''}

          ${
            (activeSec.questions || []).length === 0
              ? `<div class="me-empty-card">No questions in this section. Continue to the next section below.</div>`
              : renderedQuestionsHtml
          }

          <div class="me-sec-nav-footer">
            ${prevSec ? `<button type="button" class="btn btn-secondary" data-me-sec="${prevSec}">← Previous: ${escapeHTML(exam.sections[prevSec].title)}</button>` : '<span></span>'}
            ${
              nextSec
                ? listeningLocked && nextSec !== 'listening'
                  ? `<span class="me-next-locked-note">🔒 ${escapeHTML(exam.sections[nextSec].title)} unlocks automatically once the Listening audio finishes</span>`
                  : `<button type="button" class="btn btn-primary" data-me-sec="${nextSec}">Next: ${escapeHTML(exam.sections[nextSec].title)} →</button>`
                : `<button type="button" class="btn btn-primary" id="meBtnBottomSubmit">Finish &amp; Submit Exam →</button>`
            }
          </div>
        </div>

        <aside class="me-runner-sidebar" aria-label="Question Navigator">
          <div class="me-nav-card">
            <div class="me-nav-title">Question Navigator</div>
            ${['listening', 'reading', 'writing']
              .map((secKey, sIdx) => {
                const flat = flattenSectionItems(exam, secKey);
                if (flat.length === 0) return '';
                const isNavSecLocked = listeningLocked && secKey !== 'listening';
                let baseOffset = 0;
                if (sIdx === 1) baseOffset = lCount;
                if (sIdx === 2) baseOffset = lCount + rCount;
                return `
                  <div class="me-nav-group ${isNavSecLocked ? 'is-locked' : ''}">
                    <div class="me-nav-group-label">${isNavSecLocked ? '🔒 ' : ''}${escapeHTML(exam.sections[secKey].title)}</div>
                    <div class="me-nav-grid">
                      ${flat
                        .map((entry, i) => {
                          const num = baseOffset + i + 1;
                          return `
                            <button type="button" class="me-nav-dot me-tabular ${isItemIdAnswered(entry.id) ? 'is-answered' : ''} ${state.flagged[entry.id] ? 'is-flagged' : ''} ${isNavSecLocked ? 'is-locked' : ''}" data-me-nav-q="${escapeHTML(entry.id)}" data-me-nav-sec="${secKey}" ${isNavSecLocked ? 'disabled title="Unlocks after Listening audio finishes"' : ''}>
                              ${num}
                            </button>
                          `;
                        })
                        .join('')}
                    </div>
                  </div>
                `;
              })
              .join('')}
            <div class="me-nav-legend">
              <span><i class="is-answered"></i> Answered</span>
              <span><i class="is-flagged"></i> Flagged</span>
              <span><i></i> Unanswered</span>
            </div>
          </div>
        </aside>
      </div>

      ${
        state.confirmSubmitOpen
          ? `<div class="me-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="meSubmitModalTitle">
              <div class="me-modal-card">
                <h2 id="meSubmitModalTitle">Submit Mock Exam?</h2>
                <p>
                  You have answered <strong class="me-tabular">${answeredCount} of ${allItems.length}</strong> questions${
                    unansweredCount > 0 ? ` (<strong class="me-tabular">${unansweredCount}</strong> still unanswered)` : ''
                  }. Once submitted, your exam will be graded immediately and you will see your full score report.
                </p>
                <div class="me-modal-actions">
                  <button type="button" class="btn btn-secondary" id="meCancelSubmit">Keep Working</button>
                  <button type="button" class="btn btn-primary" id="meConfirmSubmit">Submit &amp; View Grade</button>
                </div>
              </div>
            </div>`
          : ''
      }

      ${
        state.submitting
          ? `<div class="me-modal-backdrop" role="status" aria-live="polite">
              <div class="me-modal-card">
                <h2>Grading Your Mock Exam…</h2>
                <p>Evaluating Listening, Reading, and Writing answers and preparing your detailed grading report.</p>
              </div>
            </div>`
          : ''
      }
    `;
  }

  function renderReportView() {
    const a = state.activeReport;
    if (!a) return '';
    const items = Array.isArray(a?.grading?.items) ? a.grading.items : [];
    const isPending = a.status === 'pending_teacher_review';
    const secGroups = [
      { key: 'listening', label: 'Listening' },
      { key: 'reading', label: 'Reading' },
      { key: 'writing', label: 'Writing' }
    ];

    return `
      <div class="me-report-wrap">
        <button type="button" class="me-back-link" id="meReportBack">← Back to Course Mock Exams</button>

        <section class="me-report-hero">
          <div class="me-report-hero-left">
            <div class="me-kicker">${escapeHTML(a.course)} · Official Grading Report</div>
            <h1 class="me-page-title">${escapeHTML(a.examTitle)}</h1>
            <div class="me-exam-meta-line me-tabular">
              <span>Submitted ${escapeHTML(formatDateTime(a.submittedAt))}</span>
              <span>·</span>
              <span>Time Taken: ${formatDurationLabel(a.elapsedSeconds)}</span>
              ${a.autoSubmitted ? '<span>·</span><span>Auto-submitted when timer expired</span>' : ''}
            </div>
          </div>
          <div class="me-report-score-box ${isPending ? 'is-pending' : a.passed ? 'is-pass' : 'is-fail'}">
            <div class="me-report-pct me-tabular">${a.percentage}%</div>
            <div class="me-report-pts me-tabular">${a.totalScore} / ${a.maxScore} pts</div>
            <div class="me-report-verdict">
              ${
                isPending
                  ? 'Provisional · Writing Pending Teacher Review'
                  : a.passed
                  ? `Passed (Required ${a.passScorePercent}%)`
                  : `Not Passed (Required ${a.passScorePercent}%)`
              }
            </div>
          </div>
        </section>

        <div class="me-report-kpis">
          ${[
            { label: 'Listening Score', score: a.listeningScore, max: a.listeningMax },
            { label: 'Reading Score', score: a.readingScore, max: a.readingMax },
            { label: 'Writing Score', score: a.writingScore, max: a.writingMax }
          ]
            .filter((k) => Number(k.max) > 0)
            .map(
              (k) => `
                <div class="me-stat-box">
                  <div class="me-stat-label">${k.label}</div>
                  <div class="me-stat-val me-tabular">${k.score} / ${k.max}</div>
                </div>
              `
            )
            .join('')}
        </div>

        ${
          a.grading?.teacherSummaryNote
            ? `<div class="me-teacher-summary-box">
                <strong>Teacher Summary Feedback${a.gradedByName ? ` (${escapeHTML(a.gradedByName)})` : ''}:</strong>
                <p>${escapeHTML(a.grading.teacherSummaryNote).replace(/\n/g, '<br>')}</p>
              </div>`
            : ''
        }

        <div class="me-review-sections">
          ${secGroups
            .map((grp) => {
              const secItems = items.filter((it) => it.section === grp.key);
              if (secItems.length === 0) return '';
              return `
                <section class="me-review-group">
                  <h2 class="me-review-group-title">${escapeHTML(grp.label)} Review</h2>
                  <div class="me-review-list">
                    ${secItems
                      .map((it, idx) => {
                        const statusClass = it.needsTeacherReview
                          ? 'is-pending'
                          : it.score >= it.maxPoints && it.maxPoints > 0
                          ? 'is-correct'
                          : it.score > 0
                          ? 'is-partial'
                          : 'is-wrong';
                        const srcText =
                          it.gradingSource === 'teacher'
                            ? 'Teacher Graded'
                            : it.gradingSource === 'ai'
                            ? 'AI Graded'
                            : it.gradingSource === 'pending_teacher'
                            ? 'Pending Teacher Review'
                            : 'Auto-Graded';
                        return `
                          <article class="me-review-card ${statusClass}">
                            <div class="me-review-head">
                              <div class="me-review-meta">
                                <strong>${escapeHTML(grp.label)} Q${idx + 1}</strong>
                                <span>·</span>
                                <span>${escapeHTML(questionTypeBadge(it.type))}</span>
                                ${it.groupTitle ? `<span>·</span><span>${escapeHTML(it.groupTitle)}</span>` : ''}
                                <span>·</span>
                                <span>${escapeHTML(srcText)}</span>
                              </div>
                              <div class="me-review-score me-tabular">${it.score} / ${it.maxPoints} pts</div>
                            </div>
                            ${it.passage ? `<div class="me-reading-passage">${escapeHTML(it.passage).replace(/\n/g, '<br>')}</div>` : ''}
                            ${it.promptImageUrl ? `<div class="me-review-img-wrap"><img src="${escapeHTML(resolveMediaUrl(it.promptImageUrl))}" alt="Question visual" class="me-review-img"></div>` : ''}
                            ${it.prompt ? `<div class="me-q-prompt">${formatMultiline(it.prompt)}</div>` : ''}
                            ${
                              Array.isArray(it.orderItems) && it.orderItems.length > 0
                                ? `<div class="me-review-extra"><strong>Word Bank:</strong> ${escapeHTML(it.orderItems.join(' / '))}</div>`
                                : ''
                            }
                            <div class="me-review-answers">
                              <div class="me-review-ans-block">
                                <strong>Your Answer:</strong>
                                <span>${it.studentAnswerDisplay ? escapeHTML(it.studentAnswerDisplay).replace(/\n/g, '<br>') : '<em>Not answered</em>'}</span>
                                ${it.studentOptionImageUrl ? `<div class="me-review-opt-img"><img src="${escapeHTML(resolveMediaUrl(it.studentOptionImageUrl))}" alt="Your chosen option"></div>` : ''}
                              </div>
                              ${
                                it.correctAnswerDisplay || it.correctOptionImageUrl
                                  ? `<div class="me-review-ans-block">
                                      <strong>Correct / Accepted Answer:</strong>
                                      <span>${escapeHTML(it.correctAnswerDisplay || '')}</span>
                                      ${it.correctOptionImageUrl ? `<div class="me-review-opt-img"><img src="${escapeHTML(resolveMediaUrl(it.correctOptionImageUrl))}" alt="Correct option"></div>` : ''}
                                    </div>`
                                  : ''
                              }
                            </div>
                            ${it.transcript ? `<div class="me-review-extra"><strong>Listening Transcript:</strong> ${escapeHTML(it.transcript)}</div>` : ''}
                            ${it.explanation ? `<div class="me-review-extra"><strong>Explanation:</strong> ${escapeHTML(it.explanation)}</div>` : ''}
                            ${
                              it.aiFeedback
                                ? `<div class="me-review-ai">
                                    <strong>${it.gradingSource === 'ai' ? 'AI Writing Feedback:' : 'Status:'}</strong> ${escapeHTML(it.aiFeedback)}
                                    ${it.aiStrengths ? `<div><strong>Strengths:</strong> ${escapeHTML(it.aiStrengths)}</div>` : ''}
                                    ${it.aiImprovements ? `<div><strong>How to Improve:</strong> ${escapeHTML(it.aiImprovements)}</div>` : ''}
                                  </div>`
                                : ''
                            }
                            ${
                              it.teacherFeedback
                                ? `<div class="me-review-teacher"><strong>Teacher Feedback:</strong> ${escapeHTML(it.teacherFeedback)}</div>`
                                : ''
                            }
                          </article>
                        `;
                      })
                      .join('')}
                  </div>
                </section>
              `;
            })
            .join('')}
        </div>

        <div class="me-report-footer-actions">
          <button type="button" class="btn btn-secondary btn-lg" id="meReportBackBottom">← Back to Course Mock Exams</button>
          <button type="button" class="btn btn-primary btn-lg" id="meReportRetake">Retake Mock Exam →</button>
        </div>
      </div>
    `;
  }

  function syncSentenceOrderDom(qid) {
    if (!state.activeExam) return;
    const entry = getAllExamQuestions(state.activeExam).find((x) => x.id === qid);
    const q = entry?.item;
    if (!q || !Array.isArray(q.orderItems)) return;
    const picked = Array.isArray(state.orderTileSelection[qid]) ? state.orderTileSelection[qid] : [];
    const usedSet = new Set(picked);

    const tray = document.querySelector(`[data-me-order-tray="${CSS.escape(qid)}"]`);
    if (tray) {
      tray.innerHTML =
        picked.length === 0
          ? `<span class="me-order-placeholder">Tap word tiles below or type directly in the box...</span>`
          : picked
              .map((origIdx, posIdx) => {
                const w = q.orderItems[origIdx];
                if (w === undefined) return '';
                return `<button type="button" class="me-order-tile is-picked" data-me-order-unpick="${escapeHTML(qid)}:${posIdx}">${escapeHTML(w)}</button>`;
              })
              .join('');
    }
    const bank = document.querySelector(`[data-me-order-bank="${CSS.escape(qid)}"]`);
    if (bank) {
      bank.querySelectorAll('[data-me-order-pick]').forEach((btn) => {
        const origIdx = Number(String(btn.getAttribute('data-me-order-pick') || '').split(':')[1]);
        const isUsed = usedSet.has(origIdx);
        btn.classList.toggle('is-used', isUsed);
        btn.disabled = isUsed;
      });
    }
    const inp = document.querySelector(`[data-me-order-input="${CSS.escape(qid)}"]`);
    if (inp) {
      inp.value = String(state.answers[qid] || '');
    }
    bindOrderUnpickButtons(qid);
    updateProgressDom();
  }

  function bindOrderUnpickButtons(qid) {
    const tray = document.querySelector(`[data-me-order-tray="${CSS.escape(qid)}"]`);
    if (!tray) return;
    tray.querySelectorAll('[data-me-order-unpick]').forEach((btn) => {
      btn.onclick = () => {
        const parts = String(btn.getAttribute('data-me-order-unpick') || '').split(':');
        const targetQid = parts[0];
        const posIdx = Number(parts[1]);
        const entry = getAllExamQuestions(state.activeExam).find((x) => x.id === targetQid);
        const q = entry?.item;
        if (!q || !Array.isArray(q.orderItems)) return;
        const picked = Array.isArray(state.orderTileSelection[targetQid]) ? [...state.orderTileSelection[targetQid]] : [];
        picked.splice(posIdx, 1);
        state.orderTileSelection[targetQid] = picked;
        state.answers[targetQid] = joinOrderWords(picked.map((i) => q.orderItems[i]));
        saveDraft();
        syncSentenceOrderDom(targetQid);
      };
    });
  }

  function bindEvents() {
    const root = document.getElementById('mockExamRoot');
    if (!root) return;

    // Catalog events
    root.querySelectorAll('[data-me-course]').forEach((btn) => {
      btn.onclick = () => {
        state.activeCourse = btn.getAttribute('data-me-course') || '';
        const url = new URL(window.location.href);
        if (state.activeCourse) url.searchParams.set('course', state.activeCourse);
        else url.searchParams.delete('course');
        url.searchParams.delete('examId');
        window.history.replaceState({}, '', url.toString());
        render();
      };
    });

    root.querySelectorAll('[data-me-open-exam]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.getAttribute('data-me-open-exam');
        const ex = state.exams.find((x) => x.id === id);
        if (ex) openBriefing(ex);
      };
    });

    root.querySelectorAll('[data-me-sign-in]').forEach((btn) => {
      btn.onclick = () => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openAuthModal === 'function') {
          window.LinguaAuthUI.openAuthModal('login');
        }
      };
    });

    root.querySelectorAll('[data-me-view-report]').forEach((btn) => {
      btn.onclick = () => {
        const attId = btn.getAttribute('data-me-view-report');
        const att = state.myAttempts.find((x) => x.id === attId);
        if (att) {
          state.activeReport = att;
          state.view = 'report';
          render();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      };
    });

    // Briefing events
    const briefBack = root.querySelector('#meBriefingBack');
    const briefCancel = root.querySelector('#meBriefingCancel');
    const backToCatalog = () => {
      stopTimer();
      stopPlayback();
      stopMasterAudio(true);
      state.view = 'catalog';
      state.selectedExamSummary = null;
      state.activeReport = null;
      render();
    };
    if (briefBack) briefBack.onclick = backToCatalog;
    if (briefCancel) briefCancel.onclick = backToCatalog;

    const briefStart = root.querySelector('#meBriefingStart');
    if (briefStart && state.selectedExamSummary) {
      briefStart.onclick = () => void startExamSession(state.selectedExamSummary.id, false);
    }

    // Master continuous Listening audio buttons
    const masterStartBtn = root.querySelector('#meMasterAudioStartBtn');
    if (masterStartBtn) {
      masterStartBtn.onclick = () => void startOrResumeMasterAudio(false);
    }
    const masterResumeBtn = root.querySelector('#meMasterAudioResumeBtn');
    if (masterResumeBtn) {
      masterResumeBtn.onclick = () => void startOrResumeMasterAudio(false);
    }

    // Taking exam events
    root.querySelectorAll('[data-me-sec]').forEach((btn) => {
      btn.onclick = () => {
        const targetSec = btn.getAttribute('data-me-sec') || 'listening';
        if (isSectionSwitchLocked(state.activeExam) && targetSec !== 'listening') {
          showMasterLockWarning('Please complete Listening while the audio plays — Reading unlocks automatically once the audio finishes.');
          return;
        }
        stopPlayback();
        state.activeSection = targetSec;
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });

    root.querySelectorAll('[data-me-nav-q]').forEach((btn) => {
      btn.onclick = () => {
        const qid = btn.getAttribute('data-me-nav-q');
        const sec = btn.getAttribute('data-me-nav-sec');
        if (isSectionSwitchLocked(state.activeExam) && sec && sec !== 'listening') {
          showMasterLockWarning('Please complete Listening while the audio plays — Reading unlocks automatically once the audio finishes.');
          return;
        }
        if (sec && sec !== state.activeSection) {
          stopPlayback();
          state.activeSection = sec;
          render();
        }
        const target = document.getElementById(`me_q_${qid}`);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      };
    });

    root.querySelectorAll('[data-me-play-audio]').forEach((btn) => {
      btn.onclick = () => {
        const qid = btn.getAttribute('data-me-play-audio');
        const q = findAudioTargetById(state.activeExam, qid);
        if (q) playListeningQuestionAudio(q);
      };
    });

    root.querySelectorAll('[data-me-radio]').forEach((input) => {
      input.onchange = (e) => {
        const qid = input.getAttribute('data-me-radio');
        state.answers[qid] = Number(e.target.value);
        saveDraft();
        const grp = input.closest('[data-me-opt-group]');
        if (grp) {
          grp.querySelectorAll('label').forEach((lbl) => {
            const rb = lbl.querySelector('input[type="radio"]');
            lbl.classList.toggle('is-selected', Boolean(rb && rb.checked));
          });
        }
        updateProgressDom();
      };
    });

    root.querySelectorAll('[data-me-text]').forEach((el) => {
      el.oninput = (e) => {
        const qid = el.getAttribute('data-me-text');
        const val = e.target.value;
        state.answers[qid] = val;
        // If typing manually on sentence_order and it no longer matches tile join, clear tile lock so tiles remain usable
        if (el.hasAttribute('data-me-order-input')) {
          const entry = getAllExamQuestions(state.activeExam).find((x) => x.id === qid);
          const q = entry?.item;
          if (q && Array.isArray(q.orderItems)) {
            const picked = Array.isArray(state.orderTileSelection[qid]) ? state.orderTileSelection[qid] : [];
            const joined = joinOrderWords(picked.map((i) => q.orderItems[i]));
            if (val !== joined && picked.length > 0) {
              state.orderTileSelection[qid] = [];
              const tray = document.querySelector(`[data-me-order-tray="${CSS.escape(qid)}"]`);
              if (tray) tray.innerHTML = `<span class="me-order-placeholder">Typing directly — tap Clear or any word tile to use tiles</span>`;
              const bank = document.querySelector(`[data-me-order-bank="${CSS.escape(qid)}"]`);
              if (bank) {
                bank.querySelectorAll('[data-me-order-pick]').forEach((b) => {
                  b.classList.remove('is-used');
                  b.disabled = false;
                });
              }
            }
          }
        }
        saveDraft();
        const counter = root.querySelector(`[data-me-char-count="${CSS.escape(qid)}"]`);
        if (counter) {
          const entry = getAllExamQuestions(state.activeExam).find((x) => x.id === qid);
          const minC = Number(entry?.item?.minChars) || 0;
          counter.textContent = `${String(val).trim().length} characters${minC > 0 ? ` · Target at least ${minC}` : ''}`;
        }
        updateProgressDom();
      };
    });

    // Sentence ordering tile clicks
    root.querySelectorAll('[data-me-order-pick]').forEach((btn) => {
      btn.onclick = () => {
        const [qid, origIdxStr] = String(btn.getAttribute('data-me-order-pick') || '').split(':');
        const origIdx = Number(origIdxStr);
        const entry = getAllExamQuestions(state.activeExam).find((x) => x.id === qid);
        const q = entry?.item;
        if (!q || !Array.isArray(q.orderItems)) return;
        const picked = Array.isArray(state.orderTileSelection[qid]) ? [...state.orderTileSelection[qid]] : [];
        if (picked.includes(origIdx)) return;

        // If user already typed custom text without tiles, append word cleanly; otherwise join picked tiles
        const currentText = String(state.answers[qid] || '').trim();
        const prevJoined = joinOrderWords(picked.map((i) => q.orderItems[i]));
        if (currentText && picked.length === 0) {
          const word = q.orderItems[origIdx] || '';
          const needsSpace = /[a-z0-9]$/i.test(currentText) && /^[a-z0-9]/i.test(word);
          state.answers[qid] = currentText + (needsSpace ? ' ' : '') + word;
          const inp = document.querySelector(`[data-me-order-input="${CSS.escape(qid)}"]`);
          if (inp) inp.value = state.answers[qid];
          saveDraft();
          updateProgressDom();
          return;
        }

        picked.push(origIdx);
        state.orderTileSelection[qid] = picked;
        state.answers[qid] = joinOrderWords(picked.map((i) => q.orderItems[i]));
        saveDraft();
        syncSentenceOrderDom(qid);
      };
    });

    root.querySelectorAll('[data-me-order-tray]').forEach((tray) => {
      const qid = tray.getAttribute('data-me-order-tray');
      if (qid) bindOrderUnpickButtons(qid);
    });

    root.querySelectorAll('[data-me-order-clear]').forEach((btn) => {
      btn.onclick = () => {
        const qid = btn.getAttribute('data-me-order-clear');
        if (!qid) return;
        state.orderTileSelection[qid] = [];
        state.answers[qid] = '';
        saveDraft();
        syncSentenceOrderDom(qid);
      };
    });

    root.querySelectorAll('[data-me-flag]').forEach((btn) => {
      btn.onclick = () => {
        const qid = btn.getAttribute('data-me-flag');
        state.flagged[qid] = !state.flagged[qid];
        saveDraft();
        btn.classList.toggle('is-flagged', Boolean(state.flagged[qid]));
        btn.textContent = state.flagged[qid] ? '⚑ Flagged' : '⚐ Flag for Review';
        updateProgressDom();
      };
    });

    const openSubmit = () => {
      state.confirmSubmitOpen = true;
      render();
    };
    const btnOpenSub = root.querySelector('#meBtnOpenSubmit');
    const btnBottomSub = root.querySelector('#meBtnBottomSubmit');
    if (btnOpenSub) btnOpenSub.onclick = openSubmit;
    if (btnBottomSub) btnBottomSub.onclick = openSubmit;

    const btnCancelSub = root.querySelector('#meCancelSubmit');
    if (btnCancelSub) {
      btnCancelSub.onclick = () => { state.confirmSubmitOpen = false; render(); };
    }
    const btnConfirmSub = root.querySelector('#meConfirmSubmit');
    if (btnConfirmSub) {
      btnConfirmSub.onclick = () => void submitActiveExam(false);
    }

    // Report events
    const repBack = root.querySelector('#meReportBack');
    const repBackBot = root.querySelector('#meReportBackBottom');
    const backAndReload = () => {
      state.view = 'catalog';
      state.activeReport = null;
      void loadCatalog();
    };
    if (repBack) repBack.onclick = backAndReload;
    if (repBackBot) repBackBot.onclick = backAndReload;

    const repRetake = root.querySelector('#meReportRetake');
    if (repRetake && state.activeReport) {
      repRetake.onclick = () => {
        const found = state.exams.find((e) => e.id === state.activeReport.examId);
        if (found) openBriefing(found);
        else void startExamSession(state.activeReport.examId, true);
      };
    }
  }

  function render() {
    const root = document.getElementById('mockExamRoot');
    if (!root) return;
    if (state.view === 'briefing') root.innerHTML = renderBriefingView();
    else if (state.view === 'taking') root.innerHTML = renderTakingView();
    else if (state.view === 'report') root.innerHTML = renderReportView();
    else root.innerHTML = renderCatalogView();
    bindEvents();
  }

  document.addEventListener('DOMContentLoaded', () => {
    let loadedForUid = '__uninit__';
    const handleAuth = (authState) => {
      state.auth = authState || null;
      const uid = authState?.user?.uid || '';
      if (state.view === 'catalog' && uid !== loadedForUid) {
        loadedForUid = uid;
        void loadCatalog();
      }
    };

    if (window.LinguaAuth && typeof window.LinguaAuth.onAuthStateChanged === 'function') {
      window.LinguaAuth.onAuthStateChanged(handleAuth);
    } else {
      handleAuth(null);
    }
  });
})();
